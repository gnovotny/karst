import { randomToken } from "@karst/crypto";
import { isAbsolute, join, resolve } from "node:path";

import {
  TOOL_GROUP_META_KEY,
  type AdvertisedToolSpecV1,
} from "@karst/authoring-surface/final-authoring-surface";
import { UPDATE_PLAN_TOOL_NAME } from "@karst/authoring-surface/plan-tool";
import { LOAD_TOOLS_TOOL_NAME, loadToolsSpecV1 } from "@karst/authoring-surface/tool-groups";

import {
  ProviderCommandError,
  type ProviderCommandFailureReason,
} from "./agent-provider-command-error.js";
import {
  encodeAgentMcpClientConfigV1,
  type AgentMcpClientConfigV1,
} from "./agent-mcp-client-config.js";
import { piSourceRecoveryRecordPath } from "./agent-provider-recovery-path.js";
import {
  AGENT_PROVIDER_HARNESSES,
  CLAUDE_PRODUCT_CAPABILITY_SPELLINGS,
  DEFAULT_AGENT_PROVIDER_HARNESS,
  PI_LAUNCH_OVERLAY_NAMES,
  PI_PRODUCT_CAPABILITY_SPELLINGS,
  PI_RPC_MODE_FLAGS,
  agentProviderCapabilitySpellings,
  type AgentProviderCapability,
  type AgentProviderHarness,
} from "./agent-provider-capabilities.js";

export { ProviderCommandError, type ProviderCommandFailureReason };
export {
  AGENT_PROVIDER_HARNESSES,
  DEFAULT_AGENT_PROVIDER_HARNESS,
  composeProviderEnvironment,
  type AgentProviderHarness,
} from "./agent-provider-capabilities.js";

export interface ProviderSelectionInput {
  readonly harness?: unknown;
  readonly model?: unknown;
  readonly reasoning?: unknown;
}

export interface ResolvedProviderSelection {
  readonly harness: AgentProviderHarness;
  readonly model: string;
  readonly reasoning: string;
}

/**
 * Each harness's model when nothing names one. Pi's is the last resort for an empty catalogue:
 * callers that can observe Pi pass `defaultPiSelection` (`provider-default-model.ts`) instead.
 */
const PROVIDER_DEFAULTS = Object.freeze({
  claude: Object.freeze({ model: "sonnet", reasoning: "medium" }),
  pi: Object.freeze({ model: "openai-codex/gpt-6.1-terra", reasoning: "medium" }),
});

/** A model and reasoning that fill a selection naming neither. */
export interface ProviderSelectionDefaults {
  readonly model: string;
  readonly reasoning: string;
}

export type AgentProviderSessionSelection = "continue" | "resume";

function isSupportedHarness(value: unknown): value is AgentProviderHarness {
  return AGENT_PROVIDER_HARNESSES.some((harness) => harness === value);
}

export function resolveProviderSelection(
  input: ProviderSelectionInput = {},
  piDefaults?: ProviderSelectionDefaults,
): ResolvedProviderSelection {
  const harness = input.harness ?? DEFAULT_AGENT_PROVIDER_HARNESS;
  if (!isSupportedHarness(harness)) {
    throw new ProviderCommandError(
      "unknown-harness",
      `${JSON.stringify(harness)} is not one of ${[...AGENT_PROVIDER_HARNESSES].sort().join(", ")}`,
    );
  }
  const defaults =
    harness === "pi" && piDefaults !== undefined ? piDefaults : PROVIDER_DEFAULTS[harness];
  const model = input.model ?? defaults.model;
  const reasoning = input.reasoning ?? defaults.reasoning;
  if (
    typeof model !== "string" ||
    model.trim().length === 0 ||
    model.includes("\0") ||
    typeof reasoning !== "string" ||
    reasoning.trim().length === 0 ||
    reasoning.includes("\0")
  ) {
    throw new ProviderCommandError(
      "invalid-provider-setting",
      "model and reasoning must be non-empty text",
    );
  }
  return Object.freeze({ harness, model, reasoning });
}

interface ProviderClientProbe {
  help(): Promise<string>;
}

