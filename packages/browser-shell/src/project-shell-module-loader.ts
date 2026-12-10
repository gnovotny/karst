/** Only immutable JavaScript assets emitted by ProjectShellAssets may be loaded from shell markup. */
const SHELL_JAVASCRIPT_PATH = /^\/__karst\/project\/shell\/javascript\/b3:[0-9a-f]{32}$/u;

export function isProjectShellJavascriptPath(path: string): boolean {
  return SHELL_JAVASCRIPT_PATH.test(path);
}

export function loadProjectShellJavascript(path: string): Promise<unknown> {
  if (!isProjectShellJavascriptPath(path)) {
    return Promise.reject(new TypeError("the project shell module path is invalid"));
  }
  return import(/* @vite-ignore */ path);
}

/** The base runtime URL on the `[data-helm-shell]` element (`ProjectShellAssets.start`). */
export const PROJECT_HELM_BASE_MODULE_ATTRIBUTE = "data-helm-base-module";
/** A project (`/m/`) or release (`/m/r/`) module URL. */
const CLIENT_MODULE_URL = /^\/m\/(?:r\/)?b3-[0-9a-f]{32}\.js$/u;

/**
 * The shell's Helm module: the release partition's `karst/helm/panel` root, behind an entry that
 * first registers the root's lazy table.
 * It shares the base runtime's Solid with the application, so a shell panel must not render while
 * the document's native hydration claims server nodes: the base runtime's `sharedConfig` then
 * hands out hydration IDs and nodes. The module resolves once that hydration has ended, cleanly or
 * not; a document without hydration resolves at once.
 */
export async function loadProjectHelmPanel(
  path: string,
  importModule: (url: string) => Promise<unknown> = (url) => import(/* @vite-ignore */ url),
): Promise<unknown> {
  // `ProjectShellAssets` writes no module path when the service has no partition to load Helm from.
  if (path === "") throw new TypeError("the project service has no Helm panel library");
  const base = document
    .querySelector("[data-helm-shell]")
    ?.getAttribute(PROJECT_HELM_BASE_MODULE_ATTRIBUTE);
  if (!CLIENT_MODULE_URL.test(path) || base == null || !CLIENT_MODULE_URL.test(base)) {
    throw new TypeError("the Helm panel module path is invalid");
  }
  const [panel, runtime] = await Promise.all([
    importModule(path),
    importModule(base) as Promise<{
      documentHydrationPending?: () => Promise<boolean> | undefined;
    }>,
  ]);
  if (typeof runtime.documentHydrationPending !== "function") {
    throw new TypeError("the base runtime does not export documentHydrationPending");
  }
  await runtime.documentHydrationPending();
  return panel;
}
