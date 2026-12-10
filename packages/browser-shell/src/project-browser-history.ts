/** Current service controls, independent of Helm embedded in a retained application. */
import { whenProjectPanelShown } from "./project-browser-chrome";
import { loadProjectHelmPanel } from "./project-shell-module-loader";
import { persistPageComposer } from "@karst/chat/composer-store";

export const PROJECT_HISTORY_ELEMENT_ATTRIBUTE = "data-history";
export const PROJECT_HISTORY_MODULE_ATTRIBUTE = "data-history-module";

interface HistoryInstallation {
  readonly phase: string;
  readonly versionId: string | null;
}
export interface HistoryPanelMount {
  dispose(): void;
  prepareReload(): boolean;
  setInstalled(observation: HistoryInstallation): void;
}
interface HistoryPanelModule {
  mountHistoryPanel(element: HTMLElement): HistoryPanelMount;
}

function panelModule(value: unknown): HistoryPanelModule {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof (value as Partial<HistoryPanelModule>).mountHistoryPanel !== "function"
  ) {
    throw new TypeError("the history module does not export mountHistoryPanel");
  }
  return value as HistoryPanelModule;
}

/**
 * Writes the page's unsent chat drafts (the `@karst/chat` composer store, shared by every panel
 * and application chat on the page) to this tab's storage before a document reload: whether
 * storage holds them.
 */
export function preserveProjectComposer(view: Window): boolean {
  return persistPageComposer(view);
}

export function createProjectHistory(
  document: Document,
  load: (path: string) => Promise<unknown> = loadProjectHelmPanel,
): HistoryPanelMount {
  const host = document.querySelector<HTMLElement>(`[${PROJECT_HISTORY_ELEMENT_ATTRIBUTE}]`);
  const path = host?.getAttribute(PROJECT_HISTORY_MODULE_ATTRIBUTE) ?? "";
  let disposed = false;
  let mounted: HistoryPanelMount | undefined;
  let installation: HistoryInstallation = { phase: "waiting", versionId: null };
  let loading = false;
  const mount = (): void => {
    if (disposed || loading || mounted !== undefined || host === null) return;
    loading = true;
    host.replaceChildren();
    void load(path)
      .then(panelModule)
      .then((module) => {
        loading = false;
        if (disposed) return;
        host.replaceChildren();
        mounted = module.mountHistoryPanel(host);
        mounted.setInstalled(installation);
      })
      .catch((error: unknown) => {
        loading = false;
        if (disposed) return;
        mounted?.dispose();
        mounted = undefined;
        host.replaceChildren();
        const notice = document.createElement("p");
        notice.setAttribute("role", "alert");
        notice.textContent = `History could not load: ${error instanceof Error ? error.message : String(error)}`;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Retry history";
        retry.addEventListener("click", mount);
        host.append(notice, retry);
      });
  };
  // A hidden tab renders on first show; until then reload preparation has no input to keep.
  const stopWaiting = host === null ? () => {} : whenProjectPanelShown(host, "history", mount);
  return {
    dispose() {
      disposed = true;
      stopWaiting();
      mounted?.dispose();
      mounted = undefined;
      host?.replaceChildren();
    },
    prepareReload: () => mounted?.prepareReload() ?? true,
    setInstalled(observation) {
      installation = observation;
      mounted?.setInstalled(observation);
    },
  };
}

/**
 * How long a started document reload is presumed in flight. A document still running after it
 * (the navigation was cancelled, e.g. by an authored `beforeunload` guard) reloads afresh on the
 * next request and reports its state again.
 */
export const PROJECT_RELOAD_SETTLE_MS = 15_000;

/** One synchronous checkpoint before every shell-controlled document navigation. */
export function createPreservedProjectReload(
  document: Document,
  history: Pick<HistoryPanelMount, "prepareReload">,
  reload: () => void,
  now: () => number = Date.now,
): () => boolean {
  /** When the reload in flight was started; requests within the settle window join it. */
  let reloadingSince: number | undefined;
  let notice: HTMLElement | undefined;
  const request = (): boolean => {
    if (reloadingSince !== undefined && now() - reloadingSince < PROJECT_RELOAD_SETTLE_MS)
      return true;
    reloadingSince = undefined;
    const view = document.defaultView;
    // Check both even when the first fails, so each presenter can report its own failure.
    const composerReady = view === null || preserveProjectComposer(view);
    const historyReady = history.prepareReload();
    if (!composerReady || !historyReady) {
      if (notice === undefined) {
        notice = document.createElement("section");
        notice.setAttribute("data-history-reload-blocked", "");
        notice.setAttribute("role", "alert");
        const text = document.createElement("p");
        text.textContent =
          "This browser has not switched versions. Browser storage could not preserve your input. Keep this page open, copy any unsaved input, or free storage and retry.";
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Retry version switch";
        retry.addEventListener("click", request);
        notice.append(text, retry);
        const host = document.querySelector(`[${PROJECT_HISTORY_ELEMENT_ATTRIBUTE}]`);
        if (host !== null) host.after(notice);
        else document.body.prepend(notice);
      }
      return false;
    }
    notice?.remove();
    reload();
    reloadingSince = now();
    return true;
  };
  return request;
}
