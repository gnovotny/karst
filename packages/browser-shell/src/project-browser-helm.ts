/**
 * The standalone Helm. While no project application with an
 * embedded panel is mounted, the shell mounts the panel module shipped beside it into a wrapper
 * inside the page's `[data-helm]` element. A release's generated Helm root
 * portals the application's own panel into that same element, and the standalone panel is then
 * disposed. An SSR application portals its panel only after hydration (an island document's
 * runtime mounts it as its own root then), so a running application without a panel keeps the
 * standalone panel until its panel appears. While both exist (between a release's commit and
 * its `active` phase, or until hydration ends) the frozen UI stylesheet hides the standalone
 * wrapper whenever the element holds another element child, so one panel shows.
 */
import {
  HELM_EMBEDDED_ATTRIBUTE,
  HELM_PANEL_PENDING_ATTRIBUTE,
} from "@karst/client-runtime/helm-document";
import { afterNextPaint, whenFirstDeliveryEnds } from "@karst/client-runtime/karstbox-bridge";

import {
  isProjectShellJavascriptPath,
  loadProjectHelmPanel,
  loadProjectShellJavascript,
} from "./project-shell-module-loader";

/** The chat host inside the Helm aside, before the application mount and outside its `inert` fence. */
export const PROJECT_HELM_ELEMENT_ATTRIBUTE = "data-helm";
/** The Programs tab's host; each Helm panel portals its program workspace into it. */
export const PROJECT_PROGRAMS_ELEMENT_ATTRIBUTE = "data-programs";
/** The side panel's host (`@karst/helm/panel` `side-panel.tsx`), inside the Helm aside so it stays Helm UI. */
export const PROJECT_HELM_SIDE_ELEMENT_ATTRIBUTE = "data-helm-side";
/** Carries the Helm panel module URL on the panel element (`ProjectShellAssets.html`). */
export const PROJECT_HELM_MODULE_ATTRIBUTE = "data-helm-module";
/** Content-addressed Shiki module shared by embedded and standalone panels. */
export const PROJECT_HELM_HIGHLIGHTER_MODULE_ATTRIBUTE = "data-helm-highlighter-module";

/** The wrapper the standalone panel renders into (`STANDALONE_ATTRIBUTE` in the UI stylesheet generator). */
export const PROJECT_HELM_STANDALONE_ATTRIBUTE = "data-helm-standalone";

/** The standalone module's contract (`@karst/helm/panel`'s `mountHelmPanel`). */
export interface StandaloneHelmModule {
  mountHelmPanel(element: HTMLElement): () => void;
}

export type StandaloneHelmLoader = (path: string) => Promise<unknown>;

/** The trusted shell owns dynamic module import; installed project dependencies never import a URL. */
export interface HelmHighlighterHostElement extends HTMLElement {
  karstLoadHighlighter?: () => Promise<unknown>;
}

export interface StandaloneHelm {
  /**
   * Mount the standalone panel when no application is mounted or the mounted application
   * carries no embedded panel; dispose it otherwise, or once the mounted application's embedded
   * panel appears. While a release installs into a document with no application (`installing`),
   * a panel not yet mounted waits: the release's embedded panel normally replaces it within the
   * install, and rendering it would delay the application's first render. A karstbox editor's
   * panel not yet mounted, and its module, also wait while its frame is hidden and its first
   * delivery outcome is unmarked: an installed release brings its embedded panel. The mark or the
   * frame becoming visible, whichever comes first, ends that wait and re-applies the last call after
   * the next paint. A panel already shown stays.
   */
  setApplicationMounted(mounted: boolean, installing?: boolean): void;
}

