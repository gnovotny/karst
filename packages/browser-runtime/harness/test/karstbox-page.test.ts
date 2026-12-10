import {
  FOLDER_LOCK_PREFIX,
  KARSTBOX_FOLDER_ROOT,
  KARSTBOX_PI_AGENT_SUBDIRECTORY,
  KARSTBOX_RUNTIME_LOCK,
} from "@karst/os/browser-storage";
import { storedHelmLook } from "@karst/catalog/helm-look";
import { BROWSER_UNROUTED_FRAME_MARKER } from "@karst/os/browser-layout";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
// karstbox page logic without Chrome: the editor bridge's origin/source filter, the
// support check, the page configuration, the one-tab lock and hand-off, the crash restart policy,
// Reset's store deletion (keep-list, keepLost, refusals) and the lifecycle state machine over
// scripted collaborators. The real page runs in `karstbox-journey.test.ts`.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { KARSTBOX_RESET_KEEP } from "../../web/host-folders.js";
import {
  karstKeyFromLink as pageKarstKeyFromLink,
  karstKeyLink as pageKarstKeyLink,
  reloadOnPageKarstKeyLink,
  takePageKarstKey,
} from "../../web/karst-key-link.js";
import { karstKeyFromLink, karstKeyLink } from "../../../chat/src/karst-provider.js";
import {
  createPageBridge,
  faviconHref,
  parseEditorMessage,
  type EditorMessage,
  type PageReply,
  type PreviewWindow,
} from "../../web/bridge.js";
import { backupFailure, diagnosticOf, starterRefusal } from "../../web/codes.js";
import { buildProjectBackup } from "../../web/project-backup.js";
import {
  CRASH_WINDOW_MS,
  createCrashPolicy,
  CONTROL_REOPEN_MS,
  CUT_READ_EXIT_MS,
  createRuntimeLock,
  FRAME_LOAD_WAIT_MS,
  openingDecision,
  parseKarstboxConfig,
  KarstboxLifecycle,
  type ExportResult,
  type LifecycleDeliveryStatus,
  type LifecycleDependencies,
  type LifecycleState,
  type LifecycleSupervisor,
  type StartResult,
} from "../../web/lifecycle.js";
import * as launcherScript from "../../web/launch.js";
import * as pageLaunch from "../../web/page-launch.js";
import { BrowserImageError, unavailableImageFile } from "../../web/runtime-image.js";
import {
  holdProjectStores,
  PROJECT_RECORD,
  readProjectRecord,
  RESET_MARKER,
  resetPending,
  resetStores,
  waitForStoreLocks,
  writeProjectRecord,
} from "../../web/stores.js";
import {
  checkSupport,
  FIRST_SESSION_BYTES,
  isPhone,
  type SupportEnvironment,
} from "../../web/support.js";

const PREVIEW = "http://127.0.0.1:4003";
const PAGE = "http://127.0.0.1:4002";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** The supervisor's refusal when the service process exits before `control:`. */
function processExit(): unknown {
  return Object.assign(
    new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor process-exit"),
    {
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "process-exit" },
    },
  );
}
/** A service process exit on `line`, its final stderr line, before `control:`: what `start` throws and the stderr it reported. */
function exitOn(line: string): { error: unknown; stderr: string } {
  return {
    error: Object.assign(processExit() as Error, {
      cause: { exitCode: 1, reason: "exited", code: "KST_PROJECT_HOST_OPERATION_FAILED" },
    }),
    stderr: `${line}\n`,
  };
}
/** The bin boundary's line for an `import()` whose module graph Chrome could not fetch. */
const MODULE_FETCH_EXIT =
  "KST_PROJECT_HOST_OPERATION_FAILED: project foundation failed at the bin boundary: Failed to fetch dynamically imported module: " +
  "http://127.0.0.1:4002/host/image-v/aaaa/karst/dist/commands-MRGNXUKQ.js [fault=system " +
  'repair=report-system-fault params={"component":"project-foundation","reason":"uncoded-failure"}]';

async function settle(times = 20): Promise<void> {
  for (let index = 0; index < times; index++) await tick();
}

/** Web Locks for one origin: exclusive locks, `ifAvailable`, waiting requests, `signal`, `query`. */
class FakeLocks {
  readonly holders = new Set<string>();
  readonly #waiters = new Map<string, Array<() => void>>();

  #queue(name: string): Array<() => void> {
    let queue = this.#waiters.get(name);
    if (queue === undefined) {
      queue = [];
      this.#waiters.set(name, queue);
    }
    return queue;
  }

  async request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown> {
    if (this.holders.has(name)) {
      if (options.ifAvailable) return await callback(null);
      await new Promise<void>((grant, reject) => {
        const queue = this.#queue(name);
        queue.push(grant);
        options.signal?.addEventListener("abort", () => {
          queue.splice(queue.indexOf(grant), 1);
          reject(options.signal!.reason);
        });
      });
    } else {
      this.holders.add(name);
    }
    try {
      return await callback({ name });
    } finally {
      const next = this.#queue(name).shift();
      if (next === undefined) this.holders.delete(name);
      else next();
    }
  }

  async query(): Promise<{ held: { name: string }[] }> {
    return { held: [...this.holders].map((name) => ({ name })) };
  }

  /** Hold `name` from outside (another runtime) until the returned release is called. */
  hold(name: string): () => void {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    void this.request(name, {}, () => held);
    return release;
  }
}

/** BroadcastChannel between tabs: a message reaches every other channel of the hub. */
class ChannelHub {
  readonly #channels: Array<{ listeners: Array<(event: { data: unknown }) => void> }> = [];
  channel(): LifecycleDependencies["channel"] {
    const self = { listeners: [] as Array<(event: { data: unknown }) => void> };
    this.#channels.push(self);
    return {
      postMessage: (data) => {
        for (const other of this.#channels) {
          if (other !== self)
            setTimeout(() => {
              for (const listener of other.listeners) listener({ data });
            }, 0);
        }
      },
      addEventListener: (_type, listener) => {
        self.listeners.push(listener);
      },
    };
  }
}

type Inspection = Awaited<ReturnType<LifecycleSupervisor["inspect"]>>;
/** The supervisor's `inspect` while the service process lives and its published control channel is closed. */
const NO_CHANNEL: Inspection = {
  ok: false,
  code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
  message:
    "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor launch-failed (no channel listens at /workspace/.karst/sockets/control.sock)",
  reason: "no-channel",
};

interface Run {
  resolveExit(exit: { exitCode: number; reason: string; code?: string }): void;
  rejectExit(error: unknown): void;
}

class FakeSupervisor {
  teardownFailed = false;
  readonly runs: Run[] = [];
  /** The starter each start and export named, in order. */
  readonly starters: string[] = [];
  /** The replay file each start was given, in order (undefined: none). */
  readonly replayFiles: unknown[] = [];
  readonly log: string[];
  startFailure: unknown;
  /** Each start in turn reports this stderr and throws this error (`exitOn`) until the list is empty. */
  readonly exits: Array<{ error: unknown; stderr: string }> = [];
  /** Thrown by `start` after the preview route registered, as a boot that fails before `control:`. */
  failureAfterRoute: unknown;
  /** Holds `start` after the preview route registered, until it settles. */
  startGate: Promise<void> | undefined;
  /** Holds `start` before the preview route registers, until it settles. */
  routeGate: Promise<void> | undefined;
  stopFailure: unknown;
  exportResult: ExportResult = { ok: true, files: new Map([["eject.json", new Uint8Array([1])]]) };
  exportGate: Promise<void> | undefined;
  /** What `inspect()` answers next, in order; then `inspection`. A start waits for its first delivery outcome. */
  /** The running start's event sink: what the real supervisor reports as it goes. */
  emit: (event: { type: string; stage?: string; text?: string }) => void = () => undefined;
  readonly inspections: Inspection[] = [];
  inspection: Inspection = {
    ok: true,
    service: "running",
    status: { delivery: { kind: "served" } },
  };
  constructor(
    log: string[],
    readonly name: string,
  ) {
    this.log = log;
  }

  async inspect(): Promise<Inspection> {
    return this.inspections.shift() ?? this.inspection;
  }

  async start(options: {
    starter: string;
    replay?: unknown;
    onEvent(event: { type: string; stage?: string; text?: string }): void;
    onPreviewRouted?(route: unknown): void;
  }): Promise<StartResult> {
    this.log.push(`${this.name}:start`);
    this.starters.push(options.starter);
    this.replayFiles.push(options.replay);
    this.emit = options.onEvent;
    options.onEvent({ type: "stage", stage: "image-loaded" });
    if (this.startFailure !== undefined) {
      const failure = this.startFailure;
      this.startFailure = undefined;
      throw failure;
    }
    const exit = this.exits.shift();
    if (exit !== undefined) {
      options.onEvent({ type: "stderr", text: exit.stderr });
      throw exit.error;
    }
    await this.routeGate;
    options.onPreviewRouted?.({});
    await this.startGate;
    if (this.failureAfterRoute !== undefined) {
      const failure = this.failureAfterRoute;
      this.failureAfterRoute = undefined;
      throw failure;
    }
    let run!: Run;
    const exited = new Promise<{ exitCode: number; reason: string }>((resolve, reject) => {
      run = { resolveExit: resolve, rejectExit: reject };
    });
    exited.catch(() => undefined);
    this.runs.push(run);
    return { exited };
  }

  async stop(): Promise<void> {
    this.log.push(`${this.name}:stop`);
    await tick();
    if (this.stopFailure !== undefined) {
      this.teardownFailed = true;
      throw this.stopFailure;
    }
  }

  async exportProject(_options: { name: string }): Promise<ExportResult> {
    this.log.push(`${this.name}:export`);
    await this.exportGate;
    return this.exportResult;
  }

  async kill(): Promise<void> {
    this.log.push(`${this.name}:kill`);
  }

  /** Each request sent to the running service: its path, client header and JSON body. */
  readonly requests: { path: string; client: string | null; body: unknown }[] = [];
  /** What the service answers the next request: a reply, or an error `request` throws. */
  reply: (() => Response) | Error = () =>
    Response.json({ revision: 1, outcome: "loaded" }, { status: 200 });

  async request(request: Request): Promise<Response> {
    this.log.push(`${this.name}:request ${new URL(request.url).pathname}`);
    this.requests.push({
      path: new URL(request.url).pathname,
      client: request.headers.get("x-karst-project-client"),
      body: await request.json(),
    });
    if (this.reply instanceof Error) throw this.reply;
    return this.reply();
  }
}

interface Tab {
  readonly lifecycle: KarstboxLifecycle;
  readonly supervisor: FakeSupervisor;
  readonly states: LifecycleState[];
  readonly posted: unknown[];
  readonly offered: Uint8Array[];
  /** The starter each backup was built for. */
  readonly backups: (string | null)[];
  /** Thrown by the next backup build. */
  backupFailure: Error | undefined;
  readonly log: string[];
  readonly clock: { now: number };
  readonly reloads: number[];
  /** Each reload the lifecycle asked for because a file of its image did not answer. */
  readonly imageReloads: number[];
  /** Whether the page grants the next such reload (`imageReloadDelay`). */
  imageReloadGranted: boolean;
  /** What the page answers when a start failed: the site no longer serves its page build or image. */
  siteRetired: boolean;
  resetResult: { loginLost: boolean } | Error;
  /** The reset-pending marker: `true` present, an Error unreadable. */
  marker: boolean | Error;
  /** The project record's starter: null without one, an Error when it cannot be read. */
  record: string | null | Error;
  /** The project record's replay, when it names one. */
  recordReplay: string | undefined;
  /** Thrown by the next `stores.writeProject()`. */
  writeFailure: Error | undefined;
  /** The scenario files fetched, in order; a file in `missingScenarios` fails its fetch. */
  readonly scenarioFetches: string[];
  readonly missingScenarios: Set<string>;
  /** How often the lifecycle moved the tab's address to `/` (`preview.home`). */
  homes: number;
  /** Thrown by the next `stores.waitForRelease()`, `preview.mount()`, or each `exporter.archive()`. */
  waitFailure: Error | undefined;
  mountFailure: Error | undefined;
  /** Holds `preview.loaded()` (the frame's document load) until it settles. */
  loadGate?: Promise<void>;
  archiveFailure: Error | undefined;
  persisted: boolean;
  persistedGate?: Promise<boolean>;
  /** What the next `storage.persist()` answers. */
  grant: boolean;
  persistGate?: Promise<boolean>;
  telemetry: boolean;
}

/** The starters a tab's configuration offers, in name order. */
const STARTERS = ["chat", "empty", "ui-demo"].map((name) => ({
  name,
  title: `${name} title`,
  description: `${name} description`,
}));

/** The replays a tab's configuration lists, when a case passes them; the first has a logo. */
const REPLAYS = [
  {
    name: "bakery",
    title: "Bakery",
    description: "A bakery's order board.",
    starter: "empty",
    turns: 2,
    model: "openai/gpt-5.1",
    file: "/host/replays/v1/bakery-0a1b.json",
    logo: "/host/replays/v1/bakery-4e5f.svg",
  },
  {
    name: "charts",
    title: "Charts",
    description: "A chart of the week.",
    starter: "ui-demo",
    turns: 3,
    model: "anthropic/claude-sonnet-4-5",
    file: "/host/replays/v1/charts-2c3d.json",
  },
];

interface TabOptions {
  /** Configuration fields over the default (every starter offered, `chat` preselected). */
  readonly config?: Record<string, unknown>;
  readonly requestedStarter?: string;
  /** The project record before the tab opens; `empty` by default, as a returning visit has. */
  readonly record?: string | null | Error;
  /** The replay that record names. */
  readonly recordReplay?: string;
}

function tab(
  name: string,
  shared: { locks: FakeLocks; hub: ChannelHub; log: string[] },
  options: TabOptions = {},
): Tab {
  const supervisor = new FakeSupervisor(shared.log, name);
  const states: LifecycleState[] = [];
  const posted: unknown[] = [];
  const offered: Uint8Array[] = [];
  const backups: (string | null)[] = [];
  const clock = { now: 1_000_000 };
  const reloads: number[] = [];
  const imageReloads: number[] = [];
  const result = {} as Tab;
  Object.assign(result, {
    supervisor,
    states,
    posted,
    offered,
    backups,
    log: shared.log,
    clock,
    reloads,
    imageReloads,
    imageReloadGranted: true,
    siteRetired: false,
    resetResult: { loginLost: false },
    marker: false,
    record: options.record === undefined ? "empty" : options.record,
    recordReplay: options.recordReplay,
    scenarioFetches: [],
    homes: 0,
    missingScenarios: new Set<string>(),
    persisted: false,
    grant: true,
    telemetry: true,
  });
  const lifecycle = new KarstboxLifecycle({
    config: parseKarstboxConfig(
      {
        imageVersion: "a".repeat(64),
        originMode: "separate",
        previewOrigin: PREVIEW,
        starters: STARTERS,
        defaultStarter: "chat",
        ...options.config,
      },
      PAGE,
    ),
    ...(options.requestedStarter === undefined
      ? {}
      : { requestedStarter: options.requestedStarter }),
    supervisor,
    lock: createRuntimeLock(shared.locks),
    channel: shared.hub.channel(),
    stores: {
      waitForRelease: async () => {
        shared.log.push(`${name}:wait-stores`);
        const failure = result.waitFailure;
        result.waitFailure = undefined;
        if (failure !== undefined) throw failure;
        return [];
      },
      resetPending: async () => {
        if (result.marker instanceof Error) throw result.marker;
        return result.marker;
      },
      reset: async () => {
        shared.log.push(`${name}:reset-stores`);
        if (result.resetResult instanceof Error) throw result.resetResult;
        // As `resetStores`: the record goes with the project.
        result.record = null;
        result.recordReplay = undefined;
        return result.resetResult;
      },
      readProject: async () => {
        if (result.record instanceof Error) throw result.record;
        if (result.record === null) return null;
        return {
          starter: result.record,
          ...(result.recordReplay === undefined ? {} : { replay: result.recordReplay }),
        };
      },
      writeProject: async ({ starter, replay }) => {
        shared.log.push(
          `${name}:write-record ${starter}${replay === undefined ? "" : ` replay ${replay}`}`,
        );
        const failure = result.writeFailure;
        result.writeFailure = undefined;
        if (failure !== undefined) throw failure;
        result.record = starter;
        result.recordReplay = replay;
      },
    },
    replays: {
      scenario: async (file) => {
        shared.log.push(`${name}:fetch ${file}`);
        result.scenarioFetches.push(file);
        if (result.missingScenarios.has(file)) throw new Error(`${file} answered HTTP 404`);
        return { scenario: file };
      },
    },
    storage: {
      persist: async () => {
        shared.log.push(`${name}:persist`);
        result.persisted = await (result.persistGate ?? result.grant);
        return result.persisted;
      },
      persisted: async () => result.persistedGate ?? result.persisted,
    },
    exporter: {
      archive: async (files) => {
        if (result.archiveFailure !== undefined) throw result.archiveFailure;
        return new Uint8Array([files.size]);
      },
      offer: (bytes) => {
        offered.push(bytes);
      },
    },
    backup: {
      build: async ({ starter }) => {
        shared.log.push(`${name}:backup`);
        const failure = result.backupFailure;
        result.backupFailure = undefined;
        if (failure !== undefined) throw failure;
        backups.push(starter);
        return { name: `backup-${starter}.zip`, bytes: new Uint8Array([3]) };
      },
      offer: (_name, bytes) => {
        offered.push(bytes);
      },
    },
    preview: {
      mount: () => {
        shared.log.push(`${name}:mount`);
        const failure = result.mountFailure;
        result.mountFailure = undefined;
        if (failure !== undefined) throw failure;
      },
      loaded: () => result.loadGate ?? Promise.resolve(),
      unmount: () => {
        shared.log.push(`${name}:unmount`);
      },
      home: () => {
        result.homes += 1;
      },
    },
    editor: {
      post: (message) => {
        posted.push(message);
      },
    },
    telemetry: {
      enabled: () => result.telemetry,
      set: (enabled) => {
        result.telemetry = enabled;
      },
    },
    render: (state) => {
      states.push(state);
    },
    reload: () => {
      reloads.push(1);
    },
    imageReload: () => {
      if (!result.imageReloadGranted) return false;
      imageReloads.push(1);
      return true;
    },
    siteRetired: async () => result.siteRetired,
    now: () => clock.now,
  });
  Object.assign(result, { lifecycle });
  return result;
}

function world() {
  const shared = { locks: new FakeLocks(), hub: new ChannelHub(), log: [] as string[] };
  return { shared, tab: (name: string, options?: TabOptions) => tab(name, shared, options) };
}

