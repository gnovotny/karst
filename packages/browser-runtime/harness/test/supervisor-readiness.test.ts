// The browser runtime supervisor's start contract with a service process the test drives: start resolves
// once the service process printed its `control:` line and the preview route is registered, within the image's
// readiness bound; the service process's exit first is `process-exit` with its coded refusal; a failed teardown
// poisons the supervisor; `kill()` and `spawnDriver()` act only on a running service process; the `agent`
// pack is prefetched by a Worker of its own after the spawn, which the stop terminates, and its
// failures are ignored. The runtime and the preview route are fakes; `supervisor.test.ts` covers
// teardown against the real runtime.
import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const encoder = new TextEncoder();
  type Exit = { code: number | null; signal: string | null };
  const state = {
    stopFails: false,
    runtimes: [] as Array<{ stopped: boolean; launched: unknown[] }>,
    print: (_stream: "stdout" | "stderr", _text: string) => {},
    exit: (_exit: Exit) => {},
    previewEvent: (_type: string) => {},
    /** The runtime's event sink (`createRuntime`'s `onEvent`). */
    runtimeEvent: (_event: { type: string; address?: string }) => {},
    /** Each `runtimeImageBase(version, imageBase)` the supervisor asks for. */
    imageBases: [] as Array<[string, string]>,
  };
  function stream() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    return { readable, controller };
  }
  function createRuntime(options: { onEvent(event: { type: string; address?: string }): void }) {
    state.runtimeEvent = options.onEvent;
    const stdout = stream();
    const stderr = stream();
    let settle!: (exit: Exit) => void;
    const exited = new Promise<Exit>((resolve) => {
      settle = resolve;
    });
    let live = false;
    const end = (exit: Exit): void => {
      if (!live) return;
      live = false;
      stdout.controller.close();
      stderr.controller.close();
      settle(exit);
    };
    const runtime = {
      stopped: false,
      launched: [] as unknown[],
      async launchRoot() {
        live = true;
        state.print = (key, text) =>
          (key === "stdout" ? stdout : stderr).controller.enqueue(encoder.encode(text));
        state.exit = end;
        return { pid: 1, stdout: stdout.readable, stderr: stderr.readable, exited };
      },
      async launch(options: unknown) {
        runtime.launched.push(options);
        return { pid: 2 };
      },
      signal(pid: number, name: string) {
        if (pid !== 1 || !live) return false;
        end({ code: null, signal: name });
        return true;
      },
      async stop() {
        runtime.stopped = true;
        end({ code: null, signal: "SIGTERM" });
        if (state.stopFails) throw new Error("a karst/ Web Lock outlived teardown");
      },
      connectHttp() {
        throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
      },
      // The real runtime's only throw (`runtime.js` `connectChannel`).
      connectChannel(address: string) {
        throw Object.assign(new Error(`no channel listens at ${address}`), { code: "ENOENT" });
      },
    };
    state.runtimes.push(runtime);
    return runtime;
  }
  return { state, createRuntime };
});

vi.mock("../../web/runtime.js", () => ({ createRuntime: fake.createRuntime }));
vi.mock("../../web/preview.js", () => ({
  createPreviewIframe: (url: string) => ({ src: url }),
  createPreview: ({ onEvent }: { onEvent(event: { type: string; error?: string }): void }) => {
    fake.state.previewEvent = (type) =>
      onEvent({ type, ...(type === "preview-error" ? { error: "refused" } : {}) });
    return { observe() {}, close() {} };
  },
}));
vi.mock("../../web/runtime-image.js", () => ({
  BrowserImageError: class BrowserImageError extends Error {},
  FZSTD_PATH: "fzstd.js",
  unavailableImageFile: (error: Error) => Object.assign(error, { imageFileUnavailable: true }),
  runtimeImageBase: (version: string, imageBase: string) => {
    fake.state.imageBases.push([version, imageBase]);
    return new URL("./runtime-supervisor-fixture/", import.meta.url);
  },
  fetchRuntimeImage: async () => image,
}));
vi.mock("../../web/image-workers.js", () => ({
  publishImageToWorkers: async () => ({ fsBase: "/host/image-v/fs/page/", release: () => {} }),
  createModuleThread: (_fsBase: string, create: (route: unknown) => unknown) =>
    create({
      thread: "~0",
      moduleBase: "/host/image-v/fs/page/",
      builtinBase: "/host/image-v/v/browser/layer/builtin/",
    }),
}));
vi.mock("../../web/image-files.js", () => ({ IMAGE_WORKER_SCOPE: "/host/image-v/" }));
vi.mock("../../web/folders.js", () => ({
  startFolders: async () => ({ mounts: [], close: async () => {} }),
  mountFolders: () => {},
}));

