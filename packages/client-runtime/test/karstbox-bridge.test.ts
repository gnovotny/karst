// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  announceFirstAcceptedChange,
  announceFirstDelivery,
  createKarstboxBridge,
  readKarstboxPageOrigin,
  whenFirstDeliveryEnds,
  whenHelmMayRender,
  type KarstboxBridgeWindow,
} from "../src/karstbox-bridge";

const CLIENT = `pbc1_${"a".repeat(32)}`;
const BINDING = { generation: "g1", browserClientId: CLIENT };
const PAGE = "https://page.example.test";

function fakeWindow(autoBind = true) {
  let handler: ((event: MessageEvent) => void) | undefined;
  const parent = {
    postMessage: vi.fn((data: { action: string }, _targetOrigin: string) => {
      if (!autoBind) return;
      if (data.action === "hello")
        handler?.({
          source: parent,
          origin: PAGE,
          data: {
            type: "host-karstbox",
            action: "challenge",
            generation: "g1",
            browserClientId: CLIENT,
          },
        } as unknown as MessageEvent);
      if (data.action === "ready")
        handler?.({
          source: parent,
          origin: PAGE,
          data: { type: "host-karstbox", action: "bound", ...BINDING },
        } as unknown as MessageEvent);
    }),
  };
  const win: KarstboxBridgeWindow = {
    parent,
    addEventListener: (_type, listener) => {
      handler = listener;
    },
    removeEventListener: () => {
      handler = undefined;
    },
  };
  const deliver = (init: { source: unknown; origin: string; data: unknown }): void =>
    handler?.({
      ...init,
      data:
        init.data !== null && typeof init.data === "object"
          ? { ...BINDING, ...init.data }
          : init.data,
    } as unknown as MessageEvent);
  return { win, parent, deliver, listening: () => handler !== undefined };
}