describe("editor bridge (page side)", () => {
  const client = `pbc1_${"a".repeat(32)}`;
  function setup(origin = PREVIEW) {
    let listener: (event: { data: unknown; origin: string; source: unknown }) => void = () => {};
    const frameWindow = {
      sent: [] as Array<[unknown, string]>,
      postMessage(message: unknown, target: string) {
        this.sent.push([message, target]);
      },
    };
    let frame: PreviewWindow | undefined = frameWindow;
    const actions: EditorMessage[] = [];
    const replies: PageReply[] = [];
    let minted = 0;
    let loads = 0;
    const bridge = createPageBridge({
      window: {
        addEventListener: (_type, next) => {
          listener = next;
        },
        removeEventListener() {},
      },
      previewOrigin: origin,
      frame: () => frame,
      onAction: (message, reply) => {
        actions.push(message);
        replies.push(reply);
      },
      mintGeneration: () => `g${++minted}`,
      mintHelloToken: () => `h${++loads}`,
    });
    const deliver = (data: unknown, fromOrigin = origin, source: unknown = frameWindow) =>
      listener({ data, origin: fromOrigin, source });
    const ready = (generation = "g1", browserClientId = client) =>
      deliver({ type: "host-karstbox", action: "ready", generation, browserClientId });
    const control = (action = "reset", generation = "g1", browserClientId = client) => ({
      type: "host-karstbox",
      action,
      generation,
      browserClientId,
    });
    return {
      bridge,
      frameWindow,
      actions,
      replies,
      deliver,
      ready,
      control,
      setFrame: (value: PreviewWindow | undefined) => {
        frame = value;
      },
    };
  }
  it.each([PREVIEW, PAGE])(
    "binds exact current frame/origin %s and refuses controls before ready",
    (origin) => {
      const f = setup(origin);
      f.deliver(f.control());
      expect(f.actions).toEqual([]);
      f.deliver({ type: "host-karstbox", action: "hello", browserClientId: client });
      expect(f.frameWindow.sent).toEqual([
        [
          {
            type: "host-karstbox",
            action: "challenge",
            generation: "g1",
            browserClientId: client,
          },
          origin,
        ],
      ]);
      f.ready();
      f.deliver(f.control(), "https://other.test");
      f.deliver(f.control(), origin, {});
      f.deliver(f.control("reset", "g1", `pbc1_${"b".repeat(32)}`));
      expect(f.actions).toEqual([]);
      f.deliver(f.control());
      expect(f.actions).toEqual([{ action: "reset" }]);
      expect(f.bridge.post({ action: "restarted", crashed: false })).toBe(true);
      expect(f.frameWindow.sent.at(-1)).toEqual([
        {
          type: "host-karstbox",
          action: "restarted",
          crashed: false,
          generation: "g1",
          browserClientId: client,
        },
        origin,
      ]);
    },
  );
  it("rejects queued old controls/ready after a reload with the same WindowProxy", () => {
    const f = setup();
    f.bridge.documentLoaded();
    f.deliver({
      type: "host-karstbox",
      action: "hello",
      browserClientId: client,
      helloToken: "h1",
    });
    f.ready();
    f.bridge.documentLoaded();
    f.deliver({
      type: "host-karstbox",
      action: "hello",
      browserClientId: `pbc1_${"b".repeat(32)}`,
      helloToken: "h2",
    });
    f.ready("g1");
    f.deliver(f.control());
    expect(f.actions).toEqual([]);
    expect(f.bridge.post({ action: "restarted", crashed: false })).toBe(false);
    f.ready("g2", `pbc1_${"b".repeat(32)}`);
    f.deliver(f.control("export", "g2", `pbc1_${"b".repeat(32)}`));
    const beforeOldHello = f.frameWindow.sent.length;
    f.deliver({ type: "host-karstbox", action: "hello", browserClientId: client });
    expect(f.frameWindow.sent).toHaveLength(beforeOldHello);
    expect(f.bridge.post({ action: "restarted", crashed: false })).toBe(true);
    expect(f.actions).toEqual([{ action: "export" }]);
    f.bridge.invalidate();
    f.deliver(f.control("reset", "g2", `pbc1_${"b".repeat(32)}`));
    expect(f.actions).toHaveLength(1);
    f.setFrame(undefined);
    expect(f.bridge.post({ action: "restarted", crashed: false })).toBe(false);
  });
  it("load invalidates an initial hello/ready race and requests the live document again", () => {
    const f = setup();
    f.deliver({ type: "host-karstbox", action: "hello", browserClientId: client });
    f.bridge.documentLoaded();
    f.ready();
    f.deliver(f.control());
    expect(f.actions).toEqual([]);
    expect(f.frameWindow.sent.at(-1)).toEqual([
      { type: "host-karstbox", action: "hello-required", helloToken: "h1" },
      PREVIEW,
    ]);
    f.deliver({
      type: "host-karstbox",
      action: "hello",
      browserClientId: client,
      helloToken: "h1",
    });
    f.ready("g2");
    f.deliver(f.control("reset", "g2"));
    expect(f.actions).toEqual([{ action: "reset" }]);
  });
  it.each(["before", "after"])(
    "a queued old hello %s the live hello cannot replace its load challenge",
    (order) => {
      const f = setup();
      const live = `pbc1_${"b".repeat(32)}`;
      f.bridge.documentLoaded();
      const oldHello = () =>
        f.deliver({ type: "host-karstbox", action: "hello", browserClientId: client });
      if (order === "before") oldHello();
      f.deliver({
        type: "host-karstbox",
        action: "hello",
        browserClientId: live,
        helloToken: "h1",
      });
      if (order === "after") oldHello();
      f.ready("g1", live);
      f.deliver(f.control("export", "g1", live));
      expect(f.actions).toEqual([{ action: "export" }]);
      const challenges = f.frameWindow.sent
        .map(([message]) => message)
        .filter((message) => (message as { action?: string }).action === "challenge");
      expect(challenges).toEqual([
        {
          type: "host-karstbox",
          action: "challenge",
          generation: "g1",
          browserClientId: live,
        },
      ]);
    },
  );
  it.each(["before", "after"])(
    "drops a delayed old-document status completed %s the new status, retaining its restart notice",
    async (order) => {
      const a = world().tab("a");
      await a.lifecycle.open();
      await a.lifecycle.restart();
      const f = setup();
      f.deliver({ type: "host-karstbox", action: "hello", browserClientId: client });
      f.ready();
      let finishOld!: (value: boolean) => void;
      a.persistedGate = new Promise<boolean>((resolve) => {
        finishOld = resolve;
      });
      f.deliver(f.control("status"));
      const old = a.lifecycle.onEditorMessage(f.actions.at(-1)!, f.replies.at(-1)!);
      f.bridge.documentLoaded();
      const nextClient = `pbc1_${"b".repeat(32)}`;
      f.deliver({
        type: "host-karstbox",
        action: "hello",
        browserClientId: nextClient,
        helloToken: "h1",
      });
      f.ready("g2", nextClient);
      a.persistedGate = undefined;
      a.persisted = true;
      if (order === "before") {
        finishOld(false);
        await old;
      }
      f.deliver(f.control("status", "g2", nextClient));
      await a.lifecycle.onEditorMessage(f.actions.at(-1)!, f.replies.at(-1)!);
      if (order === "after") {
        finishOld(false);
        await old;
      }
      const statuses = f.frameWindow.sent
        .map(([message]) => message)
        .filter((message) => (message as { action?: string }).action === "persist-status");
      expect(statuses).toEqual([
        {
          type: "host-karstbox",
          action: "persist-status",
          persisted: true,
          generation: "g2",
          browserClientId: nextClient,
        },
      ]);
      expect(f.frameWindow.sent.map(([message]) => message)).toContainEqual({
        type: "host-karstbox",
        action: "restarted",
        crashed: false,
        generation: "g2",
        browserClientId: nextClient,
      });
    },
  );
  it("parses only the editor actions; malformed payloads never authorize an action", () => {
    const f = setup();
    f.bridge.documentLoaded();
    f.deliver({
      type: "host-karstbox",
      action: "hello",
      browserClientId: client,
      helloToken: "h1",
    });
    f.ready();
    for (const data of [
      null,
      "reset",
      { type: "other", action: "reset" },
      { ...f.control(), action: "delete" },
      { ...f.control(), action: "telemetry", enabled: "no" },
      { ...f.control(), action: "delivered" },
      { ...f.control(), action: "delivered", outcome: "served" },
      { ...f.control(), action: "switch" },
      { ...f.control(), action: "switch", starter: 1 },
      { ...f.control(), action: "replay", replay: "bakery" },
      { ...f.control(), action: "replay", replay: 1, backup: false },
      { ...f.control(), action: "replay", replay: "bakery", backup: "yes", confirmed: false },
      { ...f.control(), action: "replay", replay: "bakery", backup: false },
      { ...f.control(), action: "replay", replay: "bakery", backup: false, confirmed: 1 },
    ])
      f.deliver(data);
    expect(f.actions).toEqual([]);
    for (const action of ["status", "export", "reset", "restart", "accepted"]) {
      expect(parseEditorMessage({ type: "host-karstbox", action })).toEqual({ action });
    }
    for (const outcome of ["installed", "refused", "held"]) {
      expect(
        parseEditorMessage({ type: "host-karstbox", action: "delivered", outcome, extra: 1 }),
      ).toEqual({ action: "delivered", outcome });
    }
    expect(
      parseEditorMessage({ type: "host-karstbox", action: "switch", starter: "ui-demo", x: 1 }),
    ).toEqual({ action: "switch", starter: "ui-demo" });
    expect(
      parseEditorMessage({
        type: "host-karstbox",
        action: "replay",
        replay: "bakery",
        backup: true,
        confirmed: true,
      }),
    ).toEqual({ action: "replay", replay: "bakery", backup: true, confirmed: true });
    expect(parseEditorMessage({ type: "host-karstbox", action: "restarted" })).toBeNull();
    for (const database of ["sqlite", "postgres"]) {
      expect(parseEditorMessage({ type: "host-karstbox", action: "export", database })).toEqual({
        action: "export",
        database,
      });
    }
    for (const database of ["mysql", null, 1]) {
      expect(parseEditorMessage({ type: "host-karstbox", action: "export", database })).toBeNull();
    }
  });
});

describe("the launcher shows the preview frame's icon", () => {
  const ICON = "data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E";

  it("takes an inline SVG from the current frame on the preview origin, bound or not", () => {
    let listener: (event: { data: unknown; origin: string; source: unknown }) => void = () => {};
    const frameWindow = { postMessage() {} };
    const icons: string[] = [];
    createPageBridge({
      window: {
        addEventListener: (_type, next) => {
          listener = next;
        },
        removeEventListener() {},
      },
      previewOrigin: PREVIEW,
      frame: () => frameWindow,
      onAction: () => {},
      onFavicon: (href) => icons.push(href),
    });
    const favicon = (href: unknown, origin = PREVIEW, source: unknown = frameWindow) =>
      listener({ data: { type: "host-karstbox", action: "favicon", href }, origin, source });
    favicon(ICON);
    favicon(`${ICON}x`, PAGE);
    favicon(`${ICON}y`, PREVIEW, {});
    expect(icons).toEqual([ICON]);
  });

  it("refuses anything but an inline SVG of at most 16 KiB", () => {
    expect(faviconHref(ICON)).toBe(ICON);
    for (const value of [
      "https://example.com/icon.svg",
      "/icon.png",
      "data:text/html,<script></script>",
      `data:image/svg+xml,${"a".repeat(16_384)}`,
      1,
      null,
    ])
      expect(faviconHref(value)).toBeNull();
  });
});

describe("host documents", () => {
  it.each(["index", "terms", "privacy", "oauth-return"])(
    "%s declares an icon, so Chrome sends the project's server no /favicon.ico request",
    async (name) => {
      const page = await readFile(new URL(`../../web/${name}.html`, import.meta.url), "utf8");
      expect(page).toMatch(/<link\s+rel="icon"\s+href="data:image\/svg\+xml,/u);
    },
  );
});

describe("support check", () => {
  it.each(["available", "denied", "missing"])(
    "probes actual OPFS access when storage is %s",
    async (access) => {
      const source = await readFile(
        new URL("../../web/support-worker.js", import.meta.url),
        "utf8",
      );
      const messages: unknown[] = [];
      class FileHandle {
        createSyncAccessHandle() {}
      }
      await runInNewContext(`(async () => { ${source}\n })()`, {
        FileSystemFileHandle: access === "missing" ? undefined : FileHandle,
        navigator: {
          storage: {
            getDirectory: async () => {
              if (access === "denied")
                throw new DOMException("Security error when calling GetDirectory", "SecurityError");
              return {};
            },
          },
        },
        postMessage: (message: unknown) => messages.push(message),
      });
      expect(messages).toEqual([{ syncAccessHandle: access === "available" }]);
    },
  );

  const passing = (): SupportEnvironment => ({
    crossOriginIsolated: true,
    SharedArrayBuffer: class {},
    navigator: {
      serviceWorker: { register() {} },
      storage: { estimate: async () => ({ quota: 10 * FIRST_SESSION_BYTES, usage: 0 }) },
      userAgentData: { brands: [{ brand: "Google Chrome" }] },
    },
    probeSyncAccessHandle: async () => true,
    hasHistory: async () => false,
  });

  it("passes in an isolated Chrome with room for the first session", async () => {
    expect(await checkSupport(passing())).toEqual({ ok: true, recommendedBrowser: true });
  });

  it("applies the storage check only to a first visit, so a stored project stays exportable", async () => {
    const full = (env: SupportEnvironment): SupportEnvironment => ({
      ...env,
      navigator: {
        ...env.navigator!,
        storage: {
          estimate: async () => ({ quota: FIRST_SESSION_BYTES, usage: FIRST_SESSION_BYTES }),
        },
      },
    });
    expect(await checkSupport({ ...full(passing()), hasHistory: async () => true })).toEqual({
      ok: true,
      recommendedBrowser: true,
    });
    expect(await checkSupport(full(passing()))).toMatchObject({
      ok: false,
      feature: "storage-quota",
    });
    // An unreadable OPFS root counts as no project.
    expect(
      await checkSupport({
        ...full(passing()),
        hasHistory: async () => {
          throw new Error("denied");
        },
      }),
    ).toMatchObject({ ok: false, feature: "storage-quota" });
    // The other features are checked for a returning visitor too.
    expect(
      await checkSupport({
        ...passing(),
        hasHistory: async () => true,
        probeSyncAccessHandle: async () => false,
      }),
    ).toMatchObject({ ok: false, feature: "opfs-sync-access-handle" });
  });

  it("names the first missing feature with KST_BROWSER_FEATURE_MISSING", async () => {
    const cases: Array<[string, (env: SupportEnvironment) => SupportEnvironment]> = [
      ["cross-origin-isolation", (env) => ({ ...env, crossOriginIsolated: false })],
      ["shared-array-buffer", (env) => ({ ...env, SharedArrayBuffer: undefined })],
      [
        "service-worker",
        (env) => ({ ...env, navigator: { ...env.navigator!, serviceWorker: undefined } }),
      ],
      ["opfs-sync-access-handle", (env) => ({ ...env, probeSyncAccessHandle: async () => false })],
      [
        "storage-quota",
        (env) => ({
          ...env,
          navigator: {
            ...env.navigator!,
            storage: { estimate: async () => ({ quota: FIRST_SESSION_BYTES, usage: 1 }) },
          },
        }),
      ],
    ];
    for (const [feature, change] of cases) {
      const result = await checkSupport(change(passing()));
      expect(result).toMatchObject({
        ok: false,
        feature,
        diagnostic: {
          code: "KST_BROWSER_FEATURE_MISSING",
          fault: "user",
          repair: { id: "use-supported-browser", params: { feature } },
        },
      });
    }
    // Isolation fails first even when everything else is missing too.
    expect(
      await checkSupport({
        crossOriginIsolated: false,
        SharedArrayBuffer: undefined,
        navigator: undefined,
        probeSyncAccessHandle: async () => false,
        hasHistory: async () => true,
      }),
    ).toMatchObject({ feature: "cross-origin-isolation" });
  });

  it("notes a browser that is neither Chrome nor Firefox", async () => {
    const env = passing();
    expect(
      await checkSupport({
        ...env,
        navigator: {
          ...env.navigator!,
          userAgentData: undefined,
          userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
        },
      }),
    ).toEqual({ ok: true, recommendedBrowser: false });
  });

  it("does not note Firefox, which sends no client hints", async () => {
    const env = passing();
    expect(
      await checkSupport({
        ...env,
        navigator: {
          ...env.navigator!,
          userAgentData: undefined,
          userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:156.0) Gecko/20100101 Firefox/156.0",
        },
      }),
    ).toEqual({ ok: true, recommendedBrowser: true });
  });

  it.each([
    ["Chromium client hints on a phone", { userAgentData: { mobile: true } }, true],
    // Client hints decide over the User-Agent, which desktop-site mode leaves claiming a phone.
    [
      "Chromium client hints on a desktop",
      {
        userAgentData: { mobile: false },
        userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile",
      },
      false,
    ],
    [
      "iPhone Safari",
      {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      },
      true,
    ],
    [
      "Firefox on an Android phone",
      { userAgent: "Mozilla/5.0 (Android 15; Mobile; rv:156.0) Gecko/156.0 Firefox/156.0" },
      true,
    ],
    [
      "an Android tablet",
      {
        userAgent:
          "Mozilla/5.0 (Linux; Android 15; SM-X910) AppleWebKit/537.36 Chrome/151.0 Safari/537.36",
      },
      false,
    ],
    [
      "an iPad, which reports desktop Safari",
      {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15",
      },
      false,
    ],
    [
      "desktop Firefox",
      { userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:156.0) Gecko/20100101 Firefox/156.0" },
      false,
    ],
    ["no navigator", undefined, false],
  ])("detects a phone: %s", (_name, navigator, phone) => {
    expect(isPhone(navigator)).toBe(phone);
  });

  it("directs blocked file storage to a regular window instead of suggesting a project reset", async () => {
    const result = await checkSupport({ ...passing(), probeSyncAccessHandle: async () => false });
    expect(result).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_BROWSER_FEATURE_MISSING",
        message: expect.stringContaining("regular browser window"),
        repair: { id: "use-supported-browser", params: { feature: "opfs-sync-access-handle" } },
      },
    });
  });
});

