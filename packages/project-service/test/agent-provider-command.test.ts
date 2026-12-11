import { listedToolSpecsV1 } from "@karst/authoring-surface/diagnostic-guide";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import {
  FINAL_PATCH_AGENT_TOOL_NAMES,
  FINAL_PATCH_AGENT_TOOL_SPECS,
} from "../../cli/test/final-agent-tool-fixture.js";

import {
  ownAgentMcpClientConfigV1,
  PI_PRODUCT_AMBIENT_DENIALS,
  ProviderCommandError,
  buildProviderCommand,
  composeProviderEnvironment,
  materializeProviderConfiguration,
  providerEnvironmentAllowance,
  PINNED_PI_PREFLIGHT,
  PINNED_PI_VERSION,
  nodeProbeProviderHelp,
  nodeProviderConfigurationFiles,
  nodePinnedPiCliPath,
  nodeProviderProcess,
  piSourceRecoveryRecordPath,
  piSourceRecoverySessionRecordPath,
  preflightProviderClient,
  prepareProviderConfiguration,
  providerTransportAllowlist,
  removeProviderConfiguration,
  resolveProviderSelection,
  type ProviderConfigurationPort,
} from "@karst/project-service/agent-provider";
import {
  AGENT_PI_MCP_BRIDGE_SCHEMA,
  assertPiMcpBridgeToolParity,
  ownPiMcpBridgeConfig,
} from "../../cli/src/project/pi-mcp-extension.js";

const projectAuthoringToolSpecsV1 = () => FINAL_PATCH_AGENT_TOOL_SPECS;
const PROJECT_AUTHORING_TOOL_NAMES_V1 = FINAL_PATCH_AGENT_TOOL_NAMES;
const CANONICAL_TOOLS = projectAuthoringToolSpecsV1();
const CANONICAL_NAMES = CANONICAL_TOOLS.map(({ name }) => name);

const CLAUDE_HELP = [
  '--tools <tools...> Use "" to disable all',
  "--strict-mcp-config",
  "--mcp-config <configs...>",
  "--allowedTools",
  "--system-prompt[-file]",
  "--model <model>",
  "--effort <level>",
  "--continue",
  "--resume",
  "--settings <file-or-json>",
].join("\n");

const CLAUDE_SETTINGS = "/workspace/.karst/tmp/agent/claude-settings.json";
const PROMPT_FILE = "/workspace/.karst/tmp/agent/L/system-prompt.md";

const probe = (help: string) => ({
  async help() {
    return help;
  },
});

class RecordingConfigurationPort implements ProviderConfigurationPort {
  readonly directories: { readonly path: string; readonly mode: number }[] = [];
  readonly files: { readonly path: string; readonly content: string; readonly mode: number }[] = [];
  readonly removed: string[] = [];

  async ensureDirectory(path: string, mode: number): Promise<void> {
    this.directories.push({ path, mode });
  }

  async replaceFile(path: string, content: string, mode: number): Promise<void> {
    this.files.push({ path, content, mode });
  }

  async removeDirectory(path: string): Promise<void> {
    this.removed.push(path);
  }
}

const CLIENT = Object.freeze({
  socketPath: "/tmp/project/.karst/sockets/agent.sock",
  credential: "one-use-credential",
});
const PROXY = Object.freeze({
  command: "/usr/bin/node",
  args: Object.freeze(["/opt/karst/agent-mcp-proxy-main.js"]),
});

function replaceOnlyRoster(metadata: Readonly<Record<string, unknown>> | undefined) {
  return Object.freeze([
    Object.freeze({
      name: "get_guidance",
      description: "Explain a topic.",
      inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
    }),
    Object.freeze({
      name: "rewrite_file",
      description: "Replace one source file.",
      inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
      ...(metadata === undefined ? {} : { privateBridgeMetadata: metadata }),
    }),
  ]);
}

describe("Pi source recovery paths", () => {
  it("derives a stable private path from each trusted session key", () => {
    const legacyPath = piSourceRecoveryRecordPath("/project/.karst/tmp/agent");
    const first = piSourceRecoverySessionRecordPath(legacyPath, "session-a");
    expect(piSourceRecoverySessionRecordPath(legacyPath, "session-a")).toBe(first);
    expect(piSourceRecoverySessionRecordPath(legacyPath, "session-b")).not.toBe(first);
    expect(first).toMatch(
      /^\/project\/\.karst\/tmp\/agent\/source-mutation-recovery\.[0-9a-f]{64}\.json$/u,
    );
    expect(first).not.toContain("session-a");
  });

  it.each([
    ["", "session-a"],
    ["/project/recovery.json", ""],
    ["/project/recovery.json", "bad\0session"],
  ])("refuses an invalid recovery owner", (path, sessionKey) => {
    expect(() => piSourceRecoverySessionRecordPath(path, sessionKey)).toThrow();
  });
});

describe("product provider selection", () => {
  it("defaults to Pi with OpenAI Codex Terra and medium thinking without observed defaults", () => {
    expect(resolveProviderSelection()).toEqual({
      harness: "pi",
      model: "openai-codex/gpt-6.1-terra",
      reasoning: "medium",
    });
    expect(
      resolveProviderSelection({}, { model: "anthropic/claude-sonnet-5-5", reasoning: "medium" }),
    ).toEqual({ harness: "pi", model: "anthropic/claude-sonnet-5-5", reasoning: "medium" });
    expect(resolveProviderSelection({ harness: "claude" })).toEqual({
      harness: "claude",
      model: "sonnet",
      reasoning: "medium",
    });
  });

  it("preserves explicit model and reasoning overrides", () => {
    expect(
      resolveProviderSelection({
        harness: "pi",
        model: "xai/grok-4.5-fast",
        reasoning: "high",
      }),
    ).toEqual({
      harness: "pi",
      model: "xai/grok-4.5-fast",
      reasoning: "high",
    });
  });

  it("maps a missing Claude executable's probe to client-missing", async () => {
    await expect(nodeProbeProviderHelp("/nonexistent/karst-test-claude")).rejects.toMatchObject({
      reason: "client-missing",
    });
  });

  it.each([
    { harness: "unknown" },
    { harness: "claude", model: "" },
    { harness: "claude", model: "sonnet\0host" },
    { harness: "pi", reasoning: "   " },
    { harness: "pi", reasoning: "med\0ium" },
  ])("refuses an invalid provider selection %#", (selection) => {
    expect(() => resolveProviderSelection(selection)).toThrow(ProviderCommandError);
  });
});

