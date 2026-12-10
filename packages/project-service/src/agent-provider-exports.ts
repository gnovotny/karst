// `@karst/project-service/agent-provider`: the Pi and Claude launch composition shared by
// `karst agent` and Helm's service-owned Pi session.
// A subpath of its own keeps the foundation entry point free of provider launch concerns.
export { importPiLibrary } from "./pi-library.js";
export {
  AGENT_PROVIDER_HARNESSES,
  DEFAULT_AGENT_PROVIDER_HARNESS,
  CLAUDE_PRODUCT_CAPABILITY_SPELLINGS,
  PI_PRODUCT_AMBIENT_DENIALS,
  PI_PRODUCT_CAPABILITY_SPELLINGS,
  PI_RPC_MODE_FLAGS,
  PINNED_PI_VERSION,
  agentProviderCapabilitySpellings,
  composeProviderEnvironment,
  providerEnvironmentAllowance,
  type AgentProviderCapability,
  type AgentProviderCapabilitySpelling,
  type ClaudeCapabilitySpelling,
  type AgentProviderHarness,
  type ProviderEnvironmentAllowance,
} from "./agent-provider-capabilities.js";
export {
  ProviderCommandError,
  PINNED_PI_PREFLIGHT,
  buildProviderCommand,
  materializeProviderConfiguration,
  preflightProviderClient,
  prepareProviderConfiguration,
  newProviderLaunchId,
  providerTransportAllowlist,
  removeProviderConfiguration,
  resolveProviderSelection,
  writeProviderConfiguration,
  type AgentMcpProxyLaunch,
  type PreparedProviderConfiguration,
  type ProviderConfigurationFile,
  type AgentProviderSessionSelection,
  type ProviderCapabilityPreflight,
  type ProviderCommand,
  type ProviderCommandFailureReason,
  type ProviderConfigurationPort,
  type ProviderSelectionDefaults,
  type ProviderSelectionInput,
  type ResolvedProviderSelection,
} from "./agent-provider-command.js";
export {
  PI_SOURCE_RECOVERY_RECORD_NAME,
  piSourceRecoveryRecordPath,
  piSourceRecoverySessionRecordPath,
} from "./agent-provider-recovery-path.js";
export { SOURCE_PREVIEW_TOOL_NAMES_V1 } from "./source-preview-tools.js";
export {
  KARST_PROVIDER_ID,
  KARST_RETRY_CUSTOM_TYPE,
  karstOutputCapRetry,
} from "@karst/chat/karst-provider";
export { staticKarstProviderConfig } from "./karst-provider-config.js";
export { defaultPiSelection, observePiDefaults } from "./provider-default-model.js";
export {
  needsPiDefaults,
  nodeAgentProviderPreferencesStore,
  rememberedProviderSelection,
  sameProviderSelection,
  savedProviderSelection,
  type AgentProviderPreferencesStore,
  type RememberedProviderSelection,
} from "./agent-provider-preferences.js";
export {
  encodeAgentMcpClientConfigV1,
  ownAgentMcpClientConfigV1,
  AgentMcpClientConfigError,
  type AgentMcpClientConfigV1,
  type AgentMcpInvocationOwnerModeV1,
} from "./agent-mcp-client-config.js";
export { defaultPiExtensionEntryPath } from "./agent-provider-entry-paths.js";
export {
  ensureAgentConfigurationDirectory,
  CLAUDE_EXECUTABLE,
  nodePinnedPiCliPath,
  nodeProbeProviderHelp,
  nodeProviderProcess,
  nodeProviderConfigurationFiles,
} from "./agent-provider-node.js";