describe("page configuration", () => {
  const valid = {
    imageVersion: "b".repeat(64),
    originMode: "separate",
    previewOrigin: PREVIEW,
    starters: STARTERS,
    defaultStarter: "chat",
  };
  it("fills defaults and refuses invalid fields", () => {
    expect(parseKarstboxConfig(valid, PAGE)).toEqual({
      ...valid,
      imageBase: "/host/image/",
      projectName: "karst",
      debug: false,
      photoSearch: false,
      replays: [],
    });
    expect(parseKarstboxConfig({ ...valid, photoSearch: true }, PAGE).photoSearch).toBe(true);
    expect(() => parseKarstboxConfig({ ...valid, photoSearch: "on" }, PAGE)).toThrow("photoSearch");
    expect(() => parseKarstboxConfig({ ...valid, imageVersion: "x" }, PAGE)).toThrow(
      "imageVersion",
    );
    expect(() => parseKarstboxConfig({ ...valid, previewOrigin: PAGE }, PAGE)).toThrow("differ");
    expect(
      parseKarstboxConfig({ ...valid, originMode: undefined, previewOrigin: PAGE }, PAGE)
        .originMode,
    ).toBe("single");
    expect(() => parseKarstboxConfig({ ...valid, originMode: "single" }, PAGE)).toThrow("equal");
    expect(() => parseKarstboxConfig({ ...valid, originMode: "other" }, PAGE)).toThrow(
      "originMode",
    );
    expect(() => parseKarstboxConfig({ ...valid, previewOrigin: `${PREVIEW}/x` }, PAGE)).toThrow(
      "exact origin",
    );
    // An export embeds the release's runtime archive unless the page names one at a canonical
    // https: URL.
    expect(parseKarstboxConfig(valid, PAGE)).not.toHaveProperty("runtimeUrl");
    expect(
      parseKarstboxConfig({ ...valid, runtimeUrl: "https://karstbox.example/r.tgz" }, PAGE),
    ).toMatchObject({ runtimeUrl: "https://karstbox.example/r.tgz" });
    for (const runtimeUrl of [
      "http://karstbox.example/r.tgz",
      "https://user:secret@karstbox.example/r.tgz",
      "https://karstbox.example/r.tgz#x",
      "https://Karstbox.example/r.tgz",
      "not a url",
      "",
      1,
    ]) {
      expect(() => parseKarstboxConfig({ ...valid, runtimeUrl }, PAGE), String(runtimeUrl)).toThrow(
        "runtimeUrl",
      );
    }
    expect(() => parseKarstboxConfig({ ...valid, imageBase: "image" }, PAGE)).toThrow("imageBase");
    // A backup names the deploy's commit when the page build carries one.
    const sourceCommit = "0123456789abcdef0123456789abcdef01234567";
    expect(parseKarstboxConfig({ ...valid, sourceCommit }, PAGE)).toMatchObject({ sourceCommit });
    expect(parseKarstboxConfig(valid, PAGE)).not.toHaveProperty("sourceCommit");
    for (const value of ["HEAD", sourceCommit.toUpperCase(), sourceCommit.slice(1), 1])
      expect(() => parseKarstboxConfig({ ...valid, sourceCommit: value }, PAGE)).toThrow(
        "sourceCommit",
      );
  });

  it("offers its starters in name order and refuses a default or forced starter it does not offer", () => {
    expect(parseKarstboxConfig({ ...valid, forceStarter: "ui-demo" }, PAGE)).toMatchObject({
      starters: STARTERS,
      defaultStarter: "chat",
      forceStarter: "ui-demo",
    });
    const refusals: [Record<string, unknown>, string][] = [
      [{ starters: [] }, "starters must be a non-empty list"],
      [{ starters: undefined }, "starters must be a non-empty list"],
      [{ starters: [{ ...STARTERS[0], name: "Chat" }] }, "starter name"],
      [{ starters: [{ name: "chat", title: "", description: "" }] }, "title and a description"],
      [{ starters: [STARTERS[1], STARTERS[0]] }, "name order"],
      [{ starters: [STARTERS[0], STARTERS[0]] }, "name order"],
      [{ defaultStarter: "melty-karts" }, "defaultStarter must name an offered starter"],
      [{ defaultStarter: undefined }, "defaultStarter must name an offered starter"],
      [{ forceStarter: "melty-karts" }, "forceStarter must name an offered starter"],
    ];
    for (const [fields, message] of refusals)
      expect(() => parseKarstboxConfig({ ...valid, ...fields }, PAGE)).toThrow(message);
  });

  it("lists its replays, each of an offered starter, and refuses a malformed row", () => {
    expect(parseKarstboxConfig({ ...valid, replays: REPLAYS }, PAGE).replays).toEqual(REPLAYS);
    const row = REPLAYS[0]!;
    const refusals: [unknown, string][] = [
      [{}, "replays must be a list"],
      [[{ ...row, name: "Bakery" }], "replay name"],
      [[row, row], "listed twice"],
      [[{ ...row, title: "" }], "title and a description"],
      [[{ ...row, starter: "melty-karts" }], "must name an offered starter"],
      [[{ ...row, starter: undefined }], "must name an offered starter"],
      [[{ ...row, turns: 0 }], "count its turns"],
      [[{ ...row, turns: 1.5 }], "count its turns"],
      [[{ ...row, model: "" }], "recorded model"],
      [[{ ...row, file: "host/replays/a.json" }], "beneath /host/replays/"],
      [[{ ...row, file: "/replays/v1/a.json" }], "beneath /host/replays/"],
      [[{ ...row, file: "//cdn.example/host/replays/a.json" }], "beneath /host/replays/"],
      [[{ ...row, file: "/host/replays/../a.json" }], "beneath /host/replays/"],
      [[{ ...row, file: "/host/replays/a.json?x" }], "beneath /host/replays/"],
      [[{ ...row, file: "/host/replays/a.txt" }], "beneath /host/replays/"],
      [[{ ...row, logo: "" }], "logo must be a .svg path beneath /host/replays/"],
      [[{ ...row, logo: 1 }], "logo must be a .svg path beneath /host/replays/"],
      [[{ ...row, logo: "/host/replays/v1/a.png" }], "logo must be a .svg path"],
      [[{ ...row, logo: "/host/image/a.svg" }], "logo must be a .svg path"],
      [[{ ...row, logo: "https://cdn.example/host/replays/a.svg" }], "logo must be a .svg path"],
      [[{ ...row, logo: "/host/replays/../a.svg" }], "logo must be a .svg path"],
      [[{ ...row, logo: "/host/replays/a.svg#x" }], "logo must be a .svg path"],
    ];
    for (const [replays, message] of refusals)
      expect(() => parseKarstboxConfig({ ...valid, replays }, PAGE), message).toThrow(message);
  });
});

describe("opening decision", () => {
  const config = parseKarstboxConfig(
    {
      imageVersion: "b".repeat(64),
      previewOrigin: PAGE,
      starters: STARTERS,
      defaultStarter: "chat",
    },
    PAGE,
  );
  const forced = { ...config, forceStarter: "ui-demo" };
  const unreadable = new Error("unreadable record");

  it("opens defaultStarter without a record, unless an offered ?starter= or forceStarter names one", () => {
    const decide = (requested?: string, settings = config) =>
      openingDecision({ config: settings, record: null, requested });
    const fallback = { kind: "replace", starter: "chat", announce: false };
    expect(decide()).toEqual(fallback);
    expect(decide("melty-karts")).toEqual(fallback);
    expect(decide("ui-demo")).toEqual({ kind: "replace", starter: "ui-demo", announce: false });
    expect(decide("chat", forced)).toEqual({
      kind: "replace",
      starter: "ui-demo",
      announce: false,
    });
  });

  it("opens the recorded starter, and asks first when an offered ?starter= differs from it", () => {
    const decide = (requested?: string) =>
      openingDecision({ config, record: { starter: "chat" }, requested });
    const recorded = { kind: "open", starter: "chat" };
    expect(decide()).toEqual(recorded);
    expect(decide("ui-demo")).toEqual({ kind: "offer", starter: "chat", asked: "ui-demo" });
    // The recorded starter's own name, and one the page does not offer, are ignored.
    expect(decide("chat")).toEqual(recorded);
    expect(decide("melty-karts")).toEqual(recorded);
  });

  it("refuses a record of an unoffered starter or an unreadable record, coded (R6)", () => {
    const unoffered = openingDecision({
      config,
      record: { starter: "melty-karts" },
      requested: "chat",
    });
    expect(unoffered).toMatchObject({
      kind: "refuse",
      error: {
        code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        params: { component: "browser-runtime-supervisor", reason: "starter-unoffered" },
      },
    });
    expect(diagnosticOf((unoffered as { error: unknown }).error).message).toContain("melty-karts");
    expect(openingDecision({ config, record: { error: unreadable }, requested: "chat" })).toEqual({
      kind: "refuse",
      error: unreadable,
    });
  });

  it("replaces any project of another starter with the forced one, announced, and ignores ?starter= (R8)", () => {
    for (const record of [{ starter: "chat" }, { starter: "melty-karts" }, { error: unreadable }])
      expect(openingDecision({ config: forced, record, requested: undefined })).toEqual({
        kind: "replace",
        starter: "ui-demo",
        announce: true,
      });
    expect(
      openingDecision({ config: forced, record: { starter: "ui-demo" }, requested: "chat" }),
    ).toEqual({ kind: "open", starter: "ui-demo" });
  });
});

describe("crash restart policy", () => {
  it("restarts once, stops on a second exit within 10 minutes, and restarts again after the window", () => {
    const policy = createCrashPolicy();
    expect(policy.next(0)).toBe("restart");
    expect(policy.next(CRASH_WINDOW_MS - 1)).toBe("stop");
    const later = createCrashPolicy();
    expect(later.next(0)).toBe("restart");
    expect(later.next(CRASH_WINDOW_MS)).toBe("restart");
    expect(later.next(CRASH_WINDOW_MS + 60_000)).toBe("stop");
    later.clear();
    expect(later.next(CRASH_WINDOW_MS + 61_000)).toBe("restart");
  });
});

describe("unroutedFrameReload", () => {
  const { UNROUTED_RELOAD_WINDOW_MS, unroutedFrameReload } = pageLaunch;
  const tab = () => {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
  };
  /** A frame document as the page reads it: the marker's meta element, or none. */
  const frame = (marked: boolean) => ({
    querySelector: (selector: string) =>
      marked && selector === `meta[name="${BROWSER_UNROUTED_FRAME_MARKER}"]` ? {} : null,
  });

  it("reloads once per window for a frame the Worker answered unrouted", () => {
    const storage = tab();
    expect(unroutedFrameReload(frame(true), storage, 1_000)).toBe(true);
    // The normal reload still bypassed: the page keeps the frame's refusal instead of looping.
    expect(unroutedFrameReload(frame(true), storage, 2_000)).toBe(false);
    expect(unroutedFrameReload(frame(true), storage, 1_000 + UNROUTED_RELOAD_WINDOW_MS)).toBe(true);
  });

  it("leaves a routed frame, an unreadable frame and a tab without storage alone", () => {
    expect(unroutedFrameReload(frame(false), tab(), 1_000)).toBe(false);
    expect(unroutedFrameReload(null, tab(), 1_000)).toBe(false);
    expect(unroutedFrameReload(frame(true), undefined, 1_000)).toBe(false);
  });
});

// `launch.js` stays outside every page build and imports nothing, so it repeats the policy; a reload
// either one grants counts for both.
describe.each([
  ["page-launch.js", pageLaunch],
  ["launch.js", launcherScript],
])("image reload policy of %s", (_name, policy) => {
  const { IMAGE_RELOAD_DELAYS_MS, IMAGE_RELOAD_WINDOW_MS, imageReloadDelay } = policy;
  function storage() {
    const items = new Map<string, string>();
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
  }

  it("is the same policy in both modules", () => {
    expect(IMAGE_RELOAD_DELAYS_MS).toEqual(pageLaunch.IMAGE_RELOAD_DELAYS_MS);
    expect(IMAGE_RELOAD_WINDOW_MS).toBe(pageLaunch.IMAGE_RELOAD_WINDOW_MS);
    const shared = storage();
    expect(pageLaunch.imageReloadDelay(shared, 1_000)).toBe(IMAGE_RELOAD_DELAYS_MS[0]);
    expect(imageReloadDelay(shared, 1_001)).toBe(IMAGE_RELOAD_DELAYS_MS[1]);
    expect(launcherScript.imageReloadDelay(shared, 1_002)).toBe(IMAGE_RELOAD_DELAYS_MS[2]);
  });

  it("grants each delay once per window, then none until the window ends", () => {
    const tab = storage();
    const granted = IMAGE_RELOAD_DELAYS_MS.map((_, index) => imageReloadDelay(tab, 1_000 + index));
    expect(granted).toEqual([...IMAGE_RELOAD_DELAYS_MS]);
    expect(imageReloadDelay(tab, 2_000)).toBeUndefined();
    expect(imageReloadDelay(tab, 1_000 + IMAGE_RELOAD_WINDOW_MS)).toBe(IMAGE_RELOAD_DELAYS_MS[0]);
  });

  it("waits longer in all than a redeploy takes to reach every location (a few seconds)", () => {
    expect(IMAGE_RELOAD_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)).toBeGreaterThan(10_000);
  });

  it("grants nothing when the tab's storage is refused or holds another value", () => {
    const refused = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => undefined,
    };
    expect(imageReloadDelay(refused, 1_000)).toBeUndefined();
    expect(imageReloadDelay(undefined, 1_000)).toBeUndefined();
    const other = storage();
    other.setItem("karst:image-reload", "not json");
    expect(imageReloadDelay(other, 1_000)).toBeUndefined();
  });
});

// `launch.js` repeats the mode of Helm's stored look for the static screen; it names a mode only
// when that is not the system's, which `page.css` follows by itself.
describe("static screen's look mode", () => {
  it("is the stored look's mode wherever that is not the system's", () => {
    const modes = [null, "application", "system", "light", "dark", "sepia"];
    const appModes = [null, "light", "dark", "dim"];
    for (const mode of modes)
      for (const appMode of appModes)
        for (const systemDark of [false, true]) {
          const entries: Record<string, string | null> = {
            "karst.helm.mode": mode,
            "karst.helm.app-mode": appMode,
          };
          const storage = { getItem: (key: string) => entries[key] ?? null };
          const shown = launcherScript.storedLookMode(storage) ?? (systemDark ? "dark" : "light");
          expect(shown, `${mode} ${appMode} ${systemDark}`).toBe(
            storedHelmLook(storage, systemDark).mode,
          );
        }
  });

  it("follows the system when storage is absent or refuses", () => {
    expect(launcherScript.storedLookMode(undefined)).toBeUndefined();
    const refused = {
      getItem: () => {
        throw new Error("SecurityError");
      },
    };
    expect(launcherScript.storedLookMode(refused)).toBeUndefined();
  });
});

