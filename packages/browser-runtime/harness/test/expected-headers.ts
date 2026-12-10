// The header expectation written independently
// of `src/headers.ts`. The origin server refuses to start when the two disagree.
import type { HeaderTable, OriginUrls, SandboxConnectOrigins } from "../../src/headers";
import type { BrowserOriginMode } from "@karst/os/browser-layout";

export function expected113(
  origins: OriginUrls,
  connect: SandboxConnectOrigins = {},
  originMode: BrowserOriginMode = origins.sandbox === origins.preview ? "single" : "separate",
): HeaderTable {
  // `https:` admits the npm registry and any https tarball host the Karst installer reaches, and
  // every https provider or telemetry origin; only other schemes are listed.
  const listed = [...(connect.providers ?? []), connect.wisp, connect.telemetry].filter(
    (origin) => origin !== undefined && !origin.startsWith("https:"),
  );
  const connectSources = ["https:", ...listed].map((origin) => ` ${origin}`).join("");
  const isolated = {
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
  };
  const sandbox = {
    // The karstbox page is a top-level document on the sandbox origin.
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "cross-origin-resource-policy": "cross-origin",
    "content-security-policy":
      "default-src 'none'; script-src 'self' blob: 'unsafe-eval'; worker-src 'self' blob:; " +
      `connect-src 'self'${connectSources}; frame-src ${originMode === "single" ? "'self'" : origins.preview}; style-src 'self' 'unsafe-inline'; ` +
      "img-src 'self' data: blob:; font-src 'self' https://fonts.gstatic.com",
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
