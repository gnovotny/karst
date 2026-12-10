import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BROWSER_HOST_ROOT,
  BROWSER_RELEASE_LIBRARY_DIR,
  BROWSER_RELEASE_MODULE_ROOT,
  BROWSER_SHELL_ASSET_DIR,
  BROWSER_SHELL_ASSET_ROOT,
  isBrowserHostPath,
} from "@karst/os/browser-layout";
import { startOrigins } from "../../src/origins";
import { expected113 } from "./expected-headers";

describe("browser host origin routing", () => {
  it("defaults to a direct single-origin launcher and never serves it as a guest fallback", async () => {
    const origins = await startOrigins({
      expected: expected113,
      karstbox: (urls) => ({ previewOrigin: urls.preview }),
    });
    try {
      expect(origins.originMode).toBe("single");
      expect(origins.app).toBe(origins.sandbox);
      expect(origins.preview).toBe(origins.sandbox);
      const root = await fetch(`${origins.sandbox}/`, {
        headers: { "sec-fetch-dest": "document" },
        redirect: "manual",
      });
      expect(root.status).toBe(200);
      // The launcher is HTML served at every guest route, so it repeats the root.
      expect(await root.text()).toContain(`${BROWSER_HOST_ROOT}/launch.js`);
      for (const path of [
        "/",
        "/karstbox/",
        "/projects/one?sort=recent",
        "/m/hash.js",
        "/assets/app.css",
        "/__karst/project/shell/index.js",
        "/_server/query",
      ]) {
        const response = await fetch(`${origins.preview}${path}`, {
          headers: { "sec-fetch-dest": "iframe" },
        });
        expect(response.status, path).toBe(503);
        expect(await response.json()).toMatchObject({
          code: "KST_GUEST_ROUTE_UNAVAILABLE",
          repair: { id: "retry-browser-runtime", params: { reason: "route-unavailable" } },
        });
      }
      const bare = await fetch(`${origins.preview}/projects/one`, {
        headers: { "sec-fetch-dest": "document" },
      });
      expect(bare.status).toBe(200);
      expect(await bare.text()).toContain("/host/launch.js");
    } finally {
      await origins.close();
    }
  });

  it("serves the stylesheet every HTML page links", async () => {
    const origins = await startOrigins({
      expected: expected113,
      karstbox: (urls) => ({ previewOrigin: urls.preview }),
    });
    try {
      for (const page of ["", "host/oauth-return.html", "host/privacy.html", "host/terms.html"]) {
        const document = await fetch(`${origins.sandbox}/${page}`, {
          headers: { "sec-fetch-dest": "document" },
        });
        expect(document.status).toBe(200);
        // The launcher links its page build's copy (`/host/b/<build>/page.css`).
        const href = /<link rel="stylesheet" href="([^"]+)"/u.exec(await document.text())?.[1];
        expect(href, page).toMatch(
          new RegExp(`^${BROWSER_HOST_ROOT}/(?:b/[0-9a-f]{32}/)?page\\.css$`, "u"),
        );
        const linked = await fetch(`${origins.sandbox}${href}`, {
          headers: { "sec-fetch-dest": "style" },
        });
        expect(linked.status, page).toBe(200);
        expect(linked.headers.get("content-type"), page).toBe("text/css");
      }
      const stylesheet = await fetch(`${origins.sandbox}${BROWSER_HOST_ROOT}/page.css`, {
        headers: { "sec-fetch-dest": "style" },
      });
      expect(stylesheet.status).toBe(200);
      expect(stylesheet.headers.get("content-type")).toBe("text/css");
      // Launcher files revalidate: a new tab gets 304 instead of the bytes again. Each content
      // coding has its own validator, and every answer varies by the accepted coding.
      const page = (headers: Record<string, string>) =>
        fetch(`${origins.sandbox}${BROWSER_HOST_ROOT}/page.css`, {
          headers: { "sec-fetch-dest": "style", ...headers },
        });
      const gzip = await page({ "accept-encoding": "gzip" });
      const identity = await page({ "accept-encoding": "identity" });
      const gzipTag = gzip.headers.get("etag");
      const identityTag = identity.headers.get("etag");
      expect(gzip.headers.get("content-encoding")).toBe("gzip");
      expect(identity.headers.get("content-encoding")).toBeNull();
      expect(gzipTag).toMatch(/-gzip"$/u);
      expect(identityTag).not.toBeNull();
      expect(identityTag).not.toBe(gzipTag);
      for (const response of [gzip, identity]) {
        expect(response.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
        expect(response.headers.get("vary")).toBe("accept-encoding");
      }
      const again = await page({ "accept-encoding": "gzip", "if-none-match": gzipTag! });
      expect(again.status).toBe(304);
      expect(again.headers.get("vary")).toBe("accept-encoding");
      // A validator of the other coding does not match.
      const other = await page({ "accept-encoding": "gzip", "if-none-match": identityTag! });
      expect(other.status).toBe(200);
    } finally {
      await origins.close();
    }
  });

  it("serves the OAuth return page without COOP and COEP and keeps the rest of its row", async () => {
    const origins = await startOrigins({
      expected: expected113,
      karstbox: (urls) => ({ previewOrigin: urls.preview }),
    });
    try {
      const page = await fetch(`${origins.sandbox}/host/oauth-return.html?callback=x`, {
        headers: { "sec-fetch-dest": "document" },
      });
      expect(page.status).toBe(200);
      expect(page.headers.get("cross-origin-opener-policy")).toBeNull();
      expect(page.headers.get("cross-origin-embedder-policy")).toBeNull();
      expect(page.headers.get("content-security-policy")).toBe(
        origins.headers.sandbox["content-security-policy"],
      );
      expect(page.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      // Its script and every other page keep the isolation pair.
      for (const path of ["/host/oauth-return.js", "/host/index.html", "/"]) {
        const response = await fetch(`${origins.sandbox}${path}`);
        expect(response.headers.get("cross-origin-opener-policy"), path).toBe("same-origin");
        expect(response.headers.get("cross-origin-embedder-policy"), path).toBe("require-corp");
      }
    } finally {
      await origins.close();
    }
  });

  it("keeps host subresources on the host and refuses iframe navigation into their namespaces", async () => {
    let guestCalls = 0;
    const origins = await startOrigins({
      expected: expected113,
      routes: {
        sandbox: (_request, response) => {
          guestCalls += 1;
          response.end("guest");
          return true;
        },
      },
    });
    try {
      // Startup's guest-root header probe may call the custom handler.
      guestCalls = 0;
      for (const path of ["/host/browser-layout.js", "/host/supervisor.js"]) {
        const asset = await fetch(`${origins.sandbox}${path}`);
        expect(asset.status).toBe(200);
        expect(await asset.text()).not.toBe("guest");
      }
      // The page's launch-ring module is os's own source, not the web/ re-export.
      const ring = await fetch(`${origins.sandbox}/host/shared-byte-channel.js`);
      expect(ring.status).toBe(200);
      expect(await ring.text()).toContain("export function closeChildEnds");
      const runtime = await fetch(`${origins.sandbox}/host/browser-node-runtime.js`);
      expect(runtime.status).toBe(200);
      expect(await runtime.text()).toContain("export function openLink");
      // The export zip is project-service's own source, shared with its export route.
      const zip = await fetch(`${origins.sandbox}/host/export-zip.js`);
      expect(zip.status).toBe(200);
      expect(await zip.text()).toContain("export function zipExport");
      for (const path of ["/host/absent.json", "/host/image-v/unverified/file.js"]) {
        const asset = await fetch(`${origins.sandbox}${path}`);
        expect(asset.status).toBe(404);
      }
      expect(guestCalls).toBe(0);
      const navigation = await fetch(`${origins.sandbox}/host/image/entry.js`, {
        headers: { "sec-fetch-dest": "iframe" },
      });
      expect(navigation.status).toBe(403);
      expect(await navigation.json()).toMatchObject({
        code: "KST_IFRAME_HOST_NAMESPACE_NAVIGATION",
        repair: { params: { reason: "host-navigation" } },
      });
    } finally {
      await origins.close();
    }
  });

  it("selects separate runtime and preview origins, with embedding only when requested", async () => {
    const origins = await startOrigins({
      expected: expected113,
      originMode: "separate",
      embedding: true,
    });
    try {
      expect(new Set([origins.app, origins.sandbox, origins.preview]).size).toBe(3);
      expect(await (await fetch(`${origins.app}/`)).text()).toContain('<iframe id="sandbox"');
      expect(await (await fetch(`${origins.sandbox}/`)).text()).toContain("/host/sandbox.js");
      const missing = await fetch(`${origins.preview}/guest`);
      expect(missing.status).toBe(503);
      expect(await missing.json()).toMatchObject({ code: "KST_GUEST_ROUTE_UNAVAILABLE" });
      expect(origins.headers.sandbox["content-security-policy"]).toContain(
        `frame-src ${origins.preview}`,
      );
    } finally {
      await origins.close();
    }
  });

  it.each([true, false])(
    "lets the explicit app-root route answer or decline (%s)",
    async (answer) => {
      const origins = await startOrigins({
        expected: expected113,
        originMode: "separate",
        embedding: true,
        routes: {
          app: (_request, response) => {
            if (!answer) return false;
            response.end("product app");
            return true;
          },
        },
      });
      try {
        const root = await fetch(`${origins.app}/`);
        expect(root.status).toBe(200);
        expect(root.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
        const text = await root.text();
        if (answer) expect(text).toBe("product app");
        else expect(text).toContain('<iframe id="sandbox"');
        expect(await (await fetch(`${origins.sandbox}/`)).text()).toContain("/host/sandbox.js");
      } finally {
        await origins.close();
      }
    },
  );

  it("reserves the host root and its children without swallowing similarly named guest URLs", () => {
    for (const path of [
      "/host",
      "/host/worker.js",
      "/host/image/a",
      "/host/image-v/a",
      "/host/preview/host.html",
      "/host/config.json",
      "/host/preview/service-worker.js",
    ])
      expect(isBrowserHostPath(path), path).toBe(true);
    for (const path of [
      "/",
      "/karstbox/",
      "/website",
      "/sdk/a",
      "/images/logo",
      "/assets/app.css",
      "/hosted",
      "/__karst/project/shell/index.js",
      // The roots the host used to own belong to the app.
      "/web",
      "/web/worker.js",
      "/image",
      "/image/logo.png",
      "/image-v/a",
      "/image.json",
      "/karstbox.json",
      "/.karst-preview/host.html",
    ])
      expect(isBrowserHostPath(path), path).toBe(false);
  });

  it("refuses host iframe navigation on both separate origins while retaining the remote preview host", async () => {
    const origins = await startOrigins({ expected: expected113, originMode: "separate" });
    try {
      for (const origin of [origins.sandbox, origins.preview]) {
        for (const path of ["/host/image-v/a", "/host/supervisor.js", "/host/image/entry.js"]) {
          const response = await fetch(`${origin}${path}`, {
            headers: { "sec-fetch-dest": "iframe" },
          });
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({
            code: "KST_IFRAME_HOST_NAMESPACE_NAVIGATION",
            repair: { params: { reason: "host-navigation" } },
          });
        }
      }
      // No runtime image in this fixture: the exempt remote host reaches ordinary asset lookup.
      const remoteHost = await fetch(`${origins.preview}/host/preview/host.html`, {
        headers: { "sec-fetch-dest": "iframe" },
      });
      expect(remoteHost.status).toBe(404);
      const runtimeHost = await fetch(`${origins.sandbox}/host/preview/host.html`, {
        headers: { "sec-fetch-dest": "iframe" },
      });
      expect(runtimeHost.status).toBe(403);
      expect((await fetch(`${origins.sandbox}/host/supervisor.js`)).status).toBe(200);
    } finally {
      await origins.close();
    }
  });
});

it.each(["single", "separate"] as const)(
  "loads the launcher at a top-level %s deep link while keeping the iframe unavailable",
  async (originMode) => {
    const origins = await startOrigins({
      expected: expected113,
      originMode,
      karstbox: () => ({}),
    });
    try {
      const path = "/projects/one?sort=recent";
      const top = await fetch(origins.sandbox + path, {
        headers: { "sec-fetch-dest": "document" },
      });
      expect(top.status).toBe(200);
      expect(await top.text()).toContain("/host/launch.js");
      const guest = await fetch(origins.preview + path, {
        headers: { "sec-fetch-dest": "iframe" },
      });
      expect(guest.status).toBe(503);
      expect(await guest.json()).toMatchObject({
        code: "KST_GUEST_ROUTE_UNAVAILABLE",
        repair: { params: { reason: "route-unavailable" } },
      });
    } finally {
      await origins.close();
    }
  },
);

it.each(["single", "separate"] as const)(
  "serves release library modules and shell assets from the image, immutable, where the %s preview loads them",
  async (originMode) => {
    const image = await mkdtemp(join(tmpdir(), "origin-release-library-"));
    const name = `b3-${"a".repeat(32)}.js`;
    await mkdir(join(image, BROWSER_RELEASE_LIBRARY_DIR));
    await writeFile(join(image, BROWSER_RELEASE_LIBRARY_DIR, name), "export const a = 1;\n");
    const hex = "c".repeat(32);
    const shell = [
      ["javascript", "js", "text/javascript; charset=utf-8", "export {};\n"],
      ["stylesheet", "css", "text/css", ".a{}\n"],
      ["font", "woff2", "font/woff2", "wOF2"],
    ] as const;
    await mkdir(join(image, BROWSER_SHELL_ASSET_DIR));
    for (const [, extension, , body] of shell)
      await writeFile(join(image, BROWSER_SHELL_ASSET_DIR, `project.${hex}.${extension}`), body);
    const origins = await startOrigins({ expected: expected113, originMode, imageDir: image });
    try {
      const module = await fetch(`${origins.preview}${BROWSER_RELEASE_MODULE_ROOT}${name}`, {
        headers: { "sec-fetch-dest": "script" },
      });
      expect(module.status).toBe(200);
      expect(await module.text()).toBe("export const a = 1;\n");
      expect(module.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(module.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      for (const [header, value] of Object.entries(origins.headers.preview))
        expect(module.headers.get(header), header).toBe(value);
      for (const path of [`b3-${"b".repeat(32)}.js`, "b3-short.js", `${name}.map`]) {
        const missing = await fetch(`${origins.preview}${BROWSER_RELEASE_MODULE_ROOT}${path}`);
        expect(missing.status, path).toBe(404);
      }
      for (const [kind, , contentType, body] of shell) {
        const asset = await fetch(`${origins.preview}${BROWSER_SHELL_ASSET_ROOT}${kind}/b3:${hex}`);
        expect(asset.status, kind).toBe(200);
        expect(await asset.text()).toBe(body);
        expect(asset.headers.get("content-type"), kind).toBe(contentType);
        expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
        for (const [header, value] of Object.entries(origins.headers.preview))
          expect(asset.headers.get(header), header).toBe(value);
      }
      // Another content id, a file name, and a kind no manifest names.
      for (const path of [
        `javascript/b3:${"d".repeat(32)}`,
        `javascript/project.${hex}.js`,
        `script/b3:${hex}`,
      ]) {
        const missing = await fetch(`${origins.preview}${BROWSER_SHELL_ASSET_ROOT}${path}`);
        expect(missing.status, path).toBe(404);
      }
      // The launcher view loads them from a separate runtime origin too, with that origin's row.
      if (originMode === "separate") {
        const runtime = await fetch(`${origins.sandbox}${BROWSER_RELEASE_MODULE_ROOT}${name}`);
        expect(runtime.status).toBe(200);
        expect(runtime.headers.get("cross-origin-embedder-policy")).toBe(
          origins.headers.sandbox["cross-origin-embedder-policy"],
        );
        const shellAsset = await fetch(
          `${origins.sandbox}${BROWSER_SHELL_ASSET_ROOT}font/b3:${hex}`,
        );
        expect(shellAsset.status).toBe(200);
      }
    } finally {
      await origins.close();
      await rm(image, { recursive: true, force: true });
    }
  },
);