import { RuntimeSupervisor } from "../../web/supervisor.js";

let image: {
  version: string;
  bootBytes: Uint8Array;
  boot: {
    authority: { timeouts: { readinessMs: number } };
    packs: Array<{ path: string; late?: string }>;
  };
  files: Map<string, Uint8Array>;
};
/** A boot pack and the late groups' packs (`boot.json` `packs`). */
const PACKS = [
  { path: "packs/0.pack" },
  { path: "packs/1.pack", late: "pglite" },
  { path: "packs/2.pack", late: "agent" },
  { path: "packs/3.pack", late: "host" },
];
const CONTROL = "/workspace/.karst/sockets/control.sock";
const OPTIONS = {
  starter: "empty",
  imageVersion: "a".repeat(64),
  previewOrigin: "http://127.0.0.1:4001",
  originMode: "separate" as const,
};
/** A well-formed starter bundle for `OPTIONS.imageVersion`, by bundle path. */
const BUNDLE = (() => {
  const files = {
    "karst.config.json": new TextEncoder().encode("{}\n"),
    "opening.json": new TextEncoder().encode("{}\n"),
    "history.sqlite.zst": new Uint8Array(
      zstdCompressSync(new TextEncoder().encode("SQLite format 3\0")),
    ),
  };
  const manifest = {
    revision: 6,
    name: "empty",
    imageVersion: OPTIONS.imageVersion,
    files: Object.entries(files).map(([path, bytes]) => ({
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    })),
  };
  return new Map<string, Uint8Array>([
    ...Object.entries(files),
    ["bundle.json", new TextEncoder().encode(JSON.stringify(manifest))],
  ]);
})();

