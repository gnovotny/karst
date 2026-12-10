// The current shell owns navigation; independently mounted sections keep their own lifetimes.
export const HELM_SHELL_CHANGED_EVENT = "host:helm-shell-changed";
export const HELM_HIDE_EVENT = "host:hide-helm";
export const HELM_TAB_KEY = "karst.helm.selected-tab";
export const HELM_TABS = [
  "chat",
  "projection",
  "history",
  "providers",
  "settings",
  "logs",
  "programs",
  "resources",
] as const;
export type HelmTab = (typeof HELM_TABS)[number];

/** The tabs a document offers: the browser runtime keeps no log, so it has no Logs tab. */
export function helmTabsFor(karstbox: boolean): readonly HelmTab[] {
  return karstbox ? HELM_TABS.filter((tab) => tab !== "logs") : HELM_TABS;
}
/** Opens Helm on one tab (`HelmShowTabDetail`); without the shell chrome nothing listens. */
export const HELM_SHOW_TAB_EVENT = "host:helm-show-tab";
export interface HelmShowTabDetail {
  readonly tab: HelmTab;
}

export function showHelmTab(document: Document, tab: HelmTab): void {
  document.dispatchEvent(
    new CustomEvent<HelmShowTabDetail>(HELM_SHOW_TAB_EVENT, { detail: { tab } }),
  );
}

/** An element waits to be edited in Structure (`takePageElementEdit`). */
export const PAGE_ELEMENT_EDIT_EVENT = "host:helm-edit-element";
// On the page's global: the chat panel and the Structure tab are separate bundles.
const PAGE_ELEMENT_EDIT = Symbol.for("karst.helm.page-element-edit.v1");
const pageElementEdit = globalThis as { [PAGE_ELEMENT_EDIT]?: Element };

/** Opens Structure to edit `element`; the request waits until the tab, loaded at its first show, takes it. */
export function requestPageElementEdit(element: Element): void {
  const document = element.ownerDocument;
  pageElementEdit[PAGE_ELEMENT_EDIT] = element;
  showHelmTab(document, "projection");
  document.dispatchEvent(new CustomEvent(PAGE_ELEMENT_EDIT_EVENT));
}

/** The element waiting to be edited in `document`, taken once. */
export function takePageElementEdit(document: Document): Element | undefined {
  const element = pageElementEdit[PAGE_ELEMENT_EDIT];
  if (element?.ownerDocument !== document) return undefined;
  delete pageElementEdit[PAGE_ELEMENT_EDIT];
  return element;
}

export function helmShellHost(document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-helm-shell]");
}

/**
 * The Programs tab's host. It has no module of its own: each Helm panel portals its program
 * workspace into it, so tools keep the panel's owner and application access.
 */
export function helmProgramsHost(document: Document): HTMLElement | null {
  return helmShellHost(document)?.querySelector<HTMLElement>(":scope > [data-programs]") ?? null;
}

/**
 * The footer's status slot (`helm-chrome.tsx`), between Close and Pin. Each Helm panel portals its
 * link status into it; null until the chrome mounts, which `HELM_SHELL_CHANGED_EVENT` announces.
 */
export function helmFooterStatusHost(document: Document): HTMLElement | null {
  return (
    helmShellHost(document)?.querySelector<HTMLElement>(
      ":scope > [data-helm-footer] [data-helm-footer-status]",
    ) ?? null
  );
}

export function helmTabVisible(document: Document, tab: HelmTab): boolean {
  const host = helmShellHost(document);
  return host?.dataset.state === "open" && host.dataset.tab === tab;
}
