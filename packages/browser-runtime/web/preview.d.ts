import type { PreviewHost } from "../src/preview-host.js";
import type { CookieJar } from "../src/preview-http.js";
import type { Link } from "./protocol.js";
import type { RuntimeEvent } from "./runtime.js";

export const BROWSER_RUNTIME_SERVING_PORT: 3000;

/** A `karst-preview:http-*` bridge message (request, pull, cancel in; headers, chunk, end, error out). */
export type PreviewBridgeMessage = Readonly<Record<string, unknown>>;

export interface PreviewForwarder {
  handle(message: unknown): void;
  /** Stops every in-flight request. */
  close(): void;
}

export function createPreviewForwarder(options: {
  /** A fresh request pair to the service process's serving (`runtime.connectHttp(host, port)`). Throws `ECONNREFUSED`. */
  readonly connect: () => Link;
  readonly send: (message: PreviewBridgeMessage) => void;
  /** Default: a jar of its own that stores nothing. */
  readonly jar?: CookieJar;
}): PreviewForwarder;

export type PreviewEvent =
  | { readonly type: "preview-ready"; readonly serverId: number; readonly routeId: string }
  | {
      readonly type: "preview-error";
      readonly serverId: number;
      readonly error: string;
      /** The preview Service Worker's script, an image file, did not load (as a 404 during a rollout). */
      readonly workerScriptUnavailable?: true;
    };

export interface Preview {
  /** Feed every runtime event; `http-serve`/`http-unserve` on the serving port move the route. */
  observe(event: RuntimeEvent): void;
  /** Settles once the current route's registration was posted or failed. */
  registered(): Promise<void>;
  /** Withdraws the route (`karst-preview:http-close`), if one is registered. */
  close(): void;
}

export function createPreview(options: {
  readonly connectHttp: (host: string, port: number) => Link;
  /**
   * The runtime's image, whose preview Service Worker (`<imageBase><imageVersion>/host/preview/`)
   * the default `connectHost` registers on this page's origin.
   */
  readonly imageVersion: string;
  /** Default: `BROWSER_IMAGE_BASE`. */
  readonly imageBase?: string;
  /** The preview origin. Default: `location.origin`. */
  readonly origin?: string;
  readonly port?: number;
  /**
   * Default: `connectLocalPreviewHost` with the image's preview root for this page's origin, else
   * `connectRemotePreviewHost`.
   */
  readonly connectHost?: (origin: string) => Promise<{ readonly worker: PreviewHost }>;
  readonly onEvent?: (event: PreviewEvent) => void;
  /** Default: the page's jar, whose cookies with an expiry are in IndexedDB. */
  readonly jar?: CookieJar;
}): Preview;

/** After Reset deleted the jar's database: the next route reads an empty jar. */
export function forgetGuestCookies(): void;

/** The separate preview origin's route host: its hidden `BROWSER_PREVIEW_ROOT` `host.html` document, over one port. */
export function connectRemotePreviewHost(
  origin: string,
  timeoutMs?: number,
): Promise<{ readonly origin: string; readonly worker: PreviewHost }>;

/** A preview frame (default sandbox capabilities, or `false`). */
export function createPreviewIframe(
  url: string,
  options?: {
    readonly title?: string;
    readonly className?: string;
    readonly sandbox?: readonly string[] | false;
  },
): HTMLIFrameElement;
