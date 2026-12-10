/**
 * `worker` boundary mode: serving on this thread, the authoring
 * runtime in a Node Worker. A folder edit is gated and delivered by the Worker and read back over
 * HTTP from serving; the start refuses what a Worker's data input cannot carry; a Worker that dies
 * fails loudly with a coded diagnostic, and `close()` still settles, freeing the lease and port.
 *
 * Worker failure: the test entry kills the Worker idle, inside a history commit or during
 * `close()`, or hangs its close; or it fails serving's end of the channel alone, and serving ends
 * the Worker. Pages keep serving under a KST_AUTHORING_STOPPED hold, which their open streams carry before the
 * restart closes them; author routes, control
 * commands and server calls answer KST_AUTHORING_STOPPED, a mutation in flight KST_AUTHORING_OUTCOME_UNKNOWN; the supervisor is
 * asked to restart once, not after a second death within 60 s; no child outlives the Worker; the
 * lease frees, and history reopens at its committed head.
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";
import { createConnection, createServer } from "node:net";
import { once } from "node:events";
import { BroadcastChannel, Worker, type ResourceLimits } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { ownProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import {
  ownProjectBrowserSnapshotV1,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
} from "@karst/browser-shell/project-browser-protocol";
import type { ProjectHistoryRequestV1 } from "@karst/authoring-surface/project-history-contract";

import type { ProjectActivityEventV1 } from "../src/activity.js";
import { createProjectActivityBus } from "../src/activity.js";
import { boundaryModeOfEnvironmentV1 } from "../src/boundary-mode.js";
import {
  decodeProjectControlReply,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  type ProjectControlRequest,
} from "../src/control-protocol.js";
import { projectEnvironmentFile } from "../src/project-env.js";
import { serviceProfileInputs } from "../src/service-profile-inputs.js";
import {
  AUTHORING_WORKER_THREAD_NAME,
  AUTHORING_WORKER_YOUNG_GENERATION_MB,
  authoringWorkerResourceLimits,
  servingThreadInputs,
} from "../src/serving-thread.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import {
  startNodeProjectService,
  type NodeProjectServiceDependencies,
  type ProjectLifecycleSupervisorV1,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { validateProjectRoot } from "../src/project-root.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "./project-dependencies-fixture.js";

/** This process's OS thread names (Linux `comm`). */
async function threadNames(): Promise<string[]> {
  const tasks = await readdir("/proc/self/task");
  return Promise.all(
    tasks.map(async (task) => (await readFile(`/proc/self/task/${task}/comm`, "utf8")).trim()),
  );
}

const roots: string[] = [];
const services: RunningNodeProjectService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.close().catch(() => undefined);
  for (const root of roots.splice(0)) {
    // A socket or lease whose thread died keeps its private directory, locked 0500, as after a
    // process death, until the next start recovers it.
    for (const entry of await readdir(join(root, ".karst"), { recursive: true }).catch(() => []))
      await chmod(join(root, ".karst", entry), 0o700).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

const app = (text: string) =>
  `export default function App() { return <main><h1>${text}</h1></main>; }\n`;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "karst-authoring-worker-"));
  roots.push(root);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/app.tsx"), app("Worker one"));
  await writeFile(
    join(root, "src/notes.ts"),
    'import { collection } from "karst/db";\n' +
      'export const Note = collection("note", { value: { type: "text", required: true } });\n',
  );
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "sqlite" } },
      agent: { protocols: ["patch"] },
      // The document carries the rendered text, so an HTTP read proves the delivered release.
      execution: { defaultExecutor: "esm" },
      authoring: { nativeFilesystem: true },
      delivery: { ssr: true },
    }),
  );
  // The Worker reads the dependency state itself: a read `ProjectDependencies` holds a function.
  await installTestReleasePackages(root);
  await installTestDependencies(root);
  return {
    root,
    project: await validateProjectRoot(root, nodeProjectRootFileSystem),
    browserPort: await reserveLoopbackPort(),
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

/**
 * The lease and the port are free: the project's mutation lease is acquired, as a start acquires
 * it, and the browser port binds. A case whose death leaves history worth reopening starts
 * `direct` instead.
 */
async function expectLeaseAndPortFree(selected: Fixture) {
  await (await acquireProjectMutationLease(selected.project)).close();
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(selected.browserPort, "127.0.0.1", resolve);
  });
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
}

/** This process's live child processes, from `/proc`. */
async function childPids(): Promise<Set<number>> {
  const children = new Set<number>();
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/u.test(name)) continue;
    const stat = await readFile(`/proc/${name}/stat`, "utf8").catch(() => undefined);
    // `pid (comm) state ppid ...`; comm may hold spaces and parentheses.
    const fields = stat?.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (fields !== undefined && fields[0] !== "Z" && Number(fields[1]) === process.pid)
      children.add(Number(name));
  }
  return children;
}

