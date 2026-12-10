/** Current-shell Projection, Providers, Settings, Logs and Resources controls exist independently of any retained application image. */
import {
  announceFirstDelivery,
  createKarstboxBridge,
  reachableKarstboxPageOrigin,
  readKarstboxBrowserClientId,
  whenHelmMayRender,
  type KarstboxBridgeHostElement,
} from "@karst/client-runtime/karstbox-bridge";

import { whenProjectPanelShown } from "./project-browser-chrome";
import {
  isProjectShellJavascriptPath,
  loadProjectHelmPanel,
  loadProjectShellJavascript,
} from "./project-shell-module-loader";

/** Set on `<html>` for a karstbox editor (`project-browser-client.ts`). */
const PROJECT_KARSTBOX_ATTRIBUTE = "data-karstbox";

export const PROJECT_PROJECTION_ELEMENT_ATTRIBUTE = "data-projection";
export const PROJECT_PROJECTION_MODULE_ATTRIBUTE = "data-projection-module";
/** The projection graph's G6 shell asset (`ProjectShellAssets.start`). */
export const PROJECT_PROJECTION_GRAPH_MODULE_ATTRIBUTE = "data-projection-graph-module";
export const PROJECT_PROVIDERS_ELEMENT_ATTRIBUTE = "data-providers";
export const PROJECT_PROVIDERS_MODULE_ATTRIBUTE = "data-providers-module";
export const PROJECT_SETTINGS_ELEMENT_ATTRIBUTE = "data-settings";
export const PROJECT_SETTINGS_MODULE_ATTRIBUTE = "data-settings-module";
export const PROJECT_LOGS_ELEMENT_ATTRIBUTE = "data-logs";
export const PROJECT_LOGS_MODULE_ATTRIBUTE = "data-logs-module";
export const PROJECT_RESOURCES_ELEMENT_ATTRIBUTE = "data-resources";
export const PROJECT_RESOURCES_MODULE_ATTRIBUTE = "data-resources-module";

export interface SettingsPanelMount {
  dispose(): void;
  prepareReload(): boolean;
}

/**
 * The trusted shell owns dynamic module import: library code cannot import a URL (the partition
 * refuses a non-literal `import()`), so the Projection host carries a loader for the graph's G6
 * module, as the Helm host carries the highlighter's (`project-browser-helm.ts`).
 */
export interface ProjectionGraphHostElement extends HTMLElement {
  karstLoadProjectionGraph?: () => Promise<unknown>;
}

/** Installs the host's G6 loader; every graph view shares one load. */
function installProjectionGraphLoader(document: Document): void {
  const host = document.querySelector<ProjectionGraphHostElement>(
    `[${PROJECT_PROJECTION_ELEMENT_ATTRIBUTE}]`,
  );
  const path = host?.getAttribute(PROJECT_PROJECTION_GRAPH_MODULE_ATTRIBUTE) ?? "";
  if (host === null || !isProjectShellJavascriptPath(path)) return;
  let loading: Promise<unknown> | undefined;
  host.karstLoadProjectionGraph = () => (loading ??= loadProjectShellJavascript(path));
}

/**
 * The shell owns a karstbox editor's page bridge, so the frame shows at its first delivery with no
 * Helm module loaded, even when the Helm library fails to load. It hands the bridge to Settings on
 * the `[data-settings]` host, and to the footer and Resources on the `[data-helm-chrome]` and
 * `[data-resources]` hosts. An unframed editor has no page to act on and gets none. Returns the
 * disposal.
 */
function startKarstboxBridge(document: Document): () => void {
  const pageOrigin = reachableKarstboxPageOrigin(document);
  const view = document.defaultView;
  if (view === null || pageOrigin === null) return () => {};
  const bridge = createKarstboxBridge({
    window: view,
    pageOrigin,
    browserClientId: readKarstboxBrowserClientId(document)!,
  });
  const stopDelivery = announceFirstDelivery(document, bridge);
  const hosts = [
    ...document.querySelectorAll<KarstboxBridgeHostElement>(
      `[${PROJECT_SETTINGS_ELEMENT_ATTRIBUTE}], [data-helm-chrome], [${PROJECT_RESOURCES_ELEMENT_ATTRIBUTE}]`,
    ),
  ];
  for (const host of hosts) host.karstboxBridge = bridge;
  return () => {
    stopDelivery();
    bridge.dispose();
    for (const host of hosts) delete host.karstboxBridge;
  };
}

type PanelExport =
  | "mountLogsPanel"
  | "mountProjectionPanel"
  | "mountProvidersPanel"
  | "mountResourcesPanel"
  | "mountSettingsPanel";

