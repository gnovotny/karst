/**
 * Sole owner of what an agent provider client is allowed to be: which client
 * capability is spelled with which flags, and which of the operator's
 * environment variables that client may see.
 *
 * This module has no imports on purpose. The product command builder and tests
 * consume it as a dependency-free leaf.
 */

export type AgentProviderHarness = "claude" | "pi";

/**
 * The `@earendil-works/pi-coding-agent` version Karst depends on and launches. Its flags are
 * `PI_PRODUCT_CAPABILITY_SPELLINGS` and `PI_RPC_MODE_FLAGS`, so Pi is never probed; a version bump
 * changes this constant, the package manifests and those spellings together.
 */
export const PINNED_PI_VERSION = "1.7.0";

/**
 * The names a Pi launch's `environmentOverlay` carries (`buildProviderCommand`): that launch's own
 * MCP configuration and presentation profile, never part of the shared Pi Worker's environment.
 */
export const PI_LAUNCH_OVERLAY_NAMES = Object.freeze([
  "KARST_PI_MCP_CONFIG",
  "KARST_PI_PRESENTATION_PROFILE",
] as const);

/** Every supported agent client. The first entry is the default harness. */
export const AGENT_PROVIDER_HARNESSES: readonly AgentProviderHarness[] = Object.freeze([
  "pi",
  "claude",
]);

export const DEFAULT_AGENT_PROVIDER_HARNESS: AgentProviderHarness = AGENT_PROVIDER_HARNESSES[0]!;

export type AgentProviderCapability =
  | "builtInToolsDisabled"
  | "strictMcpConfig"
  | "mcpServers"
  | "allowedToolPatterns"
  | "systemPromptReplaced"
  | "modelAlias"
  | "reasoningEffort"
  | "sessionResume"
  | "sessionStartHook"
  | "deniedAmbientAuthorities";

export interface AgentProviderCapabilitySpelling {
  readonly capability: AgentProviderCapability;
  readonly flags: readonly string[];
}

/** A Claude spelling also names the `claude --help` text that proves the installed CLI has it. */
export interface ClaudeCapabilitySpelling extends AgentProviderCapabilitySpelling {
  readonly evidence: readonly string[];
}

function spelling(
  capability: AgentProviderCapability,
  flags: readonly string[],
): AgentProviderCapabilitySpelling {
  return Object.freeze({ capability, flags: Object.freeze([...flags]) });
}

function claudeSpelling(
  capability: AgentProviderCapability,
  evidence: readonly string[],
  flags: readonly string[],
): ClaudeCapabilitySpelling {
  return Object.freeze({ ...spelling(capability, flags), evidence: Object.freeze([...evidence]) });
}

export const PI_PRODUCT_AMBIENT_DENIALS: readonly string[] = Object.freeze([
  "--no-skills",
  "--no-prompt-templates",
  "--no-context-files",
  "--no-approve",
]);

export const CLAUDE_PRODUCT_CAPABILITY_SPELLINGS: readonly ClaudeCapabilitySpelling[] =
  Object.freeze([
    claudeSpelling(
      "builtInToolsDisabled",
      ["--tools <tools...>", 'Use "" to disable all'],
      ["--tools", ""],
    ),
    claudeSpelling("strictMcpConfig", ["--strict-mcp-config"], ["--strict-mcp-config"]),
    claudeSpelling("mcpServers", ["--mcp-config <configs...>"], ["--mcp-config"]),
    claudeSpelling("allowedToolPatterns", ["--allowedTools"], ["--allowedTools"]),
    // Claude lists the file form only as `--system-prompt[-file]`; Pi reads a path given to `--system-prompt`.
    claudeSpelling("systemPromptReplaced", ["--system-prompt[-file]"], ["--system-prompt-file"]),
    claudeSpelling("modelAlias", ["--model <model>"], ["--model"]),
    claudeSpelling("reasoningEffort", ["--effort <level>"], ["--effort"]),
    claudeSpelling("sessionResume", ["--continue", "--resume"], []),
    // The hook publishes the conversation id working drafts are keyed by.
    claudeSpelling("sessionStartHook", ["--settings <file-or-json>"], ["--settings"]),
  ]);