beforeEach(() => {
  image = {
    version: "v1",
    bootBytes: new Uint8Array(),
    boot: { authority: { timeouts: { readinessMs: 60_000 } }, packs: PACKS },
    files: new Map([
      ["browser/lowered.json", new Uint8Array()],
      ["karst/dist/bin.js", new Uint8Array()],
      // The starter's lock names the packages the image holds.
      [
        "starter/package-lock.json",
        new TextEncoder().encode('{"lockfileVersion":3,"packages":{}}'),
      ],
    ]),
  };
  fake.state.stopFails = false;
  fake.state.imageBases.length = 0;
  fake.state.runtimes.length = 0;
  vi.stubGlobal("crossOriginIsolated", true);
  vi.stubGlobal("location", { href: "http://127.0.0.1:4000/", origin: "http://127.0.0.1:4000" });
  // The served starter bundle (`fetchStarterBundle`).
  vi.stubGlobal("fetch", async (url: URL) => {
    const [, path] = String(url).split("/starter-bundle/");
    if (path === undefined) return new Response("// boot");
    const bytes = path.startsWith("empty/") ? BUNDLE.get(path.slice("empty/".length)) : undefined;
    return bytes === undefined ? new Response(null, { status: 404 }) : new Response(bytes.slice());
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Settles pending microtasks and stream reads. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

/** Starts, waits until the service process is launched, and reports whether start settled. */
async function launched(supervisor: RuntimeSupervisor, options: Record<string, unknown> = {}) {
  let settled = false;
  const before = fake.state.runtimes.length;
  const starting = supervisor.start({ ...OPTIONS, ...options });
  void starting.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await vi.waitFor(() => expect(fake.state.runtimes).toHaveLength(before + 1));
  await flush();
  return { starting, settled: () => settled };
}

async function running(supervisor: RuntimeSupervisor, options: Record<string, unknown> = {}) {
  const { starting } = await launched(supervisor, options);
  fake.state.print("stdout", `service: running\ncontrol: ${CONTROL}\n`);
  fake.state.previewEvent("preview-ready");
  return await starting;
}

describe("browser runtime supervisor: readiness", () => {
  it("resolves after the service process's control line and only once the preview route is registered, clearing its bound", async () => {
    const timers = new Map<unknown, number>();
    const setTimer = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number) => {
      const id = setTimer(callback, ms);
      timers.set(id, ms ?? 0);
      return id;
    }) as typeof setTimeout);
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    const supervisor = new RuntimeSupervisor();
    const { starting, settled } = await launched(supervisor);
    fake.state.print("stdout", `service: running\ncontrol: ${CONTROL}\n`);
    await flush();
    expect(settled()).toBe(false);
    fake.state.previewEvent("preview-ready");
    const result = await starting;
    expect(result).toMatchObject({
      processId: 1,
      controlPath: CONTROL,
      previewUrl: "http://127.0.0.1:4001/",
      imageVersion: "v1",
    });
    expect(result.createIframe()).toEqual({ src: "http://127.0.0.1:4001/" });
    const bound = [...timers].find(([, ms]) => ms === 60_000)?.[0];
    expect(bound).toBeDefined();
    expect(cleared).toHaveBeenCalledWith(bound);
    await supervisor.stop();
  });

  it("reports the preview route at once and waits for the control line when the route registers first", async () => {
    const supervisor = new RuntimeSupervisor();
    const routes: Array<{ previewUrl: string; createIframe(): unknown }> = [];
    const { starting, settled } = await launched(supervisor, {
      onPreviewRouted: (route: { previewUrl: string; createIframe(): unknown }) => {
        routes.push(route);
      },
    });
    fake.state.previewEvent("preview-ready");
    await flush();
    expect(settled()).toBe(false);
    expect(routes).toHaveLength(1);
    expect(routes[0]!.previewUrl).toBe("http://127.0.0.1:4001/");
    expect(routes[0]!.createIframe()).toEqual({ src: "http://127.0.0.1:4001/" });
    fake.state.print("stdout", `control: ${CONTROL}\n`);
    await expect(starting).resolves.toMatchObject({ controlPath: CONTROL });
    expect(routes).toHaveLength(1);
    await supervisor.stop();
  });

  it("rejects boot-timeout past the image's readiness bound and tears the runtime down", async () => {
    image.boot.authority.timeouts.readinessMs = 50;
    const supervisor = new RuntimeSupervisor();
    // The service process never prints its control line.
    const { starting } = await launched(supervisor);
    await expect(starting).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "boot-timeout" },
    });
    expect(fake.state.runtimes[0]!.stopped).toBe(true);
  });

  it("rejects process-exit with the service process's coded refusal when the service process exits before it is ready", async () => {
    const supervisor = new RuntimeSupervisor();
    const { starting } = await launched(supervisor);
    fake.state.print(
      "stderr",
      "KST_HISTORY_LOCATION_NOT_EMPTY: project history initialization refused [fault=system]\n",
    );
    fake.state.exit({ code: 1, signal: null });
    await expect(starting).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "process-exit" },
      cause: {
        exitCode: 1,
        signal: null,
        reason: "exited",
        code: "KST_HISTORY_LOCATION_NOT_EMPTY",
      },
    });
  });

  it("rejects launch-failed when the preview route is refused", async () => {
    const supervisor = new RuntimeSupervisor();
    const { starting } = await launched(supervisor);
    fake.state.print("stdout", `control: ${CONTROL}\n`);
    fake.state.previewEvent("preview-error");
    await expect(starting).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "launch-failed" },
    });
  });

  it("never reports ready, nor the route, when stop() arrives as the service process becomes served", async () => {
    const supervisor = new RuntimeSupervisor();
    const routed = vi.fn();
    const { starting } = await launched(supervisor, { onPreviewRouted: routed });
    fake.state.print("stdout", `control: ${CONTROL}\n`);
    await flush();
    fake.state.previewEvent("preview-ready");
    const stopping = supervisor.stop();
    await expect(starting).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "launch-failed" },
    });
    await stopping;
    expect(routed).not.toHaveBeenCalled();
  });
});