/** The capabilities a launch may spell: `buildProviderCommand` requires the harness's whole set. */
export interface ProviderCapabilityPreflight {
  readonly harness: AgentProviderHarness;
  readonly capabilities: readonly string[];
}

/** The pinned Pi's proof: `PINNED_PI_VERSION` has every Pi spelling, so no probe runs. */
export const PINNED_PI_PREFLIGHT: ProviderCapabilityPreflight = Object.freeze({
  harness: "pi",
  capabilities: Object.freeze(PI_PRODUCT_CAPABILITY_SPELLINGS.map(({ capability }) => capability)),
});

/**
 * Pi answers with `PINNED_PI_PREFLIGHT` without probing. Claude's CLI is not pinned: its `--help`
 * text must carry every evidence fragment of `CLAUDE_PRODUCT_CAPABILITY_SPELLINGS`.
 */
export async function preflightProviderClient(
  selection: ResolvedProviderSelection,
  probe: ProviderClientProbe,
): Promise<ProviderCapabilityPreflight> {
  if (selection.harness === "pi") return PINNED_PI_PREFLIGHT;
  const help = await probe.help();
  if (typeof help !== "string") {
    throw new ProviderCommandError("capability-unsupported", "client help was not text");
  }
  for (const spelling of CLAUDE_PRODUCT_CAPABILITY_SPELLINGS) {
    if (!spelling.evidence.every((fragment) => help.includes(fragment))) {
      throw new ProviderCommandError(
        "capability-unsupported",
        `${selection.harness} does not advertise ${spelling.capability}`,
      );
    }
  }
  return Object.freeze({
    harness: selection.harness,
    capabilities: Object.freeze(
      CLAUDE_PRODUCT_CAPABILITY_SPELLINGS.map(({ capability }) => capability),
    ),
  });
}

/**
 * The client's flags and working directory. `karst agent` runs it as a process
 * (`nodeProviderProcess`: the pinned Pi under this Node, `claude` on `PATH`); Helm's Pi runs it as a
 * session in the Pi Worker (`piRpcSession`).
 */
export interface ProviderCommand {
  readonly harness: AgentProviderHarness;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly environmentOverlay: Readonly<Record<string, string>>;
  /** Present exactly on an RPC launch: the session its argv spells, for the native Pi Worker. */
  readonly piRpcSession?: PiRpcSessionOptions;
}

/**
 * An RPC launch's Pi session as values, not flags: the native Pi Worker (`pi-worker.ts`) creates
 * it through Pi's SDK, with `--no-builtin-tools`, `--no-extensions` and the ambient denials
 * (`PI_PRODUCT_AMBIENT_DENIALS`) applied, and Karst's extension passed inline with
 * `mcpConfigPath` and `presentationProfile` as its ports.
 */
export interface PiRpcSessionOptions {
  /** `--model`. */
  readonly model: string;
  /** `--thinking`. */
  readonly thinking: string;
  /** `--system-prompt`. */
  readonly systemPromptPath: string;
  /** `--tools`: the transport allowlist, the extension's helpers included. */
  readonly tools: readonly string[];
  /** `--extension`: the module whose `createAgentPiMcpExtension` the Worker calls. */
  readonly extensionPath: string;
  /** `KARST_PI_MCP_CONFIG`. */
  readonly mcpConfigPath: string;
  /** `KARST_PI_PRESENTATION_PROFILE`; absent is the extension's default. */
  readonly presentationProfile?: string;
  /** `--session-id`. */
  readonly sessionId?: string;
  /** `--session-dir`. */
  readonly sessionDirectory?: string;
  /** Test-only: further Pi extension files, loaded by Pi's own loader beside Karst's. */
  readonly extensionPaths?: readonly string[];
  /** The host's replay route: the session registers `karst-replay` there (`replay-provider.ts`). */
  readonly replayBaseUrl?: string;
}

const CLAUDE_WEB_TOOLS = "WebFetch,WebSearch";

export function providerTransportAllowlist(
  harness: AgentProviderHarness,
  names: readonly string[],
): string {
  return harness === "claude"
    ? names.map((name) => `mcp__karst__${name}`).join(",")
    : names.join(",");
}