// A failed start asks the site whether a redeploy removed the tab's page build or image; the answer
// holds the lifecycle queue, so a request that never answers must not hold Restart, Reset or Export.
describe("site retirement check", () => {
  const urls = [new URL("https://sandbox.test/a"), new URL("https://sandbox.test/b")];
  const answering = (statuses: number[]) => {
    const requests: RequestInit[] = [];
    const fetch = async (_url: URL, init: RequestInit) => {
      requests.push(init);
      return new Response(null, { status: statuses[requests.length - 1]! });
    };
    return { fetch, requests };
  };

  it("is retired when either file answers 404 past the cache", async () => {
    const { fetch, requests } = answering([200, 404]);
    expect(await pageLaunch.filesRetired(urls, fetch)).toBe(true);
    expect(requests.map((init) => init.cache)).toEqual(["no-store", "no-store"]);
    expect(await pageLaunch.filesRetired(urls, answering([200, 500]).fetch)).toBe(false);
  });

  it("answers not retired once a request has not answered within its bound", async () => {
    vi.useFakeTimers();
    try {
      const fetch = (_url: URL, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
        });
      let answer: boolean | undefined;
      void pageLaunch.filesRetired(urls, fetch).then((retired) => {
        answer = retired;
      });
      await vi.advanceTimersByTimeAsync(pageLaunch.SITE_CHECK_TIMEOUT_MS - 1);
      expect(answer).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("launcher", () => {
  /** The launcher document's parts `launchPage` reads and writes, and its tab's reloads. */
  function launcher(pageBase = "/host/b/0123/") {
    const element = () => ({
      textContent: "",
      hidden: true,
      attributes: new Set<string>(),
      listeners: new Map<string, () => void>(),
      toggleAttribute(name: string, on: boolean) {
        if (on) this.attributes.add(name);
        else this.attributes.delete(name);
      },
      addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, listener);
      },
    });
    const scripts: { type?: string; src?: string; listeners: Map<string, () => void> }[] = [];
    const elements = new Map(
      ["page-title", "page-message", "page-code", "page-details", "page-loader"].map((id) => [
        id,
        element(),
      ]),
    );
    const reloadButton = element();
    const dataset: Record<string, string> = { pageBase, pageScreen: "checking" };
    const document = {
      baseURI: `${PAGE}/projects/1`,
      documentElement: { dataset },
      head: { append: (script: (typeof scripts)[number]) => void scripts.push(script) },
      createElement: () => ({
        listeners: new Map<string, () => void>(),
        addEventListener(type: string, listener: () => void) {
          this.listeners.set(type, listener);
        },
      }),
      getElementById: (id: string) => elements.get(id) ?? null,
      querySelector: (selector: string) =>
        selector === '[data-page-action="reload"]' ? reloadButton : null,
    };
    const items = new Map<string, string>();
    const reloads: number[] = [];
    const timers: number[] = [];
    let now = 5_000;
    launcherScript.launchPage({
      document: document as unknown as Document,
      storage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
      },
      now: () => now,
      reload: () => void reloads.push(now),
      setTimeout: (run: () => void, delay: number) => {
        timers.push(delay);
        now += delay;
        run();
      },
      warn: () => undefined,
    });
    return { scripts, elements, reloadButton, dataset, reloads, timers };
  }

  it("loads the page modules of the build its document names", () => {
    const { scripts } = launcher();
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toMatchObject({ type: "module", src: `${PAGE}/host/b/0123/page.js` });
  });

  // During a rollout the document can come from one Worker version while the build's modules
  // reach the other, which has none of them (404); a reload reads both again.
  it("reloads after the policy's delay when its build's modules did not load", () => {
    const { scripts, reloads, timers } = launcher();
    scripts[0]!.listeners.get("error")!();
    expect(timers).toEqual([launcherScript.IMAGE_RELOAD_DELAYS_MS[0]]);
    expect(reloads).toHaveLength(1);
  });

  it("shows KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID page-unavailable with Reload once the reloads are spent", () => {
    const tab = launcher();
    for (let spent = 0; spent <= launcherScript.IMAGE_RELOAD_DELAYS_MS.length; spent++)
      tab.scripts[0]!.listeners.get("error")!();
    expect(tab.reloads).toHaveLength(launcherScript.IMAGE_RELOAD_DELAYS_MS.length);
    expect(tab.dataset).toMatchObject({
      pageScreen: "unconfigured",
      pageCode: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
    });
    expect(tab.elements.get("page-message")!.textContent).toBe("Couldn't load the page.");
    expect(tab.elements.get("page-code")!.textContent).toContain("page-unavailable");
    expect(tab.elements.get("page-details")!.hidden).toBe(false);
    expect(tab.reloadButton.hidden).toBe(false);
    tab.reloadButton.listeners.get("click")!();
    expect(tab.reloads).toHaveLength(launcherScript.IMAGE_RELOAD_DELAYS_MS.length + 1);
  });
});

describe("runtime lock", () => {
  it("is taken by one holder; a waiting request gets it when the holder releases", async () => {
    const locks = new FakeLocks();
    const first = createRuntimeLock(locks);
    const second = createRuntimeLock(locks);
    expect(await first.tryAcquire()).toBe(true);
    expect(await second.tryAcquire()).toBe(false);
    let granted = false;
    const waiting = second.acquire().then((value) => {
      granted = value;
    });
    await settle();
    expect(granted).toBe(false);
    await first.release();
    await waiting;
    expect(granted).toBe(true);
    expect(second.held).toBe(true);
    expect(first.held).toBe(false);
  });
});

describe("karstbox lifecycle", () => {
  it("starts in the tab that takes the lock and refuses a second tab with KST_BROWSER_RUNTIME_IN_OTHER_TAB", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    await a.lifecycle.open();
    expect(a.lifecycle.state.screen).toBe("running");
    const b = open("b");
    await b.lifecycle.open();
    expect(b.lifecycle.state).toMatchObject({
      screen: "other-tab",
      diagnostic: {
        code: "KST_BROWSER_RUNTIME_IN_OTHER_TAB",
        repair: { id: "use-karstbox-tab", params: { component: "karstbox-page" } },
      },
    });
    expect(shared.log.filter((entry) => entry === "b:start")).toEqual([]);
  });

  it("hands off: the owner stops completely and releases before the new tab starts", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    const b = open("b");
    await a.lifecycle.open();
    await b.lifecycle.open();
    shared.log.length = 0;
    await b.lifecycle.useHere();
    expect(a.lifecycle.state.screen).toBe("moved");
    expect(b.lifecycle.state.screen).toBe("running");
    expect(shared.log).toEqual(["a:unmount", "a:stop", "b:wait-stores", "b:start", "b:mount"]);
    // The moved tab can take it back the same way.
    shared.log.length = 0;
    await a.lifecycle.useHere();
    expect(shared.log).toEqual(["b:unmount", "b:stop", "a:wait-stores", "a:start", "a:mount"]);
    expect(b.lifecycle.state.screen).toBe("moved");
  });

  it("reloads instead of handing off when its runtime could not be torn down", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    const b = open("b");
    await a.lifecycle.open();
    await b.lifecycle.open();
    a.supervisor.stopFailure = new Error(
      "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor teardown-failed",
    );
    void b.lifecycle.useHere();
    await settle();
    // The old client may still hold the stores: the lock stays held until the reload unloads it.
    expect(a.reloads).toHaveLength(1);
    expect(a.lifecycle.state.screen).not.toBe("moved");
    expect(shared.locks.holders.has(KARSTBOX_RUNTIME_LOCK)).toBe(true);
    expect(shared.log).not.toContain("b:start");
    expect(b.lifecycle.state.screen).toBe("waiting");
  });

  it("finishes the operation in progress before it hands off", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    const b = open("b");
    await a.lifecycle.open();
    await b.lifecycle.open();
    let release!: () => void;
    a.supervisor.exportGate = new Promise((resolve) => {
      release = resolve;
    });
    const exporting = a.lifecycle.exportProject();
    const moving = b.lifecycle.useHere();
    await settle();
    expect(shared.log).not.toContain("a:stop");
    release();
    await exporting;
    await moving;
    expect(shared.log.indexOf("a:export")).toBeLessThan(shared.log.indexOf("a:stop"));
    expect(b.lifecycle.state.screen).toBe("running");
  });

  it("restarts once after an unexpected exit, tells the new editor, and stops with KST_BROWSER_RUNTIME_STOPPED on the second", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    await a.lifecycle.open();
    a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
    await settle();
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    expect(a.states).toContainEqual(
      expect.objectContaining({
        screen: "starting",
        report: "The runtime stopped unexpectedly and was restarted.",
      }),
    );
    expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(2);
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "restarted", crashed: true });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(
      a.posted.filter((message) => JSON.stringify(message).includes("restarted")),
    ).toHaveLength(1);

    a.clock.now += 5 * 60_000;
    a.supervisor.runs[1]!.resolveExit({
      exitCode: 1,
      reason: "exit",
      code: "KST_RUNTIME_OPERATION_FAILED",
    });
    await settle();
    expect(a.lifecycle.state).toMatchObject({
      screen: "stopped",
      cause: { code: "KST_RUNTIME_OPERATION_FAILED" },
      diagnostic: {
        code: "KST_BROWSER_RUNTIME_STOPPED",
        repair: { params: { reason: "repeated-exit" } },
      },
    });
    expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(2);

    // Restart from the stopped screen is manual: it clears the history.
    await a.lifecycle.restart();
    expect(a.lifecycle.state.screen).toBe("running");
    a.supervisor.runs[2]!.resolveExit({ exitCode: 1, reason: "killed" });
    await settle();
    expect(a.lifecycle.state.screen).toBe("running");
  });

  it("stops with KST_BROWSER_RUNTIME_STOPPED when a restart after a crash fails", async () => {
    const { tab: open } = world();
    const a = open("a");
    await a.lifecycle.open();
    a.supervisor.startFailure = Object.assign(
      new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor process-exit"),
      {
        code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        cause: { exitCode: 1, reason: "exit", code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT" },
      },
    );
    a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
    await settle();
    expect(a.lifecycle.state).toMatchObject({
      screen: "stopped",
      cause: { code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT" },
      diagnostic: {
        code: "KST_BROWSER_RUNTIME_STOPPED",
        repair: { params: { reason: "restart-failed" } },
      },
    });
    expect(a.lifecycle.state.diagnostic?.message).not.toContain("second unexpected exit");
  });

  it("goes straight to KST_BROWSER_RUNTIME_STOPPED when the SDK client could not be torn down, and Restart reloads", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    await a.lifecycle.open();
    a.supervisor.teardownFailed = true;
    a.supervisor.runs[0]!.rejectExit(new Error("teardown-failed"));
    await settle();
    expect(a.lifecycle.state).toMatchObject({
      screen: "stopped",
      teardownFailed: true,
      diagnostic: {
        code: "KST_BROWSER_RUNTIME_STOPPED",
        repair: { params: { reason: "teardown-failed" } },
      },
    });
    expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(1);
    await a.lifecycle.restart();
    expect(a.reloads).toHaveLength(1);
    // Nothing is deleted while the old client may be alive.
    await a.lifecycle.reset();
    expect(shared.log).not.toContain("a:reset-stores");
  });

  it("shows a coded startup failure with Retry", async () => {
    const { tab: open } = world();
    const a = open("a");
    a.supervisor.startFailure = Object.assign(
      new Error(
        "KST_STORAGE_FOLDER_UNAVAILABLE: storage-backed folder /home/karstbox/.pi is unavailable",
      ),
      { code: "KST_STORAGE_FOLDER_UNAVAILABLE" },
    );
    await a.lifecycle.open();
    expect(a.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_STORAGE_FOLDER_UNAVAILABLE" },
    });
    await a.lifecycle.restart();
    expect(a.lifecycle.state.screen).toBe("running");
  });

  describe("a start that fails because a file of its image did not answer", () => {
    // Right after a redeploy, one tab's requests reach both Worker versions: the page config can
    // name the new image while a file request reaches the old Worker, or the reverse. Each 404s.
    /** The supervisor's KST_BROWSER_RUNTIME_SUPERVISOR_FAILED refusal for `reason`. */
    const supervisorFailure = (reason: string) =>
      Object.assign(
        new Error(`KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor ${reason}`),
        { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED", params: { reason } },
      );
    const unanswered: [string, () => unknown][] = [
      ["boot.json or a pack", () => new BrowserImageError("pack-unreadable")],
      [
        "the image's browser-node module",
        () => unavailableImageFile(supervisorFailure("launch-failed")),
      ],
      [
        "the starter bundle",
        () => unavailableImageFile(supervisorFailure("starter-bundle-invalid")),
      ],
    ];

    it.each(unanswered)(
      "reloads the page instead of failing when %s did not answer",
      async (_label, failure) => {
        const a = world().tab("a");
        a.supervisor.startFailure = failure();
        await a.lifecycle.open();
        expect(a.imageReloads).toHaveLength(1);
        expect(a.lifecycle.state.screen).toBe("starting");
        expect(a.states.map((state) => state.screen)).not.toContain("failed");
      },
    );

    it("shows the failure once the page grants no more reloads for it", async () => {
      const a = world().tab("a");
      a.imageReloadGranted = false;
      a.supervisor.startFailure = new BrowserImageError("pack-unreadable");
      await a.lifecycle.open();
      expect(a.lifecycle.state).toMatchObject({
        screen: "failed",
        diagnostic: {
          code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
          message:
            "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID: browser runtime profile pack-unreadable",
        },
      });
    });

    it("never reloads for an image file that answered with other bytes", async () => {
      const a = world().tab("a");
      a.supervisor.startFailure = new BrowserImageError("pack-invalid");
      await a.lifecycle.open();
      expect(a.imageReloads).toEqual([]);
      expect(a.lifecycle.state.screen).toBe("failed");
    });

    it("leaves a restart after a crash to the crash policy", async () => {
      const a = world().tab("a");
      await a.lifecycle.open();
      a.supervisor.startFailure = new BrowserImageError("pack-unreadable");
      a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
      await settle();
      expect(a.imageReloads).toEqual([]);
      expect(a.lifecycle.state).toMatchObject({
        screen: "stopped",
        diagnostic: { repair: { params: { reason: "restart-failed" } } },
      });
    });
  });

  describe("a running project whose site no longer serves its image", () => {
    // After a redeploy a tab still running the old image gets 404 for every file it fetches late
    // (Helm's agent, PGlite, Deploy's export); the image Service Worker reports it (`image-retired`).
    const siteUpdated = {
      screen: "stopped",
      diagnostic: {
        code: "KST_BROWSER_RUNTIME_STOPPED",
        repair: { params: { reason: "site-updated" } },
      },
    };

    it("stops with KST_BROWSER_RUNTIME_STOPPED site-updated, and Restart reloads the page", async () => {
      const { shared, tab: open } = world();
      const a = open("a");
      await a.lifecycle.open();
      expect(a.lifecycle.state.screen).toBe("running");
      a.supervisor.emit({ type: "image-retired" });
      await settle();
      expect(a.lifecycle.state).toMatchObject(siteUpdated);
      expect(shared.log.slice(-2)).toEqual(["a:unmount", "a:stop"]);
      await a.lifecycle.restart();
      expect(a.reloads).toHaveLength(1);
      expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(1);
    });

    it("ignores the report of a runtime that already ended", async () => {
      const a = world().tab("a");
      await a.lifecycle.open();
      const first = a.supervisor.emit;
      a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
      await settle();
      expect(a.supervisor.runs).toHaveLength(2);
      first({ type: "image-retired" });
      await settle();
      expect(a.lifecycle.state.screen).toBe("running");
    });

    // A later start fetches the image's files from the page, outside the Service Worker, and the
    // page's own build files; after a redeploy any of them answers 404, with no report.
    it("shows site-updated for a restart after a crash that fails once the site retired the tab's files", async () => {
      const a = world().tab("a");
      await a.lifecycle.open();
      a.siteRetired = true;
      a.supervisor.startFailure = new BrowserImageError("pack-unreadable");
      a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
      await settle();
      expect(a.lifecycle.state).toMatchObject(siteUpdated);
      await a.lifecycle.restart();
      expect(a.reloads).toHaveLength(1);
    });

    it("shows site-updated for a first start that fails on a file its page build no longer serves", async () => {
      const a = world().tab("a");
      a.siteRetired = true;
      a.supervisor.startFailure = new Error("boot.js: HTTP 404");
      await a.lifecycle.open();
      expect(a.imageReloads).toEqual([]);
      expect(a.lifecycle.state).toMatchObject(siteUpdated);
      await a.lifecycle.restart();
      expect(a.reloads).toHaveLength(1);
    });

    it("keeps the failure screen while the site still serves the tab's page build and image", async () => {
      const a = world().tab("a");
      a.supervisor.startFailure = new Error("boot.js: HTTP 500");
      await a.lifecycle.open();
      expect(a.lifecycle.state.screen).toBe("failed");
    });

    it("refuses Download app on site-updated without booting the retired image", async () => {
      const a = world().tab("a");
      await a.lifecycle.open();
      a.supervisor.emit({ type: "image-retired" });
      await settle();
      const replies: unknown[] = [];
      await a.lifecycle.onEditorMessage({ action: "export" }, (message) => {
        replies.push(message);
      });
      expect(a.log).not.toContain("a:export");
      expect(replies).toEqual([
        { action: "export-status", outcome: "failed", message: "the project is not running" },
      ]);
      expect(a.lifecycle.state).toMatchObject(siteUpdated);
    });

    it("shows site-updated for a start the report reached before it failed", async () => {
      const a = world().tab("a");
      a.imageReloadGranted = false;
      let release!: () => void;
      a.supervisor.routeGate = new Promise((resolve) => {
        release = resolve;
      });
      a.supervisor.failureAfterRoute = new BrowserImageError("pack-unreadable");
      const opening = a.lifecycle.open();
      await settle();
      a.supervisor.emit({ type: "image-retired" });
      release();
      await opening;
      await settle();
      expect(a.lifecycle.state).toMatchObject(siteUpdated);
    });
  });

  describe("a start that fails on a module fetch", () => {
    // The page's console line for each start again.
    let warn: MockInstance<typeof console.warn>;
    beforeEach(() => {
      warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    it("starts again once, in new Workers, and runs", async () => {
      const { shared, tab: open } = world();
      const a = open("a");
      a.supervisor.exits.push(exitOn(MODULE_FETCH_EXIT));
      await a.lifecycle.open();
      expect(a.lifecycle.state.screen).toBe("running");
      expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(2);
      expect(shared.log.filter((entry) => entry === "a:wait-stores")).toHaveLength(2);
      expect(warn.mock.calls.length).toBe(1);
    });

    it("shows KST_PROJECT_HOST_OPERATION_FAILED when the start again fails the same way", async () => {
      const { shared, tab: open } = world();
      const a = open("a");
      a.supervisor.exits.push(exitOn(MODULE_FETCH_EXIT), exitOn(MODULE_FETCH_EXIT));
      await a.lifecycle.open();
      expect(a.lifecycle.state).toMatchObject({
        screen: "failed",
        diagnostic: { code: "KST_PROJECT_HOST_OPERATION_FAILED", message: MODULE_FETCH_EXIT },
      });
      expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(2);
      expect(warn.mock.calls.length).toBe(1);
      // Retry from the failed screen still starts, and may retry once more.
      a.supervisor.exits.push(exitOn(MODULE_FETCH_EXIT));
      await a.lifecycle.restart();
      expect(a.lifecycle.state.screen).toBe("running");
      expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(4);
    });

    it("does not start again on another KST_PROJECT_HOST_OPERATION_FAILED", async () => {
      const { shared, tab: open } = world();
      const a = open("a");
      const other =
        "KST_PROJECT_HOST_OPERATION_FAILED: project foundation failed at the bin boundary: Cannot read properties of undefined " +
        "[fault=system repair=report-system-fault params={}]";
      a.supervisor.exits.push(exitOn(other));
      await a.lifecycle.open();
      expect(a.lifecycle.state).toMatchObject({
        screen: "failed",
        diagnostic: { code: "KST_PROJECT_HOST_OPERATION_FAILED", message: other },
      });
      expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(1);
      expect(warn.mock.calls.length).toBe(0);
    });

    it("restarts after a crash through the same single start again", async () => {
      const { shared, tab: open } = world();
      const a = open("a");
      await a.lifecycle.open();
      a.supervisor.exits.push(exitOn(MODULE_FETCH_EXIT));
      a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
      await settle(60);
      expect(a.lifecycle.state.screen).toBe("running");
      expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(3);
      expect(warn.mock.calls.length).toBe(1);
    });
  });

  it("fails a start whose first delivery is held on a system fault, with its code and evidence", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    const held: LifecycleDeliveryStatus = {
      kind: "held",
      stage: "lifecycle-pending",
      diagnostic: {
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        message:
          "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: durable local lifecycle isolation invariant failed",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "transition",
            reason: "profile-evidence-invalid",
            evidence:
              "candidate preparation failed: KST_SERVER_ACTIVATION_HANDOFF_REFUSED: committed database activation has no exact retained publication",
          },
        },
      },
    };
    a.supervisor.inspections.push(
      { ok: true, service: "starting" },
      {
        ok: true,
        service: "running",
        status: { delivery: { kind: "pending", stage: "lifecycle-pending" } },
      },
      { ok: true, service: "running", status: { delivery: held } },
    );
    await a.lifecycle.open();
    expect(a.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: {
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        message: expect.stringContaining(
          "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: committed database activation has no exact retained publication",
        ),
      },
    });
    expect(a.states.map((state) => state.screen)).not.toContain("running");
    expect(a.states).toContainEqual(
      expect.objectContaining({ screen: "starting", stage: "project-opening" }),
    );
    // The runtime that cannot serve is stopped, and its exit is not taken for a crash.
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount", "a:unmount", "a:stop"]);
    a.supervisor.runs[0]!.resolveExit({ exitCode: 0, reason: "stopped" });
    await settle();
    expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(1);
    // Restart retries the whole boot.
    await a.lifecycle.restart();
    expect(a.lifecycle.state.screen).toBe("running");
  });

  it("runs when the first delivery is held on the project's own code, so the agent can repair it", async () => {
    const a = world().tab("a");
    a.supervisor.inspection = {
      ok: true,
      service: "running",
      status: {
        delivery: {
          kind: "held",
          stage: "publication-pending",
          diagnostic: {
            code: "KST_TYPE_CHECKER_FAILED",
            fault: "user",
            message: "KST_TYPE_CHECKER_FAILED: type check failed",
          },
        },
      },
    };
    await a.lifecycle.open();
    expect(a.lifecycle.state.screen).toBe("running");
  });

  it("fails a start on a coded control refusal while opening the project", async () => {
    const a = world().tab("a");
    a.supervisor.inspection = {
      ok: false,
      code: "KST_CONTROL_PROTOCOL_INVALID",
      message: "KST_CONTROL_PROTOCOL_INVALID: project control protocol refused (invalid-shape)",
    };
    await a.lifecycle.open();
    expect(a.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_CONTROL_PROTOCOL_INVALID" },
    });
  });

  it("treats an exit while opening the project as a crash", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    a.supervisor.inspection = { ok: true, service: "starting" };
    const opening = a.lifecycle.open();
    await settle();
    expect(a.lifecycle.state).toMatchObject({ screen: "starting", stage: "project-opening" });
    a.supervisor.inspection = {
      ok: true,
      service: "running",
      status: { delivery: { kind: "served" } },
    };
    a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
    await opening;
    await settle(40);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "restarted", crashed: true });
    expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(2);
  });

  it("mounts the frame at the preview route, before the start resolves, and removes it when the start then fails", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    let release!: () => void;
    a.supervisor.startGate = new Promise((resolve) => {
      release = resolve;
    });
    a.supervisor.failureAfterRoute = processExit();
    const opening = a.lifecycle.open();
    await settle();
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount"]);
    expect(a.lifecycle.state.screen).toBe("starting");
    release();
    await opening;
    expect(a.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
    });
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount", "a:unmount"]);
    // The next start mounts a new frame once and runs.
    a.supervisor.startGate = undefined;
    await a.lifecycle.restart();
    expect(a.lifecycle.state.screen).toBe("running");
    expect(shared.log.filter((entry) => entry === "a:mount")).toHaveLength(2);
  });

  it("gives the frame's editor its restart report while the restarted service is still opening", async () => {
    const a = world().tab("a");
    await a.lifecycle.open();
    let release!: () => void;
    a.supervisor.startGate = new Promise((resolve) => {
      release = resolve;
    });
    a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
    await settle();
    expect(a.lifecycle.state.screen).toBe("starting");
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "restarted", crashed: true });
    release();
    await settle();
    expect(a.lifecycle.state.screen).toBe("running");
  });

  it("shows the frame at its own delivery report, before the start resolves, and the control status keeps deciding", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    let release!: () => void;
    a.supervisor.startGate = new Promise((resolve) => {
      release = resolve;
    });
    a.supervisor.inspections.push({ ok: true, service: "starting" });
    const opening = a.lifecycle.open();
    await settle();
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount"]);
    expect(a.lifecycle.state.screen).toBe("starting");
    // Before `control:`: `start` has not resolved.
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "installed" });
    expect(a.lifecycle.state.screen).toBe("running");
    release();
    await opening;
    // Never back to a starting screen once shown.
    const screens = a.states.map((state) => state.screen);
    expect(screens.slice(screens.indexOf("running"))).toEqual(["running"]);
    expect(a.lifecycle.state.screen).toBe("running");
    // A later report changes nothing.
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "refused" });
    expect(a.states.filter((state) => state.screen === "running")).toHaveLength(1);
  });

  it("ignores a delivery report while the start's frame has not mounted", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    let route!: () => void;
    a.supervisor.routeGate = new Promise((resolve) => {
      route = resolve;
    });
    const opening = a.lifecycle.open();
    await settle();
    expect(shared.log).toEqual(["a:wait-stores", "a:start"]);
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "installed" });
    expect(a.lifecycle.state.screen).toBe("starting");
    expect(a.states.map((state) => state.screen)).not.toContain("running");
    route();
    await opening;
    // Shown only by the status read, after the frame mounted.
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount"]);
    expect(a.states).toContainEqual(
      expect.objectContaining({ screen: "starting", stage: "project-opening" }),
    );
    expect(a.lifecycle.state.screen).toBe("running");
  });

  it("shows the frame at the status read only once its document loaded, or at its delivery report", async () => {
    // Before its shell runs, the frame's document paints without the app's color mode: white in
    // dark mode, over the dark launcher.
    const a = world().tab("a");
    let load!: () => void;
    a.loadGate = new Promise((resolve) => {
      load = resolve;
    });
    const opening = a.lifecycle.open();
    await settle();
    expect(a.lifecycle.state).toMatchObject({ screen: "starting", stage: "project-opening" });
    load();
    await opening;
    expect(a.lifecycle.state.screen).toBe("running");

    // A delivery report shows it without the load.
    a.loadGate = new Promise(() => undefined);
    const restarting = a.lifecycle.restart();
    await settle();
    expect(a.lifecycle.state).toMatchObject({ screen: "starting", stage: "project-opening" });
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "installed" });
    await restarting;
    expect(a.states.filter((state) => state.screen === "running")).toHaveLength(2);

    // An exit while it waits is a crash, never a shown frame.
    a.loadGate = new Promise(() => undefined);
    const again = a.lifecycle.restart();
    await settle();
    const before = a.states.filter((state) => state.screen === "running").length;
    a.supervisor.runs.at(-1)!.resolveExit({ exitCode: 1, reason: "killed" });
    await again;
    expect(a.states.filter((state) => state.screen === "running")).toHaveLength(before);
  });

  it("shows the frame at the status read once its document has not loaded within the bound", async () => {
    // `load` waits on every subresource: a stalled image or an embedded frame must not hold the
    // start, and every operation queued behind it, forever.
    vi.useFakeTimers();
    try {
      const a = world().tab("a");
      a.loadGate = new Promise(() => undefined);
      let shown = false;
      void a.lifecycle.open().then(() => {
        shown = true;
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(a.lifecycle.state).toMatchObject({ screen: "starting", stage: "project-opening" });
      await vi.advanceTimersByTimeAsync(FRAME_LOAD_WAIT_MS);
      expect(shown).toBe(true);
      expect(a.lifecycle.state.screen).toBe("running");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails the start the control status refuses after the frame showed its refusal, and ignores a report once failed", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    let release!: () => void;
    a.supervisor.startGate = new Promise((resolve) => {
      release = resolve;
    });
    a.supervisor.inspections.push({
      ok: true,
      service: "running",
      status: {
        delivery: {
          kind: "held",
          stage: "lifecycle-pending",
          diagnostic: {
            code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
            fault: "system",
            message: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: invariant failed",
          },
        },
      },
    });
    const opening = a.lifecycle.open();
    await settle();
    // The frame displays a refusal: shown, as the running screen shows a held project today.
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "refused" });
    expect(a.lifecycle.state.screen).toBe("running");
    release();
    await opening;
    expect(a.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" },
    });
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount", "a:unmount", "a:stop"]);
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "installed" });
    expect(a.lifecycle.state.screen).toBe("failed");

    // A boot that fails before `control:` with its service still alive ends failed, whatever its
    // frame reported.
    a.supervisor.startGate = new Promise((resolve) => {
      release = resolve;
    });
    a.supervisor.failureAfterRoute = Object.assign(
      new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor boot-timeout"),
      { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED", params: { reason: "boot-timeout" } },
    );
    const restarting = a.lifecycle.restart();
    await settle();
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "held" });
    expect(a.lifecycle.state.screen).toBe("running");
    release();
    await restarting;
    expect(a.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
    });
    expect(shared.log.at(-1)).toBe("a:unmount");
  });

  it("fails the start when a hidden frame reports delivered after its service exited", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    let release!: () => void;
    a.supervisor.startGate = new Promise((resolve) => {
      release = resolve;
    });
    a.supervisor.failureAfterRoute = processExit();
    const opening = a.lifecycle.open();
    await settle();
    a.supervisor.emit({ type: "exit" });
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "refused" });
    expect(a.lifecycle.state.screen).toBe("starting");
    release();
    await opening;
    expect(a.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
    });
    expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(1);
  });

  it("restarts after an exit once the frame showed, before `control:`", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    let release!: () => void;
    a.supervisor.startGate = new Promise((resolve) => {
      release = resolve;
    });
    a.supervisor.failureAfterRoute = processExit();
    const opening = a.lifecycle.open();
    await settle();
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "installed" });
    expect(a.lifecycle.state.screen).toBe("running");
    a.supervisor.startGate = undefined;
    release();
    await opening;
    expect(a.states).toContainEqual(
      expect.objectContaining({
        screen: "starting",
        report: "The runtime stopped unexpectedly and was restarted.",
      }),
    );
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(2);
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "restarted", crashed: true });
  });

  it("stops with KST_BROWSER_RUNTIME_STOPPED on a second exit that lands after the frame showed, before `control:`", async () => {
    const a = world().tab("a");
    await a.lifecycle.open();
    let release!: () => void;
    a.supervisor.startGate = new Promise((resolve) => {
      release = resolve;
    });
    a.supervisor.failureAfterRoute = processExit();
    a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
    await settle();
    await a.lifecycle.onEditorMessage({ action: "delivered", outcome: "installed" });
    expect(a.lifecycle.state.screen).toBe("running");
    release();
    await settle();
    expect(a.lifecycle.state).toMatchObject({
      screen: "stopped",
      cause: { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
      diagnostic: {
        code: "KST_BROWSER_RUNTIME_STOPPED",
        repair: { params: { reason: "repeated-exit" } },
      },
    });
  });

  it("takes a status read cut by the exit for a crash, and fails a read cut with the service alive", async () => {
    const cut = {
      ok: false,
      code: "KST_CONTROL_PROTOCOL_INVALID",
      message: "KST_CONTROL_PROTOCOL_INVALID: project control protocol refused (incomplete-stream)",
      interrupted: true,
    } as Inspection;
    const crashed = world();
    const a = crashed.tab("a");
    a.supervisor.inspections.push(cut);
    const opening = a.lifecycle.open();
    await settle();
    a.supervisor.runs[0]!.resolveExit({ exitCode: 137, reason: "signaled" });
    await opening;
    await settle(40);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "restarted", crashed: true });
    expect(crashed.shared.log.filter((entry) => entry === "a:start")).toHaveLength(2);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const alive = world().tab("b");
      alive.supervisor.inspections.push(cut);
      let failed = false;
      void alive.lifecycle.open().then(() => {
        failed = true;
      });
      for (let turn = 0; turn < 10 && !failed; turn++)
        await vi.advanceTimersByTimeAsync(CUT_READ_EXIT_MS);
      expect(alive.lifecycle.state).toMatchObject({
        screen: "failed",
        diagnostic: { code: "KST_CONTROL_PROTOCOL_INVALID" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads through a control channel that closed after it was published until the service answers, the process exits or the bound passes", async () => {
    // The service restarts in itself before any read sees KST_AUTHORING_STOPPED: the first refusal
    // is the closed channel's, with the process alive.
    const { shared, tab: open } = world();
    const a = open("a");
    a.supervisor.inspections.push(NO_CHANNEL, NO_CHANNEL, { ok: true, service: "starting" });
    await a.lifecycle.open();
    expect(a.supervisor.inspections).toEqual([]);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount"]);

    // The process exits inside the window: a crash, restarted as any exit while opening.
    const crashed = world();
    const b = crashed.tab("b");
    b.supervisor.inspection = NO_CHANNEL;
    const opening = b.lifecycle.open();
    await settle();
    b.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
    b.supervisor.inspection = {
      ok: true,
      service: "running",
      status: { delivery: { kind: "served" } },
    };
    await opening;
    await settle(40);
    expect(crashed.shared.log.filter((entry) => entry === "b:start")).toHaveLength(2);

    // A channel that stays closed past the bound fails the start with its refusal.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const closed = world().tab("c");
      closed.supervisor.inspection = NO_CHANNEL;
      let failed = false;
      void closed.lifecycle.open().then(() => {
        failed = true;
      });
      await vi.advanceTimersByTimeAsync(CONTROL_REOPEN_MS - 1_000);
      expect(failed).toBe(false);
      for (let turn = 0; turn < 10 && !failed; turn++) await vi.advanceTimersByTimeAsync(1_000);
      expect(closed.lifecycle.state).toMatchObject({
        screen: "failed",
        diagnostic: { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps reading the status while an authoring thread's death restarts the service, and fails a crash loop", async () => {
    const hold = (reason: string): Inspection => ({
      ok: false,
      code: "KST_AUTHORING_STOPPED",
      message: `KST_AUTHORING_STOPPED: project control refused (code=KST_AUTHORING_STOPPED reason=${reason})`,
      reason,
    });
    const { shared, tab: open } = world();
    const a = open("a");
    a.supervisor.inspections.push(
      hold("stopped"),
      hold("restarting"),
      // The closing control channel cuts a read, then none listens until the restarted one.
      {
        ok: false,
        code: "KST_CONTROL_PROTOCOL_INVALID",
        message: "KST_CONTROL_PROTOCOL_INVALID: incomplete-stream",
        interrupted: true,
      },
      NO_CHANNEL,
      { ok: true, service: "starting" },
    );
    await a.lifecycle.open();
    expect(a.supervisor.inspections).toEqual([]);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount"]);

    // A second death within 60 s is not restarted: the start fails as for any coded refusal.
    const looped = world().tab("b");
    looped.supervisor.inspections.push(hold("restarting"), hold("crash-loop"));
    await looped.lifecycle.open();
    expect(looped.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_AUTHORING_STOPPED" },
    });
  });

  it("shows the failed screen when the store wait or the preview mount throws, never starting forever", async () => {
    const waited = world().tab("a");
    waited.waitFailure = Object.assign(
      new Error(
        "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT: browser accepted-history lock-unavailable",
      ),
      { code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT" },
    );
    await waited.lifecycle.open();
    expect(waited.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT" },
    });
    expect(waited.log).not.toContain("a:start");

    const { shared, tab: open } = world();
    const mounted = open("a");
    mounted.mountFailure = new Error("iframe refused");
    await mounted.lifecycle.open();
    expect(mounted.lifecycle.state).toMatchObject({
      screen: "failed",
      diagnostic: { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
    });
    // The runtime that could not be shown is stopped, and its exit is not taken for a crash.
    expect(shared.log).toEqual(["a:wait-stores", "a:start", "a:mount", "a:unmount", "a:stop"]);
    mounted.supervisor.runs[0]!.resolveExit({ exitCode: 0, reason: "stopped" });
    await settle();
    expect(shared.log.filter((entry) => entry === "a:start")).toHaveLength(1);
  });

  it("refuses Download app while the project is not running, booting nothing", async () => {
    const a = world().tab("a");
    a.supervisor.startFailure = new Error("The service process exited");
    await a.lifecycle.open();
    expect(a.lifecycle.state.screen).toBe("failed");
    const replies: unknown[] = [];
    await a.lifecycle.onEditorMessage({ action: "export" }, (message) => {
      replies.push(message);
    });
    expect(replies).toEqual([
      { action: "export-status", outcome: "failed", message: "the project is not running" },
    ]);
    expect(a.log.filter((entry) => entry === "a:start")).toHaveLength(1);
    expect(a.log).not.toContain("a:export");
    expect(a.offered).toEqual([]);
  });

  it("backs a stopped project up from storage on its failure screen, starting nothing", async () => {
    const a = world().tab("a", { record: "chat" });
    a.supervisor.startFailure = new Error("The service process exited");
    await a.lifecycle.open();
    expect(a.lifecycle.state.screen).toBe("failed");
    await a.lifecycle.downloadBackup();
    expect(a.backups).toEqual(["chat"]);
    expect(a.offered).toEqual([new Uint8Array([3])]);
    expect(a.lifecycle.state).toMatchObject({ screen: "failed", report: "Backup downloaded." });
    // A failed backup says why, and the next one runs.
    a.backupFailure = Object.assign(
      new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor backup-failed"),
      { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
    );
    await a.lifecycle.downloadBackup();
    expect(a.lifecycle.state).toMatchObject({
      screen: "failed",
      report:
        "Backup failed: KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor backup-failed",
    });
    expect(a.log.filter((entry) => entry === "a:start")).toHaveLength(1);
    await a.lifecycle.downloadBackup();
    expect(a.offered).toHaveLength(2);
  });

  it("stops a running project for its backup, starts it again and reports to the next editor", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: "chat" });
    await a.lifecycle.open();
    shared.log.length = 0;
    const replies: unknown[] = [];
    await a.lifecycle.onEditorMessage({ action: "backup" }, (message) => {
      replies.push(message);
    });
    expect(shared.log).toEqual([
      "a:unmount",
      "a:stop",
      "a:wait-stores",
      "a:backup",
      "a:wait-stores",
      "a:start",
      "a:mount",
    ]);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    // The asking editor's frame is gone with its runtime: the new one gets the result.
    expect(replies).toEqual([]);
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "backup-status", outcome: "downloaded" });
  });

  it("shows Backing up while a running project's backup runs, not its stopped frame", async () => {
    const a = world().tab("a", { record: "chat" });
    await a.lifecycle.open();
    a.states.length = 0;
    await a.lifecycle.downloadBackup();
    expect([...new Set(a.states.map((state) => state.screen))]).toEqual([
      "backing-up",
      "starting",
      "running",
    ]);
  });

  it("answers a backup the runtime could not be stopped for, and backs nothing up", async () => {
    const a = world().tab("a", { record: "chat" });
    await a.lifecycle.open();
    a.supervisor.stopFailure = new Error("SDK client close failed");
    const replies: unknown[] = [];
    await a.lifecycle.onEditorMessage({ action: "backup" }, (message) => {
      replies.push(message);
    });
    const text =
      "Backup did not run: the runtime could not be stopped. Reload the page, then download a backup.";
    expect(replies).toEqual([{ action: "backup-status", outcome: "failed", message: text }]);
    expect(a.log).not.toContain("a:backup");
    expect(a.lifecycle.state).toMatchObject({
      screen: "stopped",
      diagnostic: { repair: { params: { reason: "teardown-failed" } } },
      report: text,
    });
  });

  it("starts a running project again after a failed backup and tells the next editor why", async () => {
    const a = world().tab("a", { record: "chat" });
    await a.lifecycle.open();
    a.backupFailure = Object.assign(
      new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor backup-failed"),
      { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
    );
    await a.lifecycle.onEditorMessage({ action: "backup" }, () => false);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({
      action: "backup-status",
      outcome: "failed",
      message: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor backup-failed",
    });
    expect(a.offered).toEqual([]);
  });

  it("keeps the backup's result on the screen when the start after it fails", async () => {
    const a = world().tab("a", { record: "chat" });
    await a.lifecycle.open();
    a.supervisor.startFailure = new Error("The service process exited");
    await a.lifecycle.downloadBackup();
    expect(a.offered).toEqual([new Uint8Array([3])]);
    expect(a.lifecycle.state).toMatchObject({ screen: "failed", report: "Backup downloaded." });
  });

  it("marks a failure that Try again ends on with the same code as repeated", async () => {
    const a = world().tab("a");
    const locked = () =>
      Object.assign(
        new Error("KST_BROWSER_RUNTIME_DATABASE_LOCKED: browser sqlite lock-unavailable"),
        {
          code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
        },
      );
    a.supervisor.startFailure = locked();
    await a.lifecycle.open();
    expect(a.lifecycle.state).toMatchObject({ screen: "failed" });
    expect(a.lifecycle.state.repeated).toBeUndefined();
    a.supervisor.startFailure = locked();
    await a.lifecycle.restart();
    expect(a.lifecycle.state).toMatchObject({ screen: "failed", repeated: true });
    // A report on the same screen keeps it; another code is not a repeat.
    await a.lifecycle.downloadBackup();
    expect(a.lifecycle.state).toMatchObject({ repeated: true, report: "Backup downloaded." });
    a.supervisor.startFailure = new Error("The service process exited");
    await a.lifecycle.restart();
    expect(a.lifecycle.state.repeated).toBeUndefined();
    // Start fresh begins again: the same code after it is not a repeat.
    a.supervisor.startFailure = locked();
    await a.lifecycle.restart();
    a.supervisor.startFailure = locked();
    await a.lifecycle.reset();
    expect(a.lifecycle.state).toMatchObject({ screen: "failed" });
    expect(a.lifecycle.state.repeated).toBeUndefined();
  });

  it("asks the export on the page's runtime URL only when the page config names one", async () => {
    const runtimeUrl = "https://karstbox.example/releases/a.tgz";
    const requests: unknown[] = [];
    for (const config of [{}, { runtimeUrl }]) {
      const a = world().tab("a", { config });
      await a.lifecycle.open();
      a.supervisor.exportProject = async (options?: unknown) => {
        requests.push(options);
        return {
          ok: false,
          code: "KST_EJECT_INTEGRITY_FAILED",
          message: "KST_EJECT_INTEGRITY_FAILED: refused",
        };
      };
      await a.lifecycle.exportProject();
    }
    expect(requests).toHaveLength(2);
    expect(requests[0]).not.toHaveProperty("runtimeUrl");
    expect(requests[1]).toMatchObject({ runtimeUrl, name: "karst" });
  });

  it("asks the editor's database mode, none for the project's default", async () => {
    const a = world().tab("a");
    await a.lifecycle.open();
    const requests: unknown[] = [];
    a.supervisor.exportProject = async (options?: unknown) => {
      requests.push(options);
      return {
        ok: false,
        code: "KST_EJECT_INTEGRITY_FAILED",
        message: "KST_EJECT_INTEGRITY_FAILED: refused",
      };
    };
    await a.lifecycle.onEditorMessage({ action: "export", database: "sqlite" });
    await a.lifecycle.onEditorMessage({ action: "export" });
    await a.lifecycle.onEditorMessage({ action: "export", database: "postgres" });
    expect(requests.map((request) => (request as { database?: string }).database)).toEqual([
      "sqlite",
      undefined,
      "postgres",
    ]);
    expect(requests[1]).not.toHaveProperty("database");
  });

  it("resets: stops, waits for the store locks, deletes, then starts fresh; a lost login is announced", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    await a.lifecycle.open();
    shared.log.length = 0;
    await a.lifecycle.onEditorMessage({ action: "reset" });
    // The same starter opens again: its record is written between Reset and the start.
    expect(shared.log).toEqual([
      "a:unmount",
      "a:stop",
      "a:wait-stores",
      "a:reset-stores",
      "a:write-record empty",
      "a:wait-stores",
      "a:start",
      "a:mount",
    ]);
    expect(a.supervisor.starters).toEqual(["empty", "empty"]);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    // The first opening keeps the address it was opened with; the reset project opens at `/`.
    expect(a.homes).toBe(1);
    expect(a.states).toContainEqual(
      expect.objectContaining({ screen: "starting", report: "The project was reset." }),
    );
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false });
    a.posted.length = 0;
    a.resetResult = { loginLost: true };
    await a.lifecycle.reset();
    expect(a.states).toContainEqual(
      expect.objectContaining({
        screen: "starting",
        report: "The project was reset. The saved login could not be kept: sign in again.",
      }),
    );
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "reset-done", loginLost: true });
  });

  it("shows a refused reset coded, offers no Restart, and does not start", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    await a.lifecycle.open();
    a.resetResult = Object.assign(
      new Error(
        "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT: browser accepted-history lock-unavailable",
      ),
      { code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT" },
    );
    shared.log.length = 0;
    await a.lifecycle.reset();
    expect(a.lifecycle.state).toMatchObject({
      screen: "reset-failed",
      diagnostic: { code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT" },
    });
    // A restart (from the editor bridge too) would boot a fresh history beside the old drafts.
    await a.lifecycle.restart();
    await a.lifecycle.onEditorMessage({ action: "restart" });
    expect(shared.log).not.toContain("a:start");
    // Reset again, once the store is free, completes and starts fresh.
    a.resetResult = { loginLost: false };
    await a.lifecycle.reset();
    expect(a.lifecycle.state).toEqual({ screen: "running" });
  });

  it("starts no runtime while an earlier Reset did not complete, or its marker cannot be read", async () => {
    for (const marker of [true, new Error("unreadable")]) {
      const { shared, tab: open } = world();
      const a = open("a");
      a.marker = marker;
      await a.lifecycle.open();
      expect(a.lifecycle.state).toMatchObject({
        screen: "reset-failed",
        diagnostic: { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
      });
      expect(shared.log).not.toContain("a:start");
    }
  });

  it("starts no runtime on a hand-off while an earlier Reset did not complete", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    const b = open("b");
    await a.lifecycle.open();
    await b.lifecycle.open();
    b.marker = true;
    await b.lifecycle.useHere();
    expect(a.lifecycle.state.screen).toBe("moved");
    expect(b.lifecycle.state.screen).toBe("reset-failed");
    expect(shared.log).not.toContain("b:start");
    // Reset from that screen clears the marker (stores.reset) and then starts.
    b.lifecycle.reset().catch(() => undefined);
    b.marker = false;
    await settle();
    expect(b.lifecycle.state.screen).toBe("running");
  });

  it("serializes: a reset waits for an export in progress", async () => {
    const { shared, tab: open } = world();
    const a = open("a");
    await a.lifecycle.open();
    let release!: () => void;
    a.supervisor.exportGate = new Promise((resolve) => {
      release = resolve;
    });
    const exporting = a.lifecycle.onEditorMessage({ action: "export" });
    const resetting = a.lifecycle.onEditorMessage({ action: "reset" });
    await settle();
    expect(shared.log).not.toContain("a:reset-stores");
    release();
    await exporting;
    await resetting;
    expect(shared.log.indexOf("a:export")).toBeLessThan(shared.log.indexOf("a:reset-stores"));
    expect(a.offered).toHaveLength(1);
  });

  it("reports a refused export coded to the editor that asked, instead of offering a download", async () => {
    const a = world().tab("a");
    await a.lifecycle.open();
    a.supervisor.exportResult = {
      ok: false,
      code: "KST_EJECT_INTEGRITY_FAILED",
      message: "KST_EJECT_INTEGRITY_FAILED: exported tree has no eject.json",
    };
    await a.lifecycle.onEditorMessage({ action: "export" });
    expect(a.offered).toEqual([]);
    expect(a.posted.at(-1)).toEqual({
      action: "export-status",
      outcome: "failed",
      message: "KST_EJECT_INTEGRITY_FAILED: exported tree has no eject.json",
    });
    expect(a.lifecycle.state).toEqual({ screen: "running" });
  });

  it("reports a thrown export, zip or download with its diagnostic", async () => {
    const a = world().tab("a");
    await a.lifecycle.open();
    a.supervisor.exportProject = async () => {
      throw Object.assign(
        new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: export sandbox failed"),
        { code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED" },
      );
    };
    await a.lifecycle.onEditorMessage({ action: "export" });
    expect(a.posted.at(-1)).toEqual({
      action: "export-status",
      outcome: "failed",
      message: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: export sandbox failed",
    });
    const b = world().tab("b");
    await b.lifecycle.open();
    b.archiveFailure = new Error("zip writer failed");
    await b.lifecycle.onEditorMessage({ action: "export" });
    expect(b.offered).toEqual([]);
    expect(b.posted.at(-1)).toEqual({
      action: "export-status",
      outcome: "failed",
      message: expect.stringMatching(
        /^KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: .*zip writer failed/u,
      ),
    });
    // The queue survives a thrown export.
    b.archiveFailure = undefined;
    await b.lifecycle.onEditorMessage({ action: "export" });
    expect(b.posted.at(-1)).toEqual({ action: "export-status", outcome: "downloaded" });
  });

  it("keeps an editor export's result for the next editor when the asking document is gone", async () => {
    const a = world().tab("a");
    await a.lifecycle.open();
    await a.lifecycle.onEditorMessage({ action: "export" }, () => false);
    expect(a.offered).toHaveLength(1);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted.at(-1)).toEqual({ action: "export-status", outcome: "downloaded" });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(
      a.posted.filter((message) => JSON.stringify(message).includes("export-status")),
    ).toHaveLength(1);
  });

  it("gives a new runtime's editor only what its own start followed", async () => {
    const a = world().tab("a");
    await a.lifecycle.open();
    a.supervisor.runs[0]!.resolveExit({ exitCode: 1, reason: "killed" });
    await settle();
    // No editor bound before the second exit stopped the runtime; Reset then starts a fresh one.
    a.supervisor.runs[1]!.resolveExit({ exitCode: 1, reason: "killed" });
    await settle();
    expect(a.lifecycle.state.screen).toBe("stopped");
    await a.lifecycle.reset();
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false });
    expect(a.posted).not.toContainEqual({ action: "restarted", crashed: true });
  });

  it("answers status, accepted and telemetry, asking for persistence on an accepted change", async () => {
    const fresh = world().tab("a");
    await fresh.lifecycle.open();
    expect(fresh.log).not.toContain("a:persist");
    await fresh.lifecycle.onEditorMessage({ action: "status" });
    expect(fresh.posted).toEqual([
      { action: "persist-status", persisted: false },
      { action: "telemetry-status", enabled: true },
      { action: "starters", starters: STARTERS, starter: "empty" },
      { action: "replays", replays: [], replay: null },
    ]);
    await fresh.lifecycle.onEditorMessage({ action: "accepted" });
    expect(fresh.posted.at(-1)).toEqual({ action: "persist-status", persisted: true });
    await fresh.lifecycle.onEditorMessage({ action: "telemetry", enabled: false });
    expect(fresh.telemetry).toBe(false);
    expect(fresh.posted.at(-1)).toEqual({ action: "telemetry-status", enabled: false });
  });

  it("refuses a record of an unoffered starter, or an unreadable one, starting nothing; Reset then shows the picker", async () => {
    const records: [string | Error, string][] = [
      ["melty-karts", "starter-unoffered"],
      [
        starterRefusal("starter-record-unreadable", "host-karstbox-project.json is not JSON"),
        "starter-record-unreadable",
      ],
    ];
    for (const [record, reason] of records) {
      const { shared, tab: open } = world();
      const a = open("a", { record });
      await a.lifecycle.open();
      expect(a.lifecycle.state).toMatchObject({
        screen: "failed",
        diagnostic: {
          code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
          message: expect.stringContaining(reason),
        },
      });
      // Restart reads the record again and refuses again; a backup reads storage only.
      await a.lifecycle.restart();
      await a.lifecycle.downloadBackup();
      expect(a.lifecycle.state).toMatchObject({ screen: "failed", report: "Backup downloaded." });
      expect(a.backups).toEqual([null]);
      expect(shared.log).not.toContain("a:start");
      expect(shared.log).not.toContain("a:export");
      expect(shared.log).not.toContain("a:reset-stores");
      // Reset deletes the project; with no starter to reopen, defaultStarter opens.
      await a.lifecycle.reset();
      expect(shared.log).toContain("a:reset-stores");
      expect(a.record).toBe("chat");
      expect(a.supervisor.starters).toEqual(["chat"]);
      expect(a.lifecycle.state).toEqual({ screen: "running" });
    }
  });

  it("opens defaultStarter on a fresh origin: resets, records, then starts; a second visit starts the record", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: null });
    await a.lifecycle.open();
    expect(shared.log).toEqual([
      "a:unmount",
      "a:stop",
      "a:wait-stores",
      "a:reset-stores",
      "a:write-record chat",
      "a:wait-stores",
      "a:start",
      "a:mount",
    ]);
    expect(a.supervisor.starters).toEqual(["chat"]);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    expect(a.states.map((state) => state.screen)).not.toContain("choosing");
    // A first opening is no reset: no reset screen, and the editor hears none.
    expect(a.states.map((state) => state.screen)).not.toContain("resetting");
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({
      action: "starters",
      starters: STARTERS,
      starter: "chat",
    });
    expect(JSON.stringify(a.posted)).not.toContain("reset-done");
    // Open acts only from the picker, which no opening shows.
    await a.lifecycle.choose("ui-demo");
    expect(a.supervisor.starters).toEqual(["chat"]);

    const next = world();
    const b = next.tab("b", { record: "ui-demo" });
    await b.lifecycle.open();
    expect(b.lifecycle.state).toEqual({ screen: "running" });
    expect(next.shared.log).not.toContain("b:reset-stores");
    expect(b.supervisor.starters).toEqual(["ui-demo"]);
  });

  it("opens an offered ?starter= over defaultStarter on a fresh origin, and ignores an unoffered one", async () => {
    const fresh = world();
    const a = fresh.tab("a", { record: null, requestedStarter: "ui-demo" });
    await a.lifecycle.open();
    expect(fresh.shared.log).toEqual([
      "a:unmount",
      "a:stop",
      "a:wait-stores",
      "a:reset-stores",
      "a:write-record ui-demo",
      "a:wait-stores",
      "a:start",
      "a:mount",
    ]);
    const unoffered = world().tab("b", { record: null, requestedStarter: "melty-karts" });
    await unoffered.lifecycle.open();
    expect(unoffered.supervisor.starters).toEqual(["chat"]);
  });

  it("asks before opening the recorded project under another ?starter=; Keep starts it, once", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: "chat", requestedStarter: "ui-demo" });
    await a.lifecycle.open();
    // Nothing starts until the visitor answers.
    expect(a.lifecycle.state).toEqual({ screen: "switching", starter: STARTERS[2] });
    expect(shared.log).toEqual([]);
    // Download backup keeps the recorded project and stays on the question.
    await a.lifecycle.downloadBackup();
    expect(a.backups).toEqual(["chat"]);
    expect(a.lifecycle.state).toMatchObject({ screen: "switching", report: "Backup downloaded." });
    const asked = () => a.states.filter((state) => state.screen === "switching").length;
    const askedBefore = asked();
    await a.lifecycle.answerSwitch("keep");
    expect(a.supervisor.starters).toEqual(["chat"]);
    expect(shared.log).not.toContain("a:reset-stores");
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "starters", starters: STARTERS, starter: "chat" });
    // The question is answered: a late answer and a restart change nothing.
    await a.lifecycle.answerSwitch("switch");
    await a.lifecycle.restart();
    expect(a.supervisor.starters).toEqual(["chat", "chat"]);
    expect(asked()).toBe(askedBefore);
  });

  it("Switch on the question replaces the recorded project with the ?starter= one and reports the reset", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: "chat", requestedStarter: "ui-demo" });
    await a.lifecycle.open();
    await a.lifecycle.answerSwitch("switch");
    expect(shared.log).toContain("a:reset-stores");
    expect(shared.log).toContain("a:write-record ui-demo");
    expect(a.supervisor.starters).toEqual(["ui-demo"]);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false });
  });

  it("resets a project of another starter without asking when a starter is forced (R8)", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: "chat", config: { forceStarter: "ui-demo" } });
    await a.lifecycle.open();
    expect(shared.log).toEqual([
      "a:unmount",
      "a:stop",
      "a:wait-stores",
      "a:reset-stores",
      "a:write-record ui-demo",
      "a:wait-stores",
      "a:start",
      "a:mount",
    ]);
    expect(a.supervisor.starters).toEqual(["ui-demo"]);
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false });
    // Its own project opens as it is.
    const again = world().tab("b", { record: "ui-demo", config: { forceStarter: "ui-demo" } });
    await again.lifecycle.open();
    expect(again.log).not.toContain("b:reset-stores");
    expect(again.supervisor.starters).toEqual(["ui-demo"]);
  });

  it("switches on the editor's request: Reset, then the new record, then its start, reported as Reset", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: "chat" });
    await a.lifecycle.open();
    shared.log.length = 0;
    // A starter the page does not offer changes nothing.
    await a.lifecycle.onEditorMessage({ action: "switch", starter: "melty-karts" });
    expect(shared.log).toEqual([]);
    expect(a.record).toBe("chat");
    await a.lifecycle.onEditorMessage({ action: "switch", starter: "ui-demo" });
    expect(shared.log).toEqual([
      "a:unmount",
      "a:stop",
      "a:wait-stores",
      "a:reset-stores",
      "a:write-record ui-demo",
      "a:wait-stores",
      "a:start",
      "a:mount",
    ]);
    expect(a.supervisor.starters).toEqual(["chat", "ui-demo"]);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false });
    expect(a.posted).toContainEqual({
      action: "starters",
      starters: STARTERS,
      starter: "ui-demo",
    });
    // A refused Reset writes no record and starts nothing.
    a.resetResult = Object.assign(new Error("KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT: busy"), {
      code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT",
    });
    shared.log.length = 0;
    await a.lifecycle.switchStarter("chat");
    expect(a.lifecycle.state.screen).toBe("reset-failed");
    expect(shared.log).not.toContain("a:write-record chat");
    expect(shared.log).not.toContain("a:start");
  });

  it("refuses every switch while a starter is forced, and offers the editor only that starter", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: "ui-demo", config: { forceStarter: "ui-demo" } });
    await a.lifecycle.open();
    shared.log.length = 0;
    // The next opening would reset a switched project back to the forced starter (R8).
    await a.lifecycle.onEditorMessage({ action: "switch", starter: "chat" });
    expect(shared.log).toEqual([]);
    expect(a.record).toBe("ui-demo");
    await a.lifecycle.onEditorMessage({ action: "status" });
    expect(a.posted).toContainEqual({
      action: "starters",
      starters: [STARTERS[2]],
      starter: "ui-demo",
    });
  });

  describe("a replay load", () => {
    const listing = { replays: REPLAYS };
    const fileOf = (name: string) => ({ scenario: REPLAYS.find((row) => row.name === name)!.file });
    const replaysPosted = (a: Tab) =>
      a.posted.filter(
        (message) => (message as { action?: string }).action === "replays",
      ) as unknown[];

    it("replaces the project with the replay's starter, records the replay and starts with its scenario", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "chat", config: listing });
      await a.lifecycle.open();
      await a.lifecycle.onEditorMessage({ action: "status" });
      expect(replaysPosted(a).at(-1)).toEqual({
        action: "replays",
        replays: REPLAYS.map(({ file: _file, ...row }) => row),
        replay: null,
      });
      shared.log.length = 0;
      await a.lifecycle.onEditorMessage({
        action: "replay",
        replay: "bakery",
        backup: false,
        confirmed: false,
      });
      // The scenario is fetched before anything stops, and that fetch serves the first start.
      expect(shared.log).toEqual([
        "a:fetch /host/replays/v1/bakery-0a1b.json",
        "a:unmount",
        "a:stop",
        "a:wait-stores",
        "a:reset-stores",
        "a:write-record empty replay bakery",
        "a:wait-stores",
        "a:start",
        "a:mount",
      ]);
      expect(a.supervisor.starters).toEqual(["chat", "empty"]);
      // The replay's project opens at `/`, not at the replaced project's path.
      expect(a.homes).toBe(1);
      expect(a.supervisor.replayFiles).toEqual([
        undefined,
        { scenario: fileOf("bakery"), options: { onDivergence: "continue" } },
      ]);
      await a.lifecycle.onEditorMessage({ action: "status" });
      expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false, replay: "bakery" });
      expect(replaysPosted(a).at(-1)).toMatchObject({ replay: "bakery" });
      // `/workspace` is memory: a restart starts with the scenario again.
      await a.lifecycle.restart();
      expect(a.supervisor.replayFiles.at(-1)).toEqual({
        scenario: fileOf("bakery"),
        options: { onDivergence: "continue" },
      });
      expect(a.scenarioFetches).toHaveLength(2);
    });

    it("is cleared by Reset, whose record names no replay", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "empty", recordReplay: "bakery", config: listing });
      await a.lifecycle.open();
      expect(a.supervisor.replayFiles).toEqual([
        { scenario: fileOf("bakery"), options: { onDivergence: "continue" } },
      ]);
      shared.log.length = 0;
      await a.lifecycle.onEditorMessage({ action: "reset" });
      expect(shared.log).toContain("a:write-record empty");
      expect(a.recordReplay).toBeUndefined();
      expect(a.supervisor.replayFiles.at(-1)).toBeUndefined();
      await a.lifecycle.onEditorMessage({ action: "status" });
      expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false });
      expect(replaysPosted(a).at(-1)).toMatchObject({ replay: null });
    });

    it("starts a record naming a replay the deploy no longer lists, or whose scenario does not load, without its file", async () => {
      const { tab: open } = world();
      const gone = open("a", { record: "empty", recordReplay: "retired", config: listing });
      await gone.lifecycle.open();
      expect(gone.lifecycle.state).toEqual({ screen: "running" });
      expect(gone.supervisor.replayFiles).toEqual([undefined]);
      expect(gone.scenarioFetches).toEqual([]);
      expect(gone.recordReplay).toBe("retired");
      await gone.lifecycle.onEditorMessage({ action: "status" });
      expect(replaysPosted(gone).at(-1)).toMatchObject({ replay: null });
      const missing = world().tab("b", {
        record: "empty",
        recordReplay: "bakery",
        config: listing,
      });
      missing.missingScenarios.add(REPLAYS[0]!.file);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        await missing.lifecycle.open();
      } finally {
        warn.mockRestore();
      }
      expect(missing.lifecycle.state).toEqual({ screen: "running" });
      expect(missing.supervisor.replayFiles).toEqual([undefined]);
      await missing.lifecycle.onEditorMessage({ action: "status" });
      expect(replaysPosted(missing).at(-1)).toMatchObject({ replay: null });
    });

    it("refuses a load whose scenario does not load, and leaves the project untouched", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "chat", config: listing });
      await a.lifecycle.open();
      a.missingScenarios.add(REPLAYS[0]!.file);
      shared.log.length = 0;
      const replies: unknown[] = [];
      await a.lifecycle.onEditorMessage(
        { action: "replay", replay: "bakery", backup: true, confirmed: false },
        (message) => {
          replies.push(message);
        },
      );
      expect(shared.log).toEqual(["a:fetch /host/replays/v1/bakery-0a1b.json"]);
      expect(replies).toEqual([
        {
          action: "replay-status",
          outcome: "failed",
          message: expect.stringContaining("could not be fetched"),
        },
      ]);
      expect(a.backups).toEqual([]);
      expect(a.record).toBe("chat");
      expect(a.recordReplay).toBeUndefined();
      expect(a.supervisor.starters).toEqual(["chat"]);
      expect(a.lifecycle.state).toEqual({ screen: "running" });
    });

    it("starts without the file when the record's replay belongs to another starter, or a starter is forced", async () => {
      const other = world().tab("a", { record: "chat", recordReplay: "bakery", config: listing });
      await other.lifecycle.open();
      expect(other.lifecycle.state).toEqual({ screen: "running" });
      expect(other.supervisor.replayFiles).toEqual([undefined]);
      expect(other.scenarioFetches).toEqual([]);
      const forced = world().tab("b", {
        record: "empty",
        recordReplay: "bakery",
        config: { ...listing, forceStarter: "empty" },
      });
      await forced.lifecycle.open();
      expect(forced.supervisor.starters).toEqual(["empty"]);
      expect(forced.supervisor.replayFiles).toEqual([undefined]);
      expect(forced.scenarioFetches).toEqual([]);
    });

    it("resets nothing when the runtime cannot be stopped for its backup", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "chat", config: listing });
      await a.lifecycle.open();
      a.supervisor.stopFailure = new Error("SDK client close failed");
      shared.log.length = 0;
      const replies: unknown[] = [];
      await a.lifecycle.onEditorMessage(
        { action: "replay", replay: "charts", backup: true, confirmed: false },
        (message) => {
          replies.push(message);
        },
      );
      expect(shared.log).not.toContain("a:backup");
      expect(shared.log).not.toContain("a:reset-stores");
      expect(shared.log.some((line) => line.startsWith("a:write-record"))).toBe(false);
      expect(a.record).toBe("chat");
      expect(a.recordReplay).toBeUndefined();
      expect(a.lifecycle.state).toMatchObject({
        screen: "stopped",
        diagnostic: { repair: { params: { reason: "teardown-failed" } } },
      });
      expect(replies).toEqual([
        { action: "backup-status", outcome: "failed", message: expect.any(String) },
      ]);
    });

    it("changes nothing for an unlisted replay or while a starter is forced, which lists none", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "chat", config: listing });
      await a.lifecycle.open();
      shared.log.length = 0;
      await a.lifecycle.onEditorMessage({
        action: "replay",
        replay: "melty-karts",
        backup: true,
        confirmed: false,
      });
      expect(shared.log).toEqual([]);
      const forced = world().tab("b", {
        record: "ui-demo",
        config: { ...listing, forceStarter: "ui-demo" },
      });
      await forced.lifecycle.open();
      forced.log.length = 0;
      await forced.lifecycle.onEditorMessage({
        action: "replay",
        replay: "charts",
        backup: false,
        confirmed: false,
      });
      expect(forced.log).toEqual([]);
      await forced.lifecycle.onEditorMessage({ action: "status" });
      expect(replaysPosted(forced).at(-1)).toEqual({
        action: "replays",
        replays: [],
        replay: null,
      });
    });

    it("downloads a backup first when asked, then loads", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "chat", config: listing });
      await a.lifecycle.open();
      shared.log.length = 0;
      await a.lifecycle.onEditorMessage({
        action: "replay",
        replay: "charts",
        backup: true,
        confirmed: false,
      });
      expect(shared.log).toEqual([
        "a:fetch /host/replays/v1/charts-2c3d.json",
        "a:unmount",
        "a:stop",
        "a:wait-stores",
        "a:backup",
        "a:unmount",
        "a:stop",
        "a:wait-stores",
        "a:reset-stores",
        "a:write-record ui-demo replay charts",
        "a:wait-stores",
        "a:start",
        "a:mount",
      ]);
      expect(a.backups).toEqual(["chat"]);
      expect(a.offered).toHaveLength(1);
      expect(a.states.map((state) => state.screen)).toContain("backing-up");
      await a.lifecycle.onEditorMessage({ action: "status" });
      expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false, replay: "charts" });
    });

    it("leaves the project as it was when its backup fails: it starts again unchanged and the next editor hears why", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "empty", recordReplay: "bakery", config: listing });
      await a.lifecycle.open();
      shared.log.length = 0;
      a.backupFailure = new Error("the history store could not be read");
      await a.lifecycle.onEditorMessage({
        action: "replay",
        replay: "charts",
        backup: true,
        confirmed: false,
      });
      expect(shared.log).not.toContain("a:reset-stores");
      expect(shared.log.some((line) => line.startsWith("a:write-record"))).toBe(false);
      expect(a.record).toBe("empty");
      expect(a.recordReplay).toBe("bakery");
      expect(a.supervisor.starters).toEqual(["empty", "empty"]);
      expect(a.supervisor.replayFiles.at(-1)).toEqual({
        scenario: fileOf("bakery"),
        options: { onDivergence: "continue" },
      });
      expect(a.lifecycle.state).toEqual({ screen: "running" });
      await a.lifecycle.onEditorMessage({ action: "status" });
      expect(a.posted).toContainEqual({
        action: "backup-status",
        outcome: "failed",
        message: expect.stringContaining("the history store could not be read"),
      });
      expect(
        a.posted.some((message) => (message as { action?: string }).action === "reset-done"),
      ).toBe(false);
    });
  });

  describe("a replay load in place", () => {
    const listing = { replays: REPLAYS };
    const CLIENT = `pbc1_${"c".repeat(32)}`;
    const fileOf = (name: string) => ({ scenario: REPLAYS.find((row) => row.name === name)!.file });
    /** The reboot path's steps after the load's request. */
    const REBOOT = [
      "a:unmount",
      "a:stop",
      "a:wait-stores",
      "a:reset-stores",
      "a:write-record empty replay bakery",
      "a:wait-stores",
      "a:start",
      "a:mount",
    ];
    const json = (status: number, body: unknown) => () => Response.json(body, { status });
    async function pick(
      a: Tab,
      options: { readonly confirmed?: boolean; readonly backup?: boolean } = {},
    ): Promise<unknown[]> {
      const replies: unknown[] = [];
      await a.lifecycle.onEditorMessage(
        {
          action: "replay",
          replay: "bakery",
          backup: options.backup ?? false,
          confirmed: options.confirmed ?? false,
        },
        (message) => {
          replies.push(message);
        },
        CLIENT,
      );
      return replies;
    }
    let warn: MockInstance;
    beforeEach(() => {
      warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    it("loads in the running service when the record's starter is the replay's, then writes the record", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "empty", config: listing });
      await a.lifecycle.open();
      shared.log.length = 0;
      const replies = await pick(a);
      // No stop, Reset or start; the record is written only once the service answered `loaded` (R5).
      expect(shared.log).toEqual([
        "a:fetch /host/replays/v1/bakery-0a1b.json",
        "a:request /__karst/project/replay",
        "a:write-record empty replay bakery",
      ]);
      expect(a.supervisor.requests).toEqual([
        {
          path: "/__karst/project/replay",
          client: CLIENT,
          body: {
            load: {
              file: { scenario: fileOf("bakery"), options: { onDivergence: "continue" } },
              confirmed: false,
            },
          },
        },
      ]);
      expect(replies).toEqual([{ action: "replay-status", outcome: "loaded", replay: "bakery" }]);
      expect(a.recordReplay).toBe("bakery");
      // As a replaced project, the tab's address goes to `/`; the frame stays.
      expect(a.homes).toBe(1);
      expect(a.supervisor.starters).toEqual(["empty"]);
      expect(a.lifecycle.state).toEqual({ screen: "running" });
      await a.lifecycle.onEditorMessage({ action: "status" });
      expect(a.posted).toContainEqual(
        expect.objectContaining({ action: "replays", replay: "bakery" }),
      );
      // A restart starts with the scenario, as after a load by reboot.
      await a.lifecycle.restart();
      expect(a.supervisor.replayFiles.at(-1)).toEqual({
        scenario: fileOf("bakery"),
        options: { onDivergence: "continue" },
      });
    });

    it("sends `confirmed` for a confirmed pick", async () => {
      const a = world().tab("a", { record: "empty", config: listing });
      await a.lifecycle.open();
      await pick(a, { confirmed: true });
      expect(a.supervisor.requests[0]?.body).toMatchObject({ load: { confirmed: true } });
    });

    it("takes the replace and reboot when the record cannot be written after `loaded`", async () => {
      // Without the record a reload would replay the old replay on the reset project.
      const { shared, tab: open } = world();
      const a = open("a", { record: "empty", config: listing });
      await a.lifecycle.open();
      a.writeFailure = new Error("the storage is full");
      shared.log.length = 0;
      const replies = await pick(a);
      expect(shared.log).toEqual([
        "a:fetch /host/replays/v1/bakery-0a1b.json",
        "a:request /__karst/project/replay",
        "a:write-record empty replay bakery",
        ...REBOOT,
      ]);
      expect(replies).toEqual([]);
      expect(a.recordReplay).toBe("bakery");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("the storage is full"));
      expect(a.supervisor.replayFiles.at(-1)).toEqual({
        scenario: fileOf("bakery"),
        options: { onDivergence: "continue" },
      });
    });

    it("relays `edited` to the editor and changes nothing when the pick was not confirmed", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "empty", config: listing });
      await a.lifecycle.open();
      a.supervisor.reply = json(409, {
        revision: 1,
        outcome: "refused",
        code: "KST_REPLAY_IN_PLACE_REFUSED",
        reason: "edited",
        message: "a conversation is not a replay's",
      });
      shared.log.length = 0;
      const replies = await pick(a);
      expect(replies).toEqual([{ action: "replay-status", outcome: "refused", reason: "edited" }]);
      expect(shared.log).toEqual([
        "a:fetch /host/replays/v1/bakery-0a1b.json",
        "a:request /__karst/project/replay",
      ]);
      expect(a.recordReplay).toBeUndefined();
      expect(a.homes).toBe(0);
    });

    it.each([
      [
        "a refusal",
        json(409, {
          revision: 1,
          outcome: "refused",
          code: "KST_REPLAY_IN_PLACE_REFUSED",
          reason: "busy",
          message: "a conversation is busy",
        }),
        false,
      ],
      [
        "`edited` after a confirmed pick",
        json(409, {
          revision: 1,
          outcome: "refused",
          code: "KST_REPLAY_IN_PLACE_REFUSED",
          reason: "edited",
          message: "a conversation is not a replay's",
        }),
        true,
      ],
      [
        "a failure",
        json(500, {
          revision: 1,
          outcome: "failed",
          code: "KST_REPLAY_IN_PLACE_FAILED",
          step: "restore",
          message: "the restore failed",
        }),
        false,
      ],
      [
        "a non-JSON answer",
        () => new Response("project-replay-unavailable", { status: 404 }),
        false,
      ],
      ["a `loaded` without HTTP 200", json(202, { revision: 1, outcome: "loaded" }), false],
      ["a failed request", new Error("ECONNREFUSED"), false],
    ] as const)("takes the replace and reboot on %s", async (_case, reply, confirmed) => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "empty", config: listing });
      await a.lifecycle.open();
      a.supervisor.reply = reply;
      shared.log.length = 0;
      const replies = await pick(a, { confirmed });
      expect(shared.log).toEqual([
        "a:fetch /host/replays/v1/bakery-0a1b.json",
        "a:request /__karst/project/replay",
        ...REBOOT,
      ]);
      expect(replies).toEqual([]);
      expect(a.supervisor.replayFiles.at(-1)).toEqual({
        scenario: fileOf("bakery"),
        options: { onDivergence: "continue" },
      });
      await a.lifecycle.onEditorMessage({ action: "status" });
      expect(a.posted).toContainEqual({ action: "reset-done", loginLost: false, replay: "bakery" });
    });

    it("reboots without asking the service for a replay of another starter", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "chat", config: listing });
      await a.lifecycle.open();
      shared.log.length = 0;
      await pick(a);
      expect(a.supervisor.requests).toEqual([]);
      expect(shared.log).toContain("a:reset-stores");
      expect(a.supervisor.starters).toEqual(["chat", "empty"]);
    });

    it("reboots without asking the service when no runtime runs", async () => {
      const { shared, tab: open } = world();
      const a = open("a", { record: "empty", config: listing });
      a.supervisor.startFailure = new Error("the image did not load");
      await a.lifecycle.open();
      expect(a.lifecycle.state.screen).toBe("failed");
      shared.log.length = 0;
      await pick(a);
      expect(a.supervisor.requests).toEqual([]);
      expect(shared.log).toEqual(["a:fetch /host/replays/v1/bakery-0a1b.json", ...REBOOT]);
    });

    it("reboots after a backup, which stopped the runtime", async () => {
      const a = world().tab("a", { record: "empty", config: listing });
      await a.lifecycle.open();
      await pick(a, { backup: true, confirmed: true });
      expect(a.backups).toEqual(["empty"]);
      expect(a.supervisor.requests).toEqual([]);
      expect(a.supervisor.starters).toEqual(["empty", "empty"]);
    });
  });

  it("forgets the starter it ran before a hand-off: a backup and Reset use the record when it takes back", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: "chat" });
    const b = open("b", { record: "chat" });
    await a.lifecycle.open();
    await b.lifecycle.open();
    await b.lifecycle.useHere();
    expect(a.lifecycle.state.screen).toBe("moved");
    // Meanwhile the project became ui-demo's, and a Reset was left unfinished.
    a.record = "ui-demo";
    a.marker = true;
    await a.lifecycle.useHere();
    expect(a.lifecycle.state.screen).toBe("reset-failed");
    await a.lifecycle.downloadBackup();
    expect(a.backups).toEqual(["ui-demo"]);
    a.marker = false;
    shared.log.length = 0;
    await a.lifecycle.reset();
    expect(shared.log).toContain("a:write-record ui-demo");
    expect(a.supervisor.starters.at(-1)).toBe("ui-demo");
  });

  it("keeps an offered ?starter= read during an unfinished Reset for the Reset that finishes it", async () => {
    const { shared, tab: open } = world();
    const a = open("a", { record: null, requestedStarter: "ui-demo" });
    a.marker = true;
    await a.lifecycle.open();
    expect(a.lifecycle.state.screen).toBe("reset-failed");
    a.marker = false;
    await a.lifecycle.reset();
    // It wins over defaultStarter (R2).
    expect(shared.log).toContain("a:write-record ui-demo");
    expect(a.supervisor.starters).toEqual(["ui-demo"]);
    expect(a.lifecycle.state).toEqual({ screen: "running" });
    // A later opening drops it: that opening, and the Reset after it, open defaultStarter.
    const b = world().tab("b", { record: null, requestedStarter: "ui-demo" });
    b.marker = true;
    await b.lifecycle.open();
    b.marker = false;
    await b.lifecycle.open();
    expect(b.supervisor.starters).toEqual(["chat"]);
    await b.lifecycle.reset();
    expect(b.supervisor.starters).toEqual(["chat", "chat"]);
    expect(b.lifecycle.state).toEqual({ screen: "running" });
  });

  it("exposes the forced exit only in the debug configuration", () => {
    const a = world().tab("a");
    expect(() => a.lifecycle.crashForTest()).toThrow("debug");
  });
});