async function start(
  selected: Fixture,
  dependencies: NodeProjectServiceDependencies = {},
  activity = createProjectActivityBus(),
  lifecycle?: ProjectLifecycleSupervisorV1,
) {
  const service = await startNodeProjectService(
    selected.project,
    {
      browserPort: selected.browserPort,
      activity,
      ...(lifecycle === undefined ? {} : { lifecycle }),
    },
    { ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES, boundaryMode: "worker", ...dependencies },
  );
  services.push(service);
  return service;
}

async function documentOf(service: RunningNodeProjectService): Promise<string> {
  const response = await fetch(service.browserUrl);
  return response.text();
}

const CRASHING_WORKER = {
  authoringWorkerEntryPath: join(import.meta.dirname, "helpers/crashing-authoring-worker.ts"),
};

/**
 * Arms the test Worker entry's failure hook (`helpers/crashing-authoring-worker.ts`); settles once
 * the Worker took it, so a request sent next meets the armed hook.
 */
async function arm(
  mode:
    | "crash"
    | "crash-in-acceptance"
    | "crash-after-acceptance"
    | "crash-in-close"
    | "hang-close"
    | "garble-boundary"
    | "garble-on-mutation",
) {
  const crash = new BroadcastChannel("karst-authoring-worker-crash");
  try {
    await new Promise<void>((resolve) => {
      crash.onmessage = (message: unknown) => {
        if ((message as { readonly data: unknown }).data === `armed ${mode}`) resolve();
      };
      crash.postMessage(mode);
    });
  } finally {
    crash.close();
  }
}

/** `karst start`'s supervisor, as the test sees it: the actions the service requested. */
function supervisor() {
  const actions: string[] = [];
  let take!: () => void;
  const requested = new Promise<void>((resolve) => (take = resolve));
  const lifecycle: ProjectLifecycleSupervisorV1 = {
    requireReset: async () => undefined,
    request: (action) => {
      actions.push(action);
      take();
    },
  };
  return { actions, requested, lifecycle };
}

/** The prefixes of the private socket directories (`c` control, `a` agent) in the project. */
async function socketDirectories(root: string): Promise<string[]> {
  const names = await readdir(join(root, ".karst/sockets"));
  return names.flatMap((name) => (/^\.[ac][0-9a-f]{8}$/u.test(name) ? [name[1]!] : [])).sort();
}

/** Child processes started since `before` that are still alive. */
async function newChildren(before: Set<number>): Promise<number[]> {
  return [...(await childPids())].filter((pid) => !before.has(pid));
}

async function projectControl(service: RunningNodeProjectService, request: ProjectControlRequest) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(service.controlSocketPath);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(encodeProjectControlRequest(request)));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

const historyRequest = (request: ProjectHistoryRequestV1): ProjectControlRequest => ({
  protocol: PROJECT_CONTROL_PROTOCOL,
  revision: PROJECT_CONTROL_REVISION,
  method: "history",
  request,
});

/** The latest accepted revision's selector, read over the control channel. */
async function latestRevision(service: RunningNodeProjectService) {
  const reply = await projectControl(
    service,
    historyRequest({ kind: "read_history", query: { kind: "status" } }),
  );
  if (!reply.ok || reply.result.kind !== "history" || reply.result.result.outcome !== "served")
    throw new Error(`history status failed: ${JSON.stringify(reply)}`);
  const { latest } = reply.result.result.value as {
    latest: { acceptedRevisionId: string; acceptedRecordId: string };
  };
  return {
    acceptedRevisionId: latest.acceptedRevisionId,
    acceptedRecordId: latest.acceptedRecordId,
  };
}

