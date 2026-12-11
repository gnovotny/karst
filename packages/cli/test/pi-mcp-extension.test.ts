import {
  diagnosticGuideCodesV1,
  diagnosticGuideStopsV1,
  diagnosticGuideV1,
  listedToolSpecsV1,
} from "@karst/authoring-surface/diagnostic-guide";
import { modelToolContentV1 } from "@karst/authoring-surface/model-tool-text";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { runToolCall } from "@earendil-works/pi-agent-core";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { explain } from "@karst/authoring-surface";
import { sourceTargetToolSpecsV1 } from "@karst/authoring-surface/source-target-tools";
import { SOURCE_MUTATION_STOPPED_V1 } from "@karst/authoring-surface/source-mutation-stopped";
import {
  APP_OBSERVE_TOOL_SPEC,
  ASK_QUESTIONS_TOOL_SPEC,
  AWAIT_PROGRAM_TOOL_SPEC,
  encodeAwaitProgramResult,
  decodeAwaitProgramProps,
  AWAIT_PROGRAM_RESULT_CODEC_META,
} from "@karst/authoring-surface/agent-protocol-core";
import type { ProjectControlProviderSessionRequest } from "@karst/project-service";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import {
  SOURCE_PREVIEW_TOOL_NAMES_V1,
  importPiLibrary,
  piSourceRecoveryRecordPath,
  piSourceRecoverySessionRecordPath,
  staticKarstProviderConfig,
} from "@karst/project-service/agent-provider";

import {
  TOOL_GROUP_META_KEY,
  registeredDiagnosticGuide,
} from "@karst/authoring-surface/final-authoring-surface";
import { toolGroupOfV1 } from "@karst/authoring-surface/tool-groups";

import {
  FINAL_PATCH_AGENT_TOOL_NAMES,
  FINAL_PATCH_AGENT_TOOL_SPECS,
} from "./final-agent-tool-fixture.js";

import {
  AGENT_PI_MCP_BRIDGE_IDENTITY,
  AGENT_PI_MCP_BRIDGE_SCHEMA,
  PI_CLASSIFIER_RECORD_OUTCOME_PREFIX,
  PI_TURN_END_CUSTOM_TYPE,
  PI_TURN_END_REPLIES_MAX,
  PI_CONTINUATION_OUTCOME_PREFIX,
  PI_PAGE_RECORD_OUTCOME_PREFIX,
  PI_TREE_OUTCOME_PREFIX,
  PiMcpBridgeRefusal,
  assertPiMcpBridgeToolParity,
  createAgentPiMcpExtension,
  createPiMcpExtension,
  piToolArguments,
  ownPiMcpBridgeConfig,
  type PiExtensionApi,
  type PiCustomMessage,
  type PiMessageRenderOptions,
  type PiMcpBridgeCallResult,
  type PiMcpBridgeClient,
  type PiMcpBridgeToolSpec,
  type PiRegisteredTool,
} from "../src/project/pi-mcp-extension.js";
import karstAgentPiExtension from "../src/project/pi-mcp-extension.js";
import {
  PI_WEB_SEARCH_CUSTOM_TYPE,
  PI_WEB_SEARCH_MAX_BLOCKS_BYTES,
  PI_WEB_SEARCH_SOURCES_NOTE_HEAD,
} from "../src/project/pi-web-search.js";
import {
  derivePiToolInvocationId,
  deriveStdioToolInvocationId,
} from "../src/project/agent-tool-invocation.js";

const PROJECT_AUTHORING_TOOL_NAMES_V1 = FINAL_PATCH_AGENT_TOOL_NAMES;
const specs = FINAL_PATCH_AGENT_TOOL_SPECS;

function orderedTools(tools: readonly PiMcpBridgeToolSpec[]): readonly PiMcpBridgeToolSpec[] {
  return Object.freeze(
    [...tools].sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    ),
  );
}

const PATCH_RESULT = Object.freeze({
  protocolRevision: 2,
  outcome: "accepted",
  acceptedHead: Object.freeze({
    sessionId: "session",
    walEpoch: "epoch",
    seq: 4,
    normalizedProjectId: `npr2_b3:${"1".repeat(32)}`,
  }),
  sourceChanged: true,
  files: Object.freeze([
    Object.freeze({
      path: "src/new.ts",
      state: "present",
      contentHash: `b3:${"2".repeat(32)}`,
    }),
  ]),
  changed: Object.freeze({
    created: Object.freeze(["src/new.ts"]),
    updated: Object.freeze([]),
    deleted: Object.freeze([]),
  }),
  diagnostics: Object.freeze({ items: Object.freeze([]), omittedCount: 0 }),
  sourceSynchronization: Object.freeze({ kind: "synchronized" }),
  application: Object.freeze({ kind: "active" }),
  servedPromotion: Object.freeze({ kind: "served" }),
});
function resultOf(value: unknown): PiMcpBridgeCallResult {
  return Object.freeze({
    content: Object.freeze([{ type: "text", text: JSON.stringify(value) }]),
  });
}

/** A fenced mutation is answered unsent: an error result marked `notSent`, never a host call. */
async function expectStopped(call: Promise<unknown>): Promise<void> {
  expect(await call).toMatchObject({
    isError: true,
    content: [{ type: "text", text: expect.stringContaining("stopped for authoritative review") }],
    details: { notSent: SOURCE_MUTATION_STOPPED_V1 },
  });
}

/** KST_AUTHORING_COORDINATION_FAILED is a system fault without `retry`, so it stops for review. */
function stopForReviewExplanation(): PiMcpBridgeCallResult {
  const value = explain("KST_AUTHORING_COORDINATION_FAILED");
  if ("diagnostic" in value || value.fault !== "system" || value.retry === true) {
    throw new Error("test explanation fixture no longer stops for review");
  }
  return resultOf({
    revision: 1,
    outcome: "served",
    value: { ...value, agentAction: "stop-for-review" },
  });
}

function specOf(name: string): (typeof specs)[number] {
  const spec = specs.find((entry) => entry.name === name);
  if (spec === undefined) throw new Error(`the live catalog no longer serves ${name}`);
  return spec;
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function config(
  schema: string = AGENT_PI_MCP_BRIDGE_SCHEMA,
  expectedTools: readonly PiMcpBridgeToolSpec[] = specs,
  sourceRecoveryRecordPath?: string,
): unknown {
  return {
    schema,
    server: {
      command: "karst-agent-mcp-proxy",
      args: ["/workspace/.karst/tmp/agent/mcp-client.json"],
      env: {},
    },
    expectedTools,
    ...(sourceRecoveryRecordPath === undefined
      ? {}
      : {
          sourceRecoveryRecordPath:
            recoveryConfigRoots.get(sourceRecoveryRecordPath) ?? sourceRecoveryRecordPath,
        }),
  };
}

const RECOVERY_TEST_SESSION_KEY = "pi-recovery-test-session";
const recoveryConfigRoots = new Map<string, string>();
let activeRecoveryTestSessionKey: string | undefined;

async function withRecoveryPath(run: (recordPath: string) => Promise<unknown>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "karst-pi-source-recovery-"));
  const legacyPath = piSourceRecoveryRecordPath(directory);
  const recordPath = piSourceRecoverySessionRecordPath(legacyPath, RECOVERY_TEST_SESSION_KEY);
  recoveryConfigRoots.set(recordPath, legacyPath);
  activeRecoveryTestSessionKey = RECOVERY_TEST_SESSION_KEY;
  try {
    await run(recordPath);
  } finally {
    activeRecoveryTestSessionKey = undefined;
    recoveryConfigRoots.delete(recordPath);
    await rm(directory, { recursive: true, force: true });
  }
}

interface PiDouble extends PiExtensionApi {
  readonly handlers: Map<string, (event?: unknown, context?: unknown) => Promise<unknown>>;
  readonly tools: Map<string, PiRegisteredTool>;
  readonly commands: Map<string, (args: string, context: unknown) => Promise<void>>;
  readonly active: string[][];
  readonly messageRenderers: Map<
    string,
    (message: PiCustomMessage, options: PiMessageRenderOptions, theme: unknown) => unknown
  >;
}

function fakePi(): PiDouble {
  const handlers = new Map<string, (event?: unknown, context?: unknown) => Promise<unknown>>();
  const tools = new Map<string, PiRegisteredTool>();
  const commands = new Map<string, (args: string, context: unknown) => Promise<void>>();
  const active: string[][] = [];
  const messageRenderers = new Map<
    string,
    (message: PiCustomMessage, options: PiMessageRenderOptions, theme: unknown) => unknown
  >();
  return {
    handlers,
    tools,
    commands,
    active,
    messageRenderers,
    registerTool(tool: PiRegisteredTool) {
      tools.set(tool.name, tool);
    },
    registerCommand(
      name: string,
      options: { handler(args: string, context: never): Promise<void> },
    ) {
      commands.set(name, options.handler as (args: string, context: unknown) => Promise<void>);
    },
    getActiveTools() {
      return active.at(-1) ?? [];
    },
    setActiveTools(names: readonly string[]) {
      active.push([...names]);
    },
    registerMessageRenderer(
      customType: string,
      renderer: (
        message: PiCustomMessage,
        options: PiMessageRenderOptions,
        theme: unknown,
      ) => unknown,
    ) {
      messageRenderers.set(customType, renderer as never);
    },
    on(event: string, handler: (event?: unknown, context?: unknown) => unknown) {
      // Pi 0.85.1 passes a second argument to every handler; the double must
      // too, or the bridge's conversation identity would be untestable.
      handlers.set(event, async (value?: unknown, context?: unknown) =>
        handler(
          value,
          context ??
            (event === "session_start" && activeRecoveryTestSessionKey !== undefined
              ? { sessionManager: { getSessionId: () => activeRecoveryTestSessionKey } }
              : undefined),
        ),
      );
    },
  } as unknown as PiDouble;
}

function client(overrides: Partial<PiMcpBridgeClient> = {}): PiMcpBridgeClient {
  return {
    async listTools() {
      return { tools: listedToolSpecsV1(specs) };
    },
    async callTool(input) {
      return {
        content: [{ type: "text", text: JSON.stringify(input) }],
      };
    },
    async close() {},
    ...overrides,
  };
}

describe("the agent's karst provider", () => {
  it("is registered by the extension Pi's CLI loads, from Pi's static openrouter catalog; the Worker's factory registers none", async () => {
    const registered: [string, ProviderConfig][] = [];
    const record = (pi: PiDouble) =>
      Object.assign(pi, {
        registerProvider(name: string, item: ProviderConfig) {
          registered.push([name, item]);
        },
      });
    createAgentPiMcpExtension({ loadConfig: async () => config(), connect: async () => client() })(
      record(fakePi()),
    );
    expect(registered).toEqual([]);
    const pi = record(fakePi());
    await karstAgentPiExtension(pi);
    expect(pi.handlers.has("session_start")).toBe(true);
    const { ModelRuntime } = await importPiLibrary();
    expect(registered).toEqual([["karst", await staticKarstProviderConfig(ModelRuntime)]]);
    expect(registered[0]![1].baseUrl).toBe("https://openrouter.ai/api/v1");
  });
});