/** Pi session ids Karst passes as `--session-id`; conversation ids share this grammar. */
export const PI_SESSION_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,254}[A-Za-z0-9])?$/u;

export function buildProviderCommand(input: {
  readonly selection: ResolvedProviderSelection;
  readonly preflight: ProviderCapabilityPreflight;
  readonly workspace: string;
  /** The launch's prompt file ({@link PreparedProviderConfiguration.systemPromptPath}). */
  readonly systemPromptPath: string;
  readonly mcpConfigPath: string;
  readonly tools: readonly AdvertisedToolSpecV1[];
  readonly claudeSettingsPath?: string;
  /**
   * Claude only: enable the built-in `WebFetch` and `WebSearch` tools (`--tools`) and permit them
   * (`--allowedTools`). Absent or `false` keeps every built-in tool disabled.
   */
  readonly claudeWebTools?: boolean;
  readonly piExtensionPath?: string;
  /** Same launch selection passed to the Pi bridge; helpers never extend the MCP roster. */
  readonly piPresentationProfile?: unknown;
  /**
   * Pi only: the conversation gets `update_plan` (`planToolGrantedV1`), so the allowlist admits it.
   * The same value as {@link prepareProviderConfiguration}'s, which tells the extension to register it.
   */
  readonly piPlanTool?: boolean;
  readonly initialPrompt?: string;
  readonly session?: AgentProviderSessionSelection;
  /** Exact claimed Claude session UUID; never use Claude's provider-owned picker. */
  readonly claudeSessionId?: string;
  /**
   * Exact existing Pi session file in `piSessionDirectory` (`--session <path>`), selected and claimed
   * by the session owner. Pi exits instead of creating a new session when the file cannot be opened.
   */
  readonly piSessionPath?: string;
  /**
   * Exact Pi session id (`--session-id`): opened when its file exists in `piSessionDirectory`,
   * created with that id otherwise, so a claimed id names one conversation before Pi has written
   * its file.
   */
  readonly piSessionId?: string;
  /**
   * Pi's session store for this launch (`--session-dir`), the project conversation store;
   * it overrides Pi's environment and settings.
   */
  readonly piSessionDirectory?: string;
  /**
   * Pi only, set only by Helm's session: appends `PI_RPC_MODE_FLAGS` (`--mode rpc`). An RPC launch
   * takes its prompts as `prompt` commands, never argv.
   */
  readonly rpc?: boolean;
  /** Pi RPC only: the host's replay route ({@link PiRpcSessionOptions.replayBaseUrl}). */
  readonly piReplayBaseUrl?: string;
}): ProviderCommand {
  const selection = resolveProviderSelection(input.selection);
  if (
    selection.harness !== input.selection.harness ||
    selection.model !== input.selection.model ||
    selection.reasoning !== input.selection.reasoning
  ) {
    throw new ProviderCommandError("invalid-command-input", "provider selection is not canonical");
  }
  const spellings = agentProviderCapabilitySpellings(selection.harness);
  const requiredCapabilities = spellings.map(({ capability }) => capability);
  const capabilitiesValid =
    input.preflight.harness === selection.harness &&
    input.preflight.capabilities.length === requiredCapabilities.length &&
    input.preflight.capabilities.every(
      (capability, index) => capability === requiredCapabilities[index],
    );
  if (
    !capabilitiesValid ||
    !isAbsolute(input.systemPromptPath) ||
    input.mcpConfigPath.length === 0 ||
    input.workspace.length === 0 ||
    input.systemPromptPath.includes("\0") ||
    input.mcpConfigPath.includes("\0") ||
    input.workspace.includes("\0") ||
    input.initialPrompt?.includes("\0") === true ||
    (input.session !== undefined &&
      (selection.harness !== "pi" ||
        (input.session !== "continue" && input.session !== "resume"))) ||
    (input.claudeSessionId !== undefined &&
      (selection.harness !== "claude" ||
        input.session !== undefined ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(
          input.claudeSessionId,
        ))) ||
    (input.piSessionPath !== undefined &&
      (selection.harness !== "pi" ||
        input.session !== undefined ||
        input.piSessionDirectory === undefined ||
        input.piSessionId !== undefined ||
        input.piSessionPath.length === 0 ||
        input.piSessionPath.includes("\0"))) ||
    (input.piSessionId !== undefined &&
      (selection.harness !== "pi" ||
        input.session !== undefined ||
        input.piSessionDirectory === undefined ||
        !PI_SESSION_ID_PATTERN.test(input.piSessionId))) ||
    (input.piSessionDirectory !== undefined &&
      (selection.harness !== "pi" ||
        !isAbsolute(input.piSessionDirectory) ||
        input.piSessionDirectory.includes("\0")))
  ) {
    throw new ProviderCommandError(
      capabilitiesValid ? "invalid-command-input" : "capability-unsupported",
      "provider command input or capability proof is invalid",
    );
  }
  if (
    selection.harness === "claude" &&
    (input.claudeSettingsPath === undefined ||
      input.claudeSettingsPath.length === 0 ||
      input.claudeSettingsPath.includes("\0"))
  ) {
    throw new ProviderCommandError("invalid-command-input", "Claude settings path is required");
  }
  if (
    selection.harness === "pi" &&
    (input.piExtensionPath === undefined ||
      input.piExtensionPath.length === 0 ||
      input.piExtensionPath.includes("\0"))
  ) {
    throw new ProviderCommandError("invalid-command-input", "Pi extension path is required");
  }
  if (input.rpc === true) {
    if (selection.harness !== "pi") {
      throw new ProviderCommandError(
        "invalid-command-input",
        "RPC launches require the Pi harness",
      );
    }
    if (input.initialPrompt !== undefined) {
      throw new ProviderCommandError(
        "invalid-command-input",
        "an RPC launch sends its prompt as a command",
      );
    }
  }
  const tools = ownCanonicalTools(input.tools);
  const selectedProfile =
    input.piPresentationProfile === undefined ? "direct" : input.piPresentationProfile;
  if (
    selectedProfile !== "direct" &&
    selectedProfile !== "codemode" &&
    selectedProfile !== "codemode-discovery"
  ) {
    throw new ProviderCommandError("invalid-command-input", "Pi presentation profile is invalid");
  }
  const profile = tools.some(({ name }) => name === "submit_program") ? "direct" : selectedProfile;
  // The Pi extension registers `load_tools` exactly when a grouped tool has a group to load.
  const loader =
    selection.harness === "pi" &&
    loadToolsSpecV1(
      tools.flatMap(({ name, privateBridgeMetadata }) =>
        privateBridgeMetadata?.[TOOL_GROUP_META_KEY] === undefined ? [] : [name],
      ),
    ) !== undefined;
  const helpers = [
    ...(selection.harness !== "pi" || profile === "direct" ? [] : ["codemode"]),
    ...(loader ? [LOAD_TOOLS_TOOL_NAME] : []),
    ...(selection.harness === "pi" && input.piPlanTool === true ? [UPDATE_PLAN_TOOL_NAME] : []),
  ];
  if (helpers.some((name) => tools.some((tool) => tool.name === name))) {
    throw new ProviderCommandError("invalid-tool-roster", "MCP roster conflicts with a Pi helper");
  }

  const webTools =
    selection.harness === "claude" && input.claudeWebTools === true ? CLAUDE_WEB_TOOLS : undefined;
  const transportAllowlist = providerTransportAllowlist(selection.harness, [
    ...tools.map(({ name }) => name),
    ...helpers,
  ]);
  const values: Partial<Record<AgentProviderCapability, string>> = {
    mcpServers: selection.harness === "claude" ? input.mcpConfigPath : input.piExtensionPath,
    allowedToolPatterns:
      webTools === undefined ? transportAllowlist : `${transportAllowlist},${webTools}`,
    systemPromptReplaced: input.systemPromptPath,
    modelAlias: selection.model,
    reasoningEffort: selection.reasoning,
    sessionStartHook: input.claudeSettingsPath,
  };
  const argv: string[] = [];
  for (const spelling of spellings) {
    // `--tools ""` disables Claude's built-in tools; web tools replace the empty list.
    argv.push(
      ...(spelling.capability === "builtInToolsDisabled" && webTools !== undefined
        ? ["--tools", webTools]
        : spelling.flags),
    );
    const value = values[spelling.capability];
    if (value !== undefined) argv.push(value);
  }
  if (input.rpc === true) argv.push(...PI_RPC_MODE_FLAGS);
  if (input.session !== undefined) argv.push(`--${input.session}`);
  if (input.claudeSessionId !== undefined) argv.push("--resume", input.claudeSessionId);
  if (input.piSessionPath !== undefined) argv.push("--session", input.piSessionPath);
  if (input.piSessionId !== undefined) argv.push("--session-id", input.piSessionId);
  if (input.piSessionDirectory !== undefined) argv.push("--session-dir", input.piSessionDirectory);
  if (input.initialPrompt !== undefined) argv.push(input.initialPrompt);
  const piRpcSession: PiRpcSessionOptions | undefined =
    input.rpc === true
      ? Object.freeze({
          model: selection.model,
          thinking: selection.reasoning,
          systemPromptPath: input.systemPromptPath,
          tools: Object.freeze([...tools.map(({ name }) => name), ...helpers]),
          extensionPath: input.piExtensionPath!,
          mcpConfigPath: input.mcpConfigPath,
          ...(input.piPresentationProfile === undefined ? {} : { presentationProfile: profile }),
          ...(input.piSessionId === undefined ? {} : { sessionId: input.piSessionId }),
          ...(input.piSessionDirectory === undefined
            ? {}
            : { sessionDirectory: input.piSessionDirectory }),
          ...(input.piReplayBaseUrl === undefined ? {} : { replayBaseUrl: input.piReplayBaseUrl }),
        })
      : undefined;
  return Object.freeze({
    harness: selection.harness,
    argv: Object.freeze(argv),
    ...(piRpcSession === undefined ? {} : { piRpcSession }),
    cwd: input.workspace,
    environmentOverlay:
      selection.harness === "claude"
        ? Object.freeze({})
        : Object.freeze({
            [PI_MCP_CONFIG_ENV]: input.mcpConfigPath,
            ...(input.piPresentationProfile === undefined
              ? {}
              : { [PI_PRESENTATION_PROFILE_ENV]: profile }),
          }),
  });
}