/** An open page: its issued client and the release it runs. */
async function openPage(service: RunningNodeProjectService) {
  const html = await documentOf(service);
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  const bootstrap = ownProjectBrowserBootstrapV1(JSON.parse(payload!));
  const client = bootstrap.browserClientId;
  const snapshot = await fetch(new URL(bootstrap.paths.snapshot, service.browserUrl), {
    headers: { [PROJECT_BROWSER_CLIENT_HEADER]: client },
  });
  const { release } = ownProjectBrowserSnapshotV1(await snapshot.json());
  const releaseHeaders = {
    [PROJECT_BROWSER_PROJECT_HEADER]: release.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: release.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: release.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: release.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: release.stylesheet.digest,
  };
  /** The release's revision manifest, as the page fetches it. */
  const revision = async () =>
    (
      await fetch(new URL(release.revision.path, service.browserUrl), {
        headers: { [PROJECT_BROWSER_CLIENT_HEADER]: client, ...releaseHeaders },
      })
    ).status;
  /** The release a snapshot answers now. */
  const served = async () => {
    const response = await fetch(new URL(bootstrap.paths.snapshot, service.browserUrl), {
      headers: { [PROJECT_BROWSER_CLIENT_HEADER]: client },
    });
    return ownProjectBrowserSnapshotV1(await response.json()).release.versionId;
  };
  const post = async (path: string, body: unknown, extra: Record<string, string> = {}) => {
    const response = await fetch(new URL(path, service.browserUrl), {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        origin: new URL(service.browserUrl).origin,
        "content-type": "application/json",
        [PROJECT_BROWSER_CLIENT_HEADER]: client,
        ...extra,
      },
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // A plain-text answer stays text.
    }
    return { status: response.status, headers: response.headers, body: parsed };
  };
  /** The page's event stream as it reconnects: its status and body. */
  const events = async () => {
    const controller = new AbortController();
    const response = await fetch(new URL(bootstrap.paths.events, service.browserUrl), {
      headers: { [PROJECT_BROWSER_CLIENT_HEADER]: client },
      signal: controller.signal,
    });
    if (response.ok) {
      controller.abort();
      return { status: response.status, body: undefined };
    }
    return { status: response.status, body: (await response.json()) as unknown };
  };
  /**
   * The page's open event stream: `next()` answers its next event, or undefined once it ended.
   * Its first event is the release the page runs.
   */
  const feed = async () => {
    const response = await fetch(new URL(bootstrap.paths.events, service.browserUrl), {
      headers: { [PROJECT_BROWSER_CLIENT_HEADER]: client, accept: "text/event-stream" },
    });
    expect(response.status).toBe(200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffered = "";
    const next = async (): Promise<{ event: string; data: unknown } | undefined> => {
      for (;;) {
        const end = buffered.indexOf("\n\n");
        if (end >= 0) {
          const fields = new Map(
            buffered
              .slice(0, end)
              .split("\n")
              .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]),
          );
          buffered = buffered.slice(end + 2);
          const data = fields.get("data");
          // A comment block (a heartbeat) carries no event.
          if (data === undefined) continue;
          return { event: fields.get("event")!, data: JSON.parse(data) as unknown };
        }
        const read = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (read.done) return undefined;
        buffered += read.value;
      }
    };
    return { next };
  };
  return {
    release,
    served,
    revision,
    events,
    feed,
    post,
    /** A server call under the page's release. */
    serverCall: (path: string) => post(path, [], releaseHeaders),
  };
}

const stoppedReply = (code: "KST_AUTHORING_STOPPED" | "KST_AUTHORING_OUTCOME_UNKNOWN") => ({
  status: 503,
  body: { outcome: "refused", diagnostics: [expect.objectContaining({ code, fault: "system" })] },
});

