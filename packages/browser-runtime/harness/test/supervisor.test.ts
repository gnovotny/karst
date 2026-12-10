// The browser runtime supervisor's teardown when stop() arrives while start() is still running:
// start gives up with a coded error, and stop() resolves only once nothing of that start
// survives. The image modules are faked; browser-node is a fixture whose Workers never start.
import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const image = vi.hoisted(() => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  };
  return {
    deferred,
    fetched: deferred<unknown>(),
    published: deferred<() => void>(),
    publishCalls: 0,
  };
});

vi.mock("../../web/runtime-image.js", () => ({
  BrowserImageError: class BrowserImageError extends Error {},
  FZSTD_PATH: "fzstd.js",
  unavailableImageFile: (error: Error) => Object.assign(error, { imageFileUnavailable: true }),
  runtimeImageBase: () => new URL("./runtime-supervisor-fixture/", import.meta.url),
  fetchRuntimeImage: () => image.fetched.promise,
}));
vi.mock("../../web/image-workers.js", () => ({
  publishImageToWorkers: () => {
    image.publishCalls += 1;
    return image.published.promise.then((release) => ({
      fsBase: "/host/image-v/fs/page/",
      release,
    }));
  },
  createModuleThread: (_fsBase: string, create: (route: unknown) => unknown) =>
    create({
      thread: "~0",
      moduleBase: "/host/image-v/fs/page/",
      builtinBase: "/host/image-v/v/browser/layer/builtin/",
    }),
}));
vi.mock("../../web/image-files.js", () => ({ IMAGE_WORKER_SCOPE: "/host/image-v/" }));
const preview = vi.hoisted(() => ({ observed: [] as string[], closed: 0, created: 0 }));
vi.mock("../../web/preview.js", () => ({
  createPreview: () => {
    preview.created += 1;
    return {
      observe: (event: { type: string }) => {
        preview.observed.push(event.type);
      },
      registered: async () => {},
      close: () => {
        preview.closed += 1;
      },
    };
  },
}));

const folders = vi.hoisted(() => ({
  started: 0,
  closed: 0,
  refusal: undefined as Error | undefined,
}));
vi.mock("../../web/folders.js", () => ({
  startFolders: async () => {
    folders.started += 1;
    if (folders.refusal !== undefined) throw folders.refusal;
    return {
      mounts: [],
      close: async () => {
        folders.closed += 1;
      },
    };
  },
  mountFolders: () => {},
}));

import { folderDiagnostic, StorageFolderError } from "../../web/host-folders.js";
import { previewStartFailure, RuntimeSupervisor } from "../../web/supervisor.js";
// @ts-expect-error -- plain JS fixture without declarations.
import * as browserNode from "./runtime-supervisor-fixture/host/browser-node/index.js";

const created = browserNode.created as { terminated: boolean }[];
const writes = browserNode.writes as [string, string, Uint8Array][];
/** The starter bundle the server offers, by bundle path; none when empty. */
const bundle = new Map<string, Uint8Array>();
/** The starter whose name `bundle` is served under, and every bundle URL path the supervisor fetched. */
const OFFERED = "ui-demo";
const fetchedBundlePaths: string[] = [];
const encoder = new TextEncoder();
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const HISTORY = encoder.encode("SQLite format 3\0history");
/** A well-formed bundle's files. */
const CONFIGURATION = encoder.encode('{"routing":{"directory":"src/routes","pages":"files"}}\n');
const bundleFiles = () => ({
  "karst.config.json": CONFIGURATION,
  "opening.json": encoder.encode("{}\n"),
  "history.sqlite.zst": new Uint8Array(zstdCompressSync(HISTORY)),
});

/**
 * Offers only a bundle of `files` for `imageVersion`, whose manifest states `stated` hashes where
 * given and names starter `name`.
 */