describe("karstbox bridge", () => {
  test("posts to the exact page origin, never a wildcard", () => {
    const { win, parent } = fakeWindow();
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    bridge.exportProject();
    bridge.exportProject("sqlite");
    bridge.post("reset");
    bridge.post("restart");
    bridge.post("backup");
    bridge.setTelemetry(false);
    expect(parent.postMessage.mock.calls.slice(2)).toEqual([
      [{ ...BINDING, type: "host-karstbox", action: "status" }, PAGE],
      [{ ...BINDING, type: "host-karstbox", action: "export" }, PAGE],
      [{ ...BINDING, type: "host-karstbox", action: "export", database: "sqlite" }, PAGE],
      [{ ...BINDING, type: "host-karstbox", action: "reset" }, PAGE],
      [{ ...BINDING, type: "host-karstbox", action: "restart" }, PAGE],
      [{ ...BINDING, type: "host-karstbox", action: "backup" }, PAGE],
      [{ ...BINDING, type: "host-karstbox", action: "telemetry", enabled: false }, PAGE],
    ]);
    expect(parent.postMessage.mock.calls.some((call) => call[1] === "*")).toBe(false);
  });

  test("accepts page messages only from window.parent at the page origin", () => {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    const seen = vi.fn();
    bridge.subscribe(seen);
    const reports = vi.fn();
    bridge.onReport(reports);
    deliver({
      source: parent,
      origin: "https://evil.example.test",
      data: { type: "host-karstbox", action: "persist-status", persisted: true },
    });
    deliver({
      source: {},
      origin: PAGE,
      data: { type: "host-karstbox", action: "persist-status", persisted: true },
    });
    deliver({
      source: null,
      origin: PAGE,
      data: { type: "host-karstbox", action: "telemetry-status", enabled: true },
    });
    expect(seen).not.toHaveBeenCalled();
    expect(bridge.state()).toEqual({
      persisted: null,
      telemetry: null,
      starters: null,
      replays: null,
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "persist-status", persisted: false },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "telemetry-status", enabled: true },
    });
    deliver({
      source: {},
      origin: PAGE,
      data: { type: "host-karstbox", action: "restarted", crashed: true },
    });
    expect(reports).not.toHaveBeenCalled();
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "restarted", crashed: true },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "reset-done", loginLost: false },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "reset-done", loginLost: false, replay: "bakery" },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "backup-status", outcome: "downloaded" },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "backup-status", outcome: "failed", message: "m" },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "replay-status", outcome: "failed", message: "r" },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "replay-status", outcome: "loaded", replay: "bakery" },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: {
        type: "host-karstbox",
        action: "replay-status",
        outcome: "refused",
        reason: "edited",
      },
    });
    expect(bridge.state()).toEqual({
      persisted: false,
      telemetry: true,
      starters: null,
      replays: null,
    });
    expect(reports.mock.calls).toEqual([
      [{ action: "restarted", crashed: true }],
      [{ action: "reset-done", loginLost: false }],
      [{ action: "reset-done", loginLost: false, replay: "bakery" }],
      [{ action: "backup-status", outcome: "downloaded" }],
      [{ action: "backup-status", outcome: "failed", message: "m" }],
      [{ action: "replay-status", outcome: "failed", message: "r" }],
      [{ action: "replay-status", outcome: "loaded", replay: "bakery" }],
      [{ action: "replay-status", outcome: "refused", reason: "edited" }],
    ]);
  });

  test("ignores malformed and unknown page messages", () => {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    const reports = vi.fn();
    bridge.onReport(reports);
    for (const data of [
      null,
      "x",
      { action: "restarted", crashed: true },
      { type: "host-karstbox", action: "persist-status", persisted: "yes" },
      { type: "host-karstbox", action: "export" },
      { type: "host-karstbox", action: "telemetry-status" },
      { type: "host-karstbox", action: "restarted" },
      { type: "host-karstbox", action: "reset-done", loginLost: "no" },
      { type: "host-karstbox", action: "reset-done", loginLost: false, replay: "" },
      { type: "host-karstbox", action: "reset-done", loginLost: false, replay: 1 },
      { type: "host-karstbox", action: "export-status", outcome: "failed" },
      { type: "host-karstbox", action: "backup-status", outcome: "failed" },
      { type: "host-karstbox", action: "replay-status", outcome: "failed" },
      { type: "host-karstbox", action: "replay-status", outcome: "downloaded", message: "x" },
      { type: "host-karstbox", action: "replay-status", outcome: "loaded" },
      { type: "host-karstbox", action: "replay-status", outcome: "loaded", replay: "" },
      { type: "host-karstbox", action: "replay-status", outcome: "refused", reason: "busy" },
      { type: "host-karstbox", action: "replay-status", outcome: "refused" },
      // Download app runs only on a running service: no boot to interrupt, no retry outcome.
      { type: "host-karstbox", action: "export-status", outcome: "interrupted", message: "x" },
    ]) {
      deliver({ source: parent, origin: PAGE, data });
    }
    expect(reports).not.toHaveBeenCalled();
    expect(bridge.state()).toEqual({
      persisted: null,
      telemetry: null,
      starters: null,
      replays: null,
    });
  });

  test("controls wait for the current handshake; stale page status cannot reset current state", () => {
    const { win, parent, deliver } = fakeWindow(false);
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    bridge.post("reset");
    expect(parent.postMessage.mock.calls).toEqual([
      [{ type: "host-karstbox", action: "hello", browserClientId: CLIENT }, PAGE],
    ]);
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "challenge", generation: "g2" },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "bound", generation: "g2" },
    });
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      { type: "host-karstbox", action: "reset", generation: "g2", browserClientId: CLIENT },
      PAGE,
    );
    deliver({
      source: parent,
      origin: PAGE,
      data: {
        type: "host-karstbox",
        action: "telemetry-status",
        generation: "g2",
        enabled: true,
      },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: {
        type: "host-karstbox",
        action: "telemetry-status",
        generation: "g1",
        enabled: false,
      },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: {
        type: "host-karstbox",
        action: "persist-status",
        generation: "g2",
        browserClientId: `pbc1_${"b".repeat(32)}`,
        persisted: false,
      },
    });
    expect(bridge.state()).toEqual({
      persisted: null,
      telemetry: true,
      starters: null,
      replays: null,
    });
  });

  test("echoes a load challenge so a late editor can bind without trusting queued hello messages", () => {
    const { win, parent, deliver } = fakeWindow(false);
    createKarstboxBridge({ window: win, pageOrigin: PAGE, browserClientId: CLIENT });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "hello-required", helloToken: "load-b" },
    });
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      {
        type: "host-karstbox",
        action: "hello",
        browserClientId: CLIENT,
        helloToken: "load-b",
      },
      PAGE,
    );
  });

  test("dispose stops listening", () => {
    const { win, listening } = fakeWindow();
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    expect(listening()).toBe(true);
    bridge.dispose();
    expect(listening()).toBe(false);
  });

  test("an unframed editor posts nothing", () => {
    const post = vi.fn();
    const win = {
      addEventListener() {},
      removeEventListener() {},
      get parent() {
        return win;
      },
      postMessage: post,
    } as unknown as KarstboxBridgeWindow;
    createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    }).exportProject();
    expect(post).not.toHaveBeenCalled();
  });
});