describe("authoring Worker", { timeout: 240_000 }, () => {
  it("gates and delivers a folder edit in the Worker, served over HTTP; close settles after the Worker exits", async () => {
    const selected = await fixture();
    const events: ProjectActivityEventV1[] = [];
    const activity = createProjectActivityBus();
    activity.subscribe((event) => events.push(event));
    const service = await start(selected, {}, activity);
    // The Worker's OS thread carries its name, as a process listing of a release shows it.
    expect(await threadNames()).toContain(AUTHORING_WORKER_THREAD_NAME);
    // Status crosses the service port; startup activity reached this thread's bus.
    expect((await service.status()).session).toMatchObject({ kind: "accepted" });
    expect(events.length).toBeGreaterThan(0);
    await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
    await writeFile(join(selected.root, "src/app.tsx"), app("Worker two"));
    await expect.poll(() => documentOf(service), { timeout: 120_000 }).toContain("Worker two");
    await service.close();
    // Threads the Worker itself started carry its name and end a little after it.
    await expect.poll(threadNames, { timeout: 30_000 }).not.toContain(AUTHORING_WORKER_THREAD_NAME);
    // The lease and the port are free: a direct start opens the same project.
    const direct = await start(selected, { boundaryMode: "direct" });
    await expect.poll(() => documentOf(direct), { timeout: 90_000 }).toContain("Worker two");
  });

  it("defaults to worker; refuses an unknown KARST_BOUNDARY_MODE coded", () => {
    expect(boundaryModeOfEnvironmentV1("")).toBe("worker");
    expect(boundaryModeOfEnvironmentV1("direct")).toBe("direct");
    expect(boundaryModeOfEnvironmentV1("loopback")).toBe("loopback");
    expect(boundaryModeOfEnvironmentV1("worker")).toBe("worker");
    expect(() => boundaryModeOfEnvironmentV1("workers")).toThrow(
      expect.objectContaining({
        code: "KST_RUNTIME_OPERATION_FAILED",
        repair: expect.objectContaining({
          params: expect.objectContaining({ component: "boundary-mode" }),
        }),
      }),
    );
  });

  it("starts the Worker with a 192 MB young generation or KARST_AUTHORING_YOUNG_GENERATION_MB, its ceiling this thread's; refuses a size V8 would round", async () => {
    const heapMb = Math.floor(getHeapStatistics().heap_size_limit / 2 ** 20);
    // What V8 applied, read inside a Worker started with the limits: `--max-old-space-size` moves
    // `heap_size_limit`, and the Worker's two generations sum to it.
    const applied = async (value: string | undefined) => {
      const worker = new Worker(
        "const { parentPort, resourceLimits } = require('node:worker_threads');" +
          "parentPort.postMessage({ resourceLimits, heapMb: Math.floor(require('node:v8').getHeapStatistics().heap_size_limit / 2 ** 20) });",
        { eval: true, resourceLimits: authoringWorkerResourceLimits(value) },
      );
      try {
        return (await once(worker, "message"))[0] as {
          resourceLimits: ResourceLimits;
          heapMb: number;
        };
      } finally {
        await worker.terminate();
      }
    };
    for (const [value, youngMb] of [
      [undefined, AUTHORING_WORKER_YOUNG_GENERATION_MB],
      ["", 192],
      ["96", 96],
    ] as const)
      expect(await applied(value)).toEqual({
        resourceLimits: expect.objectContaining({
          maxYoungGenerationSizeMb: youngMb,
          maxOldGenerationSizeMb: heapMb - youngMb,
        }),
        heapMb,
      });
    expect(AUTHORING_WORKER_YOUNG_GENERATION_MB).toBe(192);
    // V8 would give 100 a 192 MB young generation; the others are not sizes.
    for (const value of ["100", "0", "-96", "96.0", " 96", "0x60", "1536", "abc"])
      expect(() => authoringWorkerResourceLimits(value)).toThrow(
        expect.objectContaining({
          code: "KST_RUNTIME_OPERATION_FAILED",
          message: expect.stringContaining("KARST_AUTHORING_YOUNG_GENERATION_MB"),
          repair: expect.objectContaining({
            params: expect.objectContaining({ component: "authoring-worker" }),
          }),
        }),
      );
  });

  it("serving and direct read one set of profile inputs: the tools, the origins and the environment file", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-authoring-worker-"));
    roots.push(root);
    const configure = async (nativeFilesystem: boolean) => {
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "sqlite" } },
          agent: { protocols: ["patch"] },
          ...(nativeFilesystem ? { authoring: { nativeFilesystem: true } } : {}),
        }),
      );
      return validateProjectRoot(root, nodeProjectRootFileSystem);
    };
    const project = await configure(false);
    const profile = { bootConfigPath: "/runtime/boot.json" } as BrowserRuntimeProfile;
    const observed = { observeDependencyChanges: true };
    const flags = (inputs: ReturnType<typeof serviceProfileInputs>) => ({
      admissionRuntime: inputs.composition.material.admissionRuntime,
      dependencyChanges: inputs.composition.material.dependencyChanges,
    });
    vi.stubEnv("KARST_BROWSER_PREVIEW_ORIGIN", "http://preview.test");
    vi.stubEnv("KARST_BROWSER_PAGE_ORIGIN", "http://page.test");
    try {
      // Under the profile: karstbox admission, the installer's `dependency_*` tools when the
      // start observes dependencies, both origins and karstbox's environment file.
      const browser = serviceProfileInputs(project, observed, profile);
      expect(flags(browser)).toEqual({
        admissionRuntime: "browser-runtime",
        dependencyChanges: true,
      });
      expect(browser).toMatchObject({
        browserAdvertisedOrigin: "http://preview.test",
        browserPageOrigin: "http://page.test",
        environmentPath: projectEnvironmentFile(project, "browser-runtime").path,
      });
      expect(flags(serviceProfileInputs(project, {}, profile)).dependencyChanges).toBe(false);
      // Natively: no origins, the root `.env`, and the tools only for a folder project.
      const native = serviceProfileInputs(project, observed, undefined);
      expect(flags(native)).toEqual({ admissionRuntime: "native", dependencyChanges: false });
      expect(native).not.toHaveProperty("browserPageOrigin");
      expect(native.environmentPath).toBe(join(root, ".env"));
      expect(
        flags(serviceProfileInputs(await configure(true), observed, undefined)).dependencyChanges,
      ).toBe(true);

      // The photo tools: natively with the host's own key and the default `agent.network` `"full"`.
      const photoTools = (project_: typeof project, under?: BrowserRuntimeProfile) =>
        serviceProfileInputs(project_, observed, under).composition.material.photoToolSpecs.map(
          (spec) => spec.name,
        );
      for (const [key, tools] of [
        [undefined, []],
        ["", []],
        ["host-key", ["photo_search", "photo_use"]],
      ] as const) {
        vi.stubEnv("UNSPLASH_ACCESS_KEY", key);
        expect(photoTools(project), String(key)).toEqual(tools);
      }
      // In the browser runtime the page's fact decides, never a variable.
      expect(photoTools(project, profile)).toEqual([]);

      // Serving takes exactly those, beside the invocation's own inputs.
      const lifecycle: ProjectLifecycleSupervisorV1 = {
        requireReset: async () => undefined,
        request: () => undefined,
      };
      const input = { browserPort: 3000, lifecycle, writeTerminal: () => undefined };
      const serving = servingThreadInputs(
        project,
        input,
        { ...observed, localProcessReadinessTimeoutMs: 5_000 },
        profile,
      );
      const { agentCompositionMaterial: material, ...rest } = serving.dependencies;
      expect(rest).toEqual({
        browserProfile: profile,
        browserAdvertisedOrigin: "http://preview.test",
        browserPageOrigin: "http://page.test",
        browserPort: 3000,
        localProcessReadinessTimeoutMs: 5_000,
        projectLifecycle: lifecycle,
        writeTerminal: input.writeTerminal,
      });
      expect({
        admissionRuntime: material.admissionRuntime,
        dependencyChanges: material.dependencyChanges,
        tools: material.sharedToolSpecs.map((spec) => spec.name),
      }).toEqual({
        ...flags(browser),
        tools: browser.composition.material.sharedToolSpecs.map((spec) => spec.name),
      });
      expect(serving.environmentPath).toBe(browser.environmentPath);

      // Without its origins the profile refuses, before serving opens anything.
      vi.stubEnv("KARST_BROWSER_PAGE_ORIGIN", undefined);
      expect(() => serviceProfileInputs(project, observed, profile)).toThrow(
        expect.objectContaining({ code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID" }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses dependencies a Worker's data input cannot carry, naming each, and a bad KARST_AUTHORING_YOUNG_GENERATION_MB", async () => {
    const selected = await fixture();
    vi.stubEnv("KARST_AUTHORING_YOUNG_GENERATION_MB", "100");
    try {
      await expect(start(selected)).rejects.toMatchObject({
        code: "KST_RUNTIME_OPERATION_FAILED",
        message: expect.stringContaining('KARST_AUTHORING_YOUNG_GENERATION_MB is "100"'),
      });
    } finally {
      vi.unstubAllEnvs();
    }
    await expect(
      start(selected, {
        deliveryFaults: { beforeDelivery: () => undefined } as never,
        observeDependencyChanges: { runManager: async () => undefined } as never,
      }),
    ).rejects.toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
      message: expect.stringContaining(
        "deliveryFaults.beforeDelivery, observeDependencyChanges.runManager",
      ),
    });
  });

  it("reports a Worker that dies as KST_RUNTIME_OPERATION_FAILED authoring-worker, rejects its requests and still closes", async () => {
    const selected = await fixture();
    const events: ProjectActivityEventV1[] = [];
    const activity = createProjectActivityBus();
    activity.subscribe((event) => events.push(event));
    const before = await childPids();
    const service = await start(
      selected,
      {
        authoringWorkerEntryPath: join(import.meta.dirname, "helpers/crashing-authoring-worker.ts"),
      },
      activity,
    );
    expect((await service.status()).session).toMatchObject({ kind: "accepted" });
    // The Worker launched the project's host child.
    expect([...(await childPids())].filter((pid) => !before.has(pid)).length).toBeGreaterThan(0);
    const crash = new BroadcastChannel("karst-authoring-worker-crash");
    crash.postMessage("crash");
    crash.close();
    await expect
      .poll(() =>
        events.find((event) => event.kind === "note" && event.component === "authoring-worker"),
      )
      .toMatchObject({
        level: "error",
        message: expect.stringContaining("KST_RUNTIME_OPERATION_FAILED"),
      });
    // Nothing restarts a service without a supervisor: the repair is a restart, not a retry.
    await expect(service.status()).rejects.toMatchObject({
      code: "KST_AUTHORING_STOPPED_NOT_RESTARTED",
      repair: { id: "restart-service", params: { reason: "no-supervisor" } },
    });
    await service.close();
    // The Worker's children ended with it: their lifelines closed with its handles.
    await expect
      .poll(async () => [...(await childPids())].filter((pid) => !before.has(pid)), {
        timeout: 30_000,
      })
      .toEqual([]);
    await expectLeaseAndPortFree(selected);
  });

  it("keeps serving after an idle Worker death, answers coded, restarts once and stops after a second death within 60 s", async () => {
    const selected = await fixture();
    const events: ProjectActivityEventV1[] = [];
    const activity = createProjectActivityBus();
    activity.subscribe((event) => events.push(event));
    const notes = () =>
      events.flatMap((event) => (event.kind === "note" ? [event.message] : [])).join("\n");
    const before = await childPids();
    const first = supervisor();
    let service = await start(selected, CRASHING_WORKER, activity, first.lifecycle);
    await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
    const page = await openPage(service);
    expect(await newChildren(before)).not.toEqual([]);
    const feed = await page.feed();
    expect(await feed.next()).toMatchObject({ event: "release" });

    void arm("crash");
    await first.requested;
    expect(first.actions).toEqual(["restart"]);
    // The page's open stream carried the hold before the supervisor was asked to restart, so the
    // page shows `restarting` though the restart closes this gateway before any reconnect.
    const holds: unknown[] = [];
    for (let event = await feed.next(); event !== undefined; event = await feed.next()) {
      expect(event.event).toBe("hold");
      holds.push(event.data);
      if (JSON.stringify(event.data).includes('"reason":"restarting"')) break;
    }
    expect(holds.at(-1)).toMatchObject({
      kind: "boot-held",
      stage: "lifecycle-pending",
      diagnostic: {
        code: "KST_AUTHORING_STOPPED",
        fault: "system",
        repair: { id: "retry-after", params: { reason: "restarting" } },
      },
    });
    expect(notes()).toMatch(/KST_RUNTIME_OPERATION_FAILED[\s\S]*KST_AUTHORING_STOPPED/u);
    // The Worker's own failure names it, though its port closed first.
    expect(notes()).toMatch(
      /the authoring Worker failed: [^\n]*the test crashed the authoring Worker/u,
    );
    expect(notes()).not.toContain("serving's end of the boundary channel failed");
    // Pages keep the release they had: its snapshot and assets serve. The document's server render
    // needs the host child, which ended with the Worker: its bootstrap reports that, coded.
    expect(await page.served()).toBe(page.release.versionId);
    expect(await page.revision()).toBe(200);
    expect(await documentOf(service)).toContain("KST_SSR_BOOTSTRAP_UNAVAILABLE");
    // A stream opened during the hold answers it, with the reason.
    expect(await page.events()).toMatchObject({
      status: 503,
      body: {
        kind: "boot-held",
        diagnostic: {
          code: "KST_AUTHORING_STOPPED",
          repair: { id: "retry-after", params: { reason: "restarting" } },
        },
      },
    });
    expect(
      await page.post("/__karst/history/commands", {
        kind: "read_history",
        query: { kind: "status" },
      }),
    ).toMatchObject(stoppedReply("KST_AUTHORING_STOPPED"));
    expect(
      await projectControl(service, {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "inspect",
      }),
    ).toMatchObject({ ok: false, error: { code: "KST_AUTHORING_STOPPED", reason: "restarting" } });
    expect(
      await projectControl(
        service,
        historyRequest({ kind: "read_history", query: { kind: "status" } }),
      ),
    ).toMatchObject({ ok: false, error: { code: "KST_AUTHORING_STOPPED", reason: "restarting" } });
    // The host child ended with the Worker: a server call answers KST_AUTHORING_STOPPED at once, unsent.
    const call = await page.serverCall("/_server/missing");
    expect(call).toMatchObject({
      status: 503,
      body: { ok: false, code: "KST_AUTHORING_STOPPED", repair: { id: "retry-after" } },
    });
    expect(call.headers.get("x-karst-correlation-state")).toBe("refused");
    await expect.poll(() => newChildren(before), { timeout: 30_000 }).toEqual([]);

    // The supervisor's restart: close, then a fresh start that takes the lease and binds again.
    await service.close();
    services.splice(services.indexOf(service), 1);
    // The held stream stayed open until the close ended it.
    expect(await feed.next()).toBeUndefined();
    // The dead Worker's agent socket directory stays, locked, until the next publication.
    expect(await socketDirectories(selected.root)).toEqual(["a"]);
    const second = supervisor();
    service = await start(selected, CRASHING_WORKER, activity, second.lifecycle);
    expect(await socketDirectories(selected.root)).toEqual(["a", "c"]);
    await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
    await writeFile(join(selected.root, "src/app.tsx"), app("Worker restarted"));
    await expect
      .poll(() => documentOf(service), { timeout: 120_000 })
      .toContain("Worker restarted");

    // A second death within 60 s: no restart; pages stay on the last release, held.
    const restarted = await openPage(service);
    void arm("crash");
    await expect
      .poll(notes, { timeout: 30_000 })
      .toMatch(/KST_AUTHORING_STOPPED_NOT_RESTARTED[^\n]*crash-loop/u);
    expect(second.actions).toEqual([]);
    expect(await restarted.served()).toBe(restarted.release.versionId);
    // The hold says to restart the service: Helm's Restart needs the authoring side.
    expect(await restarted.events()).toMatchObject({
      status: 503,
      body: {
        diagnostic: {
          code: "KST_AUTHORING_STOPPED_NOT_RESTARTED",
          repair: { id: "restart-service", params: { reason: "crash-loop" } },
        },
      },
    });
    expect(
      await projectControl(service, {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "inspect",
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "KST_AUTHORING_STOPPED_NOT_RESTARTED", reason: "crash-loop" },
    });
    await expect.poll(() => newChildren(before), { timeout: 30_000 }).toEqual([]);
    await service.close();
    await expectLeaseAndPortFree(selected);
  });

  it("ends the Worker when serving's end of the boundary channel fails on its own, holds restarting, and counts toward the crash-loop guard", async () => {
    const selected = await fixture();
    const events: ProjectActivityEventV1[] = [];
    const activity = createProjectActivityBus();
    activity.subscribe((event) => events.push(event));
    const notes = () =>
      events.flatMap((event) => (event.kind === "note" ? [event.message] : [])).join("\n");
    const before = await childPids();
    const first = supervisor();
    let service = await start(selected, CRASHING_WORKER, activity, first.lifecycle);
    await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
    const page = await openPage(service);

    // The Worker stays healthy; serving's end fails (`fail()` on a message it cannot read) while
    // a mutation is in flight, which answers outcome unknown.
    await arm("garble-on-mutation");
    expect(
      await page.post("/__karst/history/commands", {
        kind: "read_history",
        query: { kind: "status" },
      }),
    ).toMatchObject(stoppedReply("KST_AUTHORING_OUTCOME_UNKNOWN"));
    await first.requested;
    expect(first.actions).toEqual(["restart"]);
    expect(notes()).toMatch(
      /serving's end of the boundary channel failed[\s\S]*KST_AUTHORING_STOPPED/u,
    );
    await expect.poll(threadNames, { timeout: 30_000 }).not.toContain(AUTHORING_WORKER_THREAD_NAME);
    expect(await page.served()).toBe(page.release.versionId);
    expect(await page.events()).toMatchObject({
      status: 503,
      body: {
        diagnostic: {
          code: "KST_AUTHORING_STOPPED",
          repair: { id: "retry-after", params: { reason: "restarting" } },
        },
      },
    });
    await expect.poll(() => newChildren(before), { timeout: 30_000 }).toEqual([]);
    await service.close();
    services.splice(services.indexOf(service), 1);

    // A second one within 60 s is a crash loop: no restart, held with `restart-service`.
    const second = supervisor();
    service = await start(selected, CRASHING_WORKER, activity, second.lifecycle);
    await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
    const restarted = await openPage(service);
    await arm("garble-boundary");
    await expect
      .poll(notes, { timeout: 30_000 })
      .toMatch(/KST_AUTHORING_STOPPED_NOT_RESTARTED[^\n]*crash-loop/u);
    expect(second.actions).toEqual([]);
    expect(await restarted.events()).toMatchObject({
      status: 503,
      body: {
        diagnostic: {
          code: "KST_AUTHORING_STOPPED_NOT_RESTARTED",
          repair: { id: "restart-service", params: { reason: "crash-loop" } },
        },
      },
    });
    await expect.poll(threadNames, { timeout: 30_000 }).not.toContain(AUTHORING_WORKER_THREAD_NAME);
  });

  it.each([
    ["inside its acceptance transaction", "crash-in-acceptance", false],
    ["after its acceptance commit, before settle-restore", "crash-after-acceptance", true],
  ] as const)(
    "answers KST_AUTHORING_OUTCOME_UNKNOWN to a restore in flight when the Worker dies %s; history reopens consistent and the retry settles once",
    async (_moment, mode, committed) => {
      const selected = await fixture();
      const before = await childPids();
      const first = supervisor();
      const notes: string[] = [];
      const activity = createProjectActivityBus();
      activity.subscribe((event) => {
        if (event.kind === "note") notes.push(event.message);
      });
      let service = await start(selected, CRASHING_WORKER, activity, first.lifecycle);
      await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
      const one = await latestRevision(service);
      await writeFile(join(selected.root, "src/app.tsx"), app("Worker two"));
      await expect.poll(() => documentOf(service), { timeout: 120_000 }).toContain("Worker two");
      const two = await latestRevision(service);
      const head = (await service.status()).session as { head: { seq: number } };
      const page = await openPage(service);

      await arm(mode);
      const restore = {
        kind: "restore_revision",
        operationId: "restore-one",
        target: { kind: "revision", selector: one },
        expectedLatest: two,
      };
      expect(await page.post("/__karst/history/commands", restore)).toMatchObject(
        stoppedReply("KST_AUTHORING_OUTCOME_UNKNOWN"),
      );
      await first.requested;
      // The exit names the death, though the Worker's port closed first.
      expect(notes.join("\n")).toContain("the authoring Worker exited with code 70");
      expect(notes.join("\n")).not.toContain("serving's end of the boundary channel failed");
      expect(await page.served()).toBe(page.release.versionId);
      await service.close();
      services.splice(services.indexOf(service), 1);
      await expect.poll(() => newChildren(before), { timeout: 30_000 }).toEqual([]);

      // The acceptance is whole or absent: the restart reopens at the prior head, or at the
      // restored revision when its commit returned. The reopen reads what the dead Worker left; a
      // `direct` start runs the same history open without a second Worker's load.
      service = await start(selected, { boundaryMode: "direct" });
      const seq = head.head.seq + (committed ? 1 : 0);
      expect((await service.status()).session).toMatchObject({ kind: "accepted", head: { seq } });
      const reopened = await latestRevision(service);
      if (committed) expect(reopened).not.toEqual(two);
      else expect(reopened).toEqual(two);
      // The retry with the same operation id settles once: it commits the restore, or answers
      // the committed one's selector without a second commit.
      const retried = await projectControl(
        service,
        historyRequest(restore as ProjectHistoryRequestV1),
      );
      expect(retried).toMatchObject({ ok: true, result: { result: { outcome: "served" } } });
      const settled = (retried as { result: { result: { value: { accepted: unknown } } } }).result
        .result.value.accepted;
      expect(settled).toEqual(await latestRevision(service));
      if (committed) expect(settled).toEqual(reopened);
      await expect.poll(() => documentOf(service), { timeout: 120_000 }).toContain("Worker one");
      expect((await service.status()).session).toMatchObject({
        kind: "accepted",
        head: { seq: head.head.seq + 1 },
      });
    },
  );

  it("rejects close() coded when the Worker dies during it; the lease and port are free", async () => {
    const selected = await fixture();
    const before = await childPids();
    const service = await start(selected, CRASHING_WORKER);
    await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
    await arm("crash-in-close");
    await expect(service.close()).rejects.toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
      repair: { params: { component: "authoring-worker" } },
    });
    await expect.poll(() => newChildren(before), { timeout: 30_000 }).toEqual([]);
    const direct = await start(selected, { boundaryMode: "direct" });
    expect((await direct.status()).session).toMatchObject({ kind: "accepted" });
  });

  it("terminates a Worker whose close passes the deadline and rejects close() coded", async () => {
    const selected = await fixture();
    const before = await childPids();
    const service = await start(selected, {
      ...CRASHING_WORKER,
      // The hung close never answers, so any deadline passes; a short one is not waited out.
      authoringWorkerCloseDeadlineMs: 200,
    });
    await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
    await arm("hang-close");
    await expect(service.close()).rejects.toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
      message: expect.stringContaining("did not close within 200 ms"),
    });
    await expect.poll(() => newChildren(before), { timeout: 30_000 }).toEqual([]);
    await expectLeaseAndPortFree(selected);
  });
});