function ownModule(value: unknown): StandaloneHelmModule {
  const candidate = value as Partial<StandaloneHelmModule> | null;
  if (
    candidate === null ||
    typeof candidate !== "object" ||
    typeof candidate.mountHelmPanel !== "function"
  ) {
    throw new TypeError("the standalone Helm module does not export mountHelmPanel");
  }
  return candidate as StandaloneHelmModule;
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One controller per document. The panel element and module path are read once, when the shell
 * starts and before any application code runs; the module loads on the first request to show the
 * panel. A document without a panel element has no standalone panel.
 */
export function createStandaloneHelm(
  document: Document,
  load: StandaloneHelmLoader = loadProjectHelmPanel,
): StandaloneHelm {
  let wanted = false;
  let waiting = false;
  let loading: Promise<StandaloneHelmModule> | undefined;
  let mounted: { readonly wrapper: HTMLElement; readonly dispose: () => void } | undefined;

  const element = document.querySelector<HelmHighlighterHostElement>(
    `[${PROJECT_HELM_ELEMENT_ATTRIBUTE}]`,
  );
  const path = element?.getAttribute(PROJECT_HELM_MODULE_ATTRIBUTE) ?? "";
  // Until a panel or its failure notice is in the element, the chrome shows no launcher. The mark
  // goes in the next frame, before its paint, so the panel's dock has held its own mark by then.
  if (element !== null) {
    const root = document.documentElement;
    root.setAttribute(HELM_PANEL_PENDING_ATTRIBUTE, "");
    const frame = document.defaultView?.requestAnimationFrame;
    const settle = (): void => {
      const clear = (): void => root.removeAttribute(HELM_PANEL_PENDING_ATTRIBUTE);
      if (typeof frame === "function") frame.call(document.defaultView, clear);
      else clear();
    };
    if (element.childElementCount > 0 || typeof MutationObserver !== "function") settle();
    else {
      const arrived = new MutationObserver(() => {
        if (element.childElementCount === 0) return;
        arrived.disconnect();
        settle();
      });
      arrived.observe(element, { childList: true });
    }
  }
  const highlighterPath = element?.getAttribute(PROJECT_HELM_HIGHLIGHTER_MODULE_ATTRIBUTE) ?? "";
  if (element !== null && isProjectShellJavascriptPath(highlighterPath)) {
    let highlighterLoading: Promise<unknown> | undefined;
    element.karstLoadHighlighter = () =>
      (highlighterLoading ??= loadProjectShellJavascript(highlighterPath).catch(
        (error: unknown) => {
          highlighterLoading = undefined;
          throw error;
        },
      ));
  }

  const unmount = (): void => {
    const current = mounted;
    mounted = undefined;
    if (current === undefined) return;
    try {
      current.dispose();
    } finally {
      current.wrapper.remove();
    }
  };

  const clearFailure = (): void => {
    element?.querySelector(`[${PROJECT_HELM_STANDALONE_ATTRIBUTE}="failed"]`)?.remove();
  };

  const fail = (element: HTMLElement, error: unknown): void => {
    // Visible, not silent: the panel element states why the standalone panel is absent.
    const notice = document.createElement("p");
    notice.setAttribute(PROJECT_HELM_STANDALONE_ATTRIBUTE, "failed");
    notice.setAttribute("role", "status");
    notice.textContent = `Studio could not load: ${detail(error)}`;
    clearFailure();
    element.append(notice);
  };

  // The generated Helm root portals its panel as a direct element child of the panel element; the
  // standalone wrapper and its failure notice carry the standalone attribute. The same predicate is
  // the UI stylesheet's hide rule for the standalone wrapper.
  const embeddedPanel = (): boolean =>
    element !== null &&
    Array.from(element.children).some(
      (child) => !child.hasAttribute(PROJECT_HELM_STANDALONE_ATTRIBUTE),
    );
  // The root marks `<html>` at its first render, while its panel loads. The mark stops a new
  // standalone panel; one already shown stays until the embedded panel, or its failure notice,
  // appears.
  const embeddedComing = (): boolean =>
    mounted === undefined && document.documentElement.hasAttribute(HELM_EMBEDDED_ATTRIBUTE);

  const mount = (): void => {
    if (element === null) return;
    loading ??= load(path).then(ownModule);
    loading.then(
      (module) => {
        if (!wanted || waiting || mounted !== undefined) return;
        clearFailure();
        const wrapper = document.createElement("div");
        wrapper.setAttribute(PROJECT_HELM_STANDALONE_ATTRIBUTE, "");
        element.append(wrapper);
        try {
          mounted = { wrapper, dispose: module.mountHelmPanel(wrapper) };
        } catch (error) {
          wrapper.remove();
          fail(element, error);
        }
      },
      (error: unknown) => {
        loading = undefined;
        if (wanted && !waiting) fail(element, error);
      },
    );
  };

  // An SSR application's embedded panel mounts only after its document hydrated,
  // after the release went active. While an application runs without one, watch the element and
  // hand over once the embedded panel appears.
  let watching: MutationObserver | undefined;
  const unwatch = (): void => {
    watching?.disconnect();
    watching = undefined;
  };
  const handOver = (): void => {
    if (!embeddedPanel()) return;
    unwatch();
    wanted = false;
    unmount();
    clearFailure();
  };

  // A karstbox editor's frame is hidden until the page shows it: at the shell's first delivery
  // mark (`markFirstDelivery`), or earlier or without one from the page's status read (`served`,
  // `none`). `whenFirstDeliveryEnds` re-applies the last request: a boot hold marks `held` without
  // one, and a failure document requests before it marks `refused`. The mark path mounts a refused
  // start's panel before the bridge's report reaches the page.
  let last: { readonly applicationMounted: boolean; readonly installing: boolean } | undefined;
  let deliveryWait: "pending" | "ended" | undefined;
  const awaitingDelivery = (): boolean => {
    if (deliveryWait === undefined) {
      deliveryWait = "pending";
      let waited = false;
      whenFirstDeliveryEnds(document, () => {
        deliveryWait = "ended";
        if (!waited) return;
        const view = document.defaultView;
        if (view === null) apply();
        else afterNextPaint(view, apply);
      });
      waited = true;
    }
    return deliveryWait === "pending";
  };

  const apply = (): void => {
    if (last === undefined) return;
    const { applicationMounted, installing } = last;
    unwatch();
    wanted = !applicationMounted || !(embeddedPanel() || embeddedComing());
    const delivering = awaitingDelivery();
    waiting = delivering || (installing && !applicationMounted);
    if (wanted) {
      if (mounted === undefined && !delivering) mount();
      if (applicationMounted && element !== null && typeof MutationObserver === "function") {
        watching = new MutationObserver(handOver);
        watching.observe(element, { childList: true });
      }
    } else {
      unmount();
      clearFailure();
    }
  };

  return Object.freeze({
    setApplicationMounted(applicationMounted: boolean, installing = false): void {
      last = { applicationMounted, installing };
      apply();
    },
  });
}