describe("starters", () => {
  const OFFERED = [
    { name: "chat", title: "Chat", description: "A chat." },
    { name: "empty", title: "Empty", description: "Nothing yet." },
    { name: "melty-karts", title: "Melty Karts", description: "Heavy: WebGPU or WebGL2." },
  ];
  const starters = (fields: object = {}) => ({
    type: "host-karstbox",
    action: "starters",
    starters: OFFERED,
    starter: "chat",
    ...fields,
  });
  function bound() {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    return {
      bridge,
      parent,
      page: (data: object) => deliver({ source: parent, origin: PAGE, data }),
    };
  }

  test("the page's starters and recorded starter reach the state", () => {
    const { bridge, page } = bound();
    page(starters());
    expect(bridge.state().starters).toEqual({ offered: OFFERED, starter: "chat" });
  });

  test("rejects a malformed starters report", () => {
    const { bridge, page } = bound();
    for (const fields of [
      { starters: [] },
      { starters: "chat" },
      { starters: [{ name: "chat", title: "Chat" }] },
      { starters: [{ name: "", title: "Chat", description: "" }] },
      { starters: [OFFERED[0], OFFERED[0]] },
      { starter: "ui-demo" },
      { starter: undefined },
    ])
      page(starters(fields));
    expect(bridge.state().starters).toBeNull();
  });

  test("switchStarter posts switch with the starter's name", () => {
    const { bridge, parent } = bound();
    bridge.switchStarter("empty");
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      { ...BINDING, type: "host-karstbox", action: "switch", starter: "empty" },
      PAGE,
    );
  });
});