describe("browser runtime supervisor: failed teardown", () => {
  it("latches teardownFailed and refuses start and export afterwards", async () => {
    const supervisor = new RuntimeSupervisor();
    await running(supervisor);
    fake.state.stopFails = true;
    await expect(supervisor.stop()).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "teardown-failed" },
    });
    expect(supervisor.teardownFailed).toBe(true);
    await expect(supervisor.start(OPTIONS)).rejects.toMatchObject({
      params: { reason: "launch-failed" },
    });
    await expect(supervisor.exportProject({})).resolves.toMatchObject({
      ok: false,
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
    });
    expect(fake.state.runtimes).toHaveLength(1);
  });
});

describe("browser runtime supervisor: export", () => {
  it("refuses an invalid request, and refuses without a running service process, starting nothing", async () => {
    const supervisor = new RuntimeSupervisor();
    for (const runtimeUrl of [1, null, { href: "https://karstbox.example/r.tgz" }]) {
      await expect(supervisor.exportProject({ runtimeUrl } as never)).rejects.toMatchObject({
        code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        params: { reason: "launch-failed" },
      });
    }
    await expect(supervisor.exportProject({})).resolves.toEqual({
      ok: false,
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      message:
        "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor launch-failed (the project is not running)",
    });
    expect(fake.state.runtimes).toHaveLength(0);
  });
});

describe("browser runtime supervisor: inspect", () => {
  it("refuses no-channel while the service process lives and its published control channel is closed", async () => {
    const supervisor = new RuntimeSupervisor();
    await running(supervisor);
    fake.state.runtimeEvent({ type: "channel-listen", address: CONTROL });
    await expect(supervisor.inspect()).resolves.toEqual({
      ok: false,
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      message: `KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor launch-failed (no channel listens at ${CONTROL})`,
      reason: "no-channel",
    });
    await supervisor.stop();
  });
});

describe("browser runtime supervisor: kill", () => {
  it("SIGKILLs a running service process, whose exit takes the ordinary path, and refuses without one", async () => {
    const supervisor = new RuntimeSupervisor();
    await expect(supervisor.kill()).rejects.toMatchObject({ params: { reason: "launch-failed" } });
    const { exited } = await running(supervisor);
    await supervisor.kill();
    await expect(exited).resolves.toEqual({ exitCode: 137, signal: "SIGKILL", reason: "signaled" });
    await vi.waitFor(() => expect(fake.state.runtimes[0]!.stopped).toBe(true));
    await expect(supervisor.kill()).rejects.toMatchObject({ params: { reason: "launch-failed" } });
  });
});