/** The pinned Pi's (`PINNED_PI_VERSION`) spellings. */
export const PI_PRODUCT_CAPABILITY_SPELLINGS: readonly AgentProviderCapabilitySpelling[] =
  Object.freeze([
    spelling("builtInToolsDisabled", ["--no-builtin-tools"]),
    spelling("strictMcpConfig", ["--no-extensions"]),
    spelling("mcpServers", ["--extension"]),
    spelling("allowedToolPatterns", ["--tools"]),
    spelling("systemPromptReplaced", ["--system-prompt"]),
    spelling("modelAlias", ["--model"]),
    spelling("reasoningEffort", ["--thinking"]),
    spelling("sessionResume", []),
    spelling("deniedAmbientAuthorities", PI_PRODUCT_AMBIENT_DENIALS),
  ]);

export function agentProviderCapabilitySpellings(
  harness: AgentProviderHarness,
): readonly AgentProviderCapabilitySpelling[] {
  return harness === "claude"
    ? CLAUDE_PRODUCT_CAPABILITY_SPELLINGS
    : PI_PRODUCT_CAPABILITY_SPELLINGS;
}

/** The pinned Pi's RPC-mode flags; only Helm's session launches Pi in RPC mode. */
export const PI_RPC_MODE_FLAGS: readonly string[] = Object.freeze(["--mode", "rpc"]);

export interface ProviderEnvironmentAllowance {
  readonly names: readonly string[];
  readonly prefixes: readonly string[];
}

const PROVIDER_BASE_ENVIRONMENT: ProviderEnvironmentAllowance = Object.freeze({
  names: Object.freeze([
    "HOME",
    "PATH",
    "SHELL",
    "USER",
    "LOGNAME",
    "LANG",
    "LANGUAGE",
    "LC_ALL",
    "LC_CTYPE",
    "LC_MESSAGES",
    "LC_NUMERIC",
    "LC_TIME",
    "LC_COLLATE",
    "TERM",
    "TERMINFO",
    "COLORTERM",
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "NO_COLOR",
    "FORCE_COLOR",
    "CLICOLOR",
    "CLICOLOR_FORCE",
    "TMPDIR",
    "TZ",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "SystemRoot",
    "SYSTEMROOT",
    "SystemDrive",
    "COMSPEC",
    "PATHEXT",
    "TEMP",
    "TMP",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
  ]),
  prefixes: Object.freeze([]),
});

/**
 * Every variable Pi's providers read (`@earendil-works/pi-ai`: `env-api-keys.js`, `providers/`,
 * `api/`, `auth/`), so a chat and the service's Pi calls see the providers Pi itself would. A test
 * reads the installed Pi's names and fails on one missing here. A key that a `models.json` entry
 * names by its own variable is not admitted.
 */
