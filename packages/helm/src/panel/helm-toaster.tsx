import type { JSX } from "@solidjs/web";
import { showToast, Toaster } from "@karst/catalog";

/**
 * Helm's toast region (Kobalte's `regionId`). Helm's toasts and the application's share the
 * catalog's one toast store when they share its copy; the region keeps them in separate lists, so
 * the application's own Toaster shows its toasts and the page capture walks them.
 */
export const HELM_TOAST_REGION = "karst-helm";

/** A Helm toast, shown in Helm's region. */
export function showHelmToast(props: Omit<Parameters<typeof showToast>[0], "region">): void {
  showToast({ ...props, region: HELM_TOAST_REGION });
}

/**
 * Helm's own toast region. The chrome mounts this region for the document, so History's and
 * Undo/Redo's outcomes show before Settings first does, and Settings mounts one where there is no
 * chrome. Only the first mounted Toaster of a region renders. Its list stays mounted, so it is not
 * `data-helm-overlay`: that mark means an open overlay to Escape (`OPEN_HELM_OVERLAY`). It sits at
 * the bottom right, over the application rather than Helm's left-docked panel, at the catalog
 * Toaster's insets and right above the application's toasts there (`--app-toasts-offset`, which
 * the application's rendering Toaster sets on `<html>`): from 640px wide, 22px in from the right
 * and the bottom; below 640px, across the bottom, 14px in from each side and above the dock's
 * shown height (`--host-helm-dock-height`, `dock-host.tsx`). Each inset Helm sets matches a
 * catalog inset's variant, so `cn` drops the catalog's: the panel and project stylesheets order
 * different variants apart.
 *
 * Class strings stay static literals: the UI stylesheet generator scans this source text.
 */
export function HelmToaster(): JSX.Element {
  return (
    <Toaster
      data-helm-toasts=""
      regionId={HELM_TOAST_REGION}
      class="bottom-[calc(22px+var(--app-toasts-offset,0px))] transition-[bottom] duration-320 ease-out max-sm:bottom-[calc(14px+var(--host-helm-dock-height,0px)+var(--app-toasts-offset,0px))]"
    />
  );
}