describe("interactive provider command", () => {
  it.each(["direct", "codemode", "codemode-discovery"] as const)(
    "admits only the selected Pi helpers for %s and preserves MCP configuration parity",
    async (profile) => {
      const selection = resolveProviderSelection({ harness: "pi" });
      const preflight = PINNED_PI_PREFLIGHT;
      const prepared = prepareProviderConfiguration({
        configDirectory: "/workspace/config",
        client: CLIENT,
        proxy: PROXY,
        systemPrompt: "PROMPT",
        selection,
        tools: CANONICAL_TOOLS,
      });
      const config = ownPiMcpBridgeConfig(
        JSON.parse(prepared.files.find((file) => file.path === prepared.mcpConfigPath)!.content),
        AGENT_PI_MCP_BRIDGE_SCHEMA,
      );
      expect(config.expectedTools.map((tool) => tool.outputSchema)).toEqual(
        CANONICAL_TOOLS.map((tool) => tool.outputSchema),
      );
      expect(() =>
        assertPiMcpBridgeToolParity(
          config.expectedTools,
          listedToolSpecsV1(
            CANONICAL_TOOLS.map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
              outputSchema: tool.outputSchema,
            })),
          ),
        ),
      ).not.toThrow();
      const command = buildProviderCommand({
        selection,
        preflight,
        workspace: "/workspace",
        systemPromptPath: PROMPT_FILE,
        mcpConfigPath: prepared.mcpConfigPath,
        tools: CANONICAL_TOOLS,
        piExtensionPath: "/extension.js",
        piPresentationProfile: profile,
      });
      const helpers = profile === "direct" ? [] : ["codemode"];
      expect(command.argv[command.argv.indexOf("--tools") + 1]).toBe(
        [...CANONICAL_NAMES, ...helpers].join(","),
      );
      // A grouped tool (its manifest metadata names its group) adds the Pi loader to the allowlist.
      const grouped = buildProviderCommand({
        selection,
        preflight,
        workspace: "/workspace",
        systemPromptPath: PROMPT_FILE,
        mcpConfigPath: prepared.mcpConfigPath,
        tools: [
          {
            name: "read_history",
            description: "History",
            inputSchema: { type: "object" },
            privateBridgeMetadata: { "io.karst/tool-group": "history" },
          },
        ],
        piExtensionPath: "/extension.js",
        piPresentationProfile: profile,
      });
      expect(grouped.argv[grouped.argv.indexOf("--tools") + 1]).toBe(
        ["read_history", ...helpers, "load_tools"].join(","),
      );
      expect(command.environmentOverlay.KARST_PI_PRESENTATION_PROFILE).toBe(profile);
      const program = buildProviderCommand({
        selection,
        preflight,
        workspace: "/workspace",
        systemPromptPath: PROMPT_FILE,
        mcpConfigPath: prepared.mcpConfigPath,
        tools: [
          { name: "submit_program", description: "Program", inputSchema: { type: "object" } },
        ],
        piExtensionPath: "/extension.js",
        piPresentationProfile: profile,
      });
      expect(program.argv[program.argv.indexOf("--tools") + 1]).toBe("submit_program");
      expect(program.environmentOverlay.KARST_PI_PRESENTATION_PROFILE).toBe("direct");
    },
  );

  it("admits update_plan and tells the bridge to register it exactly when the launch grants it", () => {
    const selection = resolveProviderSelection({ harness: "pi" });
    for (const piPlanTool of [true, false]) {
      const prepared = prepareProviderConfiguration({
        configDirectory: "/workspace/config",
        client: CLIENT,
        proxy: PROXY,
        systemPrompt: "PROMPT",
        selection,
        tools: CANONICAL_TOOLS,
        piPlanTool,
      });
      const config = ownPiMcpBridgeConfig(
        JSON.parse(prepared.files.find((file) => file.path === prepared.mcpConfigPath)!.content),
        AGENT_PI_MCP_BRIDGE_SCHEMA,
      );
      expect(config.planTool).toBe(piPlanTool ? true : undefined);
      const command = buildProviderCommand({
        selection,
        preflight: PINNED_PI_PREFLIGHT,
        workspace: "/workspace",
        systemPromptPath: PROMPT_FILE,
        mcpConfigPath: prepared.mcpConfigPath,
        tools: CANONICAL_TOOLS,
        piExtensionPath: "/extension.js",
        piPlanTool,
      });
      expect(command.argv[command.argv.indexOf("--tools") + 1]).toBe(
        [...CANONICAL_NAMES, ...(piPlanTool ? ["update_plan"] : [])].join(","),
      );
    }
  });

  it("tells the Pi bridge the grant's agent network when the launch passes one", () => {
    for (const piAgentNetwork of ["full", "allowlist", undefined] as const) {
      const prepared = prepareProviderConfiguration({
        configDirectory: "/workspace/config",
        client: CLIENT,
        proxy: PROXY,
        systemPrompt: "PROMPT",
        selection: resolveProviderSelection({ harness: "pi" }),
        tools: CANONICAL_TOOLS,
        ...(piAgentNetwork === undefined ? {} : { piAgentNetwork }),
      });
      const config = ownPiMcpBridgeConfig(
        JSON.parse(prepared.files.find((file) => file.path === prepared.mcpConfigPath)!.content),
        AGENT_PI_MCP_BRIDGE_SCHEMA,
      );
      expect(config.agentNetwork).toBe(piAgentNetwork);
    }
  });

  it("names the proxy's descriptor for a Pi launch without a proxy process; Claude needs one", () => {
    const prepared = prepareProviderConfiguration({
      configDirectory: "/workspace/config",
      launchId: "l1",
      client: CLIENT,
      systemPrompt: "PROMPT",
      selection: resolveProviderSelection({ harness: "pi" }),
      tools: CANONICAL_TOOLS,
    });
    const config = ownPiMcpBridgeConfig(
      JSON.parse(prepared.files.find((file) => file.path === prepared.mcpConfigPath)!.content),
      AGENT_PI_MCP_BRIDGE_SCHEMA,
    );
    expect(config.server).toBeUndefined();
    expect(config.agentClientPath).toBe("/workspace/config/l1/mcp-client.json");
    // The in-process proxy reads the same owner-only descriptor a proxy process read.
    expect(
      JSON.parse(prepared.files.find((file) => file.path === config.agentClientPath)!.content),
    ).toEqual({ ...CLIENT, invocationOwner: "forwarded" });
    expect(() =>
      prepareProviderConfiguration({
        configDirectory: "/workspace/config",
        client: CLIENT,
        systemPrompt: "PROMPT",
        selection: resolveProviderSelection({ harness: "claude" }),
        tools: CANONICAL_TOOLS,
      }),
    ).toThrow(ProviderCommandError);
  });

  it.each([null, [], "invalid"])(
    "refuses malformed output schema %j before launch",
    (outputSchema) => {
      const tools = [{ ...CANONICAL_TOOLS[0]!, outputSchema }] as unknown as typeof CANONICAL_TOOLS;
      expect(() =>
        prepareProviderConfiguration({
          configDirectory: "/workspace/config",
          client: CLIENT,
          proxy: PROXY,
          systemPrompt: "PROMPT",
          selection: resolveProviderSelection({ harness: "pi" }),
          tools,
        }),
      ).toThrow(expect.objectContaining({ reason: "invalid-tool-roster" }));
    },
  );

  it("derives the Claude allowlist from the attached canonical roster, with transport-only MCP prefixes", async () => {
    expect(CANONICAL_NAMES).toEqual([...PROJECT_AUTHORING_TOOL_NAMES_V1]);
    const selection = resolveProviderSelection({ harness: "claude" });
    const preflight = await preflightProviderClient(selection, probe(CLAUDE_HELP));
    const command = buildProviderCommand({
      selection,
      preflight,
      workspace: "/workspace",
      systemPromptPath: PROMPT_FILE,
      mcpConfigPath: "/workspace/.karst/tmp/agent/claude-mcp.json",
      claudeSettingsPath: CLAUDE_SETTINGS,
      tools: CANONICAL_TOOLS,
    });

    expect(command).toEqual({
      harness: "claude",
      argv: [
        "--tools",
        "",
        "--strict-mcp-config",
        "--mcp-config",
        "/workspace/.karst/tmp/agent/claude-mcp.json",
        "--allowedTools",
        providerTransportAllowlist("claude", CANONICAL_NAMES),
        "--system-prompt-file",
        PROMPT_FILE,
        "--model",
        "sonnet",
        "--effort",
        "medium",
        "--settings",
        CLAUDE_SETTINGS,
      ],
      cwd: "/workspace",
      environmentOverlay: {},
    });
    expect(command.argv[6]).toBe(CANONICAL_NAMES.map((name) => `mcp__karst__${name}`).join(","));
    expect(command.argv).not.toEqual(
      expect.arrayContaining([
        "--print",
        "--output-format",
        "--verbose",
        "--no-session-persistence",
      ]),
    );
  });

  it("passes Claude's web tools to --tools and --allowedTools only when asked; Pi is unchanged", async () => {
    const build = async (harness: "claude" | "pi", claudeWebTools?: boolean) => {
      const selection = resolveProviderSelection({ harness });
      return buildProviderCommand({
        selection,
        preflight: await preflightProviderClient(selection, probe(CLAUDE_HELP)),
        workspace: "/workspace",
        systemPromptPath: PROMPT_FILE,
        mcpConfigPath: "/workspace/.karst/tmp/agent/mcp.json",
        claudeSettingsPath: CLAUDE_SETTINGS,
        piExtensionPath: "/opt/karst/pi-mcp-extension.js",
        tools: CANONICAL_TOOLS,
        ...(claudeWebTools === undefined ? {} : { claudeWebTools }),
      });
    };
    const transport = providerTransportAllowlist("claude", CANONICAL_NAMES);

    const off = (await build("claude")).argv;
    expect(off.slice(0, 2)).toEqual(["--tools", ""]);
    expect(off[off.indexOf("--allowedTools") + 1]).toBe(transport);
    expect((await build("claude", false)).argv).toEqual(off);

    // Only the two web-tool arguments differ.
    const expected = [...off];
    expected[1] = "WebFetch,WebSearch";
    expected[expected.indexOf("--allowedTools") + 1] = `${transport},WebFetch,WebSearch`;
    expect((await build("claude", true)).argv).toEqual(expected);

    expect((await build("pi", true)).argv).toEqual((await build("pi")).argv);
  });

  it("renders the interactive Pi fixture with only the selected bridge and attached tools", async () => {
    const selection = resolveProviderSelection({ harness: "pi" });
    const preflight = PINNED_PI_PREFLIGHT;
    const command = buildProviderCommand({
      selection,
      preflight,
      workspace: "/workspace",
      systemPromptPath: PROMPT_FILE,
      mcpConfigPath: "/workspace/.karst/tmp/agent/pi-mcp-bridge.json",
      claudeSettingsPath: CLAUDE_SETTINGS,
      tools: CANONICAL_TOOLS,
      piExtensionPath: "/opt/karst/pi-mcp-extension.js",
      initialPrompt: "Build the user's product",
    });

    expect(command).toEqual({
      harness: "pi",
      argv: [
        "--no-builtin-tools",
        "--no-extensions",
        "--extension",
        "/opt/karst/pi-mcp-extension.js",
        "--tools",
        providerTransportAllowlist("pi", CANONICAL_NAMES),
        "--system-prompt",
        PROMPT_FILE,
        "--model",
        "openai-codex/gpt-6.1-terra",
        "--thinking",
        "medium",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-approve",
        "Build the user's product",
      ],
      cwd: "/workspace",
      environmentOverlay: {
        KARST_PI_MCP_CONFIG: "/workspace/.karst/tmp/agent/pi-mcp-bridge.json",
      },
    });
  });

  it.each([{ harness: "pi" as const, session: "continue" as const, flag: "--continue" }])(
    "passes $session session selection to $harness",
    ({ harness, session, flag }) => {
      const selection = resolveProviderSelection({ harness });
      const preflight = PINNED_PI_PREFLIGHT;
      const command = buildProviderCommand({
        selection,
        preflight,
        workspace: "/workspace",
        systemPromptPath: PROMPT_FILE,
        mcpConfigPath: `/workspace/.karst/tmp/agent/${harness}-mcp.json`,
        claudeSettingsPath: CLAUDE_SETTINGS,
        tools: CANONICAL_TOOLS,
        piExtensionPath: harness === "pi" ? "/opt/karst/pi-mcp-extension.js" : undefined,
        session,
      });
      expect(command.argv).toContain(flag);
    },
  );

  it("passes only an exact claimed Claude UUID to --resume", async () => {
    const selection = resolveProviderSelection({ harness: "claude" });
    const preflight = await preflightProviderClient(selection, probe(CLAUDE_HELP));
    const input = {
      selection,
      preflight,
      workspace: "/workspace",
      systemPromptPath: PROMPT_FILE,
      mcpConfigPath: "/workspace/claude-mcp.json",
      claudeSettingsPath: CLAUDE_SETTINGS,
      tools: CANONICAL_TOOLS,
    };
    const id = "11111111-1111-4111-8111-111111111111";
    expect(buildProviderCommand({ ...input, claudeSessionId: id }).argv.slice(-2)).toEqual([
      "--resume",
      id,
    ]);
    expect(() => buildProviderCommand({ ...input, session: "continue" })).toThrow();
    expect(() => buildProviderCommand({ ...input, session: "resume" })).toThrow();
    expect(() => buildProviderCommand({ ...input, claudeSessionId: "foreign" })).toThrow();
  });

  it("passes the project store and an exact claimed Pi session to terminal launches without requiring RPC mode", async () => {
    const selection = resolveProviderSelection({ harness: "pi" });
    const preflight = PINNED_PI_PREFLIGHT;
    const input = {
      selection,
      preflight,
      workspace: "/workspace",
      systemPromptPath: PROMPT_FILE,
      mcpConfigPath: "/workspace/.karst/tmp/agent/pi-mcp-bridge.json",
      tools: CANONICAL_TOOLS,
      piExtensionPath: "/opt/karst/pi-mcp-extension.js",
      piSessionDirectory: "/workspace/.karst/state/conversations",
    };
    // A new terminal session names only the store; Pi mints its id.
    expect(buildProviderCommand(input).argv.slice(-2)).toEqual([
      "--session-dir",
      "/workspace/.karst/state/conversations",
    ]);
    expect(buildProviderCommand({ ...input, piSessionId: "4f1c-dev" }).argv.slice(-4)).toEqual([
      "--session-id",
      "4f1c-dev",
      "--session-dir",
      "/workspace/.karst/state/conversations",
    ]);
    expect(() =>
      buildProviderCommand({ ...input, piSessionId: "4f1c-dev", session: "continue" }),
    ).toThrow();
    expect(() =>
      buildProviderCommand({ ...input, piSessionId: "4f1c-dev", session: "resume" }),
    ).toThrow();
    // A terminal resume names the exact existing file, so Pi exits rather than creating a session.
    const file = "/workspace/.karst/state/conversations/2026_4f1c-dev.jsonl";
    expect(buildProviderCommand({ ...input, piSessionPath: file }).argv.slice(-4)).toEqual([
      "--session",
      file,
      "--session-dir",
      "/workspace/.karst/state/conversations",
    ]);
    expect(() =>
      buildProviderCommand({ ...input, piSessionPath: file, piSessionId: "4f1c-dev" }),
    ).toThrow();
    expect(() => buildProviderCommand({ ...input, piSessionPath: "" })).toThrow();
    expect(() =>
      buildProviderCommand({ ...input, piSessionDirectory: undefined, piSessionPath: file }),
    ).toThrow();
  });

  it("appends Pi's RPC spelling for an RPC launch and refuses argv prompts", () => {
    const selection = resolveProviderSelection({ harness: "pi" });
    const preflight = PINNED_PI_PREFLIGHT;
    const rpc = true;
    const input = {
      selection,
      preflight,
      workspace: "/workspace",
      systemPromptPath: PROMPT_FILE,
      mcpConfigPath: "/workspace/.karst/tmp/agent/pi-mcp-bridge.json",
      tools: CANONICAL_TOOLS,
      piExtensionPath: "/opt/karst/pi-mcp-extension.js",
    };
    const command = buildProviderCommand({ ...input, rpc });
    expect(command.argv.slice(-2)).toEqual(["--mode", "rpc"]);
    // Every service launch opens or creates one exact id inside the project store.
    expect(
      buildProviderCommand({
        ...input,
        rpc,
        piSessionId: "4f1c-program",
        piSessionDirectory: "/private/conversations",
      }).argv.slice(-6),
    ).toEqual([
      "--mode",
      "rpc",
      "--session-id",
      "4f1c-program",
      "--session-dir",
      "/private/conversations",
    ]);
    expect(() =>
      buildProviderCommand({
        ...input,
        rpc,
        piSessionId: "../escape",
        piSessionDirectory: "/private/conversations",
      }),
    ).toThrow();
    expect(() => buildProviderCommand({ ...input, rpc, piSessionId: "id" })).toThrow();
    expect(() =>
      buildProviderCommand({
        ...input,
        rpc,
        piSessionId: "id",
        piSessionDirectory: "/private/conversations",
        session: "continue",
      }),
    ).toThrow();
    expect(() =>
      buildProviderCommand({ ...input, rpc, piSessionDirectory: "relative/dir" }),
    ).toThrow();
    expect(command.argv.slice(0, -2)).toEqual(buildProviderCommand(input).argv);
    // The native Pi Worker reads the same launch as values; a non-RPC launch has none.
    expect(
      buildProviderCommand({
        ...input,
        rpc,
        piPresentationProfile: "codemode",
        piSessionId: "4f1c-program",
        piSessionDirectory: "/private/conversations",
      }).piRpcSession,
    ).toEqual({
      model: selection.model,
      thinking: selection.reasoning,
      systemPromptPath: PROMPT_FILE,
      tools: [...CANONICAL_TOOLS.map(({ name }) => name), "codemode"],
      extensionPath: "/opt/karst/pi-mcp-extension.js",
      mcpConfigPath: "/workspace/.karst/tmp/agent/pi-mcp-bridge.json",
      presentationProfile: "codemode",
      sessionId: "4f1c-program",
      sessionDirectory: "/private/conversations",
    });
    expect(buildProviderCommand(input).piRpcSession).toBeUndefined();
    expect(() => buildProviderCommand({ ...input, rpc, initialPrompt: "hello" })).toThrow(
      expect.objectContaining({ reason: "invalid-command-input" }),
    );
  });

  it("allows Claude to serve private bridge metadata", async () => {
    const tools = replaceOnlyRoster(
      Object.freeze({
        "io.example/unrelated": Object.freeze({ note: "not source-authoring" }),
      }),
    );
    const selection = resolveProviderSelection({ harness: "claude" });
    const preflight = await preflightProviderClient(selection, probe(CLAUDE_HELP));
    const command = buildProviderCommand({
      selection,
      preflight,
      workspace: "/workspace",
      systemPromptPath: PROMPT_FILE,
      mcpConfigPath: "/workspace/.karst/tmp/agent/claude-mcp.json",
      claudeSettingsPath: CLAUDE_SETTINGS,
      tools,
    });
    expect(command.argv).toContain(
      providerTransportAllowlist(
        "claude",
        tools.map(({ name }) => name),
      ),
    );
  });

  it("denies Pi every ambient prompt source the tool allowlist cannot reach", async () => {
    const selection = resolveProviderSelection({ harness: "pi" });
    const preflight = PINNED_PI_PREFLIGHT;
    const command = buildProviderCommand({
      selection,
      preflight,
      workspace: "/workspaces/app",
      systemPromptPath: PROMPT_FILE,
      mcpConfigPath: "/workspaces/app/.karst/tmp/agent/pi-mcp-bridge.json",
      claudeSettingsPath: CLAUDE_SETTINGS,
      tools: CANONICAL_TOOLS,
      piExtensionPath: "/opt/karst/pi-mcp-extension.js",
    });

    expect(command.argv).toEqual(expect.arrayContaining([...PI_PRODUCT_AMBIENT_DENIALS]));
    expect(command.cwd).toBe("/workspaces/app");
  });

  it("refuses a Claude CLI that no longer advertises a capability", async () => {
    const selection = resolveProviderSelection({ harness: "claude" });
    await expect(
      preflightProviderClient(selection, probe(CLAUDE_HELP.replace("--strict-mcp-config", ""))),
    ).rejects.toMatchObject({ reason: "capability-unsupported" });
  });

  it("proves the pinned Pi without probing it", async () => {
    const selection = resolveProviderSelection({ harness: "pi" });
    const never = {
      async help(): Promise<string> {
        throw new Error("the pinned Pi is never probed");
      },
    };
    await expect(preflightProviderClient(selection, never)).resolves.toBe(PINNED_PI_PREFLIGHT);
  });

  it("launches the pinned Pi under this Node and Claude from PATH", async () => {
    const pi = nodeProviderProcess({ harness: "pi", argv: ["--mode", "rpc"] });
    expect(pi.file).toBe(process.execPath);
    expect(pi.args.slice(1)).toEqual(["--mode", "rpc"]);
    // Pi's own command, which enables Node's compile cache before it runs `cli-runtime.js`.
    const cli = pi.args[0]!;
    expect(cli).toMatch(/\/@earendil-works\/pi-coding-agent\/dist\/bundle\/cli\.js$/u);
    expect((await stat(cli)).isFile()).toBe(true);
    // The installed package is the version the constant proof is for, and both manifests pin it.
    const installed = JSON.parse(
      await readFile(join(dirname(cli), "../../package.json"), "utf8"),
    ) as { version: string };
    expect(installed.version).toBe(PINNED_PI_VERSION);
    for (const manifest of ["../package.json", "../../cli/package.json"]) {
      const pinned = JSON.parse(
        await readFile(fileURLToPath(new URL(manifest, import.meta.url)), "utf8"),
      ) as { dependencies: Record<string, string> };
      expect(pinned.dependencies["@earendil-works/pi-coding-agent"]).toBe(PINNED_PI_VERSION);
    }
    expect(nodeProviderProcess({ harness: "claude", argv: ["--model", "sonnet"] })).toEqual({
      file: "claude",
      args: ["--model", "sonnet"],
    });
  });

  it("reports a damaged pinned Pi install as client-missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-pinned-pi-"));
    try {
      const main = pathToFileURL(join(root, "dist/index.js")).href;
      const missing = { reason: "client-missing" };
      expect(() => nodePinnedPiCliPath(main)).toThrow(expect.objectContaining(missing));
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ version: "0.0.1", bin: { pi: "dist/bundle/cli.js" } }),
      );
      expect(() => nodePinnedPiCliPath(main)).toThrow(expect.objectContaining(missing));
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ version: PINNED_PI_VERSION, bin: { pi: "dist/bundle/cli.js" } }),
      );
      expect(() => nodePinnedPiCliPath(main)).toThrow(expect.objectContaining(missing));
      await mkdir(join(root, "dist/bundle"), { recursive: true });
      await writeFile(join(root, "dist/bundle/cli.js"), "");
      expect(nodePinnedPiCliPath(main)).toBe(join(root, "dist/bundle/cli.js"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("hands the provider an allowlisted environment, not the operator's shell", () => {
    const composed = composeProviderEnvironment({
      harness: "pi",
      ambient: {
        HOME: "/home/operator",
        PATH: "/usr/bin",
        TERM: "xterm-256color",
        XAI_API_KEY: "xai-live",
        KARST_PI_BUFFER_ANTHROPIC_TOOL_INPUT: "1",
        PI_CODING_AGENT_DIR: "/home/operator/.pi/agent",
        GITHUB_TOKEN: "ghp_live",
        AWS_SESSION_TOKEN: "aws-live",
        DATABASE_URL: "postgres://live",
        SSH_AUTH_SOCK: "/run/agent.sock",
        UNSET: undefined,
      },
      overlay: { KARST_PI_MCP_CONFIG: "/workspaces/app/.karst/tmp/agent/pi-mcp-bridge.json" },
    });

    expect(composed).toEqual({
      HOME: "/home/operator",
      PATH: "/usr/bin",
      TERM: "xterm-256color",
      XAI_API_KEY: "xai-live",
      KARST_PI_BUFFER_ANTHROPIC_TOOL_INPUT: "1",
      PI_CODING_AGENT_DIR: "/home/operator/.pi/agent",
      AWS_SESSION_TOKEN: "aws-live",
      KARST_PI_MCP_CONFIG: "/workspaces/app/.karst/tmp/agent/pi-mcp-bridge.json",
    });
    expect(Object.isFrozen(composed)).toBe(true);
  });

  // A Pi bump that reads a new provider variable fails here until the allowlist names it.
  it("admits every variable the installed Pi's providers read", () => {
    const agent = realpathSync(
      fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")),
    );
    const piAi = join(agent.slice(0, agent.lastIndexOf("/pi-coding-agent/")), "pi-ai", "dist");
    const files = (directory: string): string[] =>
      readdirSync(join(piAi, directory), { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".js"))
        .map((file) => join(piAi, directory, file));
    const names = new Set<string>();
    // The key tables: every quoted SCREAMING_SNAKE literal is a variable name.
    for (const file of [join(piAi, "env-api-keys.js"), ...files("providers")])
      for (const [, name] of readFileSync(file, "utf8").matchAll(
        /"([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)"/gu,
      ))
        names.add(name!);
    // The request and login code: only names it reads from the environment.
    const read =
      /(?:process\.env\.|process\.env\["|getProviderEnvValue\("|env\??\.)([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)/gu;
    for (const file of [...files("api"), ...files("auth")])
      for (const [, name] of readFileSync(file, "utf8").matchAll(read)) names.add(name!);
    // The scan finds the providers named in the 2026-11-19 ruling.
    for (const name of ["TYPESAFE_API_KEY", "COPILOT_GITHUB_TOKEN", "AWS_DEFAULT_REGION"])
      expect(names).toContain(name);
    const allowance = providerEnvironmentAllowance("pi");
    const missing = [...names]
      .filter(
        (name) =>
          !allowance.names.includes(name) &&
          !allowance.prefixes.some((prefix) => name.startsWith(prefix)),
      )
      .sort();
    expect(missing).toEqual([]);
  });
});

describe("owner-only provider configuration", () => {
  it("gives Claude a session hook that publishes the key its proxy reads", async () => {
    const files = new RecordingConfigurationPort();
    const result = await materializeProviderConfiguration({
      configDirectory: "/work space/it's/agent",
      launchId: "L",
      client: CLIENT,
      proxy: PROXY,
      systemPrompt: "PROMPT",
      selection: resolveProviderSelection({ harness: "claude" }),
      tools: projectAuthoringToolSpecsV1(),
      files,
    });
    const keyPath = "/work space/it's/agent/L/claude-session-key";
    expect(result.claudeSettingsPath).toBe("/work space/it's/agent/L/claude-settings.json");
    // The launch directory is fresh, so no crashed launch's key can be in it; nothing is removed.
    expect(files.removed).toEqual([]);
    // The hook writes the key into the launch directory; removing that directory removes it.
    expect(result.sessionKeyPath).toBe(keyPath);
    expect(result.files.map(({ path }) => path)).not.toContain(keyPath);
    const client = files.files.find(({ path }) => path.endsWith("mcp-client.json"));
    expect(ownAgentMcpClientConfigV1(JSON.parse(client!.content)).sessionKeyPath).toBe(keyPath);
    const settings = files.files.find(({ path }) => path === result.claudeSettingsPath);
    expect(JSON.parse(settings!.content)).toEqual({
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: "command",
                command:
                  "'/usr/bin/node' '/opt/karst/agent-mcp-proxy-main.js' " +
                  "'--record-session-key' '/work space/it'\\''s/agent/L/claude-session-key'",
              },
            ],
          },
        ],
      },
    });
  });

  it("delivers a private claim to the Pi bridge and Claude pre-write session hook", async () => {
    const claim = {
      controlSocketPath: "/workspace/.karst/sockets/project-control.sock",
      attachmentId: "paa1_11111111111111111111111111111111",
    };
    const piFiles = new RecordingConfigurationPort();
    await materializeProviderConfiguration({
      configDirectory: "/workspace/.karst/tmp/agent",
      launchId: "claim-pi",
      client: CLIENT,
      proxy: PROXY,
      systemPrompt: "PROMPT",
      selection: resolveProviderSelection({ harness: "pi" }),
      tools: projectAuthoringToolSpecsV1(),
      providerClaim: claim,
      providerSessionReservationToken: "22222222222222222222222222222222",
      files: piFiles,
    });
    const piConfig = JSON.parse(
      piFiles.files.find(({ path }) => path.endsWith("pi-mcp-bridge.json"))!.content,
    );
    expect(piConfig.providerClaim).toEqual({
      ...claim,
      credential: CLIENT.credential,
      reservationToken: "22222222222222222222222222222222",
    });

    const claudeFiles = new RecordingConfigurationPort();
    await materializeProviderConfiguration({
      configDirectory: "/workspace/.karst/tmp/agent",
      launchId: "claim-claude",
      client: CLIENT,
      proxy: PROXY,
      systemPrompt: "PROMPT",
      selection: resolveProviderSelection({ harness: "claude" }),
      tools: projectAuthoringToolSpecsV1(),
      providerClaim: claim,
      files: claudeFiles,
    });
    const settings = JSON.parse(
      claudeFiles.files.find(({ path }) => path.endsWith("claude-settings.json"))!.content,
    );
    const hookCommand = settings.hooks.SessionStart[0].hooks[0].command;
    expect(hookCommand).toContain("--record-session-key");
    expect(hookCommand).toContain("mcp-client.json");
    expect(hookCommand).toContain(claim.attachmentId);
    expect(hookCommand).toContain(claim.controlSocketPath);
    expect(hookCommand).not.toContain(CLIENT.credential);
  });

  it("retains explicit proxy child env in Pi's stdio server without changing the Node default", async () => {
    const files = new RecordingConfigurationPort();
    await materializeProviderConfiguration({
      configDirectory: "/workspace/.karst/tmp/agent",
      client: CLIENT,
      proxy: {
        ...PROXY,
        env: {
          KARST_RUNTIME_PROFILE: "browser-runtime",
          KARST_RUNTIME_BOOT_CONFIG: "/runtime/boot.json",
          KARST_RUNTIME_IMAGE_VERSION: "a".repeat(64),
        },
      },
      systemPrompt: "PROMPT",
      selection: resolveProviderSelection({ harness: "pi" }),
      tools: projectAuthoringToolSpecsV1(),
      files,
    });
    const provider = JSON.parse(files.files[1]!.content) as {
      server: { env: Record<string, string> };
    };
    expect(provider.server.env).toEqual({
      KARST_RUNTIME_PROFILE: "browser-runtime",
      KARST_RUNTIME_BOOT_CONFIG: "/runtime/boot.json",
      KARST_RUNTIME_IMAGE_VERSION: "a".repeat(64),
    });
  });

  it("preserves canonical ordering and private bridge metadata in Pi configuration", async () => {
    const files = new RecordingConfigurationPort();
    const metadata = Object.freeze({ "io.example/unrelated": Object.freeze({ note: "kept" }) });
    const tools = replaceOnlyRoster(metadata);
    await materializeProviderConfiguration({
      configDirectory: "/workspace/.karst/tmp/agent",
      client: CLIENT,
      proxy: PROXY,
      systemPrompt: "PROMPT",
      selection: resolveProviderSelection({ harness: "pi" }),
      tools,
      files,
    });
    const provider = JSON.parse(files.files[1]!.content) as {
      expectedTools: readonly {
        readonly name: string;
        readonly privateBridgeMetadata?: Readonly<Record<string, unknown>>;
      }[];
    };
    expect(provider.expectedTools.map(({ name }) => name)).toEqual([
      "get_guidance",
      "rewrite_file",
    ]);
    expect(provider.expectedTools[1]?.privateBridgeMetadata).toEqual(metadata);
  });

  it("codes malformed tool entries at the tool-roster owner", async () => {
    const files = new RecordingConfigurationPort();
    await expect(
      materializeProviderConfiguration({
        configDirectory: "/workspace/.karst/tmp/agent",
        client: CLIENT,
        proxy: PROXY,
        systemPrompt: "PROMPT",
        selection: resolveProviderSelection({ harness: "claude" }),
        tools: [null, ...projectAuthoringToolSpecsV1().slice(1)] as unknown as ReturnType<
          typeof projectAuthoringToolSpecsV1
        >,
        files,
      }),
    ).rejects.toMatchObject({
      name: "ProviderCommandError",
      reason: "invalid-tool-roster",
    });
    expect(files.directories).toEqual([]);
    expect(files.files).toEqual([]);
  });

  it.each(["claude", "pi"] as const)(
    "writes generic and %s configuration at owner-only modes",
    async (harness) => {
      const files = new RecordingConfigurationPort();
      const result = await materializeProviderConfiguration({
        configDirectory: "/workspace/.karst/tmp/agent",
        launchId: "L",
        client: CLIENT,
        proxy: PROXY,
        systemPrompt: "PROMPT",
        selection: resolveProviderSelection({ harness }),
        tools: projectAuthoringToolSpecsV1(),
        files,
      });

      expect(files.directories).toEqual([
        { path: "/workspace/.karst/tmp/agent", mode: 0o700 },
        { path: "/workspace/.karst/tmp/agent/L", mode: 0o700 },
      ]);
      expect(result.launchDirectory).toBe("/workspace/.karst/tmp/agent/L");
      expect(files.files.map(({ path, mode }) => ({ path, mode }))).toEqual([
        { path: "/workspace/.karst/tmp/agent/L/mcp-client.json", mode: 0o600 },
        {
          path:
            harness === "claude"
              ? "/workspace/.karst/tmp/agent/L/claude-mcp.json"
              : "/workspace/.karst/tmp/agent/L/pi-mcp-bridge.json",
          mode: 0o600,
        },
        { path: PROMPT_FILE, mode: 0o600 },
        ...(harness === "claude"
          ? [{ path: "/workspace/.karst/tmp/agent/L/claude-settings.json", mode: 0o600 }]
          : []),
      ]);
      expect(result.mcpConfigPath).toBe(files.files[1]!.path);
      expect(result.systemPromptPath).toBe(PROMPT_FILE);
      expect(files.files[2]!.content).toBe("PROMPT");
      expect(ownAgentMcpClientConfigV1(JSON.parse(files.files[0]!.content))).toEqual({
        ...CLIENT,
        invocationOwner: harness === "pi" ? "forwarded" : "proxy-owned",
        ...(harness === "claude"
          ? {
              sessionKeyPath: "/workspace/.karst/tmp/agent/L/claude-session-key",
              // Outside the launch directory, so a resumed conversation's next launch finds it.
              sourceRecoveryRecordPath: "/workspace/.karst/tmp/agent/source-mutation-recovery.json",
            }
          : {}),
      });
      const provider = JSON.parse(files.files[1]!.content) as Record<string, unknown>;
      const server =
        harness === "claude"
          ? (provider.mcpServers as Record<string, unknown>).karst
          : provider.server;
      expect(server).toEqual({
        command: "/usr/bin/node",
        args: [
          "/opt/karst/agent-mcp-proxy-main.js",
          "/workspace/.karst/tmp/agent/L/mcp-client.json",
        ],
        env: {},
      });
      if (harness === "pi") {
        expect(
          (provider.expectedTools as { readonly name: string }[]).map(({ name }) => name),
        ).toEqual(CANONICAL_NAMES);
        expect(provider.schema).toBe("karst.project/agent-pi-mcp-bridge/1");
        expect(provider.sourceRecoveryRecordPath).toBe(
          piSourceRecoveryRecordPath("/workspace/.karst/tmp/agent"),
        );
      } else {
        expect(provider).not.toHaveProperty("sourceRecoveryRecordPath");
      }
      expect(result.files).not.toContain(piSourceRecoveryRecordPath("/workspace/.karst/tmp/agent"));
    },
  );

  it("gives every launch its own directory, so one launch's cleanup never touches another's files", async () => {
    const configDirectory = await mkdtemp(join(tmpdir(), "karst-provider-files-"));
    try {
      const files = nodeProviderConfigurationFiles();
      const launch = (credential: string) =>
        materializeProviderConfiguration({
          configDirectory,
          client: { ...CLIENT, credential },
          proxy: PROXY,
          systemPrompt: "PROMPT",
          selection: resolveProviderSelection({ harness: "pi" }),
          tools: projectAuthoringToolSpecsV1(),
          files,
        });
      // Launcher A's Pi dies and frees the attachment; launcher B attaches and materializes
      // before A's cleanup runs.
      const a = await launch("credential-a");
      const b = await launch("credential-b");
      expect(a.launchDirectory).not.toBe(b.launchDirectory);
      const recovery = piSourceRecoveryRecordPath(configDirectory);
      await writeFile(recovery, "{}\n", { mode: 0o600 });
      await removeProviderConfiguration(files, a);
      for (const file of b.files) expect(await readFile(file.path, "utf8")).toBe(file.content);
      await removeProviderConfiguration(files, b);
      expect(await readdir(configDirectory)).toStrictEqual(["source-mutation-recovery.json"]);
      // An absent launch directory is removed again without failure.
      await removeProviderConfiguration(files, a);
    } finally {
      await rm(configDirectory, { recursive: true, force: true });
    }
  });

  it("materializes a dynamic canonical roster without inventing the live eight", async () => {
    const tools = Object.freeze([
      Object.freeze({
        name: "apply_revision",
        description: "Apply one exact revision.",
        inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
      }),
      Object.freeze({
        name: "get_guidance",
        description: "Explain a topic.",
        inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
      }),
    ]);
    const files = new RecordingConfigurationPort();
    const selection = resolveProviderSelection({ harness: "pi" });
    const preflight = PINNED_PI_PREFLIGHT;
    const command = buildProviderCommand({
      selection,
      preflight,
      workspace: "/workspace",
      systemPromptPath: PROMPT_FILE,
      mcpConfigPath: "/workspace/.karst/tmp/agent/pi-mcp-bridge.json",
      claudeSettingsPath: CLAUDE_SETTINGS,
      tools,
      piExtensionPath: "/opt/karst/pi-mcp-extension.js",
    });
    expect(command.argv).toContain("apply_revision,get_guidance");
    expect(command.argv).toContain(PROMPT_FILE);
    await materializeProviderConfiguration({
      configDirectory: "/workspace/.karst/tmp/agent",
      client: CLIENT,
      proxy: PROXY,
      systemPrompt: "PROMPT",
      selection,
      tools,
      files,
    });
    const provider = JSON.parse(files.files[1]!.content) as { expectedTools: { name: string }[] };
    expect(provider.expectedTools.map(({ name }) => name)).toEqual([
      "apply_revision",
      "get_guidance",
    ]);
  });

  it("removes the launch directory after a handled second-replace failure", async () => {
    const files = new RecordingConfigurationPort();
    let replaces = 0;
    files.replaceFile = async (path, content, mode) => {
      replaces += 1;
      if (replaces === 2) throw new Error("injected second replace failure");
      files.files.push({ path, content, mode });
    };
    await expect(
      materializeProviderConfiguration({
        configDirectory: "/workspace/.karst/tmp/agent",
        launchId: "L",
        client: CLIENT,
        proxy: PROXY,
        systemPrompt: "PROMPT",
        selection: resolveProviderSelection({ harness: "pi" }),
        tools: CANONICAL_TOOLS,
        files,
      }),
    ).rejects.toThrow(/injected second replace failure/u);
    expect(files.files.map(({ path }) => path)).toEqual([
      "/workspace/.karst/tmp/agent/L/mcp-client.json",
    ]);
    expect(files.removed).toEqual(["/workspace/.karst/tmp/agent/L"]);
    expect(files.files[0]!.content).toContain("one-use-credential");
  });

  it("passes a prompt over Linux's single-argument limit as its launch file", async () => {
    const prompt = "p".repeat(200_000);
    const selection = resolveProviderSelection({ harness: "pi" });
    const prepared = prepareProviderConfiguration({
      configDirectory: "/workspace/.karst/tmp/agent",
      launchId: "L",
      client: CLIENT,
      proxy: PROXY,
      systemPrompt: prompt,
      selection,
      tools: CANONICAL_TOOLS,
    });
    expect(prepared.files.find(({ path }) => path === prepared.systemPromptPath)?.content).toBe(
      prompt,
    );
    const command = buildProviderCommand({
      selection,
      preflight: PINNED_PI_PREFLIGHT,
      workspace: "/workspace",
      systemPromptPath: prepared.systemPromptPath,
      mcpConfigPath: prepared.mcpConfigPath,
      tools: CANONICAL_TOOLS,
      piExtensionPath: "/extension.js",
    });
    expect(command.argv[command.argv.indexOf("--system-prompt") + 1]).toBe(PROMPT_FILE);
    expect(Math.max(...command.argv.map((entry) => Buffer.byteLength(entry)))).toBeLessThan(
      131_072,
    );
    for (const systemPrompt of ["", "a\0b"]) {
      expect(() =>
        prepareProviderConfiguration({
          configDirectory: "/workspace/.karst/tmp/agent",
          client: CLIENT,
          proxy: PROXY,
          systemPrompt,
          selection,
          tools: CANONICAL_TOOLS,
        }),
      ).toThrow(expect.objectContaining({ reason: "invalid-command-input" }));
    }
  });

  it("refuses a noncanonical or comma-bearing tool name before writing files", async () => {
    const files = new RecordingConfigurationPort();
    const reversed = [...CANONICAL_TOOLS].reverse();
    await expect(
      materializeProviderConfiguration({
        configDirectory: "/workspace/.karst/tmp/agent",
        client: CLIENT,
        proxy: PROXY,
        systemPrompt: "PROMPT",
        selection: resolveProviderSelection({ harness: "claude" }),
        tools: reversed,
        files,
      }),
    ).rejects.toMatchObject({ reason: "invalid-tool-roster" });
    await expect(
      materializeProviderConfiguration({
        configDirectory: "/workspace/.karst/tmp/agent",
        client: CLIENT,
        proxy: PROXY,
        systemPrompt: "PROMPT",
        selection: resolveProviderSelection({ harness: "claude" }),
        tools: [{ ...CANONICAL_TOOLS[0]!, name: "apply,revision" }],
        files,
      }),
    ).rejects.toMatchObject({ reason: "invalid-tool-roster" });
    expect(files.directories).toEqual([]);
    expect(files.files).toEqual([]);
  });
});