describe("product Pi MCP bridge", () => {
  it("pins the exact LP/BLAKE3 invocation derivation vectors", () => {
    expect(derivePiToolInvocationId("00112233445566778899aabbccddeeff", "call-1")).toBe(
      "ati1_b3:ecff0ba4fa7833f74a20a7323e59db6d",
    );
    expect(derivePiToolInvocationId("00112233445566778899aabbccddeeff", "call-2")).toBe(
      "ati1_b3:86f88c9939e122e844b76b59184d8880",
    );
    expect(deriveStdioToolInvocationId("00112233445566778899aabbccddeeff", 0n)).toBe(
      "ati1_b3:2b0716f13adbff61ab5cd14f735a85dc",
    );
    expect(
      deriveStdioToolInvocationId("00112233445566778899aabbccddeeff", 18_446_744_073_709_551_615n),
    ).toBe("ati1_b3:80538c9da0fdea9bedd945b2037ae4cb");
  });
  it("owns the exact product schema, server, and attached canonical roster", () => {
    const owned = ownPiMcpBridgeConfig(config(), AGENT_PI_MCP_BRIDGE_SCHEMA);

    expect(owned.schema).toBe("karst.project/agent-pi-mcp-bridge/1");
    expect(Object.keys(owned)).toEqual(["schema", "server", "expectedTools"]);
    expect(owned.sourceRecoveryRecordPath).toBeUndefined();
    expect(owned.expectedTools.map(({ name }) => name)).toEqual(PROJECT_AUTHORING_TOOL_NAMES_V1);
    expect(
      owned.expectedTools.find(({ name }) => name === "explain_diagnostic")?.privateBridgeMetadata,
    ).toHaveProperty("x-karst-unserved-diagnostic-codes-v1");
    expect(Object.isFrozen(owned)).toBe(true);
  });

  it("refuses a noncanonical expectedTools order", () => {
    const reversed = [...specs].reverse();
    expect(reversed.map(({ name }) => name)).not.toEqual(PROJECT_AUTHORING_TOOL_NAMES_V1);
    expect(() =>
      ownPiMcpBridgeConfig(
        { ...(config() as object), expectedTools: reversed },
        AGENT_PI_MCP_BRIDGE_SCHEMA,
      ),
    ).toThrow(PiMcpBridgeRefusal);
  });

  it("accepts a dynamic canonical roster that is not the live seven", () => {
    const tools = [specOf("apply_patch"), specOf("get_guidance")];
    const owned = ownPiMcpBridgeConfig(
      { ...(config() as object), expectedTools: tools },
      AGENT_PI_MCP_BRIDGE_SCHEMA,
    );
    expect(owned.expectedTools.map(({ name }) => name)).toEqual(["apply_patch", "get_guidance"]);
  });

  it("owns an in-process proxy's descriptor path in place of a server", () => {
    const { server: _server, ...rest } = config() as Record<string, unknown>;
    const owned = ownPiMcpBridgeConfig(
      { ...rest, agentClientPath: "/workspace/.karst/tmp/agent/l1/mcp-client.json" },
      AGENT_PI_MCP_BRIDGE_SCHEMA,
    );
    expect(Object.keys(owned)).toEqual(["schema", "agentClientPath", "expectedTools"]);
    expect(owned.agentClientPath).toBe("/workspace/.karst/tmp/agent/l1/mcp-client.json");
  });

  it.each([
    ["legacy schema", { ...(config() as object), schema: "karst.author/pi-mcp-bridge/1" }],
    ["top-level authority", { ...(config() as object), sessionAuthority: "secret" }],
    [
      "both a server and an in-process descriptor",
      { ...(config() as object), agentClientPath: "/workspace/mcp-client.json" },
    ],
    [
      "a relative in-process descriptor",
      (({ server: _server, ...rest }) => ({ ...rest, agentClientPath: "mcp-client.json" }))(
        config() as Record<string, unknown>,
      ),
    ],
    [
      "duplicate names",
      { ...(config() as Record<string, unknown>), expectedTools: [specs[0], specs[0]] },
    ],
  ])("refuses hostile configuration: %s", (_label, value) => {
    expect(() => ownPiMcpBridgeConfig(value, AGENT_PI_MCP_BRIDGE_SCHEMA)).toThrow(
      PiMcpBridgeRefusal,
    );
  });

  it("codes live catalog mismatch against the attached roster as tool-catalog-drift", () => {
    expect(() =>
      assertPiMcpBridgeToolParity([specOf("apply_patch"), specOf("get_guidance")], specs),
    ).toThrow(PiMcpBridgeRefusal);
    expect(() =>
      assertPiMcpBridgeToolParity([specOf("apply_patch"), specOf("get_guidance")], specs),
    ).toThrow(/tool-catalog-drift/u);
  });

  it("compares the live catalog by JSON value: key order passes, any changed member refuses", () => {
    const attached = ownPiMcpBridgeConfig(config(), AGENT_PI_MCP_BRIDGE_SCHEMA).expectedTools;
    const reordered = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(reordered)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value)
                .reverse()
                .map(([key, entry]) => [key, reordered(entry)]),
            )
          : value;
    const live = () =>
      JSON.parse(JSON.stringify(listedToolSpecsV1(specs))) as PiMcpBridgeToolSpec[];
    expect(assertPiMcpBridgeToolParity(attached, reordered([...live()].reverse()))).toBe(attached);

    const drifted = (change: (tools: Record<string, any>[]) => void): unknown => {
      const tools = live() as Record<string, any>[];
      change(tools);
      return tools;
    };
    const patch = (tools: Record<string, any>[]) =>
      tools.find(({ name }) => name === "apply_patch")!;
    const nested = (tools: Record<string, any>[]) =>
      Object.values(patch(tools).inputSchema.properties as Record<string, any>)[0];
    for (const [actual, message] of [
      [
        drifted((tools) => (patch(tools).description += ".")),
        /live specification for apply_patch differs/u,
      ],
      [
        drifted((tools) => (nested(tools).extra = 1)),
        /live specification for apply_patch differs/u,
      ],
      [
        drifted((tools) => delete patch(tools).outputSchema),
        /live specification for apply_patch differs/u,
      ],
      [
        drifted((tools) => (patch(tools).inputSchema.required = [])),
        /live specification for apply_patch/u,
      ],
      [
        drifted((tools) => (patch(tools).name = "apply_patch2")),
        /live specification for apply_patch differs/u,
      ],
      [drifted((tools) => tools.pop()), /live tool count differs/u],
      [drifted((tools) => (tools[1] = tools[0])), /live tool names contain a duplicate/u],
      [drifted((tools) => (tools[0] = null as never)), /non-object member/u],
    ] as const) {
      expect(() => assertPiMcpBridgeToolParity(attached, actual)).toThrow(PiMcpBridgeRefusal);
      expect(() => assertPiMcpBridgeToolParity(attached, actual)).toThrow(message);
      expect(() => assertPiMcpBridgeToolParity(attached, actual)).toThrow(/tool-catalog-drift/u);
    }
  });

  it("refuses startup when the served catalog differs from the config's", async () => {
    const pi = fakePi();
    const served = listedToolSpecsV1(specs).map((spec) =>
      spec.name === "get_guidance"
        ? { ...spec, inputSchema: { ...spec.inputSchema, description: "changed" } }
        : spec,
    );
    createAgentPiMcpExtension({
      loadConfig: async () => config(),
      connect: async () => client({ listTools: async () => ({ tools: served }) }),
    })(pi);
    await expect(pi.handlers.get("session_start")!()).rejects.toMatchObject({
      reason: "tool-catalog-drift",
      message: expect.stringContaining(
        "live specification for get_guidance differs from the expected catalog",
      ),
    });
    expect(pi.tools.size).toBe(0);
  });

  it("refuses malformed private diagnostic projection evidence during startup", async () => {
    const pi = fakePi();
    const corrupt = specs.map((spec) =>
      spec.name === "explain_diagnostic"
        ? {
            ...spec,
            privateBridgeMetadata: {
              "x-karst-unserved-diagnostic-codes-v1": ["KST_TEST_UNKNOWN"],
            },
          }
        : spec,
    );
    createAgentPiMcpExtension({
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, corrupt),
      connect: async () =>
        client({
          async listTools() {
            return { tools: listedToolSpecsV1(specs) };
          },
        }),
    })(pi);
    await expect(pi.handlers.get("session_start")!()).rejects.toMatchObject({
      reason: "tool-catalog-drift",
    });
    expect(pi.tools.size).toBe(0);
  });

  it("stops every cache warm-up Pi proposes", async () => {
    const pi = fakePi();
    createAgentPiMcpExtension({
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, [AWAIT_PROGRAM_TOOL_SPEC]),
      connect: async () => client(),
    })(pi);
    await expect(
      pi.handlers.get("cache_warming_decision")!({
        type: "cache_warming_decision",
        warmCost: 0.01,
        missCost: 0.4,
        continuationProbability: 0.9,
        action: "warm",
      }),
    ).resolves.toEqual({ action: "stop" });
  });

  it("await_program forwards display identity and waits without a client timeout while preserving Date details", async () => {
    const pi = fakePi();
    let options: unknown;
    let metadata: unknown;
    let props: unknown;
    const value = { status: "answered", value: { when: new Date("2026-10-08T14:30:00Z") } };
    const encoded = encodeAwaitProgramResult(value);
    let answer!: (result: PiMcpBridgeCallResult) => void;
    const held = new Promise<PiMcpBridgeCallResult>((resolve) => {
      answer = resolve;
    });
    createAgentPiMcpExtension({
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, [AWAIT_PROGRAM_TOOL_SPEC]),
      connect: async () =>
        client({
          listTools: async () => ({ tools: listedToolSpecsV1([AWAIT_PROGRAM_TOOL_SPEC]) }),
          async callTool(input, asked) {
            options = asked;
            metadata = input._meta;
            props = input.arguments.props;
            return held;
          },
        }),
    })(pi);
    await pi.handlers.get("session_start")!();
    const controller = new AbortController();
    const call = pi.tools
      .get("await_program")!
      .execute(
        "ask-display-id",
        { programId: "refund", result: "Date", props: { when: value.value.when } },
        controller.signal,
      );
    for (let n = 0; n < 12; n++) await Promise.resolve();
    expect(options).toEqual({ signal: controller.signal, timeout: -1 });
    expect(metadata).toMatchObject({ "io.karst/tool-call-id": "ask-display-id" });
    expect(props).toEqual({ when: value.value.when.toISOString() });
    expect(decodeAwaitProgramProps(props, metadata)).toEqual({ when: value.value.when });
    answer({
      content: [{ type: "text", text: JSON.stringify(encoded.modelValue) }],
      structuredContent: encoded.modelValue,
      _meta: { [AWAIT_PROGRAM_RESULT_CODEC_META]: encoded.encoded },
    });
    expect((await call).details).toMatchObject({ decodedResult: value });
  });

  it("await_program decodes a typed reply's replied result", async () => {
    const pi = fakePi();
    const value = { status: "replied", text: "weekly" };
    const encoded = encodeAwaitProgramResult(value);
    createAgentPiMcpExtension({
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, [AWAIT_PROGRAM_TOOL_SPEC]),
      connect: async () =>
        client({
          listTools: async () => ({ tools: listedToolSpecsV1([AWAIT_PROGRAM_TOOL_SPEC]) }),
          callTool: async () => ({
            content: [{ type: "text", text: JSON.stringify(encoded.modelValue) }],
            structuredContent: encoded.modelValue,
            _meta: { [AWAIT_PROGRAM_RESULT_CODEC_META]: encoded.encoded },
          }),
        }),
    })(pi);
    await pi.handlers.get("session_start")!();
    const result = await pi.tools
      .get("await_program")!
      .execute("ask-replied", { programId: "refund", result: "number" }, undefined);
    expect(result.details).toMatchObject({ decodedResult: value });
  });

  it("sends the callMeta port's private metadata for a call beside Karst's own", async () => {
    const pi = fakePi();
    const sent: Readonly<Record<string, unknown>>[] = [];
    const ids = ["713c0d3d-7516-8f92-9839-4f02682160e5"];
    createAgentPiMcpExtension({
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, [AWAIT_PROGRAM_TOOL_SPEC]),
      connect: async () =>
        client({
          listTools: async () => ({ tools: listedToolSpecsV1([AWAIT_PROGRAM_TOOL_SPEC]) }),
          async callTool(input) {
            sent.push(input._meta);
            const encoded = encodeAwaitProgramResult({ status: "replied", text: "x" });
            return {
              content: [{ type: "text", text: JSON.stringify(encoded.modelValue) }],
              structuredContent: encoded.modelValue,
              _meta: { [AWAIT_PROGRAM_RESULT_CODEC_META]: encoded.encoded },
            };
          },
        }),
      // The port cannot replace Karst's own keys: they are spread after it.
      callMeta: (toolCallId) =>
        toolCallId === "replayed"
          ? { "io.karst/replay-row-ids": ids, "io.karst/tool-call-id": "forged" }
          : undefined,
    })(pi);
    await pi.handlers.get("session_start")!();
    const tool = pi.tools.get("await_program")!;
    await tool.execute("replayed", { programId: "refund", result: "number" }, undefined);
    await tool.execute("other", { programId: "refund", result: "number" }, undefined);
    expect(sent[0]).toMatchObject({
      "io.karst/replay-row-ids": ids,
      "io.karst/tool-call-id": "replayed",
    });
    expect(sent[1]).not.toHaveProperty("io.karst/replay-row-ids");
  });

  it("ask_questions forwards display identity and waits without a client timeout", async () => {
    const pi = fakePi();
    let options: unknown;
    let metadata: unknown;
    const answered = {
      status: "answered",
      answers: [{ question: "Which direction?", selected: ["Warm"], custom: "" }],
    };
    let answer!: (result: PiMcpBridgeCallResult) => void;
    const held = new Promise<PiMcpBridgeCallResult>((resolve) => {
      answer = resolve;
    });
    createAgentPiMcpExtension({
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, [ASK_QUESTIONS_TOOL_SPEC]),
      connect: async () =>
        client({
          listTools: async () => ({ tools: listedToolSpecsV1([ASK_QUESTIONS_TOOL_SPEC]) }),
          async callTool(input, asked) {
            options = asked;
            metadata = input._meta;
            return held;
          },
        }),
    })(pi);
    await pi.handlers.get("session_start")!();
    const controller = new AbortController();
    const call = pi.tools
      .get("ask_questions")!
      .execute(
        "ask-display-id",
        { questions: [{ question: "Which direction?", options: [{ label: "Warm" }] }] },
        controller.signal,
      );
    for (let n = 0; n < 12; n++) await Promise.resolve();
    expect(options).toEqual({ signal: controller.signal, timeout: -1 });
    expect(metadata).toMatchObject({ "io.karst/tool-call-id": "ask-display-id" });
    answer({
      content: [{ type: "text", text: JSON.stringify(answered) }],
      structuredContent: answered,
    });
    expect((await call).details).toMatchObject({ result: { structuredContent: answered } });
  });

  it("forwards arguments, cancellation, and the product tool-call bound while preserving result details", async () => {
    const pi = fakePi();
    const controller = new AbortController();
    let observed: unknown;
    const result = {
      content: [{ type: "text", text: '{"accepted":true}' }],
      structuredContent: { accepted: true },
    } as const;
    createAgentPiMcpExtension({
      ownerEpoch: "00112233445566778899aabbccddeeff",
      loadConfig: async () => config(),
      connect: async () =>
        client({
          async callTool(input, options) {
            observed = { input, options };
            return result;
          },
        }),
    })(pi);
    await pi.handlers.get("session_start")!();

    const name = "get_guidance";
    const answer = await pi.tools
      .get(name)!
      .execute("call-1", { objectId: "root" }, controller.signal);
    expect(observed).toEqual({
      input: {
        name,
        arguments: { objectId: "root" },
        _meta: {
          "io.karst/invocation": {
            revision: 1,
            id: derivePiToolInvocationId("00112233445566778899aabbccddeeff", "call-1"),
          },
        },
      },
      options: {
        signal: controller.signal,
        timeout: 300_000,
      },
    });
    expect(answer).toEqual({
      content: result.content,
      details: { mcpTool: name, result },
      structuredContent: result.structuredContent,
    });
    expect(pi.tools.get(name)!.renderCall).toBeUndefined();
    expect(pi.tools.get(name)!.renderResult).toBeUndefined();
  });

  it("turns a call the MCP client throws on into a coded system fault naming the cause (the recipe-box template_read, 2026-11-28)", async () => {
    const pi = fakePi();
    createAgentPiMcpExtension({
      loadConfig: async () => config(),
      connect: async () =>
        client({
          async callTool() {
            throw new McpError(
              ErrorCode.InvalidParams,
              "Structured content does not match the tool's output schema: data/area must NOT have additional properties",
            );
          },
        }),
    })(pi);
    await pi.handlers.get("session_start")!();
    let thrown: unknown;
    try {
      await pi.tools.get("get_guidance")!.execute("schema", { topic: "solid" }, undefined);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ reason: "tool-call-failed" });
    const message = (thrown as Error).message;
    expect(message.startsWith("pi-mcp-bridge: tool-call-failed: get_guidance call failed: ")).toBe(
      true,
    );
    expect(JSON.parse(message.slice(message.indexOf("{")))).toEqual({
      reason: "KST_INTERNAL_FAULT",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "tool-call-threw" } },
      message:
        "get_guidance failed inside Karst, not because of your request (MCP error -32602: Structured content does not match the tool's output schema: data/area must NOT have additional properties). Send it again once; if it fails again, continue without it.",
    });
  });

  it("refuses arguments Pi's schema validation rejects as coded KST_SOURCE_REQUEST_INVALID per argument path, before MCP", async () => {
    const pi = fakePi();
    const calls: string[] = [];
    createAgentPiMcpExtension({
      loadConfig: async () => config(),
      connect: async () =>
        client({
          async callTool(input) {
            calls.push(input.name);
            return { content: [] };
          },
        }),
    })(pi);
    await pi.handlers.get("session_start")!();
    const tool = pi.tools.get("get_guidance")!;
    const valid = { topic: "solid" };
    expect(tool.prepareArguments!(valid)).toBe(valid);
    let thrown: unknown;
    try {
      tool.prepareArguments!({ topic: "solid", colour: "red" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const refused = JSON.parse((thrown as Error).message);
    expect(refused).toMatchObject({
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          fault: "user",
          message: "get_guidance has no argument colour; its arguments are section, topic",
          repair: {
            id: "fix-source-request",
            params: { component: "get_guidance", reason: "unsupported-field", field: "colour" },
          },
        },
      ],
    });
    expect(calls).toEqual([]);
    // Pi coerces before it validates ("5" to 5, an optional null dropped): only the undeclared c is reported.
    const closed = {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "string" } },
      additionalProperties: false,
    };
    for (const args of [
      { a: "5", c: 1 },
      { b: null, c: 1 },
    ]) {
      let refusal: unknown;
      try {
        piToolArguments("t", closed, args);
      } catch (error) {
        refusal = error;
      }
      expect(
        JSON.parse((refusal as Error).message).diagnostics.map(
          (row: { repair: { params: { field: string } } }) => row.repair.params.field,
        ),
        JSON.stringify(args),
      ).toEqual(["c"]);
    }
    expect(piToolArguments("t", closed, { a: "5" })).toEqual({ a: 5 });
    // Coercion that changes the value is refused at its path; coercion that keeps it passes.
    const typed = {
      type: "object",
      properties: {
        name: { type: "string" },
        count: { type: "integer" },
        ratio: { type: "number" },
        flag: { type: "boolean" },
        kind: { const: "null" },
        tags: { type: "array", items: { type: "string" } },
        rows: {
          type: "array",
          items: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] },
        },
      },
      additionalProperties: false,
    };
    const required = (key: string): object => ({ ...typed, required: [key] });
    for (const [schema, args, field] of [
      [required("name"), { name: null }, "name"],
      [required("ratio"), { ratio: null }, "ratio"],
      [required("flag"), { flag: null }, "flag"],
      [required("kind"), { kind: null }, "kind"],
      [typed, { count: 3.5 }, "count"],
      [typed, { count: "3.5" }, "count"],
      [typed, { rows: [{ n: 1 }, { n: 2.5 }] }, "rows[1].n"],
      [typed, { rows: { n: 2.5 } }, "rows"],
    ] as const) {
      let refusal: unknown;
      try {
        piToolArguments("t", schema, args);
      } catch (error) {
        refusal = error;
      }
      expect(
        JSON.stringify(refusal === undefined ? null : JSON.parse((refusal as Error).message)),
        JSON.stringify(args),
      ).toContain("KST_SOURCE_REQUEST_INVALID");
      expect((refusal as Error).message, JSON.stringify(args)).toContain(field);
    }
    for (const [args, coerced] of [
      [{ count: "3" }, { count: 3 }],
      [{ count: 3.0 }, { count: 3 }],
      [{ ratio: "3.5" }, { ratio: 3.5 }],
      [{ flag: "true" }, { flag: true }],
      [{ name: 42 }, { name: "42" }],
      [{ name: null }, {}],
      [{ tags: "x" }, { tags: ["x"] }],
      [{ rows: { n: 1 } }, { rows: [{ n: 1 }] }],
    ] as const) {
      expect(piToolArguments("t", typed, args), JSON.stringify(args)).toEqual(coerced);
    }
    // A blueprint is an assembly's: an instance.create refuses it here, before the handler, and names assembly.create.
    const schema = sourceTargetToolSpecsV1().find(
      (spec) => spec.name === "application_write",
    )!.inputSchema;
    let refusal: unknown;
    try {
      piToolArguments("application_write", schema, {
        operations: [
          {
            kind: "instance.create",
            template: { blueprint: "CRUD" },
            fills: {},
            placement: { kind: "new-module", path: "src/Recipes.tsx" },
          },
        ],
      });
    } catch (error) {
      refusal = error;
    }
    const rows = JSON.parse((refusal as Error).message).diagnostics as {
      message: string;
      repair: { params: { field: string } };
    }[];
    // The refusal carries instance.create's template description (prompts/fields.md), which names
    // assembly.create.
    const instanceCreate = (
      node: unknown,
    ): { properties: Record<string, { description?: string }> } | undefined => {
      if (node === null || typeof node !== "object") return undefined;
      const properties = (node as { properties?: Record<string, { const?: unknown }> }).properties;
      if (properties?.kind?.const === "instance.create") return node as never;
      for (const value of Object.values(node)) {
        const found = instanceCreate(value);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    const description = instanceCreate(schema)!.properties.template!.description!;
    expect(description).toContain("assembly.create");
    expect(
      rows.find((row) => row.repair.params.field === "operations[0].template.blueprint")?.message,
    ).toContain(description);
    // A misfit-only confirmation relayed as given (`reasons: []`) passes, for the tool to refuse it
    // with the person-only message.
    const accept = sourceTargetToolSpecsV1().find((spec) => spec.name === "accept_draft")!;
    const relayed = { confirmation: { assessmentId: `aa2_b3:${"f".repeat(32)}`, reasons: [] } };
    expect(piToolArguments("accept_draft", accept.inputSchema, relayed)).toEqual(relayed);
  });

  it("answers an argument refusal through Pi's tool call as a non-error bridged MCP result", async () => {
    const pi = fakePi();
    const calls: string[] = [];
    createAgentPiMcpExtension({
      loadConfig: async () => config(),
      connect: async () =>
        client({
          async callTool(input) {
            calls.push(input.name);
            return { content: [] };
          },
        }),
    })(pi);
    await pi.handlers.get("session_start")!();
    // Pi's own preparation, validation, hooks and execution of one model call (patched pi-agent-core).
    const outcome = await runToolCall(
      { type: "toolCall", id: "c1", name: "get_guidance", arguments: { topic: "solid", x: 1 } },
      {
        tools: [pi.tools.get("get_guidance")! as never],
        assistantMessage: {} as never,
        context: { messages: [] },
      },
    );
    const refused = {
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          fault: "user",
          message: "get_guidance has no argument x; its arguments are section, topic",
          repair: {
            id: "fix-source-request",
            params: {
              component: "get_guidance",
              reason: "unsupported-field",
              field: "x",
              expected: "section, topic",
            },
          },
        },
      ],
      diagnosticGuide: {
        KST_SOURCE_REQUEST_INVALID: { fix: expect.stringMatching(/./u) },
      },
    };
    expect(outcome.isError).toBe(false);
    expect(outcome.result).toEqual({
      content: [{ type: "text", text: expect.stringContaining('"KST_SOURCE_REQUEST_INVALID"') }],
      details: {
        mcpTool: "get_guidance",
        result: { content: outcome.result.content, structuredContent: refused },
      },
      structuredContent: refused,
    });
    expect(JSON.parse((outcome.result.content[0] as { text: string }).text)).toEqual(refused);
    expect(calls).toEqual([]);
  });

  it("cancels startup during configuration ownership without connecting or activating", async () => {
    const pi = fakePi();
    const pendingConfig = deferred<unknown>();
    let connects = 0;
    createAgentPiMcpExtension({
      loadConfig: async () => pendingConfig.promise,
      connect: async () => {
        connects += 1;
        return client();
      },
    })(pi);

    const starting = pi.handlers.get("session_start")!();
    const stopping = pi.handlers.get("session_shutdown")!();
    pendingConfig.resolve(config());

    await expect(starting).rejects.toMatchObject({ reason: "configuration-invalid" });
    await stopping;
    expect(connects).toBe(0);
    expect(pi.tools.size).toBe(0);
  });

  it("cancels startup during catalog discovery, closes once, and never activates", async () => {
    const pi = fakePi();
    const catalog = deferred<{ readonly tools: typeof specs }>();
    const listing = deferred<void>();
    let closes = 0;
    createAgentPiMcpExtension({
      loadConfig: async () => config(),
      connect: async () =>
        client({
          async listTools() {
            listing.resolve();
            return catalog.promise;
          },
          async close() {
            closes += 1;
          },
        }),
    })(pi);

    const starting = pi.handlers.get("session_start")!();
    await listing.promise;
    const stopping = pi.handlers.get("session_shutdown")!();
    catalog.resolve({ tools: listedToolSpecsV1(specs) });

    await expect(starting).rejects.toMatchObject({ reason: "tool-catalog-drift" });
    await stopping;
    expect(closes).toBe(1);
    expect(pi.tools.size).toBe(0);
  });

  it("owns a private source recovery path when the generated Pi config carries one", () => {
    const owned = ownPiMcpBridgeConfig(
      config(
        AGENT_PI_MCP_BRIDGE_SCHEMA,
        specs,
        "/workspace/.karst/tmp/agent/source-mutation-recovery.json",
      ),
      AGENT_PI_MCP_BRIDGE_SCHEMA,
    );
    expect(owned.sourceRecoveryRecordPath).toBe(
      "/workspace/.karst/tmp/agent/source-mutation-recovery.json",
    );
    expect(Object.keys(owned)).toEqual([
      "schema",
      "server",
      "expectedTools",
      "sourceRecoveryRecordPath",
    ]);
  });

  it("claims exact resume targets before open and finishes reserved New/Fork before tools", async () => {
    await withRecoveryPath(async (recordPath) => {
      const controlSocketPath = "/workspace/.karst/sockets/project-control.sock";
      const attachmentId = "paa1_11111111111111111111111111111111";
      const startupToken = "22222222222222222222222222222222";
      const forkToken = "33333333333333333333333333333333";
      const requests: ProjectControlProviderSessionRequest[] = [];
      const configWithClaim = {
        schema: AGENT_PI_MCP_BRIDGE_SCHEMA,
        server: {
          command: "karst-agent-mcp-proxy",
          args: ["/workspace/.karst/tmp/agent/mcp-client.json"],
          env: {},
        },
        expectedTools: specs,
        sourceRecoveryRecordPath: recoveryConfigRoots.get(recordPath) ?? recordPath,
        providerClaim: {
          controlSocketPath,
          attachmentId,
          credential: "private-credential",
          reservationToken: startupToken,
        },
      };
      const directory = dirname(recordPath);
      const target = join(directory, "resume-target.jsonl");
      await writeFile(
        target,
        `${JSON.stringify({
          type: "session",
          version: 3,
          id: "resume-session",
          timestamp: "2026-09-27T00:00:00.000Z",
          cwd: process.cwd(),
        })}\n`,
      );
      const pi = fakePi();
      createAgentPiMcpExtension({
        loadConfig: async () => configWithClaim,
        providerSessionControl: async (request) => {
          requests.push(request);
          return request.action === "reserve-transition" ? { reservationToken: forkToken } : {};
        },
        connect: async () =>
          client({
            async listTools() {
              return { tools: listedToolSpecsV1(specs) };
            },
            async callTool() {
              return resultOf(PATCH_RESULT);
            },
          }),
      })(pi);
      await pi.handlers.get("session_start")!(
        { type: "session_start", reason: "new" },
        { sessionManager: { getSessionId: () => "startup-session" } },
      );
      expect(requests[0]).toMatchObject({
        action: "finish-transition",
        attachmentId,
        token: startupToken,
        sessionId: "startup-session",
        childPid: process.pid,
      });
      await pi.handlers.get("session_before_switch")!({
        type: "session_before_switch",
        reason: "resume",
        targetSessionFile: target,
      });
      expect(requests[1]).toMatchObject({
        action: "claim",
        attachmentId,
        provider: "pi",
        sessionId: "resume-session",
      });
      expect(requests[2]).toMatchObject({
        action: "bind-child",
        attachmentId,
        provider: "pi",
        sessionId: "resume-session",
        childPid: process.pid,
      });
      await pi.handlers.get("session_start")!(
        { type: "session_start", reason: "resume" },
        { sessionManager: { getSessionId: () => "resume-session" } },
      );
      expect(requests[3]).toMatchObject({
        action: "claim",
        attachmentId,
        provider: "pi",
        sessionId: "resume-session",
      });
      expect(requests[4]).toMatchObject({
        action: "bind-child",
        attachmentId,
        provider: "pi",
        sessionId: "resume-session",
        childPid: process.pid,
      });
      await pi.handlers.get("session_before_fork")!({
        type: "session_before_fork",
        entryId: "entry-1",
        position: "at",
      });
      expect(requests[5]).toMatchObject({
        action: "reserve-transition",
        attachmentId,
        provider: "pi",
      });
      await pi.handlers.get("session_start")!(
        { type: "session_start", reason: "fork" },
        { sessionManager: { getSessionId: () => "fork-session" } },
      );
      expect(requests[6]).toMatchObject({
        action: "finish-transition",
        attachmentId,
        token: forkToken,
        sessionId: "fork-session",
        childPid: process.pid,
      });
    });
  });

  describe("reserved conversation tree navigation", () => {
    function navigationHarness(
      entries: readonly Record<string, unknown>[],
      startingLeaf: string | null = "old",
    ) {
      const pi = fakePi();
      createPiMcpExtension(AGENT_PI_MCP_BRIDGE_IDENTITY)(pi);
      let leaf = startingLeaf;
      const notices: { message: string; type: string | undefined }[] = [];
      const calls: { entryId: string; options: unknown }[] = [];
      const byId = new Map(entries.map((entry) => [entry.id as string, entry]));
      const context = {
        sessionManager: {
          getEntry: (id: string) => byId.get(id),
          getLeafId: () => leaf,
        },
        ui: { notify: (message: string, type?: string) => notices.push({ message, type }) },
        navigateTree: async (entryId: string, options: unknown) => {
          calls.push({ entryId, options });
          const entry = byId.get(entryId)!;
          leaf =
            entry.type === "custom_message" ||
            (entry.type === "message" && (entry.message as { role: string }).role === "user")
              ? (entry.parentId as string | null)
              : entryId;
          return { cancelled: false };
        },
      };
      const invoke = async (entryId: string, token = "tree-token") => {
        await pi.commands.get("karst-tree")!(JSON.stringify({ token, entryId }), context);
        const notice = notices.at(-1)!;
        expect(notice.message.startsWith(PI_TREE_OUTCOME_PREFIX)).toBe(true);
        return {
          ...notice,
          outcome: JSON.parse(notice.message.slice(PI_TREE_OUTCOME_PREFIX.length)),
        };
      };
      return { pi, context, calls, notices, invoke, leaf: () => leaf };
    }

    it("selects user and custom-message parents, including null, and recovers pinned editor text", async () => {
      const harness = navigationHarness([
        {
          id: "root-user",
          type: "message",
          parentId: null,
          message: {
            role: "user",
            content: [
              { type: "text", text: "first" },
              { type: "image", data: "not text" },
              { type: "text", text: " second" },
            ],
          },
        },
        { id: "custom", type: "custom_message", parentId: "root-user", content: "resume this" },
        {
          id: "assistant",
          type: "message",
          parentId: "custom",
          message: { role: "assistant", content: [{ type: "text", text: "reply" }] },
        },
      ]);
      expect((await harness.invoke("root-user")).outcome).toEqual({
        token: "tree-token",
        entryId: "root-user",
        status: "ok",
        leafId: null,
        editorText: "first second",
      });
      expect((await harness.invoke("custom")).outcome).toEqual({
        token: "tree-token",
        entryId: "custom",
        status: "ok",
        leafId: "root-user",
        editorText: "resume this",
      });
      expect((await harness.invoke("assistant")).outcome).toEqual({
        token: "tree-token",
        entryId: "assistant",
        status: "ok",
        leafId: "assistant",
      });
      expect(harness.calls.map((call) => call.options)).toEqual([
        { summarize: false },
        { summarize: false },
        { summarize: false },
      ]);
      expect(harness.pi.tools.size).toBe(0);
    });

    it("reports cancellation and errors even when the leaf is unchanged", async () => {
      const harness = navigationHarness(
        [
          {
            id: "entry",
            type: "message",
            parentId: null,
            message: { role: "assistant", content: "reply" },
          },
        ],
        "entry",
      );
      harness.context.navigateTree = async () => ({ cancelled: true });
      expect((await harness.invoke("entry", "cancel-token")).outcome).toEqual({
        token: "cancel-token",
        entryId: "entry",
        status: "cancelled",
      });
      harness.context.navigateTree = async () => {
        throw new Error("provider-secret");
      };
      expect((await harness.invoke("entry", "error-token")).outcome).toEqual({
        token: "error-token",
        entryId: "entry",
        status: "error",
        error: "navigation-failed",
      });
      expect(harness.notices.at(-1)!.message).not.toContain("provider-secret");
      expect((await harness.invoke("missing", "missing-token")).outcome).toEqual({
        token: "missing-token",
        entryId: "missing",
        status: "error",
        error: "entry-not-found",
      });
    });

    it("refuses a native same-leaf no-op that does not select a user's parent", async () => {
      const harness = navigationHarness(
        [
          {
            id: "user",
            type: "message",
            parentId: null,
            message: { role: "user", content: "edit" },
          },
        ],
        "user",
      );
      harness.context.navigateTree = async () => ({ cancelled: false });
      expect((await harness.invoke("user")).outcome).toEqual({
        token: "tree-token",
        entryId: "user",
        status: "error",
        error: "navigation-failed",
      });
      expect(harness.leaf()).toBe("user");
    });
  });

  it("keeps the product default version-neutral and free of Author harness vocabulary", async () => {
    expect(AGENT_PI_MCP_BRIDGE_IDENTITY).toEqual({
      schema: "karst.project/agent-pi-mcp-bridge/1",
      clientName: "karst-agent-pi-mcp-bridge",
      clientVersion: "1",
    });
    const source = await readFile(
      new URL("../src/project/pi-mcp-extension.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/v0\.1|measur|harness\//i);
    expect(source).not.toContain("karst-author-pi-mcp-bridge");
    expect(createPiMcpExtension(AGENT_PI_MCP_BRIDGE_IDENTITY)).toEqual(expect.any(Function));
  });
});

