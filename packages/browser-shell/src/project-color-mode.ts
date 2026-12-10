/**
 * The page shell's half of the app's light/dark mode (`@karst/catalog/color-mode`;
 * `docs/specs/styling.md#app-color-mode`). Every project document applies it at shell start, Helm
 * or not, and keeps it applied for the page's lifetime.
 *
 * A document that selected a release links that release's stylesheet in `<head>`: the computed
 * default is read now if it has loaded, and again when it loads. Without one (no release yet) the
 * remembered project default applies now. Each stylesheet install reapplies it before the next
 * paint (`project-document-host.ts`). The default favicon follows each apply (`project-favicon.ts`). A server-rendered document's markup can paint before this
 * module runs, once, in light.
 */
import { applyColorMode, watchColorMode } from "@karst/catalog/color-mode";

import { PROJECT_RELEASE_STYLESHEET_SELECTOR } from "./project-bootstrap";
import { followThemeFavicon } from "./project-favicon";

/** The mode is cosmetic: nothing here may stop the document from starting. */
function applySafely(document: Document): void {
  try {
    applyColorMode(document);
  } catch {
    // The page keeps the mode it has.
  }
}

export function startProjectColorMode(document: Document): void {
  // Every apply dispatches the event the icon follows, the first one below included.
  followThemeFavicon(document);
  try {
    watchColorMode(document);
    document
      .querySelector(PROJECT_RELEASE_STYLESHEET_SELECTOR)
      ?.addEventListener("load", () => applySafely(document), { once: true });
  } catch {
    // Without the watcher, the mode still applies now and on each stylesheet install.
  }
  applySafely(document);
}