describe("first accepted change", () => {
  type Status = { latest: { acceptedRevisionId: string; acceptedRecordId: string } | null };
  const revision = (n: number): Status => ({
    latest: { acceptedRevisionId: `r${String(n)}`, acceptedRecordId: `c${String(n)}` },
  });
  function source() {
    let listener: ((status: Status) => void) | undefined;
    return {
      source: {
        subscribe(next: (status: Status) => void) {
          listener = next;
          return () => {
            listener = undefined;
          };
        },
      },
      emit: (status: Status) => listener?.(status),
      active: () => listener !== undefined,
    };
  }

  test("fires once, only for a revision newer than the first one observed", () => {
    const { source: s, emit, active } = source();
    const post = vi.fn();
    announceFirstAcceptedChange(s, { post });
    emit(revision(1));
    emit(revision(1));
    expect(post).not.toHaveBeenCalled();
    emit(revision(2));
    emit(revision(3));
    expect(post.mock.calls).toEqual([["accepted"]]);
    expect(active()).toBe(false);
  });

  describe("a first status read after the first delivery", () => {
    const selector = (n: number) => ({
      acceptedRevisionId: `r${String(n)}`,
      acceptedRecordId: `c${String(n)}`,
    });
    const status = (latest: number, served: number, versionId: string) => ({
      latest: selector(latest),
      served: { selector: selector(served), versionId },
    });
    function first(value: ReturnType<typeof status>) {
      let listener: ((status: Status) => void) | undefined;
      const post = vi.fn();
      announceFirstAcceptedChange(
        {
          subscribe(next) {
            listener = next;
            next(value);
            return () => {
              listener = undefined;
            };
          },
        },
        { post },
        "v1",
      );
      return { post, active: () => listener !== undefined };
    }

    test("a reload's head, served as the delivered release, does not count", () => {
      expect(first(status(1, 1, "v1")).post).not.toHaveBeenCalled();
    });

    test("a change promoted before Settings mounted counts", () => {
      const { post, active } = first(status(2, 2, "v2"));
      expect(post.mock.calls).toEqual([["accepted"]]);
      expect(active()).toBe(false);
    });

    test("a change accepted and not yet served counts", () => {
      expect(first(status(2, 1, "v1")).post.mock.calls).toEqual([["accepted"]]);
    });
  });

  test("a project that starts empty announces its first revision", () => {
    const { source: s, emit } = source();
    const post = vi.fn();
    announceFirstAcceptedChange(s, { post });
    emit({ latest: null });
    emit({ latest: null });
    emit(revision(1));
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe("a report that arrives before Settings mounts", () => {
  test("waits for the first listener and reaches it once", async () => {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "restarted", crashed: true },
    });
    const heard: unknown[] = [];
    bridge.onReport((report) => heard.push(report));
    // Not within the mount that subscribes.
    expect(heard).toEqual([]);
    await Promise.resolve();
    expect(heard).toEqual([{ action: "restarted", crashed: true }]);
    bridge.onReport((report) => heard.push(report));
    await Promise.resolve();
    expect(heard).toHaveLength(1);
    bridge.dispose();
  });

  test("a live listener (replay mode's) neither takes it nor stops it waiting for Settings", async () => {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    const report = (data: Record<string, unknown>): void =>
      deliver({ source: parent, origin: PAGE, data: { type: "host-karstbox", ...data } });
    report({ action: "restarted", crashed: true });
    const live: unknown[] = [];
    bridge.onReport((sent) => live.push(sent), { held: false });
    await Promise.resolve();
    // One that arrives while only the live listener hears also waits for Settings.
    report({ action: "reset-done", loginLost: false });
    expect(live).toEqual([{ action: "reset-done", loginLost: false }]);
    const settings: unknown[] = [];
    bridge.onReport((sent) => settings.push(sent));
    await Promise.resolve();
    expect(settings).toEqual([
      { action: "restarted", crashed: true },
      { action: "reset-done", loginLost: false },
    ]);
    expect(live).toHaveLength(1);
    bridge.dispose();
  });
});

describe("resource samples", () => {
  const SAMPLE = {
    at: 1_000,
    runtime: "karstbox",
    machine: { pressure: { value: "fair", at: 990 } },
    heapLimitBytes: { value: 4_395_630_592, at: 1_000 },
    processes: [
      { key: "g1:p1.t1", kind: "thread", label: "Authoring", memoryBytes: { value: 5, at: 900 } },
      { key: "page", kind: "page", label: "Page", memoryBytes: { missing: "measuring" } },
    ],
  };
  const subscriptions = (parent: { postMessage: { mock: { calls: unknown[][] } } }) =>
    parent.postMessage.mock.calls
      .map(([data]) => data as { action: string; subscribe?: string })
      .filter((data) => data.action === "resources")
      .map((data) => data.subscribe);

  test("asks the page for the widest watched mode, again at each binding, and off once nothing watches", () => {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({ window: win, pageOrigin: PAGE, browserClientId: CLIENT });
    const footer = bridge.watchResources("footer", () => {});
    const tab = bridge.watchResources("tab", () => {});
    expect(subscriptions(parent)).toEqual(["footer", "tab"]);
    // The page reloads its frame binding (a new challenge): it holds no subscription until asked.
    deliver({
      source: parent,
      origin: PAGE,
      data: {
        type: "host-karstbox",
        action: "challenge",
        generation: "g2",
        browserClientId: CLIENT,
      },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "bound", generation: "g2", browserClientId: CLIENT },
    });
    expect(subscriptions(parent)).toEqual(["footer", "tab", "tab"]);
    tab();
    tab();
    footer();
    expect(subscriptions(parent)).toEqual(["footer", "tab", "tab", "footer", "off"]);
    bridge.dispose();
  });

  test("hands well-formed samples to every watcher and drops a malformed one", () => {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({ window: win, pageOrigin: PAGE, browserClientId: CLIENT });
    const heard: unknown[] = [];
    bridge.watchResources("footer", (sample) => heard.push(sample));
    for (const sample of [
      SAMPLE,
      { ...SAMPLE, processes: [{ ...SAMPLE.processes[0], memoryBytes: { value: -1, at: 1 } }] },
      { ...SAMPLE, processes: [{ ...SAMPLE.processes[0], memoryBytes: { missing: "zero" } }] },
      { ...SAMPLE, machine: { pressure: { value: "hot", at: 1 } } },
      { ...SAMPLE, machine: {} },
      { ...SAMPLE, heapLimitBytes: undefined },
      // A zero limit would put every row past 75 % of it.
      { ...SAMPLE, heapLimitBytes: { value: 0, at: 1 } },
      // Only the karstbox page's shape is accepted: no other runtime and no other figures.
      { ...SAMPLE, runtime: "node" },
      { ...SAMPLE, cpuPercent: { value: 3, at: 1 } },
      { ...SAMPLE, machine: { ...SAMPLE.machine, cpuPercent: { value: 3, at: 1 } } },
      { ...SAMPLE, processes: [{ ...SAMPLE.processes[0], lateMs: { value: 2, at: 1 } }] },
    ])
      deliver({
        source: parent,
        origin: PAGE,
        data: { type: "host-karstbox", action: "resources", sample },
      });
    const notReported = { ...SAMPLE, heapLimitBytes: { missing: "not-reported" } };
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "resources", sample: notReported },
    });
    expect(heard).toEqual([SAMPLE, notReported]);
    bridge.dispose();
  });

  test("takes a row's lateness, a value or a bound or a reason, and drops a malformed one", () => {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({ window: win, pageOrigin: PAGE, browserClientId: CLIENT });
    const heard: unknown[] = [];
    bridge.watchResources("tab", (sample) => heard.push(sample));
    const withLate = (late: unknown) => ({
      ...SAMPLE,
      processes: [{ ...SAMPLE.processes[0], late }, SAMPLE.processes[1]],
    });
    const good = [
      withLate({ value: { ms: 12, atLeast: false }, at: 950 }),
      withLate({ value: { ms: 3_050, atLeast: true }, at: 1_000 }),
      withLate({ missing: "measuring" }),
      withLate({ missing: "not-reported" }),
    ];
    const bad = [
      withLate({ value: 12, at: 950 }),
      withLate({ value: { ms: -1, atLeast: false }, at: 950 }),
      withLate({ value: { ms: 12 }, at: 950 }),
      withLate({ value: { ms: 12, atLeast: "yes" }, at: 950 }),
      withLate({ value: { ms: 12, atLeast: false, worst: 3 }, at: 950 }),
      withLate({ value: { ms: 12, atLeast: false } }),
      withLate(null),
    ];
    for (const sample of [...good, ...bad])
      deliver({
        source: parent,
        origin: PAGE,
        data: { type: "host-karstbox", action: "resources", sample },
      });
    expect(heard).toEqual(good);
    bridge.dispose();
  });
});