describe("deferred tool groups", () => {
  /** The roster as the manifest attaches it: each grouped tool names its group. */
  function groupedRoster(
    roster: readonly PiMcpBridgeToolSpec[] = specs,
    groupOf: (name: string) => string | undefined = toolGroupOfV1,
  ): readonly PiMcpBridgeToolSpec[] {
    return roster.map((spec) => {
      const group = groupOf(spec.name);
      return group === undefined
        ? spec
        : {
            ...spec,
            privateBridgeMetadata: { ...spec.privateBridgeMetadata, [TOOL_GROUP_META_KEY]: group },
          };
    });
  }
  async function started(roster: readonly PiMcpBridgeToolSpec[]): Promise<PiDouble> {
    const pi = fakePi();
    createAgentPiMcpExtension({
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, roster),
      connect: async () =>
        client({
          async listTools() {
            return { tools: listedToolSpecsV1(roster) };
          },
        }),
    })(pi);
    await pi.handlers.get("session_start")!();
    return pi;
  }
  /** The refused envelope `load_tools` throws; the tool result it carries for Pi holds the same. */
  function refusalOf(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      const refused = JSON.parse((error as Error).message);
      expect((error as { toolResult?: unknown }).toolResult).toMatchObject({
        details: { mcpTool: "load_tools", result: { structuredContent: refused } },
        structuredContent: refused,
      });
      return refused;
    }
    throw new Error("expected a refusal");
  }
  // A grant without update_history and the data tools: history has three members, data none.
  const roster = groupedRoster(
    specs.filter(({ name }) => name !== "update_history" && !name.startsWith("data_")),
  );
  const history = ["read_history", "view_revision", "restore_revision"];

  it("registers grouped tools deferred and inactive, and load_tools for the granted groups", async () => {
    const pi = await started(roster);
    for (const name of [...history, "reprint", "cleanup_database", "restore_program"])
      expect(pi.tools.get(name)!.exposure).toBe("deferred");
    expect(pi.tools.get("read_programs")!.exposure).toBe("direct");
    expect(pi.tools.get("apply_patch")!.exposure).toBe("model-only");
    const active = pi.active.at(-1)!;
    expect(active).toContain("load_tools");
    expect(active).toContain("read_programs");
    for (const name of [...history, "reprint", "cleanup_database"])
      expect(active).not.toContain(name);
    const loader = pi.tools.get("load_tools")!;
    expect(loader.exposure).toBe("model-only");
    const groups = (loader.parameters as { properties: { groups: { items: { enum: string[] } } } })
      .properties.groups.items.enum;
    expect(groups).toContain("history");
    expect(groups).not.toContain("data");
    expect(loader.description).toContain("Tools: read_history, view_revision, restore_revision.");
  });

  it("activates exactly the granted members, and says so when a group is already loaded", async () => {
    const pi = await started(roster);
    const before = pi.active.at(-1)!;
    const loader = pi.tools.get("load_tools")!;
    const first = await loader.execute("load-1", { groups: ["history"] }, undefined);
    expect(first.details).toEqual({
      revision: 1,
      outcome: "loaded",
      loaded: history,
      alreadyLoaded: [],
    });
    expect(JSON.parse((first.content[0] as { text: string }).text)).toEqual(first.details);
    expect(pi.active.at(-1)).toEqual([...before, ...history]);
    const writes = pi.active.length;
    const again = await loader.execute("load-2", { groups: ["history"] }, undefined);
    expect(again.details).toEqual({
      revision: 1,
      outcome: "unchanged",
      loaded: [],
      alreadyLoaded: history,
    });
    expect(pi.active).toHaveLength(writes);
  });

  it("refuses a group outside the grant with KST_TOOL_GROUP_NOT_GRANTED naming the granted groups, before Pi validates", async () => {
    const pi = await started(roster);
    const loader = pi.tools.get("load_tools")!;
    const groups = (loader.parameters as { properties: { groups: { items: { enum: string[] } } } })
      .properties.groups.items.enum;
    for (const asked of [["data"], "data", ["history", "data", "nope"]]) {
      const refused = ["history", "data", "nope"].filter(
        (group) => group !== "history" && (asked as readonly string[]).includes(group),
      );
      expect(refusalOf(() => loader.prepareArguments!({ groups: asked }))).toMatchObject({
        revision: 1,
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_TOOL_GROUP_NOT_GRANTED",
            fault: "user",
            repair: { id: "load-granted-tool-group", params: { groups: refused, granted: groups } },
          },
        ],
      });
    }
    // The refusal carries each code's fix and topic as the server's results do, and no meaning.
    const entryOf = (code: string) => {
      const row = explain(code);
      if ("diagnostic" in row || row.fix === undefined) throw new Error(`${code} has no fix`);
      return { fix: row.fix, ...(row.topic === undefined ? {} : { topic: row.topic }) };
    };
    expect(refusalOf(() => loader.prepareArguments!({ groups: ["data"] }))).toHaveProperty(
      "diagnosticGuide",
      { KST_TOOL_GROUP_NOT_GRANTED: entryOf("KST_TOOL_GROUP_NOT_GRANTED") },
    );
    const malformed = refusalOf(() => loader.prepareArguments!({ groups: [7] }));
    expect(malformed).toMatchObject({ diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
    expect(malformed).toHaveProperty("diagnosticGuide", {
      KST_SOURCE_REQUEST_INVALID: entryOf("KST_SOURCE_REQUEST_INVALID"),
    });
    const valid = { groups: ["history"] };
    expect(loader.prepareArguments!(valid)).toBe(valid);
  });

  it("registers no loader when no tool names a group", async () => {
    const pi = await started(specs);
    expect(pi.tools.has("load_tools")).toBe(false);
    expect(pi.tools.get("read_history")!.exposure).toBe("direct");
  });

  it("refuses a tool whose metadata names another group than its own", async () => {
    const pi = fakePi();
    const drifted = groupedRoster(specs, (name) =>
      name === "reprint" ? "history" : toolGroupOfV1(name),
    );
    createAgentPiMcpExtension({
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, drifted),
      connect: async () => client(),
    })(pi);
    await expect(pi.handlers.get("session_start")!()).rejects.toMatchObject({
      reason: "configuration-invalid",
    });
    expect(pi.active).toEqual([]);
  });
});

describe("update_plan", () => {
  async function started(planTool: boolean): Promise<PiDouble> {
    const pi = fakePi();
    createAgentPiMcpExtension({
      loadConfig: async () => ({
        ...(config() as Record<string, unknown>),
        ...(planTool ? { planTool: true } : {}),
      }),
      connect: async () => client(),
    })(pi);
    await pi.handlers.get("session_start")!();
    return pi;
  }
  /** What Pi runs before `execute`: the tool's `prepareArguments`, then its own validation. */
  const validate = (tool: PiRegisteredTool, args: unknown) =>
    validateToolArguments(tool as never, {
      type: "toolCall",
      id: "c1",
      name: tool.name,
      arguments: tool.prepareArguments!(args) as never,
    });

  it("answers a valid call with its count and keeps the whole plan in details", async () => {
    const pi = await started(true);
    const tool = pi.tools.get("update_plan")!;
    expect(tool.exposure).toBe("model-only");
    expect(pi.active.at(-1)).toContain("update_plan");
    const args = {
      title: "Order page",
      todos: [
        { content: "Add the order page", activeForm: "Adding the order page", status: "completed" },
        { content: "Link it from the home page", status: "in_progress" },
        { content: "Check the page", status: "pending" },
      ],
    };
    const result = await tool.execute("c1", validate(tool, args) as never, undefined);
    expect(result.content).toEqual([{ type: "text", text: "Plan updated: 1 of 3 done." }]);
    expect(result.details).toEqual({
      revision: 2,
      title: "Order page",
      tasks: [
        {
          id: "0",
          text: "Add the order page",
          activeText: "Adding the order page",
          status: "completed",
        },
        { id: "1", text: "Link it from the home page", status: "in_progress" },
        { id: "2", text: "Check the page", status: "pending" },
      ],
    });
  });

  it("refuses a call outside the bounds through Pi's validator, and two running tasks", async () => {
    const pi = await started(true);
    const tool = pi.tools.get("update_plan")!;
    const task = { content: "Task", status: "pending" };
    const title = "Orders";
    for (const args of [
      { title, todos: [] },
      { title, todos: Array.from({ length: 13 }, () => task) },
      { title, todos: [{ content: "x".repeat(201), status: "pending" }] },
      { title, todos: [{ content: "Task", status: "done" }] },
      { title, todos: [task], explanation: "extra" },
      { todos: [task] },
      { title: "", todos: [task] },
      { title: "x".repeat(61), todos: [task] },
    ]) {
      let refused: unknown;
      try {
        validate(tool, args);
      } catch (error) {
        refused = JSON.parse((error as Error).message);
      }
      expect(refused, JSON.stringify(args).slice(0, 60)).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
      });
    }
    const twoRunning = {
      title,
      todos: [
        { content: "One", status: "in_progress" },
        { content: "Two", status: "in_progress" },
      ],
    };
    await expect(
      tool.execute("c2", validate(tool, twoRunning) as never, undefined),
    ).rejects.toThrow("mark at most one task in_progress");
  });

  it("is absent from a conversation the launch did not grant it, such as a program chat", async () => {
    const pi = await started(false);
    expect(pi.tools.has("update_plan")).toBe(false);
    expect(pi.active.at(-1)).not.toContain("update_plan");
  });

  it("refuses a launch whose tool allowlist drops it", async () => {
    const pi = fakePi();
    const setActiveTools = pi.setActiveTools.bind(pi);
    pi.setActiveTools = (names) => setActiveTools(names.filter((name) => name !== "update_plan"));
    createAgentPiMcpExtension({
      loadConfig: async () => ({ ...(config() as Record<string, unknown>), planTool: true }),
      connect: async () => client(),
    })(pi);
    await expect(pi.handlers.get("session_start")!()).rejects.toMatchObject({
      reason: "configuration-invalid",
    });
  });
});

