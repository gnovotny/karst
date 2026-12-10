import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzip, zstdCompressSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { startOrigins } from "../../src/origins";
import { expected113 } from "./expected-headers";

const VERSION = "a".repeat(64);

vi.mock("node:zlib", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:zlib")>();
  return { ...actual, gzip: vi.fn(actual.gzip) };
});

it("serves immutable versioned image URLs and refuses stale or unversioned image paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-image-http-"));
  await writeFile(join(root, "guest.wasm"), "wasm-a");
  await writeFile(join(root, "boot.json"), JSON.stringify({ version: VERSION }));
  const origins = await startOrigins({
    expected: expected113,
    imageDir: root,
    imageVersion: VERSION,
  });
  try {
    const discovery = await fetch(`${origins.sandbox}/host/image.json`);
    expect(discovery.headers.get("cache-control")).toBe("no-store");
    expect(await discovery.json()).toEqual({ version: VERSION });
    const url = `${origins.sandbox}/host/image/${VERSION}/guest.wasm`;
    const first = await fetch(url);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/wasm");
    expect(first.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await first.text()).toBe("wasm-a");
    const second = await fetch(url, { headers: { "if-none-match": first.headers.get("etag")! } });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");
    expect(second.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect((await fetch(`${origins.sandbox}/host/image/guest.wasm`)).status).toBe(404);
    expect((await fetch(`${origins.sandbox}/host/image/${"b".repeat(64)}/guest.wasm`)).status).toBe(
      404,
    );
  } finally {
    await origins.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("serves each starter's bundle by name beneath the image, revalidated rather than immutable", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-image-http-"));
  const bundle = join(root, "bundle");
  const other = join(root, "other");
  await mkdir(join(bundle, "ecosystem-material"), { recursive: true });
  await mkdir(other);
  await writeFile(join(bundle, "bundle.json"), "{}");
  await writeFile(join(bundle, "ecosystem-material/a.json"), "[]");
  await writeFile(join(other, "bundle.json"), '{"name":"ui-demo"}');
  const route = `/host/image/${VERSION}/starter-bundle`;
  const without = await startOrigins({
    expected: expected113,
    imageDir: root,
    imageVersion: VERSION,
  });
  try {
    expect((await fetch(`${without.sandbox}${route}/empty/bundle.json`)).status).toBe(404);
  } finally {
    await without.close();
  }
  const origins = await startOrigins({
    expected: expected113,
    imageDir: root,
    imageVersion: VERSION,
    starterBundles: new Map([
      ["empty", bundle],
      ["ui-demo", other],
    ]),
  });
  try {
    const first = await fetch(`${origins.sandbox}${route}/empty/ecosystem-material/a.json`);
    expect(first.status).toBe(200);
    expect(await first.text()).toBe("[]");
    expect(first.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    const second = await fetch(`${origins.sandbox}${route}/empty/ecosystem-material/a.json`, {
      headers: { "if-none-match": first.headers.get("etag")! },
    });
    expect(second.status).toBe(304);
    // Each name serves its own directory; a name the server does not offer, or none, is 404.
    expect(await (await fetch(`${origins.sandbox}${route}/ui-demo/bundle.json`)).text()).toBe(
      '{"name":"ui-demo"}',
    );
    for (const path of ["melty-karts/bundle.json", "bundle.json", "empty"])
      expect((await fetch(`${origins.sandbox}${route}/${path}`)).status).toBe(404);
    // The image tree itself is not reachable through the bundle route.
    expect((await fetch(`${origins.sandbox}${route}/empty/..%2F..%2Fboot.json`)).status).toBe(403);
    expect(
      (
        await fetch(
          `${origins.sandbox}/host/image/${"b".repeat(64)}/starter-bundle/empty/bundle.json`,
        )
      ).status,
    ).toBe(404);
  } finally {
    await origins.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("replaces a preview Service Worker registered before the host root moved, and leaves its path to the app otherwise", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-image-legacy-worker-"));
  await mkdir(join(root, "host/preview"), { recursive: true });
  await writeFile(join(root, "host/preview/service-worker.js"), "// current worker");
  const origins = await startOrigins({
    expected: expected113,
    imageDir: root,
    imageVersion: VERSION,
  });
  const legacy = `${origins.sandbox}/.karst-preview/service-worker.js?originMode=single`;
  try {
    const update = await fetch(legacy, { headers: { "sec-fetch-dest": "serviceworker" } });
    expect(update.status).toBe(200);
    expect(update.headers.get("service-worker-allowed")).toBe("/");
    expect(await update.text()).toBe("// current worker");
    // The same bytes the image serves beneath its version: the update replaces the worker in
    // place, and the launcher then registers the image's own URL. No fixed path serves them.
    const current = await fetch(
      `${origins.sandbox}/host/image/${VERSION}/host/preview/service-worker.js`,
    );
    expect(await current.text()).toBe("// current worker");
    expect(current.headers.get("service-worker-allowed")).toBe("/");
    expect((await fetch(`${origins.sandbox}/host/preview/service-worker.js`)).status).toBe(404);
    const other = await fetch(legacy);
    expect(other.status).toBe(503);
    expect(await other.json()).toMatchObject({ code: "KST_GUEST_ROUTE_UNAVAILABLE" });
  } finally {
    await origins.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("gzips browser host files and boot config, serves packs in their zstd coding, and scopes the image Service Worker", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-image-gzip-"));
  await mkdir(join(root, "host/preview"), { recursive: true });
  await mkdir(join(root, "packs"));
  await writeFile(join(root, "host/image-service-worker.js"), "// worker");
  const wasm = "preview wasm ".repeat(1_000);
  await writeFile(join(root, "host/preview/preview.wasm"), wasm);
  const frame = zstdCompressSync(Buffer.from("archive ".repeat(1_000)));
  await writeFile(join(root, "packs/0.pack"), frame);
  await writeFile(join(root, "boot.json"), JSON.stringify({ version: VERSION }));
  const origins = await startOrigins({
    expected: expected113,
    imageDir: root,
    imageVersion: VERSION,
  });
  try {
    const host = await fetch(`${origins.sandbox}/host/image/${VERSION}/host/preview/preview.wasm`);
    const preparedCompressionCalls = vi.mocked(gzip).mock.calls.length;
    expect(preparedCompressionCalls).toBeGreaterThan(0);
    expect(host.headers.get("content-encoding")).toBe("gzip");
    expect(Number(host.headers.get("content-length"))).toBeLessThan(wasm.length / 10);
    expect(await host.text()).toBe(wasm);
    const cachedHost = await fetch(
      `${origins.sandbox}/host/image/${VERSION}/host/preview/preview.wasm`,
    );
    expect(await cachedHost.text()).toBe(wasm);
    expect(vi.mocked(gzip).mock.calls.length).toBe(preparedCompressionCalls);
    // Node's fetch sends `gzip, deflate`: the stored frame itself, for the page's fzstd fallback.
    const packUrl = `${origins.sandbox}/host/image/${VERSION}/packs/0.pack`;
    const pack = await fetch(packUrl);
    expect(pack.status).toBe(200);
    expect(pack.headers.get("content-encoding")).toBeNull();
    expect(pack.headers.get("vary")).toBe("accept-encoding");
    expect(Buffer.from(await pack.arrayBuffer())).toEqual(frame);
    // A client accepting zstd gets the same frame as the content coding, decoded by its network stack.
    const coded = await fetch(packUrl, {
      headers: { "accept-encoding": "gzip, deflate, br, zstd" },
    });
    expect(coded.headers.get("content-encoding")).toBe("zstd");
    expect(coded.headers.get("vary")).toBe("accept-encoding");
    expect(coded.headers.get("content-length")).toBe(String(frame.length));
    expect(await coded.text()).toBe("archive ".repeat(1_000));
    // Each coding has its own validator, so a cache never confirms one with the other's.
    expect(coded.headers.get("etag")).not.toBe(pack.headers.get("etag"));
    expect(
      (
        await fetch(packUrl, {
          headers: { "accept-encoding": "zstd", "if-none-match": coded.headers.get("etag")! },
        })
      ).status,
    ).toBe(304);
    const plain = await fetch(packUrl, {
      headers: { "if-none-match": coded.headers.get("etag")! },
    });
    expect(plain.status).toBe(200);
    expect(Buffer.from(await plain.arrayBuffer())).toEqual(frame);
    const boot = await fetch(`${origins.sandbox}/host/image/${VERSION}/boot.json`);
    expect(boot.headers.get("content-encoding")).toBe("gzip");
    expect(await boot.json()).toEqual({ version: VERSION });
    const worker = await fetch(
      `${origins.sandbox}/host/image/${VERSION}/host/image-service-worker.js`,
    );
    expect(worker.status).toBe(200);
    expect(worker.headers.get("service-worker-allowed")).toBe("/host/image-v/");
    expect(worker.headers.get("content-security-policy")).toContain("worker-src 'self' blob:");
    await worker.text();
  } finally {
    await origins.close();
    await rm(root, { recursive: true, force: true });
  }
});