const [PI_MCP_CONFIG_ENV, PI_PRESENTATION_PROFILE_ENV] = PI_LAUNCH_OVERLAY_NAMES;

export interface ProviderConfigurationPort {
  ensureDirectory(path: string, mode: number): Promise<void>;
  replaceFile(path: string, content: string, mode: number): Promise<void>;
  /** Remove `path` and everything under it; an absent directory succeeds. */
  removeDirectory(path: string): Promise<void>;
}

/** One ephemeral file a launch writes, with the exact content it wrote. */
export interface ProviderConfigurationFile {
  readonly path: string;
  readonly content: string;
}

/**
 * A launch's configuration, computed before anything is written. Every launch materializes into
 * its own `launchDirectory` (`<configDirectory>/<launchId>`), so cleanup removes that directory
 * and can never touch another launch's files. `files` excludes Claude's session key: its
 * `SessionStart` hook writes that file into the same launch directory. The Pi source-recovery
 * record stays in the shared `configDirectory` because it is per project.
 */
export interface PreparedProviderConfiguration {
  readonly configDirectory: string;
  readonly launchDirectory: string;
  readonly mcpConfigPath: string;
  /**
   * The compiled system prompt as a file. A prompt over Linux's 128 KiB single-argument limit
   * cannot travel as an argv string (spawn fails E2BIG), so both harnesses read it from here.
   */
  readonly systemPromptPath: string;
  readonly claudeSettingsPath?: string;
  readonly sessionKeyPath?: string;
  readonly files: readonly ProviderConfigurationFile[];
}

