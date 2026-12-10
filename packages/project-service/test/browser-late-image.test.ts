import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { installBrowserLateImage, type BrowserLateImageHost } from "../src/browser-late-image.js";

const roots: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** One boot pack and one late agent pack, each carrying its own path directory. */
function image(
  options: Readonly<{
    tamper?: boolean;
    paths?: readonly string[];
    offset?: number;
    size?: number;
  }> = {},
) {
  const root = mkdtempSync(join(tmpdir(), "karst-late-image-"));
  roots.push(root);
  const pi = Buffer.from("export const pi = 1;\n");
  const boot = Buffer.from("boot file\n");
  const served = new Map<string, Buffer>();
  const pack = (content: Buffer, late?: string) => {
    const paths = late
      ? [
          "starter/node_modules/@earendil-works/pi-coding-agent/dist/index.js",
          "karst/node_modules/@earendil-works/pi-coding-agent/dist/index.js",
        ]
      : ["starter/node_modules/left-pad/index.js"];
    const directory = Buffer.from(
      JSON.stringify([
        {
          paths: late ? (options.paths ?? paths) : paths,
          offset: late ? (options.offset ?? 0) : 0,
          size: late ? (options.size ?? content.length) : content.length,
        },
      ]),
    );
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32LE(
      options.tamper && late ? directory.length + content.length + 1 : directory.length,
    );
    const raw = Buffer.concat([prefix, directory, content]);
    const path = `packs/${late ?? "boot"}.pack`;
    served.set(path, raw);
    // Compressed size describes the upstream asset; the guest receives raw bytes.
    return {
      path,
      size: 1,
      encoding: "zstd" as const,
      rawSize: raw.length,
      ...(late ? { late } : {}),
    };
  };
  const packs = [pack(boot), pack(pi, "agent")];
  const fetched: string[] = [];
  const host: BrowserLateImageHost = {
    fetchPack: async (path) => {
      fetched.push(path);
      return served.get(path)!;
    },
  };
  const profile = {
    imageVersion: "a".repeat(64),
    packs,
    authority: { timeouts: { probeMs: 1_000 } },
  } as unknown as Parameters<typeof installBrowserLateImage>[0];
  return { root, workspace: join(root, "workspace"), pi, host, profile, served, fetched };
}

function browserTransport(reply?: Readonly<{ bytes?: ArrayBuffer; error?: string }>) {
  const workers: NativeWorker[] = [];
  class NativeWorker {
    onmessage: ((event: { data: typeof reply }) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readonly terminate = vi.fn();
    readonly postMessage = vi.fn((_message: unknown) => {
      if (reply !== undefined) queueMicrotask(() => this.onmessage?.({ data: reply }));
    });
    constructor(
      readonly url: string,
      readonly options: { type: string },
    ) {
      workers.push(this);
    }
  }
  vi.stubGlobal("self", {
    Worker: NativeWorker,
    location: { href: "https://karst.test/project" },
  });
  return { workers };
}

describe("browser late image install", () => {
  it("installs only the late group's starter files from its embedded directory, once per service process", async () => {
    const late = image();
    await Promise.all([
      installBrowserLateImage(late.profile, "agent", { host: late.host, root: late.workspace }),
      installBrowserLateImage(late.profile, "agent", { host: late.host, root: late.workspace }),
    ]);
    expect(
      readFileSync(
        join(late.workspace, "node_modules/@earendil-works/pi-coding-agent/dist/index.js"),
      ),
    ).toEqual(late.pi);
    expect(existsSync(join(late.workspace, "node_modules/left-pad/index.js"))).toBe(false);
    expect(late.fetched).toHaveLength(1);
  });

  it("requests ready raw bytes through a native bridge worker controlled by the image worker", async () => {
    const late = image();
    const browser = browserTransport({
      bytes: new Uint8Array(late.served.get("packs/agent.pack")!).buffer,
    });
    await installBrowserLateImage(late.profile, "agent", { root: late.workspace });
    expect(browser.workers[0]!.url).toBe(
      `https://karst.test/host/image-v/${late.profile.imageVersion}/host/image-pack-worker.js`,
    );
    expect(browser.workers[0]!.options).toEqual({ type: "module" });
    expect(browser.workers[0]!.postMessage).toHaveBeenCalledWith({ path: "packs/agent.pack" });
    expect(browser.workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(
      readFileSync(
        join(late.workspace, "node_modules/@earendil-works/pi-coding-agent/dist/index.js"),
      ),
    ).toEqual(late.pi);
  });

  it("terminates the bridge and reports a worker error before writing files", async () => {
    const late = image();
    const browser = browserTransport({ error: "pack unavailable" });
    await expect(
      installBrowserLateImage(late.profile, "agent", { root: late.workspace }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      params: { reason: "boot-config-unreadable" },
    });
    expect(browser.workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(existsSync(late.workspace)).toBe(false);
  });

  it("times out and terminates the bridge when the worker does not reply", async () => {
    vi.useFakeTimers();
    const late = image();
    const browser = browserTransport();
    const result = expect(
      installBrowserLateImage(late.profile, "agent", { root: late.workspace }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      params: { reason: "boot-config-unreadable" },
    });
    await vi.advanceTimersByTimeAsync(late.profile.authority.timeouts.probeMs);
    await result;
    expect(browser.workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(existsSync(late.workspace)).toBe(false);
  });

  it("reports a missing native Worker before writing files", async () => {
    const late = image();
    vi.stubGlobal("self", { location: { href: "https://karst.test/project" } });
    await expect(
      installBrowserLateImage(late.profile, "agent", { root: late.workspace }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      params: { reason: "boot-config-unreadable" },
    });
    expect(existsSync(late.workspace)).toBe(false);
  });

  it("refuses a raw pack with the wrong size before writing files", async () => {
    const late = image();
    late.served.set("packs/agent.pack", Buffer.alloc(1));
    await expect(
      installBrowserLateImage(late.profile, "agent", { host: late.host, root: late.workspace }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      params: { reason: "boot-config-invalid" },
    });
    expect(existsSync(late.workspace)).toBe(false);
  });

  it("reports an unreadable raw pack and allows a later install to retry", async () => {
    const late = image();
    const host = {
      fetchPack: async () => {
        throw new Error("offline");
      },
    };
    await expect(
      installBrowserLateImage(late.profile, "agent", { host, root: late.workspace }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      params: { reason: "boot-config-unreadable" },
    });
    expect(existsSync(late.workspace)).toBe(false);
    await installBrowserLateImage(late.profile, "agent", { host: late.host, root: late.workspace });
    expect(
      readFileSync(
        join(late.workspace, "node_modules/@earendil-works/pi-coding-agent/dist/index.js"),
      ),
    ).toEqual(late.pi);
  });

  it.each([
    { tamper: true },
    { paths: ["starter/node_modules/pkg\\bad.js"] },
    { paths: ["starter/node_modules/pkg\u0000bad.js"] },
    { paths: ["starter/node_modules/pkg.js", "starter/node_modules/pkg.js/child.js"] },
    { paths: ["starter/node_modules/pkg.js", "starter/node_modules/pkg.js"] },
    { offset: 1 },
    { size: 1 },
  ])("writes nothing and refuses a malformed directory: %j", async (options) => {
    const late = image(options);
    await expect(
      installBrowserLateImage(late.profile, "agent", { host: late.host, root: late.workspace }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      params: { reason: "boot-config-invalid" },
    });
    expect(existsSync(late.workspace)).toBe(false);
  });
});