describe("the wait for the first delivery", () => {
  const root = document.documentElement;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const paint = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
  afterEach(() => {
    root.removeAttribute("data-karstbox");
    root.removeAttribute("data-project-delivery");
    vi.unstubAllGlobals();
  });

  test("runs at once on another document and on a marked one, with no paint wait", () => {
    const run = vi.fn();
    whenHelmMayRender(document, run);
    expect(run).toHaveBeenCalledOnce();
    root.setAttribute("data-karstbox", PAGE);
    root.setAttribute("data-project-delivery", "held");
    whenHelmMayRender(document, run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  test("ends at the mark, then waits for a paint, and stops", async () => {
    root.setAttribute("data-karstbox", PAGE);
    const ended = vi.fn();
    const run = vi.fn();
    const stopped = vi.fn();
    whenFirstDeliveryEnds(document, ended);
    whenHelmMayRender(document, run);
    whenHelmMayRender(document, stopped)();
    await settle();
    expect(ended).not.toHaveBeenCalled();
    root.setAttribute("data-project-delivery", "installed");
    await Promise.resolve();
    expect(ended).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
    await paint();
    await settle();
    expect(run).toHaveBeenCalledOnce();
    expect(stopped).not.toHaveBeenCalled();
  });

  test("ends when the frame intersects, once; a hidden report does not end it", () => {
    const observers: { report(isIntersecting: boolean): void; disconnected: boolean }[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        readonly state = {
          report: (isIntersecting: boolean) =>
            this.callback(
              [{ isIntersecting } as IntersectionObserverEntry],
              {} as IntersectionObserver,
            ),
          disconnected: false,
        };
        constructor(readonly callback: IntersectionObserverCallback) {
          observers.push(this.state);
        }
        observe() {}
        disconnect() {
          this.state.disconnected = true;
        }
      },
    );
    root.setAttribute("data-karstbox", PAGE);
    const ended = vi.fn();
    whenFirstDeliveryEnds(document, ended);
    observers[0]!.report(false);
    expect(ended).not.toHaveBeenCalled();
    observers[0]!.report(true);
    expect(ended).toHaveBeenCalledOnce();
    expect(observers[0]!.disconnected).toBe(true);
  });

  test("does not wait without MutationObserver", () => {
    vi.stubGlobal("MutationObserver", undefined);
    root.setAttribute("data-karstbox", PAGE);
    const ended = vi.fn();
    whenFirstDeliveryEnds(document, ended);
    expect(ended).toHaveBeenCalledOnce();
  });
});

describe("first delivery report", () => {
  const ATTRIBUTE = "data-project-delivery";

  test("waits for the binding, then reports the outcome to the page", () => {
    const { win, parent, deliver } = fakeWindow(false);
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    bridge.delivered("installed");
    expect(
      parent.postMessage.mock.calls.map((call) => (call[0] as { action: string }).action),
    ).toEqual(["hello"]);
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "challenge" },
    });
    deliver({ source: parent, origin: PAGE, data: { type: "host-karstbox", action: "bound" } });
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      { type: "host-karstbox", action: "delivered", outcome: "installed", ...BINDING },
      PAGE,
    );
    // Only the first outcome counts.
    bridge.delivered("refused");
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      { type: "host-karstbox", action: "delivered", outcome: "installed", ...BINDING },
      PAGE,
    );
    // The page re-handshakes on the next frame load (G1 to G2): the report goes again under G2.
    const G2 = { generation: "g2", browserClientId: CLIENT };
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "challenge", ...G2 },
    });
    deliver({
      source: parent,
      origin: PAGE,
      data: { type: "host-karstbox", action: "bound", ...G2 },
    });
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      { type: "host-karstbox", action: "delivered", outcome: "installed", ...G2 },
      PAGE,
    );
    expect(
      parent.postMessage.mock.calls.filter(
        (call) => (call[0] as { action: string }).action === "delivered",
      ),
    ).toHaveLength(2);
  });

  test("announces the shell's mark once, whether it came before or after the editor", async () => {
    const root = document.documentElement;
    root.setAttribute(ATTRIBUTE, "held");
    const early = vi.fn();
    announceFirstDelivery(document, { delivered: early });
    expect(early.mock.calls).toEqual([["held"]]);
    root.removeAttribute(ATTRIBUTE);

    const late = vi.fn();
    const stop = announceFirstDelivery(document, { delivered: late });
    root.setAttribute(ATTRIBUTE, "served");
    await Promise.resolve();
    expect(late).not.toHaveBeenCalled();
    root.setAttribute(ATTRIBUTE, "refused");
    await Promise.resolve();
    root.setAttribute(ATTRIBUTE, "installed");
    await Promise.resolve();
    expect(late.mock.calls).toEqual([["refused"]]);
    stop();
    root.removeAttribute(ATTRIBUTE);

    const stopped = vi.fn();
    announceFirstDelivery(document, { delivered: stopped })();
    root.setAttribute(ATTRIBUTE, "installed");
    await Promise.resolve();
    expect(stopped).not.toHaveBeenCalled();
    root.removeAttribute(ATTRIBUTE);
  });
});