export interface AgentMcpProxyLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * Every ephemeral file one launch owns, inside its launch directory. Claude adds its settings file
 * and the session key its `SessionStart` hook publishes; Pi reports its session in process and
 * needs neither.
 */
function providerConfigurationFilePaths(
  launchDirectory: string,
  selection: ResolvedProviderSelection,
): readonly string[] {
  const [clientPath, providerPath] = [
    join(launchDirectory, "mcp-client.json"),
    join(
      launchDirectory,
      selection.harness === "claude" ? "claude-mcp.json" : "pi-mcp-bridge.json",
    ),
  ];
  return Object.freeze(
    selection.harness === "claude"
      ? [
          clientPath,
          providerPath,
          join(launchDirectory, "claude-settings.json"),
          join(launchDirectory, "claude-session-key"),
        ]
      : [clientPath, providerPath],
  );
}

const LAUNCH_ID = /^[A-Za-z0-9_-]{1,64}$/u;

/** A fresh launch directory name: 96 random bits, so two launches never share one. */
export function newProviderLaunchId(): string {
  return randomToken(12, "hex");
}

/** POSIX shell quoting: Claude Code runs a hook command through the shell. */
function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function ownCanonicalTools(tools: unknown): readonly AdvertisedToolSpecV1[] {
  if (!Array.isArray(tools) || tools.length === 0) {
    throw new ProviderCommandError("invalid-tool-roster", "attached tool roster is empty");
  }
  let previous: string | undefined;
  const owned = tools.map((tool, index) => {
    if (typeof tool !== "object" || tool === null || Array.isArray(tool)) {
      throw new ProviderCommandError("invalid-tool-roster", `tool entry ${index} is malformed`);
    }
    const row = tool as {
      readonly name?: unknown;
      readonly description?: unknown;
      readonly inputSchema?: unknown;
      readonly outputSchema?: unknown;
      readonly privateBridgeMetadata?: unknown;
    };
    if (
      typeof row.name !== "string" ||
      row.name.length === 0 ||
      row.name.includes("\0") ||
      row.name.includes(",") ||
      typeof row.description !== "string" ||
      row.description.length === 0 ||
      row.inputSchema === null ||
      typeof row.inputSchema !== "object" ||
      Array.isArray(row.inputSchema) ||
      (row.outputSchema !== undefined &&
        (row.outputSchema === null ||
          typeof row.outputSchema !== "object" ||
          Array.isArray(row.outputSchema))) ||
      (row.privateBridgeMetadata !== undefined &&
        (row.privateBridgeMetadata === null ||
          typeof row.privateBridgeMetadata !== "object" ||
          Array.isArray(row.privateBridgeMetadata))) ||
      (previous !== undefined && previous >= row.name)
    ) {
      throw new ProviderCommandError(
        "invalid-tool-roster",
        `tool ${index} is duplicate, noncanonical, or invalid`,
      );
    }
    previous = row.name;
    return Object.freeze({
      name: row.name,
      description: row.description,
      inputSchema: row.inputSchema,
      ...(row.outputSchema === undefined ? {} : { outputSchema: row.outputSchema }),
      ...(row.privateBridgeMetadata === undefined
        ? {}
        : {
            privateBridgeMetadata: row.privateBridgeMetadata as Readonly<Record<string, unknown>>,
          }),
    });
  });
  return Object.freeze(owned);
}