const SQLITE_LOCK = "karst/sqlite/ffeeddccbbaa99887766554433221100";
const PGLITE_LOCK = "karst/pglite/00112233445566778899aabbccddeeff";
const ACCOUNT_LOCK = "karst/accounts/aabbccddeeff00112233445566778899";

/**
 * OPFS root, IndexedDB and locks for Reset. The project's store is SQLite's, as a default project
 * has; `kind: "pglite"` is a selected PGlite store, and `"both"` a project that changed kind and
 * kept the old store (KST_DATABASE_KIND_CHANGED).
 */
function storeWorld(
  options: {
    blocked?: string;
    /** A file whose creation fails, as a Reset stopped at that step. */
    createBlocked?: string;
    kind?: "sqlite" | "pglite" | "both";
    auth?: boolean;
  } = {},
) {
  const kind = options.kind ?? "sqlite";
  const auth = options.auth === true;
  const log: string[] = [];
  const history = ".host-accepted-history-0123456789abcdef0123456789abcdef";
  const sqlite = ".karst-sqlite-ffeeddccbbaa99887766554433221100";
  const pglite = ".karst-pglite-00112233445566778899aabbccddeeff";
  const accounts = ".karst-accounts-aabbccddeeff00112233445566778899";
  const entries = new Map<string, "file" | "directory">([
    [history, "directory"],
    ...(kind === "pglite" ? [] : [[sqlite, "directory"] as const]),
    ...(kind === "sqlite" ? [] : [[pglite, "directory"] as const]),
    ...(auth ? [[accounts, "directory"] as const] : []),
    [KARSTBOX_FOLDER_ROOT, "directory"],
    [".other-directory", "directory"],
    [PROJECT_RECORD, "file"],
  ]);
  /** File contents by name; a file without one reads empty. */
  const files = new Map<string, string>([
    [PROJECT_RECORD, '{"schema":"karst.browser-project.v2","starter":"chat"}\n'],
  ]);
  const databases = new Set([
    ...(kind === "pglite" ? [] : ["karst_browser_sqlite_registry_v1"]),
    ...(kind === "sqlite" ? [] : ["karst_browser_pglite_registry_v1"]),
    ...(auth ? ["karst_guest_cookies_v1"] : []),
    "unrelated",
  ]);
  // The guest cache and the image script cache (which Reset keeps).
  const cacheNames = new Set(["karst-preview-guest-0123abcd", "karst-image-scripts-v-0123abcd"]);
  const caches = {
    keys: async () => [...cacheNames],
    delete: async (name: string) => {
      log.push(`delete cache ${name}`);
      return cacheNames.delete(name);
    },
  };
  const locks = new FakeLocks();
  const storage = {
    getDirectory: async () => ({
      async *entries(): AsyncIterable<[string, { kind: "file" | "directory" }]> {
        for (const [name, kind] of entries) yield [name, { kind }];
      },
      removeEntry: async (name: string) => {
        if (!entries.has(name))
          throw Object.assign(new Error(`${name} not found`), { name: "NotFoundError" });
        if (options.blocked === name) {
          throw Object.assign(new Error(`${name} has an open access handle`), {
            name: "NoModificationAllowedError",
          });
        }
        log.push(`remove ${name}`);
        entries.delete(name);
      },
      getFileHandle: async (name: string, create?: { create?: boolean }) => {
        if (create?.create === true) {
          if (options.createBlocked === name) throw new Error(`${name} could not be created`);
          log.push(`create ${name}`);
          entries.set(name, "file");
        } else if (!entries.has(name))
          throw Object.assign(new Error(`${name} not found`), { name: "NotFoundError" });
        return {
          getFile: async () => ({ text: async () => files.get(name) ?? "" }),
          // As OPFS: the file changes only when the stream closes.
          createWritable: async () => {
            let written = "";
            return {
              write: async (data: string) => {
                written += data;
              },
              close: async () => {
                log.push(`write ${name}`);
                files.set(name, written);
              },
            };
          },
        };
      },
    }),
  };
  const indexedDB = {
    databases: async () => [...databases].map((name) => ({ name })),
    deleteDatabase(name: string) {
      const request = {
        result: undefined,
        error: undefined,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };
      setTimeout(() => {
        if (options.blocked === name) {
          request.onblocked?.();
          return;
        }
        log.push(`delete ${name}`);
        databases.delete(name);
        request.onsuccess?.();
      }, 0);
      return request;
    },
  };
  let foldersResult: Record<string, { removed: number } | { removed: "all"; keepLost: boolean }> = {
    pi: { removed: 3 },
    outcomes: { removed: 2 },
  };
  const resetFolders = async () => {
    log.push("folders");
    return foldersResult;
  };
  return {
    log,
    history,
    sqlite,
    pglite,
    accounts,
    entries,
    files,
    databases,
    cacheNames,
    locks,
    storage,
    indexedDB,
    caches,
    resetFolders,
    setFolders: (value: typeof foldersResult) => {
      foldersResult = value;
    },
  };
}