describe("page origin from the shell mark", () => {
  const withMark = (value: string | null): string | null => {
    document.documentElement.removeAttribute("data-karstbox");
    if (value !== null) document.documentElement.setAttribute("data-karstbox", value);
    const origin = readKarstboxPageOrigin(document);
    document.documentElement.removeAttribute("data-karstbox");
    return origin;
  };
  test("only an exact http(s) origin is usable", () => {
    expect(withMark(PAGE)).toBe(PAGE);
    expect(withMark(null)).toBeNull();
    expect(withMark("")).toBeNull();
    expect(withMark(`${PAGE}/path`)).toBeNull();
    expect(withMark("javascript:alert(1)")).toBeNull();
  });
});

describe("karstbox route delivery", () => {
  test("announces only bound committed routes and drops navigation from stale bindings", () => {
    const handlers = new Map<string, (event: MessageEvent) => void>();
    const parent = { postMessage: vi.fn() };
    const location = {
      origin: "http://project.test",
      pathname: "/initial",
      search: "?q=1",
      hash: "#start",
      replace: vi.fn(),
    };
    const write = vi.fn((_state: unknown, _unused: string, target?: string | URL | null) => {
      const url = new URL(String(target), location.origin);
      Object.assign(location, { pathname: url.pathname, search: url.search, hash: url.hash });
    });
    const history = { pushState: write, replaceState: write } as unknown as History;
    const win: KarstboxBridgeWindow = {
      parent,
      location: location as unknown as Location,
      history,
      addEventListener(type, listener) {
        handlers.set(type, listener);
      },
      removeEventListener(type) {
        handlers.delete(type);
      },
    };
    const bridge = createKarstboxBridge({
      window: win,
      pageOrigin: PAGE,
      browserClientId: CLIENT,
    });
    const deliver = (data: unknown, origin = PAGE, source: unknown = parent) =>
      handlers.get("message")?.({ data, origin, source } as MessageEvent);
    const routeMessages = () =>
      parent.postMessage.mock.calls
        .filter(([message]) => message.action === "route")
        .map(([message]) => message);
    history.pushState(null, "", "/prebound?q=2#hash");
    expect(routeMessages()).toEqual([]);
    deliver({ type: "host-karstbox", action: "challenge", ...BINDING });
    deliver({ type: "host-karstbox", action: "bound", ...BINDING });
    expect(routeMessages()).toEqual([
      { type: "host-karstbox", action: "route", path: "/prebound?q=2#hash", ...BINDING },
    ]);
    history.pushState({ retained: true }, "", "/next?q=3#detail");
    expect(write).toHaveBeenLastCalledWith({ retained: true }, "", "/next?q=3#detail");
    expect(routeMessages().at(-1)).toMatchObject({ path: "/next?q=3#detail", ...BINDING });
    handlers.get("popstate")?.({} as MessageEvent);
    expect(routeMessages()).toHaveLength(3);
    const navigation = {
      type: "host-karstbox",
      action: "navigate",
      path: "/from-host?q=4#last",
      ...BINDING,
    };
    deliver({ ...navigation, generation: "retired" });
    deliver(navigation, "http://wrong.test");
    deliver(navigation, PAGE, {});
    deliver({ ...navigation, path: "//elsewhere.test/" });
    expect(location.replace).not.toHaveBeenCalled();
    deliver(navigation);
    expect(location.replace).toHaveBeenCalledExactlyOnceWith(
      "http://project.test/from-host?q=4#last",
    );
    bridge.dispose();
    expect(history.pushState).toBe(write);
    expect(history.replaceState).toBe(write);
    expect(handlers.size).toBe(0);
  });
});