function serialized(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function prepareProviderConfiguration(input: {
  readonly configDirectory: string;
  /** The launch directory's name under `configDirectory`. Defaults to {@link newProviderLaunchId}. */
  readonly launchId?: string;
  readonly client: Omit<AgentMcpClientConfigV1, "invocationOwner">;
  /**
   * The stdio proxy process the provider launches. Claude needs one; a Pi launch without one runs
   * the proxy inside its own process (`agentClientPath` in the Pi bridge configuration).
   */
  readonly proxy?: AgentMcpProxyLaunch;
  readonly selection: ResolvedProviderSelection;
  readonly tools: readonly AdvertisedToolSpecV1[];
  readonly systemPrompt: string;
  /** Pi only: the bridge registers `update_plan`; pass the same value to `buildProviderCommand`. */
  readonly piPlanTool?: boolean;
  /** Pi only: the grant's `agentNetwork`; `"full"` gives the conversation provider web search. */
  readonly piAgentNetwork?: "full" | "allowlist";
  readonly providerClaim?: Readonly<{
    readonly controlSocketPath: string;
    readonly attachmentId: string;
  }>;
  readonly providerSessionReservationToken?: string;
}): PreparedProviderConfiguration {
  if (input.configDirectory.length === 0 || input.configDirectory.includes("\0")) {
    throw new ProviderCommandError(
      "invalid-command-input",
      "provider configuration path is invalid",
    );
  }
  const launchId = input.launchId ?? newProviderLaunchId();
  if (!LAUNCH_ID.test(launchId)) {
    throw new ProviderCommandError("invalid-command-input", "provider launch id is invalid");
  }
  const launchDirectory = join(input.configDirectory, launchId);
  if (input.systemPrompt.length === 0 || input.systemPrompt.includes("\0")) {
    throw new ProviderCommandError("invalid-command-input", "provider system prompt is invalid");
  }
  if (
    (input.providerClaim !== undefined &&
      (!isAbsolute(input.providerClaim.controlSocketPath) ||
        resolve(input.providerClaim.controlSocketPath) !== input.providerClaim.controlSocketPath ||
        input.providerClaim.controlSocketPath.includes("\0") ||
        !/^paa1_[0-9a-f]{32}$/u.test(input.providerClaim.attachmentId))) ||
    (input.providerSessionReservationToken !== undefined &&
      (!/^[0-9a-f]{32}$/u.test(input.providerSessionReservationToken) ||
        input.selection.harness !== "pi" ||
        input.providerClaim === undefined))
  ) {
    throw new ProviderCommandError(
      "invalid-command-input",
      "provider session claim configuration is invalid",
    );
  }
  const tools = ownCanonicalTools(input.tools);
  const proxy = input.proxy;
  if (
    proxy === undefined
      ? input.selection.harness === "claude"
      : proxy.command.length === 0 ||
        proxy.command.includes("\0") ||
        proxy.args.some((entry) => entry.length === 0 || entry.includes("\0")) ||
        Object.entries(proxy.env ?? {}).some(
          ([name, value]) =>
            name.length === 0 || name.includes("=") || name.includes("\0") || value.includes("\0"),
        )
  ) {
    throw new ProviderCommandError("invalid-command-input", "agent MCP proxy launch is invalid");
  }
  const paths = providerConfigurationFilePaths(launchDirectory, input.selection);
  const [clientPath, providerPath, settingsPath, sessionKeyPath] = paths as readonly [
    string,
    string,
    string?,
    string?,
  ];
  const server =
    proxy === undefined
      ? undefined
      : Object.freeze({
          command: proxy.command,
          args: Object.freeze([...proxy.args, clientPath]),
          env: Object.freeze({ ...proxy.env }),
        });
  // Claude never sees an invocation id, so its stdio proxy mints one per request occurrence and
  // keeps the pending source-recovery record per session key beside Pi's, outside the launch.
  const client = encodeAgentMcpClientConfigV1({
    ...input.client,
    invocationOwner: input.selection.harness === "pi" ? "forwarded" : "proxy-owned",
    ...(sessionKeyPath === undefined
      ? {}
      : {
          sessionKeyPath,
          sourceRecoveryRecordPath: piSourceRecoveryRecordPath(input.configDirectory),
        }),
  });
  const settings =
    sessionKeyPath === undefined
      ? undefined
      : Object.freeze({
          hooks: Object.freeze({
            SessionStart: Object.freeze([
              Object.freeze({
                hooks: Object.freeze([
                  Object.freeze({
                    type: "command",
                    command: [
                      proxy!.command,
                      ...proxy!.args,
                      "--record-session-key",
                      sessionKeyPath,
                      ...(input.providerClaim === undefined
                        ? []
                        : [
                            clientPath,
                            input.providerClaim.attachmentId,
                            input.providerClaim.controlSocketPath,
                          ]),
                    ]
                      .map(shellQuoted)
                      .join(" "),
                  }),
                ]),
              }),
            ]),
          }),
        });
  const provider =
    input.selection.harness === "claude"
      ? Object.freeze({ mcpServers: Object.freeze({ karst: server! }) })
      : Object.freeze({
          schema: "karst.project/agent-pi-mcp-bridge/1",
          ...(server === undefined ? { agentClientPath: clientPath } : { server }),
          expectedTools: tools,
          sourceRecoveryRecordPath: piSourceRecoveryRecordPath(input.configDirectory),
          ...(input.piPlanTool === true ? { planTool: true } : {}),
          ...(input.piAgentNetwork === undefined ? {} : { agentNetwork: input.piAgentNetwork }),
          ...(input.providerClaim === undefined
            ? {}
            : {
                providerClaim: Object.freeze({
                  controlSocketPath: input.providerClaim.controlSocketPath,
                  attachmentId: input.providerClaim.attachmentId,
                  credential: input.client.credential,
                  ...(input.providerSessionReservationToken === undefined
                    ? {}
                    : { reservationToken: input.providerSessionReservationToken }),
                }),
              }),
        });
  const systemPromptPath = join(launchDirectory, "system-prompt.md");
  return Object.freeze({
    configDirectory: input.configDirectory,
    launchDirectory,
    mcpConfigPath: providerPath,
    systemPromptPath,
    ...(settings === undefined ? {} : { claudeSettingsPath: settingsPath! }),
    ...(sessionKeyPath === undefined ? {} : { sessionKeyPath }),
    files: Object.freeze([
      Object.freeze({ path: clientPath, content: client }),
      Object.freeze({ path: providerPath, content: serialized(provider) }),
      Object.freeze({ path: systemPromptPath, content: input.systemPrompt }),
      ...(settings === undefined
        ? []
        : [Object.freeze({ path: settingsPath!, content: serialized(settings) })]),
    ]),
  });
}

/**
 * Write a prepared configuration owner-only into its fresh launch directory. On a write failure,
 * remove the launch directory, then rethrow the write failure.
 */
export async function writeProviderConfiguration(
  prepared: PreparedProviderConfiguration,
  files: ProviderConfigurationPort,
): Promise<void> {
  await files.ensureDirectory(prepared.configDirectory, 0o700);
  try {
    await files.ensureDirectory(prepared.launchDirectory, 0o700);
    for (const file of prepared.files) await files.replaceFile(file.path, file.content, 0o600);
  } catch (error) {
    // Preserve the write failure; the caller's cleanup retries the removal.
    await removeProviderConfiguration(files, prepared).catch(() => undefined);
    throw error;
  }
}

/**
 * Remove one launch's directory and everything in it, including a Claude session key its hook
 * wrote. Absent is success. No other launch's files live there, so this never races a newer
 * launch that materialized after the single attachment was released.
 */
export async function removeProviderConfiguration(
  files: ProviderConfigurationPort,
  prepared: Pick<PreparedProviderConfiguration, "launchDirectory"> | undefined,
): Promise<void> {
  if (prepared === undefined) return;
  await files.removeDirectory(prepared.launchDirectory);
}

/** `prepareProviderConfiguration` then `writeProviderConfiguration`. */
export async function materializeProviderConfiguration(input: {
  readonly configDirectory: string;
  readonly launchId?: string;
  readonly client: Omit<AgentMcpClientConfigV1, "invocationOwner">;
  readonly proxy: AgentMcpProxyLaunch;
  readonly selection: ResolvedProviderSelection;
  readonly tools: readonly AdvertisedToolSpecV1[];
  readonly systemPrompt: string;
  readonly providerClaim?: Readonly<{
    readonly controlSocketPath: string;
    readonly attachmentId: string;
  }>;
  readonly providerSessionReservationToken?: string;
  readonly files: ProviderConfigurationPort;
}): Promise<PreparedProviderConfiguration> {
  const prepared = prepareProviderConfiguration({
    ...input,
    ...(input.providerClaim === undefined ? {} : { providerClaim: input.providerClaim }),
    ...(input.providerSessionReservationToken === undefined
      ? {}
      : { providerSessionReservationToken: input.providerSessionReservationToken }),
  });
  await writeProviderConfiguration(prepared, input.files);
  return prepared;
}
