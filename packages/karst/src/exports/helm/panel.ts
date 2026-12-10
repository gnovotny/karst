/**
 * `karst/helm/panel`: Helm's panel and the browser shell's mounts. `karst/helm`'s embedded panel
 * loads this module after the application's first render, and the shell imports it from the
 * release's library partition, so the shell and the application share one Solid, catalog, chat and
 * Helm instance. It is not in the project import roster. The release build keeps the panel's catalog
 * imports external as `karst/catalog`, so the panel shares the project's catalog instances, and its
 * `@karst/chat` imports external as `karst/chat`'s `chatInternals`, so the panel and the
 * application's chats share one copy of the chat, which `karst/chat` installs when it loads.
 */
export { HelmPanel, mountHelmPanel } from "../../../../helm/src/panel/helm-panel";
export { mountHelmChrome } from "../../../../helm/src/panel/helm-chrome";
export { mountHistoryPanel } from "../../../../helm/src/panel/history-panel";
export { mountLogsPanel } from "../../../../helm/src/panel/logs-panel";
export { mountProjectionPanel } from "../../../../helm/src/panel/projection-panel";
export { mountProvidersPanel } from "../../../../helm/src/panel/providers-panel";
export { mountResourcesPanel } from "../../../../helm/src/panel/resources-panel";
export { mountSettingsPanel } from "../../../../helm/src/panel/settings-panel";