describe("reset stores", () => {
  it("keeps the login, the saved Karst keys, Pi settings and the launch preference (decision 7)", () => {
    expect(KARSTBOX_RESET_KEEP).toEqual({
      pi: [
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/karst-keys.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/agent-provider.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/classifier.json`,
      ],
      outcomes: [],
      conversations: [],
      "node-modules": [],
      "library-extensions": [],
      secrets: [],
    });
  });

  it("deletes SQLite, then PGlite, then accounts, then the registries and cookies, then history, then the guest cache, then the folders, and nothing else", async () => {
    const stores = storeWorld({ kind: "both", auth: true });
    expect(await resetStores(stores)).toEqual({
      folders: { pi: { removed: 3 }, outcomes: { removed: 2 } },
      loginLost: false,
    });
    // The reset-pending marker is written before the first deletion and removed after the last.
    expect(stores.log).toEqual([
      `create ${RESET_MARKER}`,
      `remove ${stores.sqlite}`,
      `remove ${stores.pglite}`,
      `remove ${stores.accounts}`,
      "delete karst_browser_sqlite_registry_v1",
      "delete karst_browser_pglite_registry_v1",
      "delete karst_guest_cookies_v1",
      `remove ${stores.history}`,
      "delete cache karst-preview-guest-0123abcd",
      "folders",
      // The project record goes after the folders and before the marker (R4).
      `remove ${PROJECT_RECORD}`,
      `remove ${RESET_MARKER}`,
    ]);
    expect(await resetPending(stores)).toBe(false);
    expect(await readProjectRecord(stores)).toBeNull();
    expect([...stores.entries.keys()]).toEqual([KARSTBOX_FOLDER_ROOT, ".other-directory"]);
    expect([...stores.databases]).toEqual(["unrelated"]);
    expect([...stores.cacheNames]).toEqual(["karst-image-scripts-v-0123abcd"]);
    expect(stores.locks.holders.size).toBe(0);
  });

  it("deletes nothing when the reset marker cannot be written", async () => {
    const stores = storeWorld({ createBlocked: RESET_MARKER });
    await expect(resetStores(stores)).rejects.toMatchObject({ params: { reason: "reset-failed" } });
    expect(stores.log).toEqual([]);
    expect(stores.entries.has(stores.history)).toBe(true);
    expect(stores.entries.has(stores.sqlite)).toBe(true);
    // No marker: the next visit opens the project as it was.
    expect(await resetPending(stores)).toBe(false);
  });

  it("leaves no store of the project's one kind", async () => {
    for (const kind of ["sqlite", "pglite"] as const) {
      const stores = storeWorld({ kind });
      await resetStores(stores);
      expect(stores.log).toEqual([
        `create ${RESET_MARKER}`,
        `remove ${kind === "sqlite" ? stores.sqlite : stores.pglite}`,
        `delete karst_browser_${kind}_registry_v1`,
        `remove ${stores.history}`,
        "delete cache karst-preview-guest-0123abcd",
        "folders",
        `remove ${PROJECT_RECORD}`,
        `remove ${RESET_MARKER}`,
      ]);
      expect([...stores.entries.keys()]).toEqual([KARSTBOX_FOLDER_ROOT, ".other-directory"]);
      expect([...stores.databases]).toEqual(["unrelated"]);
    }
  });

  it("completes when the guest cache cannot be listed or deleted", async () => {
    for (const caches of [
      { keys: () => Promise.reject(new Error("unavailable")), delete: async () => true },
      {
        keys: async () => ["karst-preview-guest-0123abcd"],
        delete: () => Promise.reject(new Error("unavailable")),
      },
    ]) {
      const stores = { ...storeWorld(), caches };
      await resetStores(stores);
      expect(stores.log.at(-1)).toBe(`remove ${RESET_MARKER}`);
    }
  });

  it("reports loginLost when the .pi folder was deleted whole", async () => {
    const stores = storeWorld();
    stores.setFolders({ pi: { removed: "all", keepLost: true }, outcomes: { removed: 0 } });
    expect((await resetStores(stores)).loginLost).toBe(true);
    const outcomesOnly = storeWorld();
    outcomesOnly.setFolders({ pi: { removed: 1 }, outcomes: { removed: "all", keepLost: false } });
    expect((await resetStores(outcomesOnly)).loginLost).toBe(false);
  });

  it("deletes nothing while a runtime holds a store", async () => {
    const cases: Array<[string, string, string]> = [
      [
        "karst/accepted-history/0123456789abcdef0123456789abcdef",
        "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT",
        "accepted-history",
      ],
      [SQLITE_LOCK, "KST_BROWSER_RUNTIME_DATABASE_LOCKED", "browser-sqlite"],
      [PGLITE_LOCK, "KST_BROWSER_RUNTIME_DATABASE_LOCKED", "browser-pglite"],
      [ACCOUNT_LOCK, "KST_BROWSER_RUNTIME_DATABASE_LOCKED", "browser-accounts"],
      [
        `${FOLDER_LOCK_PREFIX}${KARSTBOX_FOLDER_ROOT}/pi`,
        "KST_STORAGE_FOLDER_UNAVAILABLE",
        "storage-folder",
      ],
    ];
    for (const [lock, code, component] of cases) {
      const stores = storeWorld({ kind: "both", auth: true });
      const release = stores.locks.hold(lock);
      await expect(resetStores(stores)).rejects.toMatchObject({ code, params: { component } });
      expect(stores.log).toEqual([]);
      release();
    }
  });

  it("reads nothing for a backup while a runtime holds a store, releasing every lock it took", async () => {
    for (const lock of [ACCOUNT_LOCK, `${FOLDER_LOCK_PREFIX}${KARSTBOX_FOLDER_ROOT}/pi`]) {
      const stores = storeWorld({ kind: "both", auth: true });
      const release = stores.locks.hold(lock);
      const backupFolders = vi.fn();
      await expect(
        buildProjectBackup({
          holdStores: () => holdProjectStores(stores, backupFailure),
          indexedDB: {} as IDBFactory,
          backupFolders,
          zipSync: vi.fn(),
          context: { imageVersion: "v", starter: null, now: () => new Date(0) },
        }),
      ).rejects.toMatchObject({
        code:
          lock === ACCOUNT_LOCK
            ? "KST_BROWSER_RUNTIME_DATABASE_LOCKED"
            : "KST_STORAGE_FOLDER_UNAVAILABLE",
      });
      expect(backupFolders).not.toHaveBeenCalled();
      expect([...stores.locks.holders]).toEqual([lock]);
      release();
    }
  });

  it("releases a backup's locks when a read fails", async () => {
    const stores = storeWorld();
    await expect(
      buildProjectBackup({
        holdStores: () => holdProjectStores(stores, backupFailure),
        indexedDB: { databases: async () => [] } as unknown as IDBFactory,
        backupFolders: () => Promise.reject(new Error("folder Worker failed")),
        zipSync: vi.fn(),
        context: { imageVersion: "v", starter: null, now: () => new Date(0) },
      }),
    ).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "backup-failed" },
    });
    expect(stores.locks.holders.size).toBe(0);
  });

  it("refuses with KST_BROWSER_RUNTIME_SUPERVISOR_FAILED reset-failed when a deletion cannot complete", async () => {
    const stores = storeWorld({ blocked: ".karst-sqlite-ffeeddccbbaa99887766554433221100" });
    await expect(resetStores(stores)).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { component: "browser-runtime-supervisor", reason: "reset-failed" },
    });
    expect(stores.log).not.toContain("folders");
    expect(stores.locks.holders.size).toBe(0);
    // The marker stays, so no runtime starts on the partly deleted project.
    expect(await resetPending(stores)).toBe(true);
  });

  it("reads and writes the project record whole, and refuses one it cannot read as a record", async () => {
    const stores = storeWorld();
    expect(await readProjectRecord(stores)).toEqual({ starter: "chat" });
    await writeProjectRecord(stores, { starter: "ui-demo" });
    expect(stores.files.get(PROJECT_RECORD)).toBe(
      '{"schema":"karst.browser-project.v2","starter":"ui-demo"}\n',
    );
    expect(await readProjectRecord(stores)).toEqual({ starter: "ui-demo" });
    // A loaded replay's project records the replay beside its starter.
    await writeProjectRecord(stores, { starter: "empty", replay: "bakery" });
    expect(stores.files.get(PROJECT_RECORD)).toBe(
      '{"schema":"karst.browser-project.v2","starter":"empty","replay":"bakery"}\n',
    );
    expect(await readProjectRecord(stores)).toEqual({ starter: "empty", replay: "bakery" });
    stores.entries.delete(PROJECT_RECORD);
    expect(await readProjectRecord(stores)).toBeNull();
    stores.entries.set(PROJECT_RECORD, "file");
    const unreadable = {
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "starter-record-unreadable" },
    };
    for (const text of [
      "",
      "{",
      "[]",
      // An earlier schema refuses; it is not migrated (D17).
      '{"schema":"karst.browser-project.v1","starter":"chat"}',
      '{"schema":"karst.browser-project.v3","starter":"chat"}',
      '{"schema":"karst.browser-project.v2","starter":"Chat"}',
      '{"schema":"karst.browser-project.v2","starter":"chat","extra":1}',
      '{"schema":"karst.browser-project.v2","starter":"chat","replay":"bakery","extra":1}',
      '{"schema":"karst.browser-project.v2","starter":"chat","replay":""}',
      '{"schema":"karst.browser-project.v2","starter":"chat","replay":null}',
      '{"schema":"karst.browser-project.v2","replay":"bakery"}',
      '{"schema":"karst.browser-project.v2"}',
    ]) {
      stores.files.set(PROJECT_RECORD, text);
      await expect(readProjectRecord(stores)).rejects.toMatchObject(unreadable);
    }
    const denied = {
      getDirectory: async () => ({
        getFileHandle: async () => {
          throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
        },
      }),
    };
    await expect(readProjectRecord({ storage: denied as never })).rejects.toMatchObject(unreadable);
  });

  it("reads the reset-pending marker: absent, present, unreadable, storage unavailable", async () => {
    const stores = storeWorld();
    expect(await resetPending(stores)).toBe(false);
    // A marker written by the old page must still block startup after the rename.
    stores.entries.set(".host-karstbox-reset-pending", "file");
    expect(await resetPending(stores)).toBe(true);
    const unreadable = {
      getDirectory: async () => ({
        getFileHandle: async () => {
          throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
        },
      }),
    };
    expect(await resetPending({ storage: unreadable as never })).toBe(true);
    const unavailable = {
      getDirectory: async () => {
        throw new Error("no OPFS");
      },
    };
    expect(await resetPending({ storage: unavailable as never })).toBe(false);
  });

  it("waits for a stopped runtime's store locks, and not for other locks", async () => {
    const locks = new FakeLocks();
    const releaseHistory = locks.hold("karst/accepted-history/0123456789abcdef0123456789abcdef");
    const releaseRuntime = locks.hold(KARSTBOX_RUNTIME_LOCK);
    setTimeout(releaseHistory, 20);
    expect(await waitForStoreLocks({ locks, timeoutMs: 2_000 })).toEqual([]);
    const stuck = locks.hold(PGLITE_LOCK);
    const stuckSqlite = locks.hold(SQLITE_LOCK);
    expect((await waitForStoreLocks({ locks, timeoutMs: 30 })).sort()).toEqual([
      PGLITE_LOCK,
      SQLITE_LOCK,
    ]);
    stuck();
    stuckSqlite();
    releaseRuntime();
  });

  it("waits for a mutation lease held with no store lock, and says when it stays held", async () => {
    const lease = "karst/mutation-lease//workspace";
    const locks = new FakeLocks();
    const release = locks.hold(lease);
    setTimeout(release, 20);
    expect(await waitForStoreLocks({ locks, timeoutMs: 2_000 })).toEqual([]);
    expect(locks.holders.has(lease)).toBe(false);
    const stuck = locks.hold(lease);
    expect(await waitForStoreLocks({ locks, timeoutMs: 30 })).toEqual([lease]);
    stuck();
  });
});

describe("diagnostics of a failed start", () => {
  it("shows the service process's own code and stderr line", () => {
    const error = Object.assign(
      new Error("KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: browser runtime supervisor process-exit"),
      {
        code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
        cause: { exitCode: 1, reason: "exit", code: "KST_HISTORY_LOCATION_NOT_EMPTY" },
      },
    );
    expect(
      diagnosticOf(
        error,
        "boot\nKST_HISTORY_LOCATION_NOT_EMPTY: project history initialization refused [fault=system]\n",
      ),
    ).toEqual({
      code: "KST_HISTORY_LOCATION_NOT_EMPTY",
      message:
        "KST_HISTORY_LOCATION_NOT_EMPTY: project history initialization refused [fault=system]",
    });
    expect(diagnosticOf(new Error("plain"))).toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
    });
  });
});

describe("the page's Karst key link", () => {
  const HREFS = [
    "https://karstbox.dev/#karst-key=sk-or-v1-abc",
    "https://karstbox.dev/app?x=1#top&karst-key=sk-or-v1-abc&tab=2",
    "https://karstbox.dev/#top",
    "https://karstbox.dev/?karst-key=sk-or-v1-abc",
    "https://karstbox.dev/#karst-key=%E0%A4%A",
    "https://karstbox.dev/#karst-key=&karst-key=x",
    "https://karstbox.dev/",
  ];

  it("reads and builds links exactly as @karst/chat's karstKeyFromLink and karstKeyLink", () => {
    for (const href of HREFS)
      expect(pageKarstKeyFromLink(href), href).toEqual(karstKeyFromLink(href));
    for (const base of [
      "https://karstbox.dev/",
      "https://karstbox.dev/#top",
      "https://karstbox.dev/#",
    ])
      expect(pageKarstKeyLink(base, "sk-or-v1-a b"), base).toBe(karstKeyLink(base, "sk-or-v1-a b"));
  });

  it("takes the key out of the page's address and returns it, so only the frame's address carries it", () => {
    const replaced: string[] = [];
    const history = {
      state: { kept: true },
      replaceState: (state: unknown, _unused: string, url?: string | URL | null) => {
        expect(state).toEqual({ kept: true });
        replaced.push(String(url));
      },
    };
    expect(
      takePageKarstKey({ href: "https://karstbox.dev/#top&karst-key=sk-or-v1-abc" }, history),
    ).toBe("sk-or-v1-abc");
    expect(replaced).toEqual(["https://karstbox.dev/#top"]);
    expect(takePageKarstKey({ href: "https://karstbox.dev/#karst-key=" }, history)).toBeUndefined();
    expect(takePageKarstKey({ href: "https://karstbox.dev/" }, history)).toBeUndefined();
    expect(replaced).toHaveLength(2);
    // The frame's address: the preview route plus the key, which the frame's shell bootstrap takes.
    const frame = pageKarstKeyLink("https://preview.karstbox.dev/#top", "sk-or-v1-abc");
    expect(karstKeyFromLink(frame)).toEqual({
      key: "sk-or-v1-abc",
      href: "https://preview.karstbox.dev/#top",
    });
  });

  it("keeps a link opened in the same page from the route sync and reloads the page for it", () => {
    const target = new EventTarget();
    const window = {
      location: { href: "https://karstbox.dev/#top", reload: vi.fn() },
      history: { state: null, replaceState: vi.fn() },
      addEventListener: target.addEventListener.bind(target),
    };
    reloadOnPageKarstKeyLink(window as unknown as Window);
    const mirrored: string[] = [];
    target.addEventListener("popstate", () => mirrored.push(window.location.href));
    target.addEventListener("hashchange", () => mirrored.push(window.location.href));
    target.dispatchEvent(new Event("hashchange"));
    window.location.href = "https://karstbox.dev/#karst-key=sk-or-v1-abc";
    target.dispatchEvent(new Event("popstate"));
    target.dispatchEvent(new Event("hashchange"));
    expect(mirrored).toEqual(["https://karstbox.dev/#top"]);
    expect(window.location.reload).toHaveBeenCalled();
    window.location.href = "https://karstbox.dev/#karst-key=";
    target.dispatchEvent(new Event("hashchange"));
    expect(window.history.replaceState).toHaveBeenCalledWith(null, "", "https://karstbox.dev/");
  });
});