describe("replays", () => {
  const LISTED = [
    {
      name: "bakery",
      title: "Bakery",
      description: "An order board.",
      starter: "empty",
      turns: 2,
      model: "openai/gpt-5.1",
    },
    {
      name: "charts",
      title: "Charts",
      description: "A chart.",
      starter: "ui-demo",
      turns: 3,
      model: "anthropic/claude-sonnet-4-5",
    },
  ];
  const replays = (fields: object = {}) => ({
    type: "host-karstbox",
    action: "replays",
    replays: LISTED,
    replay: null,
    ...fields,
  });
  function bound() {
    const { win, parent, deliver } = fakeWindow();
    const bridge = createKarstboxBridge({ window: win, pageOrigin: PAGE, browserClientId: CLIENT });
    return {
      bridge,
      parent,
      page: (data: object) => deliver({ source: parent, origin: PAGE, data }),
    };
  }

  test("the listed replays and the served one reach the state", () => {
    const { bridge, page } = bound();
    page(replays());
    expect(bridge.state().replays).toEqual({ offered: LISTED, replay: null });
    page(replays({ replay: "charts" }));
    expect(bridge.state().replays).toEqual({ offered: LISTED, replay: "charts" });
    // A forced starter lists none.
    page(replays({ replays: [] }));
    expect(bridge.state().replays).toEqual({ offered: [], replay: null });
  });

  // The editor may run on another origin than the page (separate origins), so the card's <img>
  // takes the page's URL.
  test("a replay's logo path reaches the state as a URL on the page origin", () => {
    const { bridge, page } = bound();
    page(replays({ replays: [{ ...LISTED[0]!, logo: "/host/replays/v1/bakery-4e5f.svg" }] }));
    expect(bridge.state().replays?.offered[0]?.logo).toBe(
      `${PAGE}/host/replays/v1/bakery-4e5f.svg`,
    );
  });

  test("rejects a malformed replays report", () => {
    const { bridge, page } = bound();
    const row = LISTED[0]!;
    for (const fields of [
      { replays: "bakery" },
      { replays: [{ ...row, turns: 0 }] },
      { replays: [{ ...row, model: 1 }] },
      { replays: [{ ...row, file: "/replays/bakery.json" }] },
      { replays: [{ ...row, logo: 1 }] },
      { replays: [{ ...row, logo: "https://cdn.example/a.svg" }] },
      { replays: [{ ...row, logo: "//cdn.example/a.svg" }] },
      { replays: [{ ...row, logo: "/\\cdn.example/a.svg" }] },
      { replays: [row, row] },
      { replay: "gone" },
      { replay: undefined },
    ])
      page(replays(fields));
    expect(bridge.state().replays).toBeNull();
  });

  test("replay posts the replay's name, whether to back up first and whether it was confirmed", () => {
    const { bridge, parent } = bound();
    bridge.replay("bakery", true, true);
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      {
        ...BINDING,
        type: "host-karstbox",
        action: "replay",
        replay: "bakery",
        backup: true,
        confirmed: true,
      },
      PAGE,
    );
  });
});