/** A row of `GET /__karst/project/resources`, as this test reads it. */
interface ResourceRowRead {
  readonly key: string;
  readonly kind: string;
  readonly label: string;
  readonly memoryBytes: { readonly value?: number; readonly missing?: string };
  readonly cpuPercentOfCore?: { readonly value?: number; readonly missing?: string };
  readonly busyPercent?: { readonly value?: number; readonly missing?: string };
}

describe("Helm's Resources route over the worker boundary", { timeout: 240_000 }, () => {
  it("reads the service, the authoring Worker, the app server and the checker; a 2 s server loop shows on the app server's CPU", async () => {
    const selected = await fixture();
    // An HTTP entry that keeps the app server's server Worker busy for 2 s.
    await mkdir(join(selected.root, "src/routes/api"), { recursive: true });
    await writeFile(
      join(selected.root, "src/routes/api/spin.ts"),
      "export function GET() {\n  const end = Date.now() + 2_000;\n  let turns = 0;\n" +
        "  while (Date.now() < end) turns += 1;\n  return { turns };\n}\n",
    );
    const configuration = JSON.parse(
      await readFile(join(selected.root, "karst.config.json"), "utf8"),
    ) as Record<string, unknown>;
    await writeFile(
      join(selected.root, "karst.config.json"),
      JSON.stringify({ ...configuration, routing: { directory: "src/routes", pages: "explicit" } }),
    );
    const service = await start(selected);
    await expect.poll(() => documentOf(service), { timeout: 90_000 }).toContain("Worker one");
    const html = await documentOf(service);
    const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
    const client = ownProjectBrowserBootstrapV1(JSON.parse(payload!)).browserClientId;
    const read = async () => {
      const response = await fetch(new URL("/__karst/project/resources", service.browserUrl), {
        headers: { [PROJECT_BROWSER_CLIENT_HEADER]: client },
      });
      expect(response.status).toBe(200);
      return (await response.json()) as {
        readonly runtime: string;
        readonly processes: readonly ResourceRowRead[];
      };
    };
    const row = (rows: readonly ResourceRowRead[], label: string) =>
      rows.find((entry) => entry.label.startsWith(label));

    // The first sample has every process's memory; a CPU share needs a second reading.
    let sample = await read();
    expect(sample.runtime).toBe("node");
    await expect
      .poll(
        async () => {
          sample = await read();
          return sample.processes.map(({ key, kind, label }) => ({ key, kind, label }));
        },
        { timeout: 30_000, interval: 1_100 },
      )
      .toEqual(
        expect.arrayContaining([
          { key: "service", kind: "process", label: "Service" },
          { key: "authoring", kind: "thread", label: "Authoring" },
          { key: expect.stringMatching(/^app-server-\d+$/u), kind: "process", label: "App server" },
          {
            key: expect.stringMatching(/^checker-\d+$/u),
            kind: "process",
            label: expect.stringMatching(/^Type checker \(/u),
          },
        ]),
      );
    for (const label of ["Service", "Authoring", "App server"])
      expect(row(sample.processes, label)!.memoryBytes.value).toBeGreaterThan(0);
    const checker = row(sample.processes, "Type checker")!;
    if (process.platform === "linux") expect(checker.memoryBytes.value).toBeGreaterThan(0);
    else expect(checker.memoryBytes.missing).toBe("not-reported");
    // A second reading past the sampler's 1 s sharing gives the CPU figures.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    sample = await read();
    expect(row(sample.processes, "Service")!.cpuPercentOfCore!.value).toBeGreaterThanOrEqual(0);
    expect(row(sample.processes, "Authoring")!.busyPercent!.value).toBeGreaterThanOrEqual(0);

    // Read past the sampler's 1 s sharing while the loop runs, and keep the app server's highest share.
    const spin = fetch(new URL("/api/spin", service.browserUrl), {
      headers: { accept: "application/json" },
    });
    const shares: number[] = [];
    for (let reads = 0; reads < 3; reads += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      const appServer = row((await read()).processes, "App server")!;
      shares.push(appServer.cpuPercentOfCore?.value ?? -1);
    }
    const spun = await spin;
    expect(spun.status, await spun.clone().text()).toBe(200);
    expect(Math.max(...shares), JSON.stringify(shares)).toBeGreaterThan(50);
  });
});