describe("browser runtime supervisor: agent driver", () => {
  it("launches the driver beside the service process with the service process's environment, and refuses without a driver or a running service process", async () => {
    const supervisor = new RuntimeSupervisor();
    await expect(supervisor.spawnDriver()).rejects.toMatchObject({
      params: { reason: "launch-failed" },
    });
    await running(supervisor);
    await expect(supervisor.spawnDriver()).rejects.toMatchObject({
      params: { reason: "launch-failed" },
    });
    await supervisor.stop();

    await running(supervisor, { driver: "require('fs');" });
    await expect(supervisor.spawnDriver()).resolves.toEqual({ pid: 2 });
    expect(fake.state.runtimes[1]!.launched).toEqual([
      {
        argv: ["node", "/.browser-runtime/agent-driver.cjs"],
        cwd: "/workspace",
        env: expect.objectContaining({
          KARST_BROWSER_PREVIEW_ORIGIN: "http://127.0.0.1:4001",
          KARST_BROWSER_PAGE_ORIGIN: "http://127.0.0.1:4000",
        }),
      },
    ]);
    await supervisor.stop();
    await expect(supervisor.spawnDriver()).rejects.toMatchObject({
      params: { reason: "launch-failed" },
    });
  });
});

describe("browser runtime supervisor: photo search", () => {
  it("tells the service process of photo search only when a start asked and the route answered 204", async () => {
    const served = globalThis.fetch;
    const asked: string[] = [];
    let route: () => Promise<Response> = async () => new Response(null, { status: 204 });
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      if (String(url) !== "/host/photos/") return await served(url, init);
      asked.push(init?.method ?? "GET");
      return await route();
    });
    const flag = async (options: Record<string, unknown>) => {
      const supervisor = new RuntimeSupervisor();
      await running(supervisor, { driver: "require('fs');", ...options });
      await supervisor.spawnDriver();
      await supervisor.stop();
      const launched = fake.state.runtimes.at(-1)!.launched as { env: Record<string, string> }[];
      return launched[0]!.env.KARST_BROWSER_PHOTO_SEARCH;
    };
    expect(await flag({})).toBeUndefined();
    expect(asked).toEqual([]);
    expect(await flag({ photoSearch: true })).toBe("on");
    expect(asked).toEqual(["POST"]);
    for (const answer of [
      async () => new Response(null, { status: 404 }),
      async () => new Response("<!doctype html>"),
      () => Promise.reject(new TypeError("Failed to fetch")),
    ]) {
      route = answer;
      expect(await flag({ photoSearch: true })).toBeUndefined();
    }
  });

  it("loads the image while the route's check hangs, and starts without photo search once its time limit ends it", async () => {
    const served = globalThis.fetch;
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    let limit = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === 3_000 ? limit.signal : timeout(ms),
    );
    vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
      String(url) === "/host/photos/"
        ? new Promise((_resolve, reject) => {
            init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
          })
        : served(url, init),
    );
    const begin = async () => {
      limit = new AbortController();
      const supervisor = new RuntimeSupervisor();
      const stages: string[] = [];
      const starting = supervisor.start({
        ...OPTIONS,
        driver: "require('fs');",
        photoSearch: true,
        onEvent: (event: { type: string; stage?: string }) => {
          if (event.type === "stage") stages.push(event.stage!);
        },
      });
      starting.catch(() => {});
      await vi.waitFor(() => expect(stages).toEqual(["image-loaded", "image-mounted"]));
      await flush();
      expect(stages).not.toContain("process-spawned");
      return { supervisor, stages, starting };
    };
    const timedOut = () => limit.abort(new DOMException("timed out", "TimeoutError"));

    const first = await begin();
    timedOut();
    await vi.waitFor(() => expect(first.stages).toContain("process-spawned"));
    fake.state.print("stdout", `service: running\ncontrol: ${CONTROL}\n`);
    fake.state.previewEvent("preview-ready");
    await expect(first.starting).resolves.toMatchObject({ controlPath: CONTROL });
    await first.supervisor.spawnDriver();
    const driver = fake.state.runtimes.at(-1)!.launched[0] as { env: object };
    expect(driver.env).not.toHaveProperty("KARST_BROWSER_PHOTO_SEARCH");
    await first.supervisor.stop();

    // A stop during the check launches nothing afterwards.
    const second = await begin();
    await second.supervisor.stop();
    timedOut();
    await expect(second.starting).rejects.toThrow();
    expect(second.stages).not.toContain("process-spawned");
  });
});