function offer(
  files: Record<string, Uint8Array>,
  imageVersion = "a".repeat(64),
  stated: Record<string, string> = {},
  name = OFFERED,
) {
  bundle.clear();
  for (const [path, bytes] of Object.entries(files)) bundle.set(path, bytes);
  bundle.set(
    "bundle.json",
    encoder.encode(
      JSON.stringify({
        revision: 6,
        name,
        imageVersion,
        files: Object.entries(files).map(([path, bytes]) => ({
          path,
          sha256: stated[path] ?? sha256(bytes),
        })),
      }),
    ),
  );
}
const IMAGE = {
  version: "v1",
  bootBytes: new Uint8Array(),
  boot: { authority: { timeouts: { readinessMs: 60_000 } } },
  files: new Map([
    ["browser/lowered.json", new Uint8Array()],
    ["karst/dist/bin.js", new Uint8Array()],
    // The starter's lock names the packages the image holds.
    ["starter/package-lock.json", new TextEncoder().encode('{"lockfileVersion":3,"packages":{}}')],
  ]),
};

beforeEach(() => {
  image.fetched = image.deferred();
  image.published = image.deferred();
  image.publishCalls = 0;
  created.length = 0;
  writes.length = 0;
  preview.observed.length = 0;
  preview.closed = 0;
  preview.created = 0;
  folders.started = 0;
  folders.closed = 0;
  folders.refusal = undefined;
  vi.stubGlobal("crossOriginIsolated", true);
  vi.stubGlobal("location", { href: "http://127.0.0.1:4000/", origin: "http://127.0.0.1:4000" });
  offer(bundleFiles());
  fetchedBundlePaths.length = 0;
  vi.stubGlobal("fetch", async (url: URL) => {
    const [, path] = String(url).split("/starter-bundle/");
    if (path === undefined) return new Response("// boot");
    fetchedBundlePaths.push(path);
    const bytes = path.startsWith(`${OFFERED}/`)
      ? bundle.get(path.slice(OFFERED.length + 1))
      : undefined;
    return bytes === undefined ? new Response(null, { status: 404 }) : new Response(bytes.slice());
  });
  vi.stubGlobal("navigator", { locks: { query: async () => ({ held: [] }) } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function start(supervisor: RuntimeSupervisor, starter = OFFERED) {
  return supervisor.start({
    starter,
    imageVersion: "a".repeat(64),
    previewOrigin: "http://127.0.0.1:4001",
    originMode: "separate",
  });
}

describe("browser runtime supervisor: preview origin", () => {
  it("refuses a preview origin that does not match the origin mode, before anything starts", async () => {
    const supervisor = new RuntimeSupervisor();
    for (const options of [
      { previewOrigin: "http://127.0.0.1:4001" },
      { previewOrigin: "http://127.0.0.1:4000", originMode: "separate" as const },
      { previewOrigin: "http://127.0.0.1:4001/x", originMode: "separate" as const },
    ]) {
      await expect(
        supervisor.start({ starter: OFFERED, imageVersion: "a".repeat(64), ...options }),
      ).rejects.toThrow("boot-invalid");
    }
    expect(created).toEqual([]);
    expect(image.publishCalls).toBe(0);
  });

  // The preview Service Worker is an image file: during a rollout its registration can reach a
  // Worker version without the image (404). A first start then reloads, as for any image file that
  // did not load (`imageFileUnavailable`, `lifecycle.js`); other preview failures do not.
  it("fails a start whose preview worker script did not load as an unavailable image file", () => {
    const unloaded = previewStartFailure({
      type: "preview-error",
      serverId: 1,
      error: "Failed to register a ServiceWorker: A bad HTTP response code (404)",
      workerScriptUnavailable: true,
    });
    expect(unloaded).toMatchObject({
      params: { reason: "launch-failed" },
      imageFileUnavailable: true,
    });
    const refused = previewStartFailure({
      type: "preview-error",
      serverId: 1,
      error: "this service worker already exposes another guest server",
    });
    expect(refused).toMatchObject({ params: { reason: "launch-failed" } });
    expect(refused).not.toHaveProperty("imageFileUnavailable");
  });
});

describe("browser runtime supervisor: storage-backed folders", () => {
  it("passes a held folder's coded refusal through, starting no Worker and keeping no image", async () => {
    folders.refusal = new StorageFolderError(
      folderDiagnostic({
        code: "EIO",
        mount: "/home/karstbox/.pi",
        reason: "unavailable",
        detail: "EBUSY: karst/folder/host-karstbox-folders/pi is held by another runtime",
      }),
    );
    const supervisor = new RuntimeSupervisor();
    const starting = start(supervisor);
    image.fetched.resolve(IMAGE);
    const release = vi.fn();
    image.published.resolve(release);
    await expect(starting).rejects.toBe(folders.refusal);
    await expect(starting).rejects.toMatchObject({
      code: "KST_STORAGE_FOLDER_UNAVAILABLE",
      repair: {
        id: "restore-storage-folder",
        params: {
          component: "storage-folder",
          mount: "/home/karstbox/.pi",
          reason: "unavailable",
        },
      },
    });
    expect(created).toEqual([]);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("browser runtime supervisor: network", () => {
  const relay = { wisp: { url: "wss://relay.example/wisp/" } };

  async function firstWorker(network?: unknown) {
    const supervisor = new RuntimeSupervisor();
    const starting = supervisor.start({
      starter: OFFERED,
      imageVersion: "a".repeat(64),
      previewOrigin: "http://127.0.0.1:4001",
      originMode: "separate",
      ...(network === undefined ? {} : { network }),
    });
    image.fetched.resolve(IMAGE);
    image.published.resolve(() => {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const stopped = supervisor.stop();
    await expect(starting).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" });
    await stopped;
    return created[0] as unknown as { options: Record<string, unknown> };
  }

  it("gives every Worker the relay and the image's own epoxy", async () => {
    const worker = await firstWorker(relay);
    expect(worker.options.net).toEqual({ wispUrl: "wss://relay.example/wisp/" });
    expect(String(worker.options.epoxyBase)).toMatch(/\/runtime-supervisor-fixture\/host\/epoxy$/u);
  });

  it("gives every Worker the HTTP relay's absolute URL and the hosts that keep WISP", async () => {
    const worker = await firstWorker({
      http: "/relay",
      wisp: { url: "wss://relay.example/wisp/", hosts: ["chatgpt.com"] },
    });
    expect(worker.options.net).toEqual({
      httpUrl: "http://127.0.0.1:4000/relay",
      wispUrl: "wss://relay.example/wisp/",
      wispHosts: ["chatgpt.com"],
    });
  });

  it("gives Workers no relay without one, and still never epoxy's third-party CDN", async () => {
    const worker = await firstWorker();
    expect(worker.options).not.toHaveProperty("net");
    expect(String(worker.options.epoxyBase)).toMatch(/\/runtime-supervisor-fixture\/host\/epoxy$/u);
  });

  it("refuses a network shape it cannot use, coded, before anything starts", async () => {
    for (const network of [
      { mode: "wisp", url: "wss://relay.example/wisp/" },
      { wisp: { url: "https://relay.example/" } },
      { ...relay, peers: [] },
      null,
    ]) {
      const supervisor = new RuntimeSupervisor();
      await expect(
        supervisor.start({
          starter: OFFERED,
          imageVersion: "a".repeat(64),
          previewOrigin: "http://127.0.0.1:4001",
          originMode: "separate",
          network,
        }),
      ).rejects.toMatchObject({
        code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        params: { component: "browser-runtime-supervisor", reason: "network-unsupported" },
      });
    }
    expect(created).toEqual([]);
    expect(folders.started).toBe(0);
    expect(image.publishCalls).toBe(0);
  });
});

describe("browser runtime supervisor: stop during start", () => {
  it("gives up after the image loads, before publishing it or creating a Worker", async () => {
    const supervisor = new RuntimeSupervisor();
    const starting = start(supervisor);
    const stopped = supervisor.stop();
    image.fetched.resolve(IMAGE);
    await expect(starting).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" });
    await stopped;
    expect(image.publishCalls).toBe(0);
    expect(created).toEqual([]);
    expect(folders.started).toBe(0);
    // The supervisor is free for a successor.
    image.fetched = image.deferred();
    image.fetched.reject(new Error("second start"));
    await expect(start(supervisor)).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      cause: { message: "second start" },
    });
  });

  it("releases an image published after stop() began before stop() resolves", async () => {
    const supervisor = new RuntimeSupervisor();
    const order: string[] = [];
    const starting = start(supervisor);
    image.fetched.resolve(IMAGE);
    await vi.waitFor(() => expect(image.publishCalls).toBe(1));
    const stopped = supervisor.stop().then(() => {
      order.push("stopped");
    });
    image.published.resolve(() => {
      order.push("released");
    });
    await expect(starting).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" });
    await stopped;
    expect(order).toEqual(["released", "stopped"]);
    expect(created).toEqual([]);
    // Start gave up before it opened the storage-backed folders.
    expect(folders.started).toBe(0);
  });

  it("terminates the service process's Worker when stop() arrives while it is still starting", async () => {
    const supervisor = new RuntimeSupervisor();
    const starting = start(supervisor);
    image.fetched.resolve(IMAGE);
    const release = vi.fn();
    image.published.resolve(release);
    await vi.waitFor(() => expect(created).toHaveLength(1));
    await supervisor.stop();
    await expect(starting).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" });
    expect(created[0]!.terminated).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    // The folders opened for this start are closed before stop() resolves.
    expect(folders.started).toBe(1);
    expect(folders.closed).toBeGreaterThan(0);
  });

  it("feeds the preview route every runtime event and closes it with the runtime", async () => {
    const supervisor = new RuntimeSupervisor();
    const starting = start(supervisor);
    image.fetched.resolve(IMAGE);
    image.published.resolve(() => {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(preview.created).toBe(1);
    expect(preview.observed).toContain("process-launch");
    expect(preview.closed).toBe(0);
    await supervisor.stop();
    await expect(starting).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" });
    expect(preview.observed).toContain("process-exit");
    expect(preview.closed).toBe(1);
  });
});

describe("browser runtime supervisor: page requests to karstbox serving", () => {
  it("rejects without a runtime, and with ECONNREFUSED while nothing serves the port", async () => {
    const supervisor = new RuntimeSupervisor();
    const request = () => supervisor.request(new Request("http://127.0.0.1:4001/"));
    await expect(request()).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
    });
    const starting = start(supervisor);
    image.fetched.resolve(IMAGE);
    image.published.resolve(() => {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    // The service process's Worker never starts here, so nothing registered 127.0.0.1:3000.
    await expect(request()).rejects.toMatchObject({ code: "ECONNREFUSED" });
    await supervisor.stop();
    await expect(starting).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" });
  });
});

describe("browser runtime supervisor: starter bundle", () => {
  function started(starter = OFFERED) {
    const supervisor = new RuntimeSupervisor();
    const starting = start(supervisor, starter);
    image.fetched.resolve(IMAGE);
    image.published.resolve(() => {});
    return { supervisor, starting };
  }

  it("writes the configuration, the opening and the decoded history over the image's starter", async () => {
    const { supervisor, starting } = started();
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const stopped = supervisor.stop();
    await expect(starting).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" });
    await stopped;
    const workspace = new Map(
      writes.filter(([root]) => root === "/workspace").map(([, path, bytes]) => [path, bytes]),
    );
    expect(workspace.get("/karst.config.json")).toEqual(CONFIGURATION);
    expect(new TextDecoder().decode(workspace.get("/.karst/opening.json"))).toBe("{}\n");
    expect(workspace.get("/.karst/opening-history.sqlite")).toEqual(HISTORY);
    expect(workspace.has("/package.json")).toBe(false);
    // The start fetched the named starter's bundle and nothing else.
    expect(new Set(fetchedBundlePaths.map((path) => path.split("/")[0]))).toEqual(
      new Set([OFFERED]),
    );
  });

  it("writes the dependency files of a starter that declares packages over the image's", async () => {
    const manifest = encoder.encode('{"dependencies":{"p-limit":"7.3.2"}}\n');
    const lock = encoder.encode('{"lockfileVersion":3,"packages":{}}\n');
    offer({ ...bundleFiles(), "package.json": manifest, "package-lock.json": lock });
    const { supervisor, starting } = started();
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const stopped = supervisor.stop();
    await expect(starting).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" });
    await stopped;
    const written = (path: string) =>
      writes.filter(([root, at]) => root === "/workspace" && at === path).at(-1)?.[2];
    expect(written("/package.json")).toEqual(manifest);
    expect(written("/package-lock.json")).toEqual(lock);
  });

  it.each([
    ["no manifest", () => bundle.clear()],
    [
      "no history",
      () => offer({ "karst.config.json": CONFIGURATION, "opening.json": encoder.encode("{}\n") }),
    ],
    [
      "no configuration",
      () => {
        const { "karst.config.json": _configuration, ...files } = bundleFiles();
        offer(files);
      },
    ],
    ["no files", () => offer({})],
    [
      "bytes other than its manifest states",
      () => offer(bundleFiles(), undefined, { "opening.json": "0".repeat(64) }),
    ],
    ["another image", () => offer(bundleFiles(), "b".repeat(64))],
    [
      "an ecosystem candidate",
      () => offer({ ...bundleFiles(), "ecosystem-material/a.json": encoder.encode("[]") }),
    ],
    [
      "a manifest without its lock",
      () => offer({ ...bundleFiles(), "package.json": encoder.encode("{}\n") }),
    ],
    [
      "a file outside its layout",
      () => offer({ ...bundleFiles(), "notes.txt": encoder.encode("") }),
    ],
    [
      "a history that is not a zstd frame",
      () => offer({ ...bundleFiles(), "history.sqlite.zst": encoder.encode("plain") }),
    ],
    [
      "a manifest that is not JSON",
      () => void bundle.set("bundle.json", encoder.encode("not json")),
    ],
    ["another starter's manifest", () => offer(bundleFiles(), undefined, {}, "chat")],
    // The server offers no bundle under the name the start asked for.
    ["no bundle under the starter's name", () => started("melty-karts")],
  ])("refuses a bundle with %s before any Worker starts", async (_label, serve) => {
    const { starting } = serve() ?? started();
    await expect(starting).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { component: "browser-runtime-supervisor", reason: "starter-bundle-invalid" },
    });
    expect(created).toEqual([]);
    expect(
      writes.some(([root, path]) => root === "/workspace" && path.startsWith("/.karst/opening")),
    ).toBe(false);
  });

  // A starter bundle that does not answer is version skew right after a redeploy, which the page
  // outlasts by reloading (`imageFileUnavailable`); other refusals are not.
  it.each([
    ["no manifest", () => bundle.clear(), true],
    [
      "bytes other than its manifest states",
      () => offer(bundleFiles(), undefined, { "opening.json": "0".repeat(64) }),
      false,
    ],
  ])("marks a bundle with %s as unanswered: %s", async (_label, serve, unanswered) => {
    serve();
    const { starting } = started();
    const refusal = await starting.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toMatchObject({ params: { reason: "starter-bundle-invalid" } });
    expect((refusal as { imageFileUnavailable?: boolean }).imageFileUnavailable === true).toBe(
      unanswered,
    );
  });
});
