import { BROWSER_PREVIEW_ROOT } from "@karst/os/browser-layout";
import { readFile } from "node:fs/promises";

function replaceOnce(source: string, before: string, after: string, at: string): string {
  const first = source.indexOf(before);
  if (first < 0 || source.indexOf(before, first + 1) >= 0) {
    throw new Error(`browser preview helper anchor ${at} is missing or repeated`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function patchServiceWorker(source: string, forwarder: string, layout: string): string {
  const start = "export async function previewRequestHeaders(";
  const end = "\n\n/** RFC 6265 default-path";
  const from = forwarder.indexOf(start);
  const to = forwarder.indexOf(end);
  if (
    from < 0 ||
    to < from ||
    forwarder.indexOf(start, from + 1) >= 0 ||
    forwarder.indexOf(end, to + 1) >= 0
  ) {
    throw new Error("preview header helper anchor is missing or repeated");
  }
  const helper = forwarder.slice(from, to).replace(start, "async function previewRequestHeaders(");
  source = replaceOnce(
    source,
    `import {
  BROWSER_GUEST_CACHE_PREFIX,
  BROWSER_PREVIEW_ROOT,
  BROWSER_RELEASE_MODULE_ROOT,
  BROWSER_SHELL_ASSET_ROOT,
  isBrowserHostPath,
  browserRequestRefusal,
} from "../../os/src/browser-layout.js";`,
    layout.replace(/^export /gm, ""),
    "service worker layout helper",
  );
  return replaceOnce(
    source,
    'import { previewRequestHeaders } from "./preview-http.js";',
    helper,
    "service worker header helper",
  );
}

/** The browser image's preview host files. */
export const PREVIEW_ROOT = "host/preview";
/** Where the browser image's separate-origin host document imports the preview host from. */
export const PREVIEW_HOST_MODULE = `${BROWSER_PREVIEW_ROOT}preview-host.js`;

/**
 * The Karst-owned preview host files, beside whatever runtime serves them: the preview Service
 * Worker (`service-worker.js`, its helpers inlined), the separate-origin host document's module
 * (`service-worker-host.js`, importing the host from `hostModule`) and that host
 * (`preview-host.js`). The browser image puts them under `host/preview/`; `origins.ts` serves their host URLs.
 */
export async function previewHostFiles(hostModule: string): Promise<Map<string, string | Buffer>> {
  const host = await readFile(new URL("./preview-host.js", import.meta.url));
  const remoteHost = replaceOnce(
    await readFile(new URL("./preview-remote-host.js", import.meta.url), "utf8"),
    'from "./preview-host.js"',
    `from ${JSON.stringify(hostModule)}`,
    "remote host import",
  );
  const serviceWorkerSource = await readFile(
    new URL("./preview-service-worker.js", import.meta.url),
    "utf8",
  );
  const forwarder = await readFile(new URL("./preview-http.js", import.meta.url), "utf8");
  const layout = await readFile(new URL("../../os/src/browser-layout.js", import.meta.url), "utf8");
  return new Map<string, string | Buffer>([
    ["service-worker.js", patchServiceWorker(serviceWorkerSource, forwarder, layout)],
    ["service-worker-host.js", remoteHost],
    ["preview-host.js", host],
  ]);
}