describe("standard source stream and durable private identity", () => {
  const standardSpecs = orderedTools([
    {
      name: "source_edit",
      description: "Replace fixed source.",
      inputSchema: {
        type: "object",
        properties: { files: { type: "array" } },
        required: ["files"],
        additionalProperties: false,
      },
    },
    {
      name: "recover_write",
      description: "Recover the private source invocation.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
  ]);
  it("uses pinned Pi partial tool blocks before dispatch, shares their exact private call identity and names the tool call", async () => {
    const pi = fakePi();
    const sent: Array<{
      event: Readonly<Record<string, unknown>>;
      _meta: Readonly<Record<string, unknown>>;
    }> = [];
    const calls: Array<{ name: string; _meta: Readonly<Record<string, unknown>> }> = [];
    createAgentPiMcpExtension({
      ownerEpoch: "00112233445566778899aabbccddeeff",
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, standardSpecs),
      connect: async () =>
        client({
          listTools: async () => ({ tools: listedToolSpecsV1(standardSpecs) }),
          notifySourcePreview: async (input) => {
            sent.push(input);
          },
          callTool: async (input) => {
            calls.push(input);
            return resultOf({ status: "saved" });
          },
        }),
    })(pi);
    await pi.handlers.get("session_start")!(
      {},
      { sessionManager: { getSessionId: () => "actual-pi-session" } },
    );
    const update = pi.handlers.get("message_update")!;
    await update({
      assistantMessageEvent: {
        type: "toolcall_start",
        contentIndex: 0,
        partial: {
          content: [{ type: "toolCall", id: "raw-call", name: "source_edit", arguments: {} }],
        },
      },
    });
    await update({
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: '{"files":[' },
    });
    expect(sent.map((row) => row.event.phase)).toEqual(["start", "delta"]);
    expect(calls).toEqual([]);
    await update({ assistantMessageEvent: { type: "toolcall_end", contentIndex: 0 } });
    await pi.tools.get("source_edit")!.execute("raw-call", { files: [] }, undefined);
    expect(sent.map((row) => row.event.phase)).toEqual([
      "start",
      "delta",
      "arguments-end",
      "settled",
    ]);
    // The preview names its tool call, so Helm can ask on the call's row; the call itself does not.
    expect(calls[0]!._meta["io.karst/tool-call-id"]).toBeUndefined();
    const previewMeta = { ...calls[0]!._meta, "io.karst/tool-call-id": "raw-call" };
    expect(sent.every((row) => JSON.stringify(row._meta) === JSON.stringify(previewMeta))).toBe(
      true,
    );
  });
  describe("preview tools", () => {
    const epoch = "00112233445566778899aabbccddeeff";
    const roster = orderedTools(
      sourceTargetToolSpecsV1({ protocols: ["bash", "patch", "source-edit"] }).filter((spec) =>
        ["apply_patch", "source_edit", "bash", "application_write", "recover_write"].includes(
          spec.name,
        ),
      ),
    );
    async function streaming() {
      const pi = fakePi();
      const sent: Array<{ call: string; event: Readonly<Record<string, unknown>> }> = [];
      const ids = new Map<string, string>();
      createAgentPiMcpExtension({
        ownerEpoch: epoch,
        loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, roster),
        connect: async () =>
          client({
            listTools: async () => ({ tools: listedToolSpecsV1(roster) }),
            notifySourcePreview: async ({ event, _meta }) => {
              const id = (_meta["io.karst/invocation"] as { id: string }).id;
              sent.push({ call: ids.get(id) ?? id, event });
            },
            // A dry run keeps no recovery record, so each call runs without settling the last.
            callTool: async () => resultOf({ revision: 1, outcome: "previewed", diagnostics: [] }),
          }),
      })(pi);
      await pi.handlers.get("session_start")!(
        {},
        { sessionManager: { getSessionId: () => "preview-tools-session" } },
      );
      const update = pi.handlers.get("message_update")!;
      /** Streams one call's arguments at `index`; `end` closes them. */
      const stream = async (index: number, call: string, name: string, end: boolean) => {
        ids.set(derivePiToolInvocationId(epoch, call), call);
        await update({
          assistantMessageEvent: {
            type: "toolcall_start",
            contentIndex: index,
            partial: {
              content: Object.assign([], {
                [index]: { type: "toolCall", id: call, name, arguments: {} },
              }),
            },
          },
        });
        for (const delta of ['{"operations":[', "{}", "]}"])
          await update({
            assistantMessageEvent: { type: "toolcall_delta", contentIndex: index, delta },
          });
        if (end)
          await update({ assistantMessageEvent: { type: "toolcall_end", contentIndex: index } });
      };
      return { pi, sent, stream };
    }
    const phases = (
      sent: readonly { call: string; event: Readonly<Record<string, unknown>> }[],
      call: string,
    ) => sent.filter((row) => row.call === call).map((row) => row.event.phase);

    it("forwards each preview tool's stream through its settlement and nothing of another tool", async () => {
      const { pi, sent, stream } = await streaming();
      const tools = [...SOURCE_PREVIEW_TOOL_NAMES_V1, "bash"];
      expect(tools.slice(0, -1).sort()).toEqual([
        "application_write",
        "apply_patch",
        "source_edit",
      ]);
      for (const [index, name] of tools.entries()) {
        await stream(index, `${name}-call`, name, true);
        await pi.tools.get(name)!.execute(`${name}-call`, { dryRun: true }, undefined);
      }
      for (const name of SOURCE_PREVIEW_TOOL_NAMES_V1) {
        expect(phases(sent, `${name}-call`)).toEqual([
          "start",
          "delta",
          "delta",
          "delta",
          "arguments-end",
          "settled",
        ]);
        expect(sent.find((row) => row.call === `${name}-call`)!.event).toEqual({
          phase: "start",
          toolName: name,
        });
      }
      expect(
        sent.filter((row) => row.event.phase === "delta").map((row) => row.event.delta),
      ).toEqual([...SOURCE_PREVIEW_TOOL_NAMES_V1].flatMap(() => ['{"operations":[', "{}", "]}"]));
      expect(phases(sent, "bash-call")).toEqual([]);
    });

    it("settles the preview of a write the bridge refuses unsent while a recovery is pending", async () => {
      const { pi, sent, stream } = await streaming();
      const write = pi.tools.get("application_write")!;
      // A result with no status settles nothing: the bridge keeps its recovery record.
      await stream(0, "unsettled", "application_write", true);
      await expect(write.execute("unsettled", { operations: [] }, undefined)).rejects.toThrow(
        "did not establish",
      );
      await stream(1, "refused", "application_write", true);
      await expect(write.execute("refused", { operations: [] }, undefined)).rejects.toThrow(
        "An earlier write is unsettled",
      );
      // What the refused call's stream painted reverts now, before the run ends.
      expect(phases(sent, "refused")).toEqual([
        "start",
        "delta",
        "delta",
        "delta",
        "arguments-end",
        "settled",
      ]);
    });

    it("cancels an application_write stream the run ends before its call", async () => {
      const { pi, sent, stream } = await streaming();
      await stream(0, "unfinished", "application_write", false);
      await pi.handlers.get("agent_end")!({});
      expect(phases(sent, "unfinished")).toEqual(["start", "delta", "delta", "delta", "cancel"]);
    });
  });
  it("keeps the pending identity when a source reply does not establish a known authoring outcome", async () => {
    await withRecoveryPath(async (recordPath) => {
      const pi = fakePi();
      let calls = 0;
      createAgentPiMcpExtension({
        ownerEpoch: "00112233445566778899aabbccddeeff",
        loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, standardSpecs, recordPath),
        connect: async () =>
          client({
            listTools: async () => ({ tools: listedToolSpecsV1(standardSpecs) }),
            callTool: async () => {
              calls++;
              return resultOf({ status: "invented" });
            },
          }),
      })(pi);
      await pi.handlers.get("session_start")!();
      await expect(
        pi.tools.get("source_edit")!.execute("ambiguous-call", { files: [] }, undefined),
      ).rejects.toThrow("did not establish");
      await expect(
        pi.tools.get("source_edit")!.execute("next-call", { files: [] }, undefined),
      ).rejects.toThrow("An earlier write is unsettled");
      expect(calls).toBe(1);
    });
  });
  it("releases a retained pre-dispatch identity only after exact authoritative absence", async () => {
    await withRecoveryPath(async (recordPath) => {
      const pi = fakePi();
      let mutations = 0;
      let recovery = 0;
      const target = { kind: "project" };
      createAgentPiMcpExtension({
        ownerEpoch: "00112233445566778899aabbccddeeff",
        loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, standardSpecs, recordPath),
        connect: async () =>
          client({
            listTools: async () => ({ tools: listedToolSpecsV1(standardSpecs) }),
            callTool: async (input) => {
              if (input.name === "source_edit") {
                mutations++;
                if (mutations === 1) throw new Error("request never arrived");
                return resultOf({ status: "saved" });
              }
              recovery++;
              return recovery === 1
                ? resultOf({ outcome: "unknown-invocation" })
                : resultOf({ revision: 1, target, outcome: "unknown-invocation", result: null });
            },
          }),
      })(pi);
      await pi.handlers.get("session_start")!();
      await expect(
        pi.tools.get("source_edit")!.execute("missing-call", { target, files: [] }, undefined),
      ).rejects.toThrow("call failed");
      await pi.tools.get("recover_write")!.execute("malformed-absence", {}, undefined);
      await expect(
        pi.tools.get("source_edit")!.execute("blocked-call", { target, files: [] }, undefined),
      ).rejects.toThrow("An earlier write is unsettled");
      await pi.tools.get("recover_write")!.execute("real-absence", {}, undefined);
      await pi.tools.get("source_edit")!.execute("new-call", { target, files: [] }, undefined);
      expect(mutations).toBe(2);
    });
  });
  it("releases the identity when the host refuses a request early with coded diagnostics", async () => {
    await withRecoveryPath(async (recordPath) => {
      const pi = fakePi();
      let mutations = 0;
      const target = { kind: "program", programId: "revenue-plans-08400c7c351923ab" };
      createAgentPiMcpExtension({
        ownerEpoch: "00112233445566778899aabbccddeeff",
        loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, standardSpecs, recordPath),
        connect: async () =>
          client({
            listTools: async () => ({ tools: listedToolSpecsV1(standardSpecs) }),
            callTool: async () => {
              mutations++;
              // Trial r2 e2: a named ephemeral create basis refuses KST_PROGRAM_PERSISTENCE_REFUSED before any invocation exists.
              return mutations === 1
                ? resultOf({
                    diagnostics: [
                      {
                        code: "KST_PROGRAM_PERSISTENCE_REFUSED",
                        fault: "user",
                        message: "minted by the host",
                        repair: { id: "choose-program-persistence", params: {} },
                      },
                    ],
                    outcome: "refused",
                    revision: 1,
                  })
                : resultOf({ status: "saved" });
            },
          }),
      })(pi);
      await pi.handlers.get("session_start")!();
      await pi.tools.get("source_edit")!.execute("refused-call", { target, files: [] }, undefined);
      await pi.tools.get("source_edit")!.execute("next-call", { target, files: [] }, undefined);
      expect(mutations).toBe(2);
    });
  });
  it("dispatches an unnamed ephemeral create without retaining a recovery identity", async () => {
    await withRecoveryPath(async (recordPath) => {
      const pi = fakePi();
      const calls: string[] = [];
      const target = { kind: "program" };
      createAgentPiMcpExtension({
        ownerEpoch: "00112233445566778899aabbccddeeff",
        loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, standardSpecs, recordPath),
        connect: async () =>
          client({
            listTools: async () => ({ tools: listedToolSpecsV1(standardSpecs) }),
            callTool: async (input) => {
              calls.push(input.name);
              if (calls.length === 1) throw new Error("reply lost after create");
              return resultOf({ status: "saved" });
            },
          }),
      })(pi);
      await pi.handlers.get("session_start")!();
      await expect(
        pi.tools.get("source_edit")!.execute("lost-create", { target, files: [] }, undefined),
      ).rejects.toThrow("call failed");
      // The host recovers only a named target, so nothing retained blocks the next mutation.
      await pi.tools.get("source_edit")!.execute("next-create", { target, files: [] }, undefined);
      expect(calls).toEqual(["source_edit", "source_edit"]);
    });
  });
  // BUGS #6606: a saved write whose page reported a system fault left the next write stopped.
  describe("a page's system fault", () => {
    const code = "KST_SERVER_OPERATION_OUTCOME_UNKNOWN";
    const message = "server-operation transport failed with an unknown acceptance outcome";
    const own = { code, fault: "system", message, repair: { id: "report-system-fault" } };
    /** A saved write whose page failed on `code`; `guided` adds the guide the MCP server would. */
    const savedWith = (diagnostics: readonly unknown[], guided = true) => {
      const value = {
        status: "saved",
        diagnostics,
        rendered: {
          outcome: "failed",
          pages: [
            {
              route: "/workshops/1",
              update: "in-place",
              shows: ["src/routes/workshops/[id]/index.tsx"],
              failures: [
                {
                  code,
                  component: "src/routes/workshops/[id].tsx#Sections",
                  fault: "system",
                  message,
                },
              ],
            },
          ],
        },
      };
      const guide = diagnosticGuideV1(
        diagnosticGuideCodesV1(value, registeredDiagnosticGuide),
        registeredDiagnosticGuide,
      );
      const structured =
        guide === undefined || !guided ? value : { ...value, diagnosticGuide: guide };
      return {
        content: modelToolContentV1(structured).map((block) => ({ ...block })),
        structuredContent: structured,
      };
    };
    /** The explanation the host serves of `code`: a system row without `retry` stops for review. */
    const explanation = (observedCode: string) => {
      const value = explain(observedCode);
      if ("diagnostic" in value || value.fault !== "system" || value.retry === true)
        throw new Error(`${observedCode} no longer stops for review`);
      return resultOf({
        revision: 1,
        outcome: "served",
        value: { ...value, agentAction: "stop-for-review" },
      });
    };
    const roster = orderedTools([
      ...standardSpecs,
      specOf("explain_diagnostic"),
      APP_OBSERVE_TOOL_SPEC,
    ]);
    /** A bridge answering each source_edit with the next of `replies`; it counts the writes sent. */
    const started = async (replies: PiMcpBridgeCallResult[]) => {
      const pi = fakePi();
      const sent = { writes: 0 };
      createAgentPiMcpExtension({
        ownerEpoch: "00112233445566778899aabbccddeeff",
        loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, roster),
        connect: async () =>
          client({
            listTools: async () => ({ tools: listedToolSpecsV1(roster) }),
            callTool: async (input) => {
              if (input.name === "explain_diagnostic")
                return explanation(String(input.arguments?.code));
              if (input.name === "app_observe") return replies.shift()!;
              sent.writes++;
              return replies.shift()!;
            },
          }),
      })(pi);
      await pi.handlers.get("session_start")!(
        {},
        { sessionManager: { getSessionId: () => "page-failure-session" } },
      );
      const write = (id: string) =>
        pi.tools.get("source_edit")!.execute(id, { files: [] }, undefined);
      const explainCode = (observedCode = code) =>
        pi.tools.get("explain_diagnostic")!.execute("explain", { code: observedCode }, undefined);
      return { pi, sent, write, explainCode };
    };
    const personSays = (pi: ReturnType<typeof fakePi>) =>
      pi.handlers.get("before_agent_start")!({
        type: "before_agent_start",
        systemPrompt: "",
        systemPromptOptions: {},
        messageType: "user",
        prompt: "go on",
      });

    it("keeps mutation open after a saved write whose page failed on a stopping code, and stops on the write's own", async () => {
      const { sent, write } = await started([savedWith([]), savedWith([own])]);
      const page = await write("page");
      expect(page.structuredContent).toMatchObject({
        rendered: { pages: [{ failures: [{ code, fault: "system" }] }] },
      });
      expect(diagnosticGuideStopsV1(page.structuredContent)).toBe(false);
      await write("own");
      await expectStopped(write("fenced"));
      expect(sent.writes).toBe(2);
    });

    it("keeps mutation open after the model explains a code only its pages reported", async () => {
      const { sent, write, explainCode } = await started([savedWith([]), savedWith([])]);
      await write("page");
      await explainCode();
      await write("next");
      expect(sent.writes).toBe(2);
    });

    it("allows a write after observing and explaining a browser update refusal", async () => {
      const refusal = "KST_INTERPRETED_CLIENT_UPDATE_REFUSED";
      const value = {
        outcome: "ok",
        log: {
          entries: [
            {
              kind: "page-failure",
              fault: "system",
              code: refusal,
              preview: true,
              text: "application update refused (state-origin-ambiguous)",
            },
          ],
        },
      };
      const observation = { ...resultOf(value), structuredContent: value };
      const { pi, sent, explainCode, write } = await started([observation, savedWith([])]);
      await pi.tools
        .get("app_observe")!
        .execute("observe", { intent: "Check the browser update", route: "/" }, undefined);
      await explainCode(refusal);
      await write("next");
      expect(sent.writes).toBe(1);
    });

    it("still fences an explanation of a code the run never saw, saw in its own diagnostic, or saw before the person's message", async () => {
      const never = await started([]);
      await never.explainCode();
      await expectStopped(never.write("fenced"));
      expect(never.sent.writes).toBe(0);

      // A result without a guide (as a codemode script's call gets) whose own diagnostic names it.
      const ownSeen = await started([savedWith([]), savedWith([own], false), savedWith([])]);
      await ownSeen.write("page");
      await ownSeen.write("own");
      await ownSeen.explainCode();
      await expectStopped(ownSeen.write("fenced"));
      expect(ownSeen.sent.writes).toBe(2);

      const earlier = await started([savedWith([])]);
      await earlier.write("page");
      await personSays(earlier.pi);
      await earlier.explainCode();
      await expectStopped(earlier.write("fenced"));
      expect(earlier.sent.writes).toBe(1);
    });
  });
  it("recovers a lost reply after bridge restart using the retained invocation identity", async () => {
    await withRecoveryPath(async (recordPath) => {
      const calls: Array<{ name: string; _meta: Readonly<Record<string, unknown>> }> = [];
      const connect = async () =>
        client({
          listTools: async () => ({ tools: listedToolSpecsV1(standardSpecs) }),
          callTool: async (input) => {
            calls.push(input);
            if (input.name === "source_edit") throw new Error("reply lost after save");
            return resultOf({ outcome: "recovered", result: { status: "saved" } });
          },
        });
      const first = fakePi();
      createAgentPiMcpExtension({
        ownerEpoch: "00112233445566778899aabbccddeeff",
        loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, standardSpecs, recordPath),
        connect,
      })(first);
      await first.handlers.get("session_start")!();
      await expect(
        first.tools.get("source_edit")!.execute("lost-call", { files: [] }, undefined),
      ).rejects.toThrow("call failed");
      const second = fakePi();
      createAgentPiMcpExtension({
        ownerEpoch: "ffeeddccbbaa99887766554433221100",
        loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, standardSpecs, recordPath),
        connect,
      })(second);
      await second.handlers.get("session_start")!();
      await expect(
        second.tools.get("source_edit")!.execute("new-call", { files: [] }, undefined),
      ).rejects.toThrow("An earlier write is unsettled");
      await second.tools.get("recover_write")!.execute("recovery-call", {}, undefined);
      expect(calls.map((call) => call.name)).toEqual(["source_edit", "recover_write"]);
      expect(calls[1]!._meta).toEqual(calls[0]!._meta);
    });
  });
});

