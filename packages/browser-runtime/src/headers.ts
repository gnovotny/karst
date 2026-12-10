// Single-origin launch is the default; separate origins retain the
// stricter storage/page boundary. Every host response carries its selected origin's row, except that
// the OAuth return page drops the isolation pair (`OAUTH_RETURN_PAGE_PATH`).
import { BROWSER_HOST_ROOT, type BrowserOriginMode } from "@karst/os/browser-layout";

export type OriginRole = "app" | "sandbox" | "preview";

export interface OriginUrls {
  readonly app: string;
  readonly sandbox: string;
  readonly preview: string;
}

export type HeaderTable = Readonly<Record<OriginRole, Readonly<Record<string, string>>>>;

/**
 * Everything the sandbox document may connect to besides its own origin and every `https:` host.
 * `https:` admits the npm registry and any `https:` tarball host the Karst installer fetches
 * (Melty Karts A2, `[HUMAN]` 2026-11-17); the installer checks each archive against the
 * lockfile's integrity. The runtime's
 * Workers inherit this CSP, so the service process's model
 * bridge (`self.fetch`) and the WISP client are bound by it.
 */
export interface SandboxConnectOrigins {
  /** Provider API origins the model bridge reaches through the browser's fetch. */
  readonly providers?: readonly string[];
  /** The WISP relay endpoint's origin (`wss:`, or `ws:` for a local relay). */
  readonly wisp?: string;
  /** The telemetry Worker's origin. */
  readonly telemetry?: string;
}

function exactOrigin(value: string, protocols: readonly string[], role: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`${role} origin must be exact`);
  }
  if (url.origin !== value || !protocols.includes(url.protocol))
    throw new TypeError(`${role} origin must be exact`);
  return value;
}

/**
 * The launcher sends COOP `same-origin`, COEP `require-corp` and CORP `cross-origin`.
 * Single mode shares that host row across its URL roles. Separate mode's preview retains the
 * COEP/CORP pair; explicit outer embedding tests retain the app isolation row.
 *
 * The sandbox CSP admits scripts and workers from the runtime image (here `'self'`) plus `blob:`,
 * and `'unsafe-eval'`: the `unsafe-eval` product invariant exempts the sandbox origin, where
 * node-worker evaluates CommonJS by indirect `eval` in the browser runtime. Authored client ES
 * modules (preview origin) keep the invariant. `connect-src` lists exactly `'self'`, `https:` and
 * the given connect origins `https:` does not already admit, in the order providers, WISP,
 * telemetry. `frame-src`
 * admits the page's own origin in single mode, or the distinct preview host in separate mode.
 */
export function headerTable(
  origins: OriginUrls,
  connect: SandboxConnectOrigins = {},
  originMode: BrowserOriginMode = origins.sandbox === origins.preview ? "single" : "separate",
): HeaderTable {
  const preview = new URL(origins.preview).origin;
  const listed = [
    ...(connect.providers ?? []).map((origin) =>
      exactOrigin(origin, ["https:", "http:"], "provider"),
    ),
    ...(connect.wisp === undefined
      ? []
      : [exactOrigin(connect.wisp, ["wss:", "ws:"], "WISP relay")]),
    ...(connect.telemetry === undefined
      ? []
      : [exactOrigin(connect.telemetry, ["https:", "http:"], "telemetry")]),
  ];
  const isolated = {
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
  };
  const sandbox = {
    // The karstbox page is a top-level document on this origin and must be
    // cross-origin isolated itself. An iframe (the discovery harness) ignores COOP.
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "cross-origin-resource-policy": "cross-origin",
    "content-security-policy": [
      "default-src 'none'",
      "script-src 'self' blob: 'unsafe-eval'",
      "worker-src 'self' blob:",
      [
        "connect-src 'self' https:",
        ...new Set(listed.filter((origin) => !origin.startsWith("https:"))),
      ].join(" "),
      originMode === "single" ? "frame-src 'self'" : `frame-src ${preview}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      // Same-origin fonts for the documents served with this row, such as the karstbox page;
      // under `default-src 'none'` every font is refused without it. Google Fonts files too, which
      // Helm's palettes load from the catalog themes' `@font-face` rules. Project pages in the
      // preview iframe do not run under this policy: the preview service worker serves them with
      // no CSP (`preview-service-worker.js`).
      "font-src 'self' https://fonts.gstatic.com",
    ].join("; "),
  };
  return {
    app: originMode === "single" && origins.app === origins.sandbox ? sandbox : isolated,
    sandbox,
    preview:
      originMode === "single"
        ? sandbox
        : {
            "cross-origin-embedder-policy": "require-corp",
            "cross-origin-resource-policy": "cross-origin",
          },
  };
}

/**
 * karstbox's OAuth return page (Helm `OAUTH_RETURN_PATH`), served without COOP and COEP: it
 * runs no runtime and needs no isolation (its BroadcastChannel to the karstbox tab only needs the
 * origin), and it is where a provider's cross-origin redirect chain ends. Firefox 156 refused it
 * with them after Sign in with ChatGPT's return through the local loopback (NS_ERROR_DOM_COOP_FAILED,
 * 2026-10-22).
 */
export const OAUTH_RETURN_PAGE_PATH = `${BROWSER_HOST_ROOT}/oauth-return.html`;

/** `row` without the isolation pair, for `OAUTH_RETURN_PAGE_PATH`. */
export function unisolatedRow(
  row: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const {
    "cross-origin-opener-policy": _opener,
    "cross-origin-embedder-policy": _embedder,
    ...rest
  } = row;
  return rest;
}