export const PI_PROVIDER_ENVIRONMENT: ProviderEnvironmentAllowance = Object.freeze({
  names: Object.freeze([
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_OAUTH_TOKEN",
    "ANTHROPIC_FEDERATION_RULE_ID",
    "ANTHROPIC_IDENTITY_TOKEN_FILE",
    "ANTHROPIC_ORGANIZATION_ID",
    "ANTHROPIC_SERVICE_ACCOUNT_ID",
    "ANTHROPIC_WORKSPACE_ID",
    "ANT_LING_API_KEY",
    "OPENAI_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "AZURE_OPENAI_BASE_URL",
    "AZURE_OPENAI_RESOURCE_NAME",
    "AZURE_OPENAI_API_VERSION",
    "AZURE_OPENAI_DEPLOYMENT_NAME_MAP",
    "DEEPSEEK_API_KEY",
    "NVIDIA_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_CLOUD_API_KEY",
    "GOOGLE_CLOUD_PROJECT",
    "GCLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GROQ_API_KEY",
    "CEREBRAS_API_KEY",
    "XAI_API_KEY",
    "TYPESAFE_API_KEY",
    "RADIUS_API_KEY",
    "META_API_KEY",
    "HF_TOKEN",
    "COPILOT_GITHUB_TOKEN",
    "FIREWORKS_API_KEY",
    "TOGETHER_API_KEY",
    "BASETEN_API_KEY",
    "OPENROUTER_API_KEY",
    "AI_GATEWAY_API_KEY",
    "ZAI_API_KEY",
    "ZAI_CODING_CN_API_KEY",
    "MISTRAL_API_KEY",
    "MINIMAX_API_KEY",
    "MINIMAX_CN_API_KEY",
    "MOONSHOT_API_KEY",
    "OPENCODE_API_KEY",
    "KIMI_API_KEY",
    "KIMI_OAUTH_HOST",
    "KIMI_CODE_OAUTH_HOST",
    "CLOUDFLARE_API_KEY",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_GATEWAY_ID",
    "QWEN_TOKEN_PLAN_API_KEY",
    "QWEN_TOKEN_PLAN_CN_API_KEY",
    "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
    "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
    "QWEN_TOKEN_PLAN_TEAM_API_KEY",
    "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
    "XIAOMI_API_KEY",
    "XIAOMI_TOKEN_PLAN_CN_API_KEY",
    "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
    "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
    "KARST_PI_PRESENTATION_PROFILE",
    "AWS_PROFILE",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_BEARER_TOKEN_BEDROCK",
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_BEDROCK_FORCE_CACHE",
    "AWS_BEDROCK_FORCE_HTTP1",
    "AWS_BEDROCK_SKIP_AUTH",
    // The AWS SDK's credential chain under Pi's Bedrock provider; Pi's own sources do not name them.
    "AWS_ROLE_ARN",
    "AWS_ROLE_SESSION_NAME",
    "AWS_SHARED_CREDENTIALS_FILE",
    "AWS_CONFIG_FILE",
    "AWS_CONTAINER_AUTHORIZATION_TOKEN",
    "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
    "AWS_EC2_METADATA_DISABLED",
  ]),
  prefixes: Object.freeze(["PI_"]),
});

const CLAUDE_PROVIDER_ENVIRONMENT: ProviderEnvironmentAllowance = Object.freeze({
  names: Object.freeze([
    "AWS_PROFILE",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_BEARER_TOKEN_BEDROCK",
    "AWS_REGION",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "CLOUD_ML_REGION",
  ]),
  prefixes: Object.freeze(["ANTHROPIC_", "CLAUDE_"]),
});

export function providerEnvironmentAllowance(
  harness: AgentProviderHarness,
): ProviderEnvironmentAllowance {
  const provider = harness === "claude" ? CLAUDE_PROVIDER_ENVIRONMENT : PI_PROVIDER_ENVIRONMENT;
  return Object.freeze({
    names: Object.freeze([
      ...PROVIDER_BASE_ENVIRONMENT.names,
      ...provider.names,
      ...(harness === "pi" ? ["KARST_PI_BUFFER_ANTHROPIC_TOOL_INPUT"] : []),
    ]),
    prefixes: Object.freeze([...PROVIDER_BASE_ENVIRONMENT.prefixes, ...provider.prefixes]),
  });
}

export function composeProviderEnvironment(input: {
  readonly harness: AgentProviderHarness;
  readonly ambient: Readonly<Record<string, string | undefined>>;
  readonly overlay: Readonly<Record<string, string>>;
}): Readonly<Record<string, string>> {
  const allowance = providerEnvironmentAllowance(input.harness);
  const composed: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.ambient)) {
    if (value === undefined) continue;
    if (!allowedName(allowance, name)) continue;
    composed[name] = value;
  }
  for (const [name, value] of Object.entries(input.overlay)) composed[name] = value;
  return Object.freeze(composed);
}

function allowedName(allowance: ProviderEnvironmentAllowance, name: string): boolean {
  return (
    allowance.names.includes(name) || allowance.prefixes.some((prefix) => name.startsWith(prefix))
  );
}