describe("bash as a standard source-target mutation", () => {
  const bashSpecs = orderedTools([
    {
      name: "bash",
      description: "Run one bash script.",
      inputSchema: {
        type: "object",
        properties: { script: { type: "string" } },
        required: ["script"],
        additionalProperties: false,
      },
    },
    {
      name: "recover_write",
      description: "Recover the private source invocation.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
  ]);
  const ran = (edit?: Readonly<Record<string, unknown>>) =>
    resultOf({
      revision: 1,
      target: { kind: "project" },
      outcome: "ran",
      diagnostics: [],
      rows: [
        {
          stdout: "",
          stderr: "",
          exitCode: 0,
          truncated: false,
          ...(edit === undefined ? {} : { edit }),
        },
      ],
    });
  const start = async (
    roster: readonly PiMcpBridgeToolSpec[],
    callTool: PiMcpBridgeClient["callTool"],
    recordPath?: string,
  ) => {
    const pi = fakePi();
    createAgentPiMcpExtension({
      ownerEpoch: "00112233445566778899aabbccddeeff",
      loadConfig: async () => config(AGENT_PI_MCP_BRIDGE_SCHEMA, roster, recordPath),
      connect: async () =>
        client({ listTools: async () => ({ tools: listedToolSpecsV1(roster) }), callTool }),
    })(pi);
    await pi.handlers.get("session_start")!(
      {},
      { sessionManager: { getSessionId: () => "bash-session" } },
    );
    return pi;
  };
  it("registers bash sequential and sends the conversation key from a bash-only roster", async () => {
    const calls: Array<{ name: string; _meta: Readonly<Record<string, unknown>> }> = [];
    const pi = await start(bashSpecs, async (input) => {
      calls.push(input);
      return ran();
    });
    expect(pi.tools.get("bash")!.executionMode).toBe("sequential");
    expect(pi.tools.get("recover_write")!.executionMode).toBeUndefined();
    await pi.tools.get("bash")!.execute("explore", { script: "ls" }, undefined);
    expect(calls[0]!._meta["io.karst/attachment"]).toEqual({
      revision: 1,
      client: "pi",
      key: "bash-session",
    });
  });
  it("treats a run without an edit as terminal and keeps an uncertain edit's identity", async () => {
    await withRecoveryPath(async (recordPath) => {
      const replies = [ran(), ran({ status: "uncertain" })];
      let calls = 0;
      const pi = await start(
        bashSpecs,
        async () => {
          calls++;
          return replies.shift() ?? ran({ status: "saved" });
        },
        recordPath,
      );
      await pi.tools.get("bash")!.execute("explore", { script: "ls" }, undefined);
      await pi.tools
        .get("bash")!
        .execute("uncertain", { script: "sed -i s/a/b/ src/app.tsx" }, undefined);
      await expect(
        pi.tools.get("bash")!.execute("next", { script: "ls" }, undefined),
      ).rejects.toThrow("An earlier write is unsettled");
      expect(calls).toBe(2);
    });
  });
  it("recovers a dropped bash reply with recover_write without rerunning the script", async () => {
    await withRecoveryPath(async (recordPath) => {
      const calls: Array<{ name: string; _meta: Readonly<Record<string, unknown>> }> = [];
      const pi = await start(
        bashSpecs,
        async (input) => {
          calls.push(input);
          if (input.name === "bash" && calls.length === 1)
            throw new Error("reply lost after the script's edit saved");
          if (input.name === "recover_write")
            return resultOf({
              revision: 1,
              target: { kind: "project" },
              outcome: "recovered",
              result: { status: "saved" },
            });
          return ran();
        },
        recordPath,
      );
      await expect(
        pi.tools.get("bash")!.execute("lost", { script: "sed -i s/a/b/ src/app.tsx" }, undefined),
      ).rejects.toThrow("call failed");
      await expect(
        pi.tools.get("bash")!.execute("blocked", { script: "ls" }, undefined),
      ).rejects.toThrow("An earlier write is unsettled");
      await pi.tools.get("recover_write")!.execute("recovery", {}, undefined);
      await pi.tools.get("bash")!.execute("after", { script: "ls" }, undefined);
      expect(calls.map((call) => call.name)).toEqual(["bash", "recover_write", "bash"]);
      expect(calls[1]!._meta).toEqual(calls[0]!._meta);
    });
  });
  const writeRoster = orderedTools([
    ...bashSpecs,
    specOf("explain_diagnostic"),
    {
      name: "application_write",
      description: "Write the application.",
      inputSchema: { type: "object", properties: {}, additionalProperties: true },
    },
  ]);
  it("resends a blocked source edit after the in-flight application write settles", async () => {
    await withRecoveryPath(async (recordPath) => {
      const started = deferred<void>();
      const firstResult = deferred<PiMcpBridgeCallResult>();
      const saved = resultOf({ revision: 1, status: "saved" });
      const calls: string[] = [];
      const pi = await start(
        orderedTools(sourceTargetToolSpecsV1({ protocols: ["source-edit"] })),
        async ({ name }) => {
          calls.push(name);
          if (name === "application_write") {
            started.resolve();
            return firstResult.promise;
          }
          return saved;
        },
        recordPath,
      );
      const first = pi.tools
        .get("application_write")!
        .execute("first", { operations: [] }, undefined);
      const edit = (id: string) =>
        pi.tools.get("source_edit")!.execute(id, { files: [] }, undefined);
      await started.promise;
      try {
        await expect(edit("blocked")).rejects.toThrow("Wait for its result if it is still running");
        expect(calls).toEqual(["application_write"]);
      } finally {
        firstResult.resolve(saved);
        await first;
      }
      await expect(edit("resent")).resolves.toMatchObject(saved);
      expect(calls).toEqual(["application_write", "source_edit"]);
    });
  });

  it("a call the MCP client throws on says what to do next by tool: resend a read, recover a held write, re-read before resending any other", async () => {
    await withRecoveryPath(async (recordPath) => {
      const pi = await start(
        orderedTools([
          ...writeRoster,
          specOf("data_create"),
          specOf("data_find"),
          specOf("data_schema"),
          specOf("source_read"),
        ]),
        async () => {
          throw new Error("connection reset");
        },
        recordPath,
      );
      const next = async (tool: string, args: Record<string, unknown>) => {
        const thrown = await pi.tools
          .get(tool)!
          .execute(`${tool}-call`, args, undefined)
          .then(
            () => undefined,
            (error: unknown) => error as Error,
          );
        expect(thrown).toMatchObject({ reason: "tool-call-failed" });
        const message = thrown!.message;
        const fault = JSON.parse(message.slice(message.indexOf("{"))) as { message: string };
        expect(
          fault.message.startsWith(
            `${tool} failed inside Karst, not because of your request (connection reset). `,
          ),
        ).toBe(true);
        return fault.message.slice(fault.message.indexOf("). ") + 3);
      };
      expect(await next("source_read", { path: "src/app.tsx" })).toBe(
        "Send it again once; if it fails again, continue without it.",
      );
      // A data read is resent like a source read.
      for (const read of ["data_find", "data_schema"])
        expect(await next(read, { collection: "tasks" })).toBe(
          "Send it again once; if it fails again, continue without it.",
        );
      expect(await next("data_create", { collection: "tasks", data: { title: "a" } })).toBe(
        "It may have applied: read what it changes (rows, programs, history, dependencies) before you send it again.",
      );
      expect(await next("application_write", { operations: [] })).toBe(
        "Call recover_write to learn whether it saved before you write again.",
      );
      expect(await next("recover_write", {})).toBe(
        "Call recover_write again; other writes wait for it.",
      );
    });
  });
  it("a call its run stopped says so and what to do next by tool", async () => {
    await withRecoveryPath(async (recordPath) => {
      const pi = await start(
        orderedTools([...writeRoster, specOf("data_create"), specOf("data_find")]),
        // Each call runs until its run stops it, rejected as the MCP client rejects an aborted request.
        (_input, asked) =>
          new Promise<never>((_resolve, reject) =>
            asked?.signal?.addEventListener("abort", () => reject(new Error("AbortError"))),
          ),
        recordPath,
      );
      const stopped = async (tool: string, args: Record<string, unknown>) => {
        const controller = new AbortController();
        const call = pi.tools.get(tool)!.execute(`${tool}-call`, args, controller.signal);
        setTimeout(() => controller.abort(), 20);
        const thrown = await call.then(
          () => undefined,
          (error: unknown) => error as Error,
        );
        expect(thrown).toMatchObject({ reason: "tool-call-failed" });
        return thrown!.message.slice(thrown!.message.indexOf(`${tool} was stopped`));
      };
      expect(await stopped("data_find", { collection: "tasks" })).toBe(
        "data_find was stopped before it finished; it changed nothing. Send it again if you still need its answer.",
      );
      expect(await stopped("data_create", { collection: "tasks", data: { title: "a" } })).toBe(
        "data_create was stopped before it finished and may have applied. Next: read what it changes (rows, programs, history or dependencies), then send it again only for the part that is missing.",
      );
      expect(await stopped("bash", { script: "sed -i s/a/b/ src/app.tsx" })).toBe(
        "bash was stopped before it finished, so its write may or may not have saved. Next: call recover_write with no arguments. If it answers `recovered`, the write saved and its result is in that answer. If it answers `unknown-invocation`, nothing saved: send the write again.",
      );
      // The stopped write's record holds: the next write waits for its recovery.
      await expect(
        pi.tools.get("bash")!.execute("next", { script: "sed -i s/b/c/ src/app.tsx" }, undefined),
      ).rejects.toThrow(
        "This write was not sent. An earlier write is unsettled. Wait for its result if it is still running. If its result is missing or uncertain, call recover_write with no arguments. Read the earlier result, then resend this call if it still applies.",
      );
      expect(await stopped("recover_write", {})).toBe(
        "recover_write was stopped before it finished. Next: call recover_write again with no arguments; writes wait until it answers.",
      );
    });
  });
  describe("dryRun", () => {
    const served = sourceTargetToolSpecsV1({ protocols: ["bash", "patch", "source-edit"] }).filter(
      (spec) =>
        [
          "apply_patch",
          "source_edit",
          "bash",
          "application_write",
          "accept_draft",
          "recover_write",
        ].includes(spec.name),
    );
    const roster = orderedTools([...served, specOf("explain_diagnostic")]);
    const previewed = resultOf({ revision: 1, outcome: "previewed", diagnostics: [] });
    /** The recovery records written beside `recordPath`; the file name follows the session key. */
    const records = async (recordPath: string) => {
      const directory = dirname(recordPath);
      const names = (await readdir(directory)).sort();
      return Promise.all(names.map((name) => readFile(join(directory, name), "utf8")));
    };
    const proposals = [
      ["apply_patch", { patch: "*** Begin Patch\n*** End Patch\n" }],
      ["source_edit", { files: [{ kind: "write", path: "src/a.ts", source: "" }] }],
      ["bash", { script: "ls" }],
      ["application_write", { operations: [{ kind: "instance.remove", id: "i:k1" }] }],
    ] as const;
    it.each(proposals)(
      "%s runs after a stop-for-review and writes no record, while its write stays stopped",
      async (name, proposal) => {
        await withRecoveryPath(async (recordPath) => {
          const calls: string[] = [];
          const pi = await start(
            roster,
            async (input) => {
              if (input.name === "explain_diagnostic") return stopForReviewExplanation();
              calls.push(input.name);
              return previewed;
            },
            recordPath,
          );
          await pi.tools
            .get("explain_diagnostic")!
            .execute("explain", { code: "KST_AUTHORING_COORDINATION_FAILED" }, undefined);
          const args = { dryRun: true, ...proposal };
          // The field passes the schema the model reads, as Pi validates it.
          expect(pi.tools.get(name)!.prepareArguments!(args)).toEqual(args);
          await pi.tools.get(name)!.execute("assess", args, undefined);
          expect(calls).toEqual([name]);
          expect(await records(recordPath)).toEqual([]);
          for (const write of [proposal, { dryRun: false, ...proposal }])
            await expectStopped(pi.tools.get(name)!.execute("write", write, undefined));
          expect(calls).toEqual([name]);
        });
      },
    );
    it.each(proposals)(
      "%s runs while recovery is pending and leaves the pending record alone",
      async (name, proposal) => {
        await withRecoveryPath(async (recordPath) => {
          let lost = true;
          const calls: Array<{ name: string; _meta: Readonly<Record<string, unknown>> }> = [];
          const pi = await start(
            roster,
            async (input) => {
              calls.push(input);
              if (lost) {
                lost = false;
                throw new Error("reply lost");
              }
              return previewed;
            },
            recordPath,
          );
          await expect(pi.tools.get(name)!.execute("lost", proposal, undefined)).rejects.toThrow(
            "call failed",
          );
          const pending = await records(recordPath);
          expect(pending).toHaveLength(1);
          await pi.tools.get(name)!.execute("assess", { dryRun: true, ...proposal }, undefined);
          expect(calls).toHaveLength(2);
          expect(calls[1]!._meta).not.toEqual(calls[0]!._meta);
          expect(await records(recordPath)).toEqual(pending);
          await expect(pi.tools.get(name)!.execute("write", proposal, undefined)).rejects.toThrow(
            "An earlier write is unsettled",
          );
          expect(calls).toHaveLength(2);
        });
      },
    );
    it("a write in the same conversation still saves and settles after a dry run", async () => {
      await withRecoveryPath(async (recordPath) => {
        const pi = await start(
          roster,
          async (input) =>
            (input.arguments as { dryRun?: unknown }).dryRun === true
              ? previewed
              : resultOf({ revision: 1, status: "saved" }),
          recordPath,
        );
        const proposal = { files: [{ kind: "write", path: "src/a.ts", source: "" }] };
        await pi.tools
          .get("source_edit")!
          .execute("assess", { dryRun: true, ...proposal }, undefined);
        expect(await records(recordPath)).toEqual([]);
        await pi.tools.get("source_edit")!.execute("write", proposal, undefined);
        await pi.tools.get("source_edit")!.execute("again", proposal, undefined);
        expect(await records(recordPath)).toEqual([]);
      });
    });
    it("a dryRun on another mutation stays fenced", async () => {
      const pi = await start(roster, async (input) =>
        input.name === "explain_diagnostic"
          ? stopForReviewExplanation()
          : resultOf({ revision: 1, status: "saved" }),
      );
      await pi.tools
        .get("explain_diagnostic")!
        .execute("explain", { code: "KST_AUTHORING_COORDINATION_FAILED" }, undefined);
      await expectStopped(pi.tools.get("accept_draft")!.execute("x", { dryRun: true }, undefined));
    });
  });
  it("blocks application_write after a stop-for-review explanation", async () => {
    let writes = 0;
    const pi = await start(writeRoster, async (input) => {
      if (input.name === "explain_diagnostic") return stopForReviewExplanation();
      writes++;
      return resultOf({ revision: 1, status: "saved" });
    });
    await pi.tools
      .get("explain_diagnostic")!
      .execute("explain", { code: "KST_AUTHORING_COORDINATION_FAILED" }, undefined);
    await expectStopped(
      pi.tools.get("application_write")!.execute("stopped", { operations: [] }, undefined),
    );
    expect(writes).toBe(0);
  });
  it("keeps the stop through an automatic continuation; the person's next message lifts it", async () => {
    let writes = 0;
    const pi = await start(writeRoster, async (input) => {
      if (input.name === "explain_diagnostic") return stopForReviewExplanation();
      writes++;
      return resultOf({ revision: 1, status: "saved" });
    });
    await pi.tools
      .get("explain_diagnostic")!
      .execute("explain", { code: "KST_AUTHORING_COORDINATION_FAILED" }, undefined);
    const write = () =>
      pi.tools.get("application_write")!.execute("write", { operations: [] }, undefined);
    await pi.handlers.get("before_agent_start")!({
      type: "before_agent_start",
      systemPrompt: "",
      systemPromptOptions: {},
      messageType: "custom",
      message: { customType: "karst-continuation" },
    });
    await expectStopped(write());
    expect(writes).toBe(0);
    await pi.handlers.get("before_agent_start")!({
      type: "before_agent_start",
      systemPrompt: "",
      systemPromptOptions: {},
      messageType: "user",
      prompt: "try again",
    });
    await write();
    expect(writes).toBe(1);
  });
  it("stops await_program's template form after a stop-for-review explanation, keeping no recovery record; a programId ask still runs", async () => {
    await withRecoveryPath(async (recordPath) => {
      const asked: unknown[] = [];
      const answered = encodeAwaitProgramResult({ status: "answered", value: "Ada" });
      const pi = await start(
        orderedTools([...bashSpecs, specOf("explain_diagnostic"), AWAIT_PROGRAM_TOOL_SPEC]),
        async (input) => {
          if (input.name === "explain_diagnostic") return stopForReviewExplanation();
          asked.push(input.arguments);
          return {
            content: [{ type: "text", text: JSON.stringify(answered.modelValue) }],
            structuredContent: answered.modelValue,
            _meta: { [AWAIT_PROGRAM_RESULT_CODEC_META]: answered.encoded },
          };
        },
        recordPath,
      );
      const form = { template: "Form", result: "string" };
      await pi.tools.get("await_program")!.execute("form-1", form, undefined);
      // A held call keeps no recovery identity, so a later mutation is not fenced by it.
      await expect(readdir(dirname(recordPath))).resolves.toEqual([]);
      await pi.tools
        .get("explain_diagnostic")!
        .execute("explain", { code: "KST_AUTHORING_COORDINATION_FAILED" }, undefined);
      await expectStopped(pi.tools.get("await_program")!.execute("form-2", form, undefined));
      await pi.tools
        .get("await_program")!
        .execute("ask", { programId: "refund", result: "string" }, undefined);
      expect(asked).toEqual([form, { programId: "refund", result: "string" }]);
    });
  });
  it("recovers a dropped application_write reply instead of allowing another mutation", async () => {
    await withRecoveryPath(async (recordPath) => {
      const calls: Array<{ name: string; _meta: Readonly<Record<string, unknown>> }> = [];
      const pi = await start(
        writeRoster,
        async (input) => {
          calls.push(input);
          if (input.name === "application_write" && calls.length === 1)
            throw new Error("reply lost after the batch saved");
          if (input.name === "recover_write")
            return resultOf({
              revision: 1,
              target: { kind: "project" },
              outcome: "recovered",
              result: { status: "saved" },
            });
          return ran();
        },
        recordPath,
      );
      await expect(
        pi.tools.get("application_write")!.execute("lost", { operations: [] }, undefined),
      ).rejects.toThrow("call failed");
      await expect(
        pi.tools.get("bash")!.execute("blocked", { script: "ls" }, undefined),
      ).rejects.toThrow("An earlier write is unsettled");
      await pi.tools.get("recover_write")!.execute("recovery", {}, undefined);
      expect(calls.map((call) => call.name)).toEqual(["application_write", "recover_write"]);
      expect(calls[1]!._meta).toEqual(calls[0]!._meta);
    });
  });
  it("decodes a result carrying a diagnosticGuide, and a stop entry fences the next mutation", async () => {
    const entry = (code: string) => {
      const row = explain(code);
      if ("diagnostic" in row) throw new Error(`${code} is no longer served`);
      return row.fault === "system" && row.retry !== true
        ? { stop: true as const }
        : { fix: row.fix! };
    };
    const guided = (code: string) => {
      const value = {
        revision: 1,
        target: { kind: "project" },
        outcome: "ran",
        diagnostics: [],
        rows: [{ stdout: "", stderr: "", exitCode: 0, truncated: false }],
        diagnosticGuide: { [code]: entry(code) },
      };
      return {
        content: modelToolContentV1(value).map((block) => ({ ...block })),
        structuredContent: value,
      };
    };
    const replies = [guided("KST_PARSE_ERROR"), guided("KST_INTERNAL_FAULT")];
    let scripts = 0;
    const pi = await start(bashSpecs, async () => {
      scripts++;
      return replies.shift()!;
    });
    const read = await pi.tools.get("bash")!.execute("read", { script: "ls" }, undefined);
    expect(read.structuredContent).toEqual(guided("KST_PARSE_ERROR").structuredContent);
    await pi.tools.get("bash")!.execute("stop", { script: "ls" }, undefined);
    await expectStopped(pi.tools.get("bash")!.execute("fenced", { script: "ls" }, undefined));
    expect(scripts).toBe(2);
  });
  it("keeps mutation open after a result whose codes refuse nothing (notice rows)", async () => {
    // A page context cut and incomplete impact evidence ride on results that succeeded; their rows
    // are notices, so the guide the MCP server builds for them holds no stop.
    const value = {
      revision: 1,
      target: { kind: "project" },
      outcome: "ran",
      diagnostics: [],
      rows: [{ stdout: "", stderr: "", exitCode: 0, truncated: false }],
      notices: [
        {
          code: "KST_PAGE_CONTEXT_TRUNCATED",
          fault: "system",
          message: "Page context is incomplete (unregistered-node).",
          params: { reasons: ["unregistered-node"] },
        },
        {
          code: "KST_IMPACT_EVIDENCE_INCOMPLETE",
          fault: "system",
          message: "impact evidence incomplete at population: stylesheet files",
        },
      ],
    };
    const codes = diagnosticGuideCodesV1(value, registeredDiagnosticGuide);
    expect([...codes.keys()]).toEqual([
      "KST_PAGE_CONTEXT_TRUNCATED",
      "KST_IMPACT_EVIDENCE_INCOMPLETE",
    ]);
    const guided = {
      ...value,
      diagnosticGuide: diagnosticGuideV1(codes, registeredDiagnosticGuide),
    };
    expect(diagnosticGuideStopsV1(guided)).toBe(false);
    let scripts = 0;
    const pi = await start(bashSpecs, async () => {
      scripts++;
      return {
        content: modelToolContentV1(guided).map((block) => ({ ...block })),
        structuredContent: guided,
      };
    });
    await pi.tools.get("bash")!.execute("noticed", { script: "ls" }, undefined);
    await pi.tools.get("bash")!.execute("next", { script: "ls" }, undefined);
    expect(scripts).toBe(2);
  });
  it("fences the next mutation after an error result whose diagnosticGuide says stop", async () => {
    let scripts = 0;
    const pi = await start(bashSpecs, async () => {
      scripts++;
      const body = {
        reason: "KST_TOOL_INVOCATION_CONTEXT_INVALID",
        fault: "system",
        repair: { id: "restore-tool-invocation-context" },
        message: "invocation context is invalid",
        diagnosticGuide: { KST_TOOL_INVOCATION_CONTEXT_INVALID: { stop: true } },
      };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] };
    });
    await expect(
      pi.tools.get("bash")!.execute("failed", { script: "ls" }, undefined),
    ).rejects.toThrow("invocation context is invalid");
    await expectStopped(pi.tools.get("bash")!.execute("fenced", { script: "ls" }, undefined));
    expect(scripts).toBe(1);
  });
  it("blocks bash after a stop-for-review explanation", async () => {
    const roster = orderedTools([...bashSpecs, specOf("explain_diagnostic")]);
    let scripts = 0;
    const pi = await start(roster, async (input) => {
      if (input.name === "explain_diagnostic") return stopForReviewExplanation();
      scripts++;
      return ran();
    });
    await pi.tools
      .get("explain_diagnostic")!
      .execute("explain", { code: "KST_AUTHORING_COORDINATION_FAILED" }, undefined);
    await expectStopped(pi.tools.get("bash")!.execute("stopped", { script: "ls" }, undefined));
    expect(scripts).toBe(0);
  });
});

