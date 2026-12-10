export interface PreviewHost {
  ready(): Promise<ServiceWorker>;
  postMessage(message: unknown, ports?: readonly MessagePort[]): void;
}
export function createPreviewHost(
  scope: typeof globalThis,
  originMode: "single" | "separate",
  /**
   * The path where the preview Service Worker is served, ending in `/`: beneath the image's version
   * on the page's own origin (`createPreview`), `BROWSER_PREVIEW_ROOT` on a separate preview origin.
   */
  previewRoot: string,
): PreviewHost;
export function connectLocalPreviewHost(
  origin: string,
  previewRoot: string,
): Promise<{ origin: string; worker: PreviewHost }>;
