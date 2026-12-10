import {
  helmEffectiveMode,
  helmShownWidth,
  readStoredHelmLayout,
} from "@karst/client-runtime/helm-document";
import { whenHelmMayRender } from "@karst/client-runtime/karstbox-bridge";

import { awaitShellParsed } from "./project-bootstrap";
import { loadProjectHelmPanel } from "./project-shell-module-loader";

/**
 * Runs `show` once the Helm chrome first shows `host` as the selected `tab`, so a tab that is
 * never opened is never rendered. The chrome marks hosts as tab panels at setup and sets the shell's
 * `data-tab` with every panel's `hidden` in one effect, so all three must agree. Returns a function
 * that stops waiting.
 */
export function whenProjectPanelShown(
  host: HTMLElement,
  tab: string,
  show: () => void,
): () => void {
  const shell = host.closest<HTMLElement>("[data-helm-shell]");
  const shown = (): boolean =>
    shell?.dataset.tab === tab && host.getAttribute("role") === "tabpanel" && !host.hidden;
  if (shown()) {
    show();
    return () => {};
  }
  const Observer = host.ownerDocument.defaultView!.MutationObserver;
  const observer = new Observer(() => {
    if (!shown()) return;
    observer.disconnect();
    show();
  });
  observer.observe(shell ?? host, {
    attributes: true,
    subtree: true,
    attributeFilter: ["data-tab", "role", "hidden"],
  });
  return () => observer.disconnect();
}

/**
 * The chrome mounts after the application's first paint (its module loads first; a karstbox
 * editor's also waits for the first delivery), so the shell sets the stored layout on the aside
 * first, and the application paints at the width it keeps. A hidden frame's viewport is 0 wide, so
 * the mode and width wait for a `ResizeObserver`, which reports after the shown frame's first layout
 * and before its first paint; a `resize` event comes a frame after that paint. Returns the stop,
 * which the chrome's mount calls as it takes over.
 */
function applyStoredHelmLayout(document: Document, host: HTMLElement): () => void {
  const aside = host.closest<HTMLElement>("[data-helm-shell]");
  const view = document.defaultView;
  if (aside === null || view === null) return () => {};
  const stored = readStoredHelmLayout((key) => {
    try {
      return view.sessionStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  });
  aside.dataset.state = stored.open ? "open" : "closed";
  const apply = (): void => {
    const viewport = view.innerWidth;
    if (!(viewport > 0)) return;
    const mode = helmEffectiveMode(stored.mode, viewport);
    aside.dataset.mode = mode;
    aside.style.setProperty(
      "--host-helm-width",
      `${helmShownWidth(stored.width, mode, viewport)}px`,
    );
  };
  apply();
  if (typeof view.ResizeObserver !== "function") return () => {};
  const observer = new view.ResizeObserver(apply);
  observer.observe(document.documentElement);
  return () => observer.disconnect();
}

/**
 * Current-shell navigation is available even when no project application can mount. Called once the
 * bootstrap has marked a karstbox editor: its chrome loads and renders only after the first
 * delivery (`whenHelmMayRender`).
 */
export function createProjectHelmChrome(document: Document, load = loadProjectHelmPanel): void {
  const host = document.querySelector<HTMLElement>("[data-helm-chrome]");
  if (!host) return;
  const stopLayout = applyStoredHelmLayout(document, host);
  const path = host.getAttribute("data-helm-chrome-module") ?? "";
  const mount = (): void => {
    host.replaceChildren();
    void Promise.all([load(path), awaitShellParsed(document)])
      .then(([value]) => {
        const module = value as { mountHelmChrome?: (element: HTMLElement) => () => void } | null;
        if (typeof module?.mountHelmChrome !== "function")
          throw new TypeError("the panel module does not export mountHelmChrome");
        host.replaceChildren();
        stopLayout();
        // This chrome lives for the document, independently of application releases.
        module.mountHelmChrome(host);
      })
      .catch((error: unknown) => {
        host.replaceChildren();
        const notice = document.createElement("p");
        notice.setAttribute("role", "alert");
        notice.textContent = `Studio could not load: ${error instanceof Error ? error.message : String(error)}`;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Retry Studio";
        retry.addEventListener("click", mount, { once: true });
        host.append(notice, retry);
      });
  };
  whenHelmMayRender(document, mount);
}