describe("turn end record", () => {
  it("appends one record per run when Pi settles, with each reply's end, and keeps it out of model context", async () => {
    const pi = fakePi();
    const sent: { message: PiCustomMessage; options: unknown }[] = [];
    (pi as { sendMessage?: PiExtensionApi["sendMessage"] }).sendMessage = (message, options) => {
      sent.push({ message, options });
    };
    createPiMcpExtension(AGENT_PI_MCP_BRIDGE_IDENTITY)(pi);
    const start = pi.handlers.get("agent_start")!;
    const ended = pi.handlers.get("message_end")!;
    const settle = pi.handlers.get("agent_settled")!;
    const before = Date.now();
    await start({});
    // A tool round, a user message and a custom message end no turn; every other reply may.
    for (const stopReason of ["toolUse", "stop", "length", "aborted", "error"])
      expect(
        await ended({ message: { role: "assistant", stopReason, timestamp: stopReason.length } }),
      ).toBeUndefined();
    await ended({ message: { role: "user", timestamp: 100 } });
    await ended({ message: { role: "custom", timestamp: 101 } });
    // A retry or a queued follow-up starts another agent loop in the same run.
    await start({});
    // Nothing is appended before the settle: a custom message after a reply would stop Pi's
    // `continue()` from taking a follow-up queued after its last poll.
    expect(sent).toEqual([]);
    await settle({ aborted: false });
    expect(sent).toEqual([
      {
        message: {
          customType: PI_TURN_END_CUSTOM_TYPE,
          content: [],
          display: false,
          details: {
            v: 2,
            runStartedAt: expect.any(Number),
            ends: [4, 6, 7, 5].map((reply) => ({ reply, endedAt: expect.any(Number) })),
          },
        },
        // Appended at once while Pi settles, never as a turn of its own.
        options: { triggerTurn: false },
      },
    ]);
    const first = sent[0]!.message.details as {
      runStartedAt: number;
      ends: { endedAt: number }[];
    };
    expect(first.runStartedAt).toBeGreaterThanOrEqual(before);
    expect(first.ends[0]!.endedAt).toBeGreaterThanOrEqual(first.runStartedAt);
    // The next run starts afresh: a run Pi settled without starting names none.
    await settle({ aborted: true });
    expect(sent[1]!.message.details).toEqual({ v: 2, runStartedAt: expect.any(Number), ends: [] });
    // A run keeps its latest reply ends only.
    await start({});
    for (let reply = 0; reply < PI_TURN_END_REPLIES_MAX + 3; reply += 1)
      await ended({ message: { role: "assistant", stopReason: "stop", timestamp: reply } });
    await settle({ aborted: false });
    const ends = (sent[2]!.message.details as { ends: { reply: number }[] }).ends;
    expect(ends).toHaveLength(PI_TURN_END_REPLIES_MAX);
    expect(ends[0]!.reply).toBe(3);
    // Pi's print mode writes the transcript's last message only when it is the reply: no record.
    await start({});
    await ended({ message: { role: "assistant", stopReason: "stop", timestamp: 1 } });
    await settle({ aborted: false }, { mode: "print" });
    expect(sent).toHaveLength(3);
  });
});

describe("model transcript", () => {
  // 2026-11-29T18:21:30Z, a Sunday: 19:21 in Zurich (UTC+01:00), 07:21 the next day in Auckland.
  const SUNDAY = Date.UTC(2026, 10, 29, 18, 21, 30);
  const transcriptIn = (timeZone: string) => {
    const pi = fakePi();
    createPiMcpExtension(AGENT_PI_MCP_BRIDGE_IDENTITY, { timeZone })(pi);
    // Pi's agent messages as `context_with_system` sees them, before `convertToLlm`: a record is
    // still a custom message there. A `context` handler would refold the system messages.
    expect(pi.handlers.has("context")).toBe(false);
    return pi.handlers.get("context_with_system")!;
  };

  it("drops turn end records and gives each person's message and continuation its time", async () => {
    const transcript = transcriptIn("Europe/Zurich");
    const system = { role: "system", content: "prompt", toolsAdded: [{ name: "read" }] };
    const user = { role: "user", content: "go", timestamp: SUNDAY };
    const reply = { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 };
    const end = {
      role: "custom",
      customType: PI_TURN_END_CUSTOM_TYPE,
      content: [],
      display: false,
      details: { v: 2, runStartedAt: 0, ends: [{ reply: 2, endedAt: 3 }] },
      timestamp: 3,
    };
    const other = { role: "custom", customType: "karst-classifier", content: "c", display: true };
    const image = { type: "image", data: "AA==", mimeType: "image/png" };
    const next = {
      role: "user",
      content: [{ type: "text", text: "again" }, image],
      timestamp: SUNDAY + 86_400_000,
    };
    const continuation = {
      role: "custom",
      customType: "karst-continuation",
      content: "Automatic continuation from Karst.",
      display: true,
      details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
      timestamp: SUNDAY + 86_460_000,
    };
    const messages = [system, user, reply, end, other, next, continuation];
    const kept = (await transcript({ messages })) as { messages: unknown[] };
    expect(kept.messages).toEqual([
      system,
      {
        ...user,
        content: [
          { type: "text", text: "go" },
          { type: "text", text: "Now: Sunday 2026-11-29 19:21 (UTC+01:00)." },
        ],
      },
      reply,
      other,
      {
        ...next,
        content: [
          ...next.content,
          { type: "text", text: "Now: Monday 2026-11-30 19:21 (UTC+01:00)." },
        ],
      },
      {
        ...continuation,
        content: [
          { type: "text", text: "Automatic continuation from Karst." },
          { type: "text", text: "Now: Monday 2026-11-30 19:22 (UTC+01:00)." },
        ],
      },
    ]);
    // Pi's own messages stay as they are, and every request writes the same bytes for them.
    expect(user.content).toBe("go");
    expect(JSON.stringify(await transcript({ messages }))).toBe(JSON.stringify(kept));
    expect(await transcript({ messages: [system, reply, other] })).toBeUndefined();
  });

  it("writes the time in the zone's own date and offset", async () => {
    const lineIn = async (timeZone: string) => {
      const kept = (await transcriptIn(timeZone)({
        messages: [{ role: "user", content: "go", timestamp: SUNDAY }],
      })) as { messages: { content: { text: string }[] }[] };
      return kept.messages[0]!.content[1]!.text;
    };
    expect(await lineIn("Pacific/Auckland")).toBe("Now: Monday 2026-11-30 07:21 (UTC+13:00).");
    expect(await lineIn("UTC")).toBe("Now: Sunday 2026-11-29 18:21 (UTC+00:00).");
    expect(await lineIn("America/St_Johns")).toBe("Now: Sunday 2026-11-29 14:51 (UTC-03:30).");
  });

  it("leaves a message without a finite timestamp as it is", async () => {
    const transcript = transcriptIn("UTC");
    const unstamped = [NaN, Infinity, undefined, "1"].map((timestamp) => ({
      role: "user",
      content: "go",
      timestamp,
    }));
    const stamped = { role: "user", content: "go", timestamp: SUNDAY };
    const kept = (await transcript({ messages: [...unstamped, stamped] })) as {
      messages: unknown[];
    };
    expect(kept.messages).toEqual([
      ...unstamped,
      {
        ...stamped,
        content: [
          { type: "text", text: "go" },
          { type: "text", text: "Now: Sunday 2026-11-29 18:21 (UTC+00:00)." },
        ],
      },
    ]);
  });
});

