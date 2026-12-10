// Helm panel. The conversations channel, the transcript and the
// application conversations implementation are `@karst/chat`'s.
export { HelmPanel, type HelmPanelProps } from "./helm-panel";
export {
  HELM_ELEMENT_ATTRIBUTE,
  HelmRoot,
  type HelmRootClientOnly,
  type HelmRootFaultPort,
  type HelmRootProps,
  helmElement,
  createHelmRoot,
  mountEmbeddedHelmPanel,
} from "./helm-root";
export { mountHelmPanel } from "./helm-panel";
export {
  type ConversationSelection,
  helmPageSelection,
  createConversationSelection,
  setHelmPageSelection,
} from "./selection";
export { HELM_STORAGE_KEYS } from "./storage";
export {
  mountHistoryPanel,
  type HistoryPanelMount,
  type HistoryPanelOptions,
  type HistoryInstallation,
} from "./history-panel";
export {
  createDependencyChannel,
  dependencyPageChannel,
  type DependencyChannel,
  type DependencyReply,
} from "./dependency-channel";
export {
  createHistoryChannel,
  historyPageChannel,
  type HistoryChannel,
  type HistoryCommandResult,
} from "./history-channel";
export {
  mountProvidersPanel,
  type ProvidersPanelMount,
  type ProvidersPanelOptions,
} from "./providers-panel";
export {
  mountSettingsPanel,
  type SettingsPanelMount,
  type SettingsPanelOptions,
} from "./settings-panel";
export { mountLogsPanel, type LogsPanelMount } from "./logs-panel";
export { mountResourcesPanel, type ResourcesPanelMount } from "./resources-panel";
export { mountProjectionPanel, type ProjectionPanelMount } from "./projection-panel";
export { helmSidePanel, SIDE_PANEL_MIN_WIDTH, type HelmSidePanel } from "./side-panel";
export {
  type HelmBinding,
  type HelmBindingView,
  type HelmExtensionUiResponse,
  type HelmInput,
  useHelmBinding,
} from "./use-helm";
export { mountHelmChrome } from "./helm-chrome";