function panelMount(
  value: unknown,
  name: PanelExport,
): (element: HTMLElement) => SettingsPanelMount {
  const mount =
    value === null || typeof value !== "object"
      ? undefined
      : (value as Record<string, unknown>)[name];
  if (typeof mount !== "function") throw new TypeError(`the Helm module does not export ${name}`);
  return mount as (element: HTMLElement) => SettingsPanelMount;
}

function createProjectPanel(
  document: Document,
  load: (path: string) => Promise<unknown>,
  panel: {
    readonly element: string;
    readonly module: string;
    readonly tab: string;
    readonly name: PanelExport;
    readonly label: string;
    /** Render at once instead of on the tab's first show. */
    readonly eager: boolean;
  },
): SettingsPanelMount {
  const host = document.querySelector<HTMLElement>(`[${panel.element}]`);
  const path = host?.getAttribute(panel.module) ?? "";
  let disposed = false;
  let loading = false;
  let mounted: SettingsPanelMount | undefined;
  const mount = (): void => {
    if (disposed || loading || mounted !== undefined || host === null) return;
    loading = true;
    host.replaceChildren();
    void load(path)
      .then((value) => panelMount(value, panel.name))
      .then((mountPanel) => {
        loading = false;
        if (disposed) return;
        host.replaceChildren();
        mounted = mountPanel(host);
      })
      .catch((error: unknown) => {
        loading = false;
        if (disposed) return;
        mounted?.dispose();
        mounted = undefined;
        host.replaceChildren();
        const notice = document.createElement("p");
        notice.setAttribute("role", "alert");
        notice.textContent = `${panel.label} could not load: ${error instanceof Error ? error.message : String(error)}`;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = `Retry ${panel.label.toLowerCase()}`;
        retry.addEventListener("click", mount);
        host.append(notice, retry);
      });
  };
  // A hidden tab renders on first show; until then reload preparation has no input to keep.
  let stopWaiting = (): void => {};
  if (host !== null && panel.eager) stopWaiting = whenHelmMayRender(document, mount);
  else if (host !== null) stopWaiting = whenProjectPanelShown(host, panel.tab, mount);
  return {
    dispose() {
      disposed = true;
      stopWaiting();
      mounted?.dispose();
      mounted = undefined;
      host?.replaceChildren();
    },
    prepareReload: () => mounted?.prepareReload() ?? true,
  };
}

export function createProjectSettings(
  document: Document,
  load: (path: string) => Promise<unknown> = loadProjectHelmPanel,
): SettingsPanelMount {
  installProjectionGraphLoader(document);
  const stopBridge = startKarstboxBridge(document);
  const panels = [
    createProjectPanel(document, load, {
      element: PROJECT_PROJECTION_ELEMENT_ATTRIBUTE,
      module: PROJECT_PROJECTION_MODULE_ATTRIBUTE,
      tab: "projection",
      name: "mountProjectionPanel",
      label: "Projection",
      eager: false,
    }),
    createProjectPanel(document, load, {
      element: PROJECT_PROVIDERS_ELEMENT_ATTRIBUTE,
      module: PROJECT_PROVIDERS_MODULE_ATTRIBUTE,
      tab: "providers",
      name: "mountProvidersPanel",
      label: "Providers",
      eager: false,
    }),
    // In a karstbox editor, Settings shows the page's reports as toasts and reports the first
    // accepted change. They must work without the tab's first show, once the first delivery allows.
    createProjectPanel(document, load, {
      element: PROJECT_SETTINGS_ELEMENT_ATTRIBUTE,
      module: PROJECT_SETTINGS_MODULE_ATTRIBUTE,
      tab: "settings",
      name: "mountSettingsPanel",
      label: "Settings",
      eager: document.documentElement.hasAttribute(PROJECT_KARSTBOX_ATTRIBUTE),
    }),
    // The browser runtime offers no Logs tab, so there this waits and loads nothing.
    createProjectPanel(document, load, {
      element: PROJECT_LOGS_ELEMENT_ATTRIBUTE,
      module: PROJECT_LOGS_MODULE_ATTRIBUTE,
      tab: "logs",
      name: "mountLogsPanel",
      label: "Logs",
      eager: false,
    }),
    // Loads at the Resources tab's first show.
    createProjectPanel(document, load, {
      element: PROJECT_RESOURCES_ELEMENT_ATTRIBUTE,
      module: PROJECT_RESOURCES_MODULE_ATTRIBUTE,
      tab: "resources",
      name: "mountResourcesPanel",
      label: "Resources",
      eager: false,
    }),
  ];
  return {
    dispose() {
      for (const panel of panels) panel.dispose();
      stopBridge();
    },
    // Every panel prepares, even after one fails to keep its input.
    prepareReload: () => panels.map((panel) => panel.prepareReload()).every(Boolean),
  };
}