describe("browser runtime supervisor: agent pack prefetch", () => {
  const PACK_URL = new URL(
    "packs/2.pack",
    new URL("./runtime-supervisor-fixture/", import.meta.url),
  ).href;

  /** The prefetch Workers the supervisor creates (a stand-in for `Worker`), with what each got. */
  function fakeWorkers(log: string[], fail?: Error) {
    const workers: Array<{
      onmessage: ((event: { data: unknown }) => void) | null;
      onerror: ((event: unknown) => void) | null;
      terminated: boolean;
    }> = [];
    vi.stubGlobal(
      "Worker",
      class {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        terminated = false;
        constructor(url: URL, options: { type: string; name: string }) {
          if (fail !== undefined) throw fail;
          log.push(
            `worker ${new URL(url).pathname.split("/").slice(-2).join("/")} ${options.type} ${options.name}`,
          );
          workers.push(this);
        }
        postMessage(data: unknown) {
          log.push(`post ${String(data)}`);
        }
        terminate() {
          this.terminated = true;
        }
      },
    );
    return workers;
  }

  it("starts one Worker after process-spawned for only the agent pack, without holding up start, and terminates it once its read ended", async () => {
    const log: string[] = [];
    const workers = fakeWorkers(log);
    const supervisor = new RuntimeSupervisor();
    await expect(
      running(supervisor, {
        imageBase: "/deploy/image/",
        onEvent: (event: { type: string; stage?: string }) => {
          if (event.type === "stage") log.push(event.stage!);
        },
      }),
    ).resolves.toMatchObject({ controlPath: CONTROL });
    expect(log).toEqual([
      "image-loaded",
      "image-mounted",
      "process-spawned",
      "worker web/agent-pack-prefetch.js module karst-agent-pack",
      `post ${PACK_URL}`,
    ]);
    // The supervisor builds every image URL, the prefetch's too, from the start's image.
    expect(new Set(fake.state.imageBases.map(String))).toEqual(
      new Set([`${OPTIONS.imageVersion},/deploy/image/`]),
    );
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(false);
    workers[0]!.onmessage!({ data: "done" });
    expect(workers[0]!.terminated).toBe(true);
    await supervisor.stop();
  });

  it("terminates the prefetch Worker when the runtime stops before its read ended", async () => {
    const workers = fakeWorkers([]);
    const supervisor = new RuntimeSupervisor();
    await running(supervisor);
    expect(workers[0]!.terminated).toBe(false);
    await supervisor.stop();
    expect(workers[0]!.terminated).toBe(true);
  });

  it.each([
    ["a Worker that cannot start", new TypeError("Worker is not defined")],
    ["a Worker that fails", undefined],
  ])("leaves the start and the running service process intact after %s", async (_, fail) => {
    const workers = fakeWorkers([], fail);
    const supervisor = new RuntimeSupervisor();
    await expect(running(supervisor, { driver: "require('fs');" })).resolves.toMatchObject({
      controlPath: CONTROL,
    });
    workers[0]?.onerror!(new Event("error"));
    expect(workers[0]?.terminated ?? true).toBe(true);
    await flush();
    expect(fake.state.runtimes[0]!.stopped).toBe(false);
    await expect(supervisor.spawnDriver()).resolves.toEqual({ pid: 2 });
    await supervisor.stop();
    expect(fake.state.runtimes[0]!.stopped).toBe(true);
  });

  /** The prefetch Worker's scope (`agent-pack-prefetch.js`) with the URL it gets; resolves with what it posted. */
  async function prefetchIn(
    answer: (init?: RequestInit) => Promise<Response>,
    // The HTTP cache's answer. Chrome rejects an `only-if-cached` miss.
    cached: () => Promise<Response> = async () => Promise.reject(new TypeError("Failed to fetch")),
  ) {
    const { servePrefetch } = await import("../../web/agent-pack-prefetch.js");
    const requests: string[] = [];
    const probes: RequestInit[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.cache === "only-if-cached") {
        expect(url).toBe(PACK_URL);
        probes.push(init);
        return cached();
      }
      requests.push(`${url} ${init?.priority}`);
      return answer(init);
    });
    const posted: unknown[] = [];
    const scope: Parameters<typeof servePrefetch>[0] = {
      onmessage: null,
      postMessage: (data) => {
        posted.push(data);
      },
    };
    servePrefetch(scope);
    await scope.onmessage!({ data: PACK_URL });
    return { requests, probes, posted };
  }

  it("fetches the URL at low priority and reads the body to its end before it reports done", async () => {
    let pulls = 0;
    const { requests, posted } = await prefetchIn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                pulls += 1;
                if (pulls < 3) controller.enqueue(new Uint8Array(4));
                else controller.close();
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    );
    expect(requests).toEqual([`${PACK_URL} low`]);
    // Two chunks read, and the read that saw the body's end.
    expect(pulls).toBe(3);
    expect(posted).toEqual(["done"]);
  });

  it.each([
    ["a rejected request", async () => Promise.reject(new TypeError("Failed to fetch"))],
    [
      "a failing body",
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(4));
              controller.error(new TypeError("network error"));
            },
          }),
        ),
    ],
    ["an HTTP refusal", async () => new Response(null, { status: 404 })],
  ])("reports done after %s", async (_, answer) => {
    const { requests, posted } = await prefetchIn(answer);
    expect(requests).toEqual([`${PACK_URL} low`]);
    expect(posted).toEqual(["done"]);
  });

  it("reads nothing when the HTTP cache already holds the pack", async () => {
    let pulls = 0;
    let cancelled = false;
    const { requests, probes, posted } = await prefetchIn(
      async () => {
        throw new Error("a cached pack is not fetched");
      },
      async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull() {
                pulls += 1;
              },
              cancel() {
                cancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    );
    expect(probes).toEqual([{ cache: "only-if-cached", mode: "same-origin" }]);
    expect(requests).toEqual([]);
    expect(pulls).toBe(0);
    expect(cancelled).toBe(true);
    expect(posted).toEqual(["done"]);
  });

  it.each([
    ["a rejected cache read", async () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a cache read that is not ok", async () => new Response(null, { status: 504 })],
  ])("fetches the pack after %s", async (_, cached) => {
    const { requests, posted } = await prefetchIn(
      async () => new Response(new Uint8Array(4)),
      cached,
    );
    expect(requests).toEqual([`${PACK_URL} low`]);
    expect(posted).toEqual(["done"]);
  });

  it("prefetches the URL the image Service Worker's read fetches, so that read hits the HTTP cache", async () => {
    const { runtimeImageBase } = await vi.importActual<typeof import("../../web/runtime-image.js")>(
      "../../web/runtime-image.js",
    );
    const page = "http://127.0.0.1:4000/karstbox/";
    const version = OPTIONS.imageVersion;
    for (const imageBase of ["/host/image/", "/deploy/image/", "image/"]) {
      // `image-workers.js` registers the Service Worker with the image base's path as `base`.
      const script = new URL(
        "host/image-service-worker.js",
        runtimeImageBase(version, imageBase, page),
      );
      script.searchParams.set("base", new URL(imageBase, page).pathname);
      const workerBase = script.searchParams.get("base")!;
      // The supervisor's prefetch, then the Service Worker's `read` (`image-service-worker.js`).
      expect(new URL("packs/2.pack", runtimeImageBase(version, imageBase, page)).href).toBe(
        new URL("packs/2.pack", runtimeImageBase(version, workerBase, script.href)).href,
      );
    }
  });
});