describe("reserved classifier turn record", () => {
  function recordHarness(
    sendMessage?: (message: PiCustomMessage, options: { readonly triggerTurn: false }) => void,
    sessionManager?: object,
  ) {
    const pi = fakePi();
    const sent: { message: PiCustomMessage; options: unknown }[] = [];
    (pi as { sendMessage?: PiExtensionApi["sendMessage"] }).sendMessage =
      sendMessage ??
      ((message, options) => {
        sent.push({ message, options });
      });
    createPiMcpExtension(AGENT_PI_MCP_BRIDGE_IDENTITY)(pi);
    const notices: { message: string; type: string | undefined }[] = [];
    const context = {
      ui: { notify: (message: string, type?: string) => notices.push({ message, type }) },
      ...(sessionManager === undefined ? {} : { sessionManager }),
    };
    const invoke = async (args: string) => {
      await pi.commands.get("karst-classifier-record")!(args, context);
      return notices.map((notice) => ({
        ...notice,
        outcome: notice.message.startsWith(PI_CLASSIFIER_RECORD_OUTCOME_PREFIX)
          ? JSON.parse(notice.message.slice(PI_CLASSIFIER_RECORD_OUTCOME_PREFIX.length))
          : undefined,
      }));
    };
    return { pi, sent, invoke };
  }
  const details = {
    format: 1,
    turnId: "classifier_1",
    mode: "chat",
    route: "classifier-only",
    request: "archived projects",
    outcome: { next: "done", summary: "Saved a RecordList" },
    trace: { questions: [] },
  };

  it("appends a displayed karst-classifier message without a turn and acknowledges its token", async () => {
    const harness = recordHarness();
    const notices = await harness.invoke(JSON.stringify({ token: "classifier-record-7", details }));
    expect(harness.sent).toEqual([
      {
        message: {
          customType: "karst-classifier",
          display: true,
          details,
          content: "Classifier request: archived projects\nClassifier outcome: Saved a RecordList",
        },
        options: { triggerTurn: false },
      },
    ]);
    expect(notices).toEqual([
      {
        message: expect.any(String),
        type: "info",
        outcome: { token: "classifier-record-7", status: "ok" },
      },
    ]);
    expect(harness.pi.tools.size).toBe(0);
  });

  it("acks a malformed frame with an error when its token is readable, and acknowledges send failures", async () => {
    for (const args of [
      "not json",
      JSON.stringify({ token: "", details }),
      JSON.stringify({ token: "t", details: { ...details, padding: "x".repeat(256 * 1024) } }),
    ]) {
      const harness = recordHarness();
      expect(await harness.invoke(args)).toEqual([]);
      expect(harness.sent).toEqual([]);
    }
    for (const args of [
      JSON.stringify({ token: "t", details, extra: 1 }),
      JSON.stringify({ token: "t", details: { ...details, request: 1 } }),
      JSON.stringify({ token: "t", details: [] }),
    ]) {
      const harness = recordHarness();
      expect(await harness.invoke(args)).toMatchObject([
        { type: "error", outcome: { token: "t", status: "error", error: "malformed" } },
      ]);
      expect(harness.sent).toEqual([]);
    }
    const failing = recordHarness(() => {
      throw new Error("secret detail");
    });
    const notices = await failing.invoke(JSON.stringify({ token: "t", details }));
    expect(notices).toMatchObject([
      { type: "error", outcome: { token: "t", status: "error", error: "send-failed" } },
    ]);
    expect(notices[0]!.message).not.toContain("secret detail");
  });
  describe("with Pi's session manager", () => {
    /** The command against `manager`, whose `sendMessage` appends as Pi does while no turn streams. */
    const recordInto = (manager: SessionManager) =>
      recordHarness((message) => {
        manager.appendCustomMessageEntry(
          message.customType,
          message.content as string,
          message.display,
          message.details,
        );
      }, manager);
    const lines = async (file: string) =>
      (await readFile(file, "utf8"))
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, any>);
    const withDirectory = async (run: (directory: string) => Promise<void>) => {
      const directory = await mkdtemp(join(tmpdir(), "karst-classifier-session-"));
      try {
        await run(directory);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    };

    it("writes a session that holds only classifier records, and Pi appends to it afterwards", async () =>
      withDirectory(async (directory) => {
        // Pi alone writes no file before a user or assistant message.
        const manager = SessionManager.create(directory, directory);
        const file = manager.getSessionFile()!;
        const notices = await recordInto(manager).invoke(JSON.stringify({ token: "t1", details }));
        expect(notices).toMatchObject([{ type: "info", outcome: { token: "t1", status: "ok" } }]);
        expect(
          (await lines(file)).map((entry) => [entry.type, entry.customType, entry.details?.turnId]),
        ).toEqual([
          ["session", undefined, undefined],
          ["custom_message", "karst-classifier", "classifier_1"],
        ]);
        const leaf = manager.getLeafId();
        expect(leaf).toBe((await lines(file)).at(-1)!.id);
        // Reopening restores the record.
        const reopened = SessionManager.open(file, directory);
        expect(reopened.getSessionId()).toBe(manager.getSessionId());
        expect(reopened.getEntries()).toEqual(manager.getEntries());
        expect(reopened.getLeafId()).toBe(leaf);
        // A later user message and record append; nothing rewrites or refuses the file.
        manager.appendMessage({ role: "user", content: "hi", timestamp: 1 });
        await recordInto(manager).invoke(
          JSON.stringify({ token: "t2", details: { ...details, turnId: "classifier_2" } }),
        );
        expect(
          (await lines(file)).map(
            (entry) => entry.details?.turnId ?? entry.message?.role ?? entry.type,
          ),
        ).toEqual(["session", "classifier_1", "user", "classifier_2"]);
        expect(SessionManager.open(file, directory).getEntries()).toEqual(manager.getEntries());
      }));

    it("leaves a session whose file exists and an in-memory session as Pi keeps them", async () =>
      withDirectory(async (directory) => {
        const manager = SessionManager.create(directory, directory);
        manager.appendMessage({ role: "user", content: "hi", timestamp: 1 });
        const file = manager.getSessionFile()!;
        const setSessionFile = vi.spyOn(manager, "setSessionFile");
        expect(
          await recordInto(manager).invoke(JSON.stringify({ token: "t", details })),
        ).toMatchObject([{ outcome: { status: "ok" } }]);
        expect(setSessionFile).not.toHaveBeenCalled();
        expect(
          (await lines(file)).map(
            (entry) => entry.details?.turnId ?? entry.message?.role ?? entry.type,
          ),
        ).toEqual(["session", "user", "classifier_1"]);

        const memory = SessionManager.inMemory(directory);
        expect(
          await recordInto(memory).invoke(JSON.stringify({ token: "m", details })),
        ).toMatchObject([{ outcome: { status: "ok" } }]);
        expect(memory.getSessionFile()).toBeUndefined();
        expect(await readdir(directory)).toEqual([basename(file)]);
      }));

    it("acknowledges an error, never ok, when the session file cannot be made", async () =>
      withDirectory(async (directory) => {
        const manager = SessionManager.create(directory, directory);
        // A Pi without `setSessionFile` cannot load the file back.
        const view = Object.fromEntries(
          ["isPersisted", "getSessionFile", "getHeader", "getEntries", "getLeafId"].map((name) => [
            name,
            (manager as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!.bind(
              manager,
            ),
          ]),
        );
        const unloadable = recordHarness((message) => {
          manager.appendCustomMessageEntry(
            message.customType,
            message.content as string,
            message.display,
            message.details,
          );
        }, view);
        expect(await unloadable.invoke(JSON.stringify({ token: "u", details }))).toMatchObject([
          { type: "error", outcome: { token: "u", status: "error", error: "persist-failed" } },
        ]);
        expect(await readdir(directory)).toEqual([]);
      }));
  });
});

describe("reserved automatic continuation", () => {
  const details = { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 };
  const model = { provider: "anthropic" };
  const authed = { hasConfiguredAuth: () => true, getProviderAuth: async () => undefined };

  function harness(
    sendMessage?: (message: PiCustomMessage, options: { readonly triggerTurn: boolean }) => void,
    context: Record<string, unknown> = { model, modelRegistry: authed },
  ) {
    const pi = fakePi();
    const sent: { message: PiCustomMessage; options: unknown }[] = [];
    (pi as { sendMessage?: PiExtensionApi["sendMessage"] }).sendMessage =
      sendMessage ??
      ((message, options) => {
        sent.push({ message, options });
      });
    createPiMcpExtension(AGENT_PI_MCP_BRIDGE_IDENTITY)(pi);
    const notices: { message: string; type: string | undefined }[] = [];
    const invoke = async (args: string) => {
      await pi.commands.get("karst-continuation")!(args, {
        ui: { notify: (message: string, type?: string) => notices.push({ message, type }) },
        ...context,
      });
      return notices.map((notice) =>
        notice.message.startsWith(PI_CONTINUATION_OUTCOME_PREFIX)
          ? JSON.parse(notice.message.slice(PI_CONTINUATION_OUTCOME_PREFIX.length))
          : notice,
      );
    };
    return { sent, invoke };
  }
  const frame = (frameDetails: object, token = "t") =>
    JSON.stringify({ token, content: "Karst note", details: frameDetails });

  it("sends an automatic continuation as a displayed message that starts a turn", async () => {
    const h = harness();
    expect(await h.invoke(frame(details, "c"))).toEqual([{ token: "c", status: "ok" }]);
    expect(h.sent).toEqual([
      {
        message: {
          customType: "karst-continuation",
          content: "Karst note",
          display: true,
          details,
        },
        options: { triggerTurn: true },
      },
    ]);
  });

  it("accepts a provider whose auth only the async check finds", async () => {
    const h = harness(undefined, {
      model,
      modelRegistry: { hasConfiguredAuth: () => false, getProviderAuth: async () => ({}) },
    });
    expect(await h.invoke(frame(details))).toEqual([{ token: "t", status: "ok" }]);
    expect(h.sent).toHaveLength(1);
  });

  it("acknowledges no-model and no-auth and sends nothing", async () => {
    const noModel = harness(undefined, { modelRegistry: authed });
    expect(await noModel.invoke(frame(details))).toEqual([
      { token: "t", status: "error", error: "no-model" },
    ]);
    expect(noModel.sent).toEqual([]);

    for (const modelRegistry of [
      { hasConfiguredAuth: () => false, getProviderAuth: async () => undefined },
      {
        hasConfiguredAuth: () => false,
        getProviderAuth: async () => {
          throw new Error("secret detail");
        },
      },
      undefined,
    ]) {
      const noAuth = harness(undefined, { model, modelRegistry });
      expect(await noAuth.invoke(frame(details))).toEqual([
        { token: "t", status: "error", error: "no-auth" },
      ]);
      expect(noAuth.sent).toEqual([]);
    }
  });

  it("acknowledges start-failed when sending throws", async () => {
    const throwing = () => {
      throw new Error("secret detail");
    };
    expect(await harness(throwing).invoke(frame(details))).toEqual([
      { token: "t", status: "error", error: "start-failed" },
    ]);
  });

  it("acks a malformed frame when its token is readable and stays silent otherwise", async () => {
    for (const args of [
      "not json",
      JSON.stringify({ token: "", content: "x", details }),
      JSON.stringify({ token: "t", content: "x".repeat(70_000), details }),
    ]) {
      const h = harness();
      expect(await h.invoke(args)).toEqual([]);
      expect(h.sent).toEqual([]);
    }
    for (const args of [
      JSON.stringify({ token: "t", content: "x", details, extra: 1 }),
      JSON.stringify({ token: "t", content: 1, details }),
      JSON.stringify({ token: "t", content: "x".repeat(4097), details }),
      JSON.stringify({ token: "t", content: "x", details: [] }),
      JSON.stringify({ token: "t", content: "x", details: { ...details, v: 2 } }),
      JSON.stringify({ token: "t", content: "x", details: { ...details, kind: 1 } }),
      JSON.stringify({ token: "t", content: "x", details: { ...details, triggerTurn: "yes" } }),
      JSON.stringify({ token: "t", content: "x", details: { ...details, triggerTurn: false } }),
    ]) {
      const h = harness();
      expect(await h.invoke(args)).toEqual([{ token: "t", status: "error", error: "malformed" }]);
      expect(h.sent).toEqual([]);
    }
  });
});

describe("reserved page-context record", () => {
  const page = {
    snapshotId: "page_AAAAAAAAAAAAAAAA",
    write: { kind: "project" },
    judged: { kind: "page", status: "valid" },
  };
  async function invoke(manager: SessionManager, args: string) {
    const pi = fakePi();
    (pi as { appendEntry?: PiExtensionApi["appendEntry"] }).appendEntry = (customType, data) => {
      manager.appendCustomEntry(customType, data);
    };
    createPiMcpExtension(AGENT_PI_MCP_BRIDGE_IDENTITY)(pi);
    const notices: { message: string; type: string | undefined }[] = [];
    await pi.commands.get("karst-page-record")!(args, {
      ui: { notify: (message: string, type?: string) => notices.push({ message, type }) },
      sessionManager: manager,
    });
    return notices.map((notice) =>
      notice.message.startsWith(PI_PAGE_RECORD_OUTCOME_PREFIX)
        ? JSON.parse(notice.message.slice(PI_PAGE_RECORD_OUTCOME_PREFIX.length))
        : notice,
    );
  }

  it("persists a custom entry outside model context that a reopen and a branch keep", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-page-session-"));
    try {
      const manager = SessionManager.create(directory, directory);
      expect(await invoke(manager, JSON.stringify({ token: "page-record-1", page }))).toEqual([
        { token: "page-record-1", status: "ok" },
      ]);
      manager.appendMessage({ role: "user", content: "rename this", timestamp: 1 });
      const file = manager.getSessionFile()!;
      const reopened = SessionManager.open(file, directory);
      expect(reopened.getBranch().filter((entry) => entry.type === "custom")).toMatchObject([
        { customType: "karst-page-context", data: page },
      ]);
      expect(JSON.stringify(reopened.buildSessionContext().messages)).not.toContain(
        "page_AAAAAAAAAAAAAAAA",
      );
      // A fork at the user message branches at its parent, the record.
      const user = reopened.getBranch().find((entry) => entry.type === "message")!;
      // Pi's branch writer makes the manager the fork; Karst writes its file when Pi defers it (`branchHelmSession`).
      expect(reopened.createBranchedSession(user.parentId!)).not.toBe(file);
      expect(reopened.getEntries().filter((entry) => entry.type === "custom")).toMatchObject([
        { customType: "karst-page-context", data: page },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a refused message in the session file outside model context, before any conversation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-page-session-"));
    try {
      const manager = SessionManager.create(directory, directory);
      const failedMessage = {
        command: "prompt",
        message: "a simple todo app",
        chars: 17,
        error: "No API key found for openai-codex.",
      };
      expect(
        await invoke(manager, JSON.stringify({ token: "page-record-1", failedMessage })),
      ).toEqual([{ token: "page-record-1", status: "ok" }]);
      const reopened = SessionManager.open(manager.getSessionFile()!, directory);
      expect(reopened.getEntries()).toMatchObject([
        { customType: "karst-failed-message", data: failedMessage },
      ]);
      expect(JSON.stringify(reopened.buildSessionContext().messages)).not.toContain("simple todo");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a message's attached files as a karst-attachments entry before the message, which a fork keeps", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-page-session-"));
    try {
      const manager = SessionManager.create(directory, directory);
      const attachments = {
        files: [{ id: "8e1d44a0c2f9", name: "notes.md", text: "# Notes\n</karst-attachments>\n" }],
      };
      expect(
        await invoke(manager, JSON.stringify({ token: "page-record-1", attachments })),
      ).toEqual([{ token: "page-record-1", status: "ok" }]);
      manager.appendMessage({ role: "user", content: "read my notes", timestamp: 1 });
      const reopened = SessionManager.open(manager.getSessionFile()!, directory);
      expect(reopened.getEntries().map((entry) => entry.type)).toEqual(["custom", "message"]);
      expect(reopened.getEntries()[0]).toMatchObject({
        customType: "karst-attachments",
        data: attachments,
      });
      expect(JSON.stringify(reopened.buildSessionContext().messages)).not.toContain("# Notes");
      const user = reopened.getBranch().find((entry) => entry.type === "message")!;
      reopened.createBranchedSession(user.parentId!);
      expect(reopened.getEntries().filter((entry) => entry.type === "custom")).toMatchObject([
        { customType: "karst-attachments", data: attachments },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps the latest revision as a karst-revision entry before the message, which the tree carries and a fork keeps", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-page-session-"));
    try {
      const manager = SessionManager.create(directory, directory);
      const revision = { acceptedRevisionId: "apr2_b3:latest" };
      expect(await invoke(manager, JSON.stringify({ token: "page-record-1", revision }))).toEqual([
        { token: "page-record-1", status: "ok" },
      ]);
      manager.appendMessage({ role: "user", content: "rename this", timestamp: 1 });
      const reopened = SessionManager.open(manager.getSessionFile()!, directory);
      const [record, user] = reopened.getEntries();
      expect(record).toMatchObject({
        type: "custom",
        customType: "karst-revision",
        data: revision,
      });
      expect(user).toMatchObject({ type: "message", parentId: record!.id });
      // `get_tree` answers with this tree: the record's type and data reach the projection.
      expect(reopened.getTree()[0]!.entry).toMatchObject({
        customType: "karst-revision",
        data: revision,
      });
      expect(JSON.stringify(reopened.buildSessionContext().messages)).not.toContain("apr2_b3");
      reopened.createBranchedSession(user!.parentId!);
      expect(reopened.getEntries().filter((entry) => entry.type === "custom")).toMatchObject([
        { customType: "karst-revision", data: revision },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("acknowledges a malformed frame with an error and reads no token from an unreadable one", async () => {
    const manager = SessionManager.inMemory(tmpdir());
    expect(await invoke(manager, JSON.stringify({ token: "t", revision: "apr2_b3:x" }))).toEqual([
      { token: "t", status: "error", error: "malformed" },
    ]);
    expect(await invoke(manager, JSON.stringify({ token: "t", page: [] }))).toEqual([
      { token: "t", status: "error", error: "malformed" },
    ]);
    expect(await invoke(manager, "not json")).toEqual([]);
    expect(manager.getEntries()).toEqual([]);
  });
});

describe("provider web search", () => {
  type Model = { provider: string; api: string; id: string };
  type Fixture = { provider: string; api: string; model: string; events: unknown[] };
  const fixture = (name: string): Fixture =>
    JSON.parse(
      readFileSync(new URL(`./fixtures/agent-web-search/${name}.json`, import.meta.url), "utf8"),
    ) as Fixture;
  const CC: Model = {
    provider: "karst",
    api: "openai-completions",
    id: "anthropic/claude-haiku-5.5",
  };
  const MESSAGES: Model = {
    provider: "openrouter",
    api: "anthropic-messages",
    id: "anthropic/claude-haiku-5.5",
  };
  const ANTHROPIC: Model = {
    provider: "anthropic",
    api: "anthropic-messages",
    id: "claude-sonnet-5-5",
  };
  const CODEX: Model = {
    provider: "openai-codex",
    api: "openai-codex-responses",
    id: "gpt-6-luna",
  };

  async function bridge(agentNetwork?: "full" | "allowlist") {
    const pi = fakePi();
    // Appended entries and sent messages in one log, so their order shows.
    const log: { kind: "entry" | "message"; type: string; data: unknown }[] = [];
    Object.assign(pi, {
      appendEntry: (type: string, data: unknown) => log.push({ kind: "entry", type, data }),
      sendMessage: (message: PiCustomMessage) =>
        log.push({ kind: "message", type: message.customType, data: message.details }),
    });
    createAgentPiMcpExtension({
      loadConfig: async () => ({
        ...(config() as Record<string, unknown>),
        ...(agentNetwork === undefined ? {} : { agentNetwork }),
      }),
      connect: async () => client(),
    })(pi);
    await pi.handlers.get("session_start")!();
    const context = (model: Model, extra: Record<string, unknown> = {}) => ({
      model,
      modelRegistry: {
        hasConfiguredAuth: () => true,
        getProviderAuth: async () => ({ auth: { apiKey: "sk-ant-api03-test" } }),
        isUsingOAuth: () => false,
      },
      ...extra,
    });
    return {
      log,
      context,
      /** Pi's agent messages for the next request, as `context_with_system` sees them. */
      transcript: (messages: unknown[]) =>
        pi.handlers.get("context_with_system")!({ messages }) as Promise<unknown>,
      request: (payload: unknown, ctx: unknown) =>
        pi.handlers.get("before_provider_request")!({ payload }, ctx),
      /** One response: its request, its stream events, then Pi's `message_end`. */
      async respond(
        model: Model,
        events: readonly unknown[],
        message: { timestamp: number; stopReason?: string },
      ) {
        await pi.handlers.get("before_provider_request")!({ payload: {} }, context(model));
        for (const data of events)
          await pi.handlers.get("provider_stream_event")!({
            provider: model.provider,
            api: model.api,
            model: model.id,
            data,
          });
        await pi.handlers.get("message_end")!({
          message: { role: "assistant", stopReason: "stop", ...message },
        });
      },
      settle: (ctx?: unknown) => pi.handlers.get("agent_settled")!({}, ctx),
      entries: () => log.filter((row) => row.kind === "entry").map((row) => row.data),
    };
  }

  const TOOLS = [{ type: "function", function: { name: "read_source" } }];

  it("adds each route's tool entry after the payload's own tools", async () => {
    const { request, context } = await bridge("full");
    const openrouter = {
      type: "openrouter:web_search",
      parameters: { engine: "exa", max_uses: 5 },
    };
    const dynamic = { type: "web_search_20260209", name: "web_search", max_uses: 5 };
    const basic = { type: "web_search_20250305", name: "web_search", max_uses: 5 };
    const cases: [Partial<Model>, unknown][] = [
      [CC, openrouter],
      [MESSAGES, openrouter],
      [{ provider: "openrouter", api: "openai-completions", id: "openai/gpt-6" }, openrouter],
      ...[
        "claude-fable-5-2",
        "claude-mythos-5-1",
        "claude-opus-5-5",
        "claude-opus-5",
        "claude-opus-4-8",
        "claude-opus-4-6",
        "claude-opus-4-6-20260101",
        "claude-sonnet-4-6",
        "claude-sonnet-5",
        "claude-sonnet-5-5",
      ].map((id): [Partial<Model>, unknown] => [{ ...ANTHROPIC, id }, dynamic]),
      ...[
        "claude-haiku-5-5",
        "claude-haiku-4-5",
        "claude-opus-4-5",
        "claude-sonnet-4-5-20250929",
        "claude-sonnet-4-20250514",
        "claude-3-7-sonnet-latest",
      ].map((id): [Partial<Model>, unknown] => [{ ...ANTHROPIC, id }, basic]),
      [CODEX, { type: "web_search" }],
      [{ provider: "openai", api: "openai-responses", id: "gpt-6" }, { type: "web_search" }],
    ];
    for (const [model, tool] of cases) {
      const payload = { model: model.id, messages: [], tools: TOOLS };
      expect(await request(payload, context(model as Model)), model.id).toEqual({
        ...payload,
        tools: [...TOOLS, tool],
      });
    }
    // A payload without tools gets an array of its own.
    expect(await request({ input: [] }, context(CODEX))).toEqual({
      input: [],
      tools: [{ type: "web_search" }],
    });
    // Other providers search nothing.
    const google = { provider: "google", api: "google-generative-ai", id: "gemini-3" };
    expect(await request({ tools: TOOLS }, context(google))).toBeUndefined();
  });

  it("adds no tool under allowlist, without a network, or on a Claude subscription sign-in", async () => {
    for (const network of ["allowlist", undefined] as const) {
      const { request, context } = await bridge(network);
      for (const model of [CC, MESSAGES, ANTHROPIC, CODEX])
        expect(await request({ tools: TOOLS }, context(model))).toBeUndefined();
    }
    const { request, context } = await bridge("full");
    const signedIn = {
      modelRegistry: {
        hasConfiguredAuth: () => true,
        getProviderAuth: async () => ({}),
        isUsingOAuth: () => true,
      },
    };
    expect(await request({ tools: TOOLS }, context(ANTHROPIC, signedIn))).toBeUndefined();
    // A registry that cannot say counts as a sign-in.
    expect(
      await request({ tools: TOOLS }, { model: ANTHROPIC, modelRegistry: {} }),
    ).toBeUndefined();
  });

  it("owns the bridge config's agentNetwork exactly", () => {
    for (const agentNetwork of ["full", "allowlist"])
      expect(
        ownPiMcpBridgeConfig(
          { ...(config() as Record<string, unknown>), agentNetwork },
          AGENT_PI_MCP_BRIDGE_SCHEMA,
        ).agentNetwork,
      ).toBe(agentNetwork);
    expect(ownPiMcpBridgeConfig(config(), AGENT_PI_MCP_BRIDGE_SCHEMA).agentNetwork).toBeUndefined();
    for (const agentNetwork of ["on", true, null])
      expect(() =>
        ownPiMcpBridgeConfig(
          { ...(config() as Record<string, unknown>), agentNetwork },
          AGENT_PI_MCP_BRIDGE_SCHEMA,
        ),
      ).toThrow(/agentNetwork/u);
  });

  it("records each searched reply's sources from all three shapes, and nothing for a reply without search", async () => {
    const { respond, settle, entries } = await bridge("full");
    const cc = fixture("chat-completions-exa");
    await respond(CC, cc.events, { timestamp: 1 });
    await respond(MESSAGES, fixture("messages-exa").events, { timestamp: 2 });
    await respond(CODEX, fixture("responses-codex").events, { timestamp: 3 });
    // Text alone, and an Anthropic reply without a server tool, searched nothing.
    const textOnly = (cc.events as { choices: { delta: { annotations?: unknown } }[] }[]).filter(
      (chunk) => chunk.choices.every((choice) => choice.delta.annotations === undefined),
    );
    await respond(CC, textOnly, { timestamp: 4 });
    await respond(
      ANTHROPIC,
      [
        { type: "message_start", message: { content: [] } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi." } },
        { type: "content_block_stop", index: 0 },
      ],
      { timestamp: 5 },
    );
    await settle();
    const [ccRecord, messagesRecord, codexRecord, ...rest] = entries() as {
      reply: number;
      sources: { url: string; title?: string; text?: string }[];
      blocks?: unknown;
    }[];
    expect(rest).toEqual([]);
    const exaUrls = [
      "https://www.npmjs.com/package/solid-js",
      "https://github.com/solidjs/solid/releases/",
      "https://security.snyk.io/package/npm/solid-js",
    ];
    expect(ccRecord).toMatchObject({ v: 1, reply: 1 });
    expect(ccRecord!.sources.map((source) => source.url)).toEqual(exaUrls);
    expect(ccRecord!.sources[0]).toEqual({
      url: exaUrls[0],
      title: "solid-js",
      text: expect.stringMatching(
        /^# solid-js Reactive JavaScript library .* - Version: 2\.0\.4 /u,
      ),
    });
    for (const source of ccRecord!.sources) expect(source.text!.length).toBeLessThanOrEqual(400);
    // Only the anthropic route keeps blocks.
    expect(ccRecord).not.toHaveProperty("blocks");
    expect(messagesRecord).toMatchObject({ v: 1, reply: 2 });
    expect(messagesRecord!.sources.map((source) => source.url)).toEqual(exaUrls);
    expect(messagesRecord).not.toHaveProperty("blocks");
    // Responses citations carry a title and no quoted text.
    expect(codexRecord).toEqual({
      v: 1,
      reply: 3,
      sources: [
        {
          url: "https://www.npmjs.com/package/solid-js?activeTab=versions&utm_source=openai",
          title: "solid-js - npm",
        },
      ],
    });
  });

  it("drops duplicate URLs and keeps sources within their bounds", async () => {
    const { respond, settle, entries } = await bridge("full");
    const cited = (url: string, title?: string, content?: string) => ({
      choices: [
        {
          index: 0,
          delta: { annotations: [{ type: "url_citation", url_citation: { url, title, content } }] },
        },
      ],
    });
    const long = (length: number) => "x".repeat(length);
    const events = [
      cited("https://a.example/", "A", "first"),
      cited("https://a.example/", "A again", "second"),
      cited(`https://b.example/${long(2_048)}`, "over the URL bound"),
      cited(`https://c.example/${long(2_000)}`, long(500), `  ${long(1_000)}  `),
      cited("https://d.example/", "", "   "),
      ...Array.from({ length: 30 }, (_, index) => cited(`https://e.example/${index}`)),
    ];
    await respond(CC, events, { timestamp: 7 });
    await settle();
    const [record] = entries() as { sources: { url: string; title?: string; text?: string }[] }[];
    expect(record!.sources).toHaveLength(20);
    expect(record!.sources.slice(0, 3)).toEqual([
      { url: "https://a.example/", title: "A", text: "first" },
      { url: `https://c.example/${long(2_000)}`, title: long(300), text: long(400) },
      { url: "https://d.example/" },
    ]);
    expect(record!.sources.at(-1)).toEqual({ url: "https://e.example/16" });
  });

  it("rebuilds the anthropic route's raw blocks, and keeps the sources of a reply whose blocks are over the bound", async () => {
    const { respond, settle, entries } = await bridge("full");
    await respond(ANTHROPIC, fixture("anthropic-web-search-20260209").events, { timestamp: 1 });
    await respond(ANTHROPIC, fixture("anthropic-web-search-20250305").events, { timestamp: 2 });
    const huge = [
      { type: "message_start", message: { content: [] } },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: {} },
      },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "text_delta", text: "y".repeat(PI_WEB_SEARCH_MAX_BLOCKS_BYTES) },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: {
          type: "citations_delta",
          citation: { url: "https://big.example/", title: "Big", cited_text: "quoted" },
        },
      },
      { type: "content_block_stop", index: 1 },
    ];
    await respond(ANTHROPIC, huge, { timestamp: 3 });
    await settle();
    const [dynamic, basic, overBound] = entries() as {
      sources: unknown[];
      blocks?: Record<string, unknown>[];
    }[];
    // 20260209 searched inside code execution and cited nothing (as in the S5 run): the search
    // results' URLs and titles are its sources, without their encrypted content.
    expect(dynamic!.sources).toEqual([
      { url: "https://www.npmjs.com/package/solid-js/v/0.20.0-beta.0", title: "solid-js - npm" },
      { url: "https://www.npmjs.com/package/solid-js/v/1.9.5", title: "solid-js - npm" },
    ]);
    expect(dynamic!.blocks!.map((block) => block.type)).toEqual([
      "server_tool_use",
      "server_tool_use",
      "web_search_tool_result",
      "code_execution_tool_result",
      "server_tool_use",
      "code_execution_tool_result",
      "text",
    ]);
    expect(dynamic!.blocks![0]).toMatchObject({
      name: "code_execution",
      input: {
        code: expect.stringContaining('web_search({"query": "solid-js npm latest version"})'),
      },
    });
    expect(dynamic!.blocks![6]!.text).toMatch(
      /^The latest released version of solid-js on npm is 1\.9\.15/u,
    );
    // 20250305: the citation is a source and stays on its block; Pi's empty text blocks are dropped.
    expect(basic!.sources).toEqual([
      expect.objectContaining({ url: "https://www.npmjs.com/package/solid-js/v/0.20.0-beta.0" }),
    ]);
    expect(basic!.blocks!.map((block) => block.type)).toEqual([
      "server_tool_use",
      "web_search_tool_result",
      "text",
      "text",
      "text",
    ]);
    expect(basic!.blocks![0]!.input).toEqual({ query: "solid-js npm latest version" });
    expect(basic!.blocks![3]!.citations).toHaveLength(1);
    expect(overBound).toEqual({
      v: 1,
      reply: 3,
      sources: [{ url: "https://big.example/", title: "Big", text: "quoted" }],
    });
  });

  it("takes an uncited reply's sources from its search results, bounded like citations; citations win", async () => {
    const { respond, settle, entries } = await bridge("full");
    const results = (items: unknown[]) => [
      { type: "message_start", message: { content: [] } },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: {} },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "web_search_tool_result",
          tool_use_id: "srvtoolu_1",
          content: items,
        },
      },
      { type: "content_block_stop", index: 1 },
    ];
    const result = (url: string, title?: string) => ({
      type: "web_search_result",
      url,
      title,
      encrypted_content: "opaque",
      page_age: null,
    });
    const many = [
      result("https://a.example/", "A"),
      result("https://a.example/", "A again"),
      result(`https://b.example/${"x".repeat(2_048)}`, "over the URL bound"),
      result("https://c.example/", "t".repeat(400)),
      { type: "web_search_result_error", error_code: "unavailable" },
      ...Array.from({ length: 30 }, (_, index) => result(`https://e.example/${index}`)),
    ];
    // OpenRouter's Messages stream (native search via `auto`) carries the same result block.
    await respond(MESSAGES, results(many), { timestamp: 1 });
    // A search whose result is an error object, not a list, has no sources.
    await respond(
      ANTHROPIC,
      results({ type: "web_search_tool_result_error", error_code: "max_uses_exceeded" } as never),
      { timestamp: 2 },
    );
    await settle();
    const [fromResults, failed] = entries() as {
      sources: { url: string; title?: string }[];
      blocks?: unknown[];
    }[];
    expect(fromResults!.sources).toHaveLength(20);
    expect(fromResults!.sources.slice(0, 3)).toEqual([
      { url: "https://a.example/", title: "A" },
      { url: "https://c.example/", title: "t".repeat(300) },
      { url: "https://e.example/0" },
    ]);
    expect(JSON.stringify(fromResults)).not.toContain("opaque");
    expect(failed!.sources).toEqual([]);
    expect(failed!.blocks).toHaveLength(2);
  });

  it("appends nothing before the settle, then the run's records before the settle record, in print mode too", async () => {
    const { respond, settle, log } = await bridge("full");
    await respond(CC, fixture("chat-completions-exa").events, { timestamp: 1 });
    await respond(CODEX, fixture("responses-codex").events, { timestamp: 2 });
    // An errored or aborted reply is not resent, so it keeps no record.
    await respond(CC, fixture("chat-completions-exa").events, {
      timestamp: 3,
      stopReason: "aborted",
    });
    expect(log).toEqual([]);
    await settle();
    expect(log.map((row) => [row.kind, row.type, (row.data as { reply?: number }).reply])).toEqual([
      ["entry", PI_WEB_SEARCH_CUSTOM_TYPE, 1],
      ["entry", PI_WEB_SEARCH_CUSTOM_TYPE, 2],
      ["message", PI_TURN_END_CUSTOM_TYPE, undefined],
    ]);
    // The next run starts with no records; print mode sends no settle record but keeps these.
    await respond(CODEX, fixture("responses-codex").events, { timestamp: 4 });
    await settle({ mode: "print" });
    expect(log.slice(3).map((row) => [row.kind, (row.data as { reply?: number }).reply])).toEqual([
      ["entry", 4],
    ]);
  });

  it("records nothing under allowlist", async () => {
    const { respond, settle, entries } = await bridge("allowlist");
    await respond(CC, fixture("chat-completions-exa").events, { timestamp: 1 });
    await settle();
    expect(entries()).toEqual([]);
  });

  /** A session whose branch is: question, searched answer (timestamp 10), its record, follow-up. */
  function searchedSession(record: unknown) {
    const manager = SessionManager.inMemory(tmpdir());
    manager.appendMessage({
      role: "user",
      content: "Which Solid version is current?",
      timestamp: 1,
    });
    const answer = manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "2.0.4" }],
      timestamp: 10,
    } as never);
    manager.appendCustomEntry(PI_WEB_SEARCH_CUSTOM_TYPE, record);
    manager.appendMessage({ role: "user", content: "Major or minor?", timestamp: 20 });
    return { manager, answer };
  }
  const AGENT_MESSAGES = [
    { role: "user", content: "Which Solid version is current?", timestamp: 1 },
    {
      role: "assistant",
      content: [{ type: "text", text: "2.0.4" }],
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      stopReason: "stop",
      timestamp: 10,
    },
    { role: "user", content: "Major or minor?", timestamp: 20 },
  ];
  const SOURCES = [
    { url: "https://www.npmjs.com/package/solid-js", title: "solid-js", text: "Version: 2.0.4" },
    { url: "https://github.com/solidjs/solid/releases/" },
  ];
  const NOTE = [
    PI_WEB_SEARCH_SOURCES_NOTE_HEAD,
    "- solid-js <https://www.npmjs.com/package/solid-js>: Version: 2.0.4",
    "- <https://github.com/solidjs/solid/releases/>",
  ].join("\n");
  const BLOCKS = [
    { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "solid-js" } },
    { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [] },
    { type: "text", text: "2.0.4" },
  ];

  it("resends a searched answer per route from the record on the current branch", async () => {
    const { manager } = searchedSession({ v: 1, reply: 10, sources: SOURCES, blocks: BLOCKS });
    const { transcript, request, context } = await bridge("full");
    await transcript(AGENT_MESSAGES);
    const user = (content: unknown) => ({ role: "user", content });
    // Chat Completions: Pi sends the answer as a string; the note follows it (probe src-cc-turn2).
    const cc = {
      messages: [user("q"), { role: "assistant", content: "2.0.4" }, user("Major or minor?")],
      tools: TOOLS,
    };
    expect(await request(cc, context(CC, { sessionManager: manager }))).toMatchObject({
      messages: [
        user("q"),
        { role: "assistant", content: `2.0.4\n\n${NOTE}` },
        user("Major or minor?"),
      ],
    });
    // Anthropic Messages via OpenRouter: a final text part (probe src-msg-turn2).
    const messages = {
      messages: [
        user([{ type: "text", text: "q" }]),
        { role: "assistant", content: [{ type: "text", text: "2.0.4" }] },
        { role: "system", content: "mid-conversation system message" },
        user([{ type: "text", text: "Major or minor?" }]),
      ],
    };
    expect(
      ((await request(messages, context(MESSAGES, { sessionManager: manager }))) as typeof messages)
        .messages[1],
    ).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "2.0.4" },
        { type: "text", text: NOTE },
      ],
    });
    // Anthropic API key: the stored blocks in place of Pi's text.
    expect(
      (
        (await request(
          messages,
          context(ANTHROPIC, { sessionManager: manager }),
        )) as typeof messages
      ).messages[1],
    ).toEqual({ role: "assistant", content: BLOCKS });
    // Responses routes: Codex accepted Pi's own replay (probe codex-drop); only the tool is added.
    const responses = { input: [user("q")], tools: TOOLS };
    expect(await request(responses, context(CODEX, { sessionManager: manager }))).toEqual({
      ...responses,
      tools: [...TOOLS, { type: "web_search" }],
    });
  });

  it("resends no blocks where the request declares no search tool; the sources note still goes", async () => {
    const { manager } = searchedSession({ v: 1, reply: 10, sources: SOURCES, blocks: BLOCKS });
    const { transcript, request, context } = await bridge("allowlist");
    await transcript(AGENT_MESSAGES);
    const messages = {
      messages: [
        { role: "user", content: "q" },
        { role: "assistant", content: "2.0.4" },
      ],
    };
    expect(
      await request(messages, context(ANTHROPIC, { sessionManager: manager })),
    ).toBeUndefined();
    expect(await request(messages, context(CC, { sessionManager: manager }))).toMatchObject({
      messages: [{ role: "user" }, { role: "assistant", content: `2.0.4\n\n${NOTE}` }],
    });
  });

  it("ignores a record on another branch, and a malformed one", async () => {
    const { manager, answer } = searchedSession({ v: 1, reply: 10, sources: SOURCES });
    const { transcript, request, context } = await bridge("full");
    await transcript(AGENT_MESSAGES);
    const payload = {
      messages: [
        { role: "user", content: "q" },
        { role: "assistant", content: "2.0.4" },
      ],
    };
    const leaf = manager.getLeafId()!;
    // Rewind to the answer itself: its record is now on a sibling branch.
    manager.branch(answer);
    manager.appendMessage({ role: "user", content: "Another follow-up", timestamp: 30 });
    expect(await request(payload, context(CC, { sessionManager: manager }))).toEqual({
      ...payload,
      tools: [{ type: "openrouter:web_search", parameters: { engine: "exa", max_uses: 5 } }],
    });
    // Back on the record's branch, it applies again.
    manager.branch(leaf);
    expect(await request(payload, context(CC, { sessionManager: manager }))).toMatchObject({
      messages: [{}, { content: `2.0.4\n\n${NOTE}` }],
    });
    for (const malformed of [
      { v: 2, reply: 10, sources: SOURCES },
      { v: 1, reply: "10", sources: SOURCES },
      { v: 1, reply: 10, sources: [{ url: 7 }] },
      { v: 1, reply: 10, sources: [{ url: "https://a.example/", title: "t".repeat(301) }] },
      { v: 1, reply: 10, sources: SOURCES, blocks: "not blocks" },
    ]) {
      const { manager: other } = searchedSession(malformed);
      const ccRequest = await request(
        payload,
        context({ ...CC, provider: "openrouter" }, { sessionManager: other }),
      );
      expect((ccRequest as typeof payload).messages[1]).toEqual({
        role: "assistant",
        content: "2.0.4",
      });
    }
  });

  it("resends a record of this run before the settle appended it", async () => {
    const { respond, transcript, request, context } = await bridge("full");
    // A reply that searched, then called a tool, in the same run.
    await respond(ANTHROPIC, fixture("anthropic-web-search-20250305").events, {
      timestamp: 10,
      stopReason: "toolUse",
    });
    await transcript(AGENT_MESSAGES);
    const payload = {
      messages: [
        { role: "user", content: "q" },
        { role: "assistant", content: [{ type: "text", text: "2.0.4" }] },
      ],
    };
    const sent = (await request(payload, context(ANTHROPIC))) as {
      messages: { content: { type: string }[] }[];
    };
    expect(sent.messages[1]!.content.map((block) => block.type)).toEqual([
      "server_tool_use",
      "web_search_tool_result",
      "text",
      "text",
      "text",
    ]);
  });

  it("replays blocks only to the model that wrote them; another model gets Pi's text", async () => {
    const { manager } = searchedSession({ v: 1, reply: 10, sources: SOURCES, blocks: BLOCKS });
    const { transcript, request, context } = await bridge("full");
    await transcript(AGENT_MESSAGES);
    const payload = {
      messages: [
        { role: "user", content: "q" },
        { role: "assistant", content: [{ type: "text", text: "2.0.4" }] },
      ],
    };
    const haiku = { ...ANTHROPIC, id: "claude-haiku-5-5" };
    expect(await request(payload, context(haiku, { sessionManager: manager }))).toEqual({
      ...payload,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }],
    });
  });

  it("treats a Claude sign-in token given as an API key, or an unreadable key, as a sign-in", async () => {
    const { request, context } = await bridge("full");
    const registry = (getProviderAuth: () => Promise<unknown>) => ({
      modelRegistry: { hasConfiguredAuth: () => true, getProviderAuth, isUsingOAuth: () => false },
    });
    for (const getProviderAuth of [
      async () => ({ auth: { apiKey: "sk-ant-oat01-abc" } }),
      async () => ({ auth: {} }),
      async () => undefined,
      async () => {
        throw new Error("no credential");
      },
    ])
      expect(
        await request({ tools: TOOLS }, context(ANTHROPIC, registry(getProviderAuth))),
      ).toBeUndefined();
    // Only the anthropic route reads the key.
    const read = vi.fn(async () => undefined);
    expect(await request({ tools: TOOLS }, context(CC, registry(read)))).toMatchObject({
      tools: [...TOOLS, { type: "openrouter:web_search" }],
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("drops unpaired surrogates from titles and quoted text and never splits a pair", async () => {
    const { respond, settle, entries } = await bridge("full");
    const cited = (url: string, title: string, content: string) => ({
      choices: [
        {
          index: 0,
          delta: { annotations: [{ type: "url_citation", url_citation: { url, title, content } }] },
        },
      ],
    });
    await respond(
      CC,
      [
        cited("https://a.example/", "A\uD83D B", `${"a".repeat(399)}😀tail`),
        cited("https://b.example/", "B\uDE00", `${"b".repeat(398)}😀tail`),
      ],
      { timestamp: 1 },
    );
    await settle();
    const [record] = entries() as { sources: { title: string; text: string }[] }[];
    expect(record!.sources).toEqual([
      { url: "https://a.example/", title: "A B", text: "a".repeat(399) },
      { url: "https://b.example/", title: "B", text: `${"b".repeat(398)}😀` },
    ]);
  });

  it("aligns Pi's replies with the messages pi-ai's converter sent, past an empty reply", async () => {
    const { manager } = searchedSession({ v: 1, reply: 10, sources: SOURCES });
    const { transcript, request, context } = await bridge("full");
    const model = {
      id: CC.id,
      name: CC.id,
      provider: "karst",
      api: "openai-completions",
      baseUrl: "https://openrouter.ai/api/v1",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 8_192,
    };
    const reply = (timestamp: number, content: unknown[], extra: object = {}) => ({
      role: "assistant",
      content,
      provider: "karst",
      api: "openai-completions",
      model: CC.id,
      stopReason: "stop",
      timestamp,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      ...extra,
    });
    const messages = [
      { role: "user", content: "Which Solid version is current?", timestamp: 1 },
      reply(10, [{ type: "text", text: "2.0.4" }]),
      { role: "user", content: "Anything else?", timestamp: 11 },
      // An empty reply, and thinking from another model: the converter sends neither.
      reply(12, []),
      reply(13, [{ type: "thinking", thinking: "hmm" }], { model: "other/model" }),
      { role: "user", content: "Major or minor?", timestamp: 20 },
      reply(30, [{ type: "text", text: "Patch." }]),
      { role: "user", content: "Thanks", timestamp: 31 },
    ];
    await transcript(messages);
    const { convertMessages } = await import("@earendil-works/pi-ai/api/openai-completions");
    const converted = convertMessages(model as never, { messages } as never, {} as never);
    expect(converted.filter((message) => message.role === "assistant")).toHaveLength(2);
    const payload = { model: CC.id, messages: converted };
    const sent = (await request(payload, context(CC, { sessionManager: manager }))) as {
      messages: { role: string; content: unknown }[];
    };
    expect(sent.messages.filter((message) => message.role === "assistant")).toEqual([
      { role: "assistant", content: `2.0.4\n\n${NOTE}` },
      { role: "assistant", content: "Patch." },
    ]);
    // A payload reply that matches none of Pi's (here a call id pi-ai rewrote for another model)
    // is left as it is; the searched answer after it still pairs.
    const rewritten = {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1_rewritten", type: "function", function: { name: "read" } }],
    };
    const searched = converted.findIndex((message) => message.role === "assistant");
    const unaligned = {
      messages: [...converted.slice(0, searched), rewritten, ...converted.slice(searched)],
    };
    const resent = (await request(unaligned, context(CC, { sessionManager: manager }))) as {
      messages: unknown[];
    };
    expect(resent.messages[searched]).toEqual(rewritten);
    expect(resent.messages[searched + 1]).toEqual({
      role: "assistant",
      content: `2.0.4\n\n${NOTE}`,
    });
  });

  it("puts the sources note before a Messages reply's tool calls, and keeps a URL inside its brackets", async () => {
    const odd = { url: "https://x.example/a b>\n\uD83Dc", title: "X" };
    const { manager } = searchedSession({ v: 1, reply: 10, sources: [...SOURCES, odd] });
    const { transcript, request, context } = await bridge("full");
    await transcript([
      AGENT_MESSAGES[0],
      {
        ...AGENT_MESSAGES[1],
        content: [
          { type: "text", text: "2.0.4" },
          { type: "toolCall", id: "toolu_1", name: "read_source", arguments: {} },
        ],
        stopReason: "toolUse",
      },
    ]);
    const call = { type: "tool_use", id: "toolu_1", name: "read_source", input: {} };
    const payload = {
      messages: [
        { role: "user", content: [{ type: "text", text: "q" }] },
        { role: "assistant", content: [{ type: "text", text: "2.0.4" }, call] },
      ],
    };
    const sent = (await request(payload, context(MESSAGES, { sessionManager: manager }))) as {
      messages: { content: unknown[] }[];
    };
    expect(sent.messages[1]!.content).toEqual([
      { type: "text", text: "2.0.4" },
      { type: "text", text: `${NOTE}\n- X <https://x.example/ab%3Ec>` },
      call,
    ]);
  });
});

describe("Karst output cap after an unaffordable request", () => {
  // Pi's `errorMessage` for OpenRouter's 402, as pi-ai writes it for each request format (the
  // Messages body as captured live, its key hash redacted).
  const said = (afford: number) =>
    `This request requires more credits, or fewer max_tokens. You requested up to 32000 tokens, ` +
    `but can only afford ${String(afford)}. To increase, visit ` +
    `https://openrouter.ai/workspaces/karst/keys/[key-hash-redacted] and adjust the key's total limit`;
  const messages402 = (afford: number) =>
    `402 ${JSON.stringify({
      type: "error",
      error: { type: "billing_error", message: said(afford), error_type: "payment_required" },
      request_id: "gen-1796053873-JyYMf9BGz41MPyC59kzt",
      metadata: { provider_name: null },
    })}`;
  const completions402 = (afford: number) =>
    `402: ${JSON.stringify({ code: 402, message: said(afford), metadata: { provider_name: null } })}`;
  const MESSAGES = {
    provider: "karst",
    api: "anthropic-messages",
    id: "anthropic/claude-sonnet-5.5",
  };
  const COMPLETIONS = { provider: "karst", api: "openai-completions", id: "openai/gpt-6.1-terra" };
  type Model = typeof MESSAGES;
  const prompt = { role: "user", content: [{ type: "text", text: "build it" }], timestamp: 1 };
  // The hidden message `karst_retry` starts its run with (`KARST_RETRY_CUSTOM_TYPE`).
  const retry = { role: "custom", customType: "karst-key-retry", content: [], display: false };

  async function bridge() {
    const pi = fakePi();
    createAgentPiMcpExtension({ loadConfig: async () => config(), connect: async () => client() })(
      pi,
    );
    await pi.handlers.get("session_start")!();
    return {
      /** One request: Pi's context for it (`context_with_system`), then its payload. */
      request: async (payload: unknown, model: Model, messages: readonly unknown[]) => {
        await pi.handlers.get("context_with_system")!({ messages });
        return pi.handlers.get("before_provider_request")!({ payload }, { model });
      },
      /** A failed reply on `model`. */
      fail: (model: Model, errorMessage: string, provider = model.provider) =>
        pi.handlers.get("message_end")!({
          message: {
            role: "assistant",
            provider,
            model: model.id,
            stopReason: "error",
            errorMessage,
          },
        }),
    };
  }

  it.each([
    ["Messages", MESSAGES, messages402, "max_tokens"],
    ["Chat Completions", COMPLETIONS, completions402, "max_completion_tokens"],
  ] as const)("lowers the %s retry's own request only", async (_label, model, error, field) => {
    const { request, fail } = await bridge();
    await fail(model, error(9_500));
    // 90% of what the key can afford, for the re-run's request.
    expect(await request({ [field]: 32_000, messages: [] }, model, [prompt, retry])).toEqual({
      [field]: 8_550,
      messages: [],
    });
    // Pi's own retry of the re-run (its failed attempt left the context) is capped too.
    expect(await request({ [field]: 32_000 }, model, [prompt, retry])).toEqual({ [field]: 8_550 });
    // The re-run's next request, after a tool call, is not, and the cap is gone.
    const tool = [prompt, retry, { role: "assistant", content: [] }, { role: "toolResult" }];
    expect(await request({ [field]: 32_000 }, model, tool)).toBeUndefined();
    expect(await request({ [field]: 32_000 }, model, [prompt, retry])).toBeUndefined();
  });

  it("drops the cap on a new prompt's request", async () => {
    const { request, fail } = await bridge();
    await fail(MESSAGES, messages402(9_500));
    expect(await request({ max_tokens: 32_000 }, MESSAGES, [prompt])).toBeUndefined();
    expect(await request({ max_tokens: 32_000 }, MESSAGES, [prompt, retry])).toBeUndefined();
  });

  it("drops the cap across a model switch", async () => {
    const { request, fail } = await bridge();
    await fail(MESSAGES, messages402(9_500));
    const haiku = { ...MESSAGES, id: "anthropic/claude-haiku-5.5" };
    expect(await request({ max_tokens: 32_000 }, haiku, [prompt, retry])).toBeUndefined();
    expect(await request({ max_tokens: 32_000 }, MESSAGES, [prompt, retry])).toBeUndefined();
    await fail(MESSAGES, messages402(9_500));
    const anthropic = { provider: "anthropic", api: "anthropic-messages", id: MESSAGES.id };
    expect(await request({ max_tokens: 32_000 }, anthropic, [prompt, retry])).toBeUndefined();
    expect(await request({ max_tokens: 32_000 }, MESSAGES, [prompt, retry])).toBeUndefined();
  });

  it("keeps a cap already below the affordable one", async () => {
    const { request, fail } = await bridge();
    await fail(MESSAGES, messages402(9_500));
    expect(await request({ max_tokens: 4_000 }, MESSAGES, [prompt, retry])).toBeUndefined();
  });

  it("leaves requests alone after other errors, other providers and exhausted keys", async () => {
    const { request, fail } = await bridge();
    const exhausted = `403: ${JSON.stringify({
      code: 403,
      message: "Key limit exceeded (total limit).",
      metadata: { limit_source: "openrouter_key_limit" },
    })}`;
    for (const [errorMessage, provider] of [
      [completions402(9_500), "openrouter"],
      [exhausted, "karst"],
      // Below the floor the key counts as exhausted: Helm switches keys instead.
      [messages402(500), "karst"],
      ["503 overloaded", "karst"],
    ] as const) {
      await fail(MESSAGES, errorMessage, provider);
      expect(
        await request({ max_tokens: 32_000 }, MESSAGES, [prompt, retry]),
        errorMessage,
      ).toBeUndefined();
    }
  });
});
