import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FSWatcher } from "chokidar";
import type { CandidateKey } from "@karst/atlas";

import { createNativeChokidarWorkspaceBindingV2 } from "../src/native-chokidar-workspace-binding";
import type {
  NativeWorkspaceBindingDependenciesV2,
  NativeWorkspaceBindingStatusV2,
  NativeWorkspaceBindingV2,
  NativeWorkspaceCaptureWorkV2,
  NativeWorkspaceSnapshotterV2,
} from "../src/native-workspace-binding-contracts";

type WatchHandler = (...args: readonly unknown[]) => void;
interface FakeWatcher extends Pick<FSWatcher, "close" | "removeAllListeners"> {
  readonly handlers: Map<string, WatchHandler[]>;
  on: FSWatcher["on"];
  emit(event: string, ...args: readonly unknown[]): void;
}

const mocks = vi.hoisted(() => ({
  nativeInnerFactory: vi.fn(),
  osType: vi.fn(),
  watch: vi.fn(),
}));
vi.mock("../src/native-workspace-binding", () => ({
  createNativeWorkspaceBindingV2: mocks.nativeInnerFactory,
}));
vi.mock("chokidar", () => ({ watch: mocks.watch }));
vi.mock("node:os", () => ({ type: mocks.osType }));

function fakeWatcher(): FakeWatcher {
  const handlers = new Map<string, WatchHandler[]>();
  const watcher = {
    handlers,
    close: vi.fn(async () => {}),
    on(event: string, handler: WatchHandler) {
      const existing = handlers.get(event) ?? [];
      existing.push(handler);
      handlers.set(event, existing);
      return watcher;
    },
    removeAllListeners() {
      handlers.clear();
      return watcher;
    },
    emit(event: string, ...args: readonly unknown[]) {
      for (const handler of handlers.get(event) ?? []) handler(...args);
    },
  } as unknown as FakeWatcher;
  return watcher;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function candidateKey(digit: string): CandidateKey {
  return Object.freeze({
    workspace: Object.freeze({
      attachmentId: "native-attachment",
      bindingIncarnation: 1,
      generation: Number(digit),
      contentId: `b3:${digit.repeat(32)}`,
    }),
    head: Object.freeze({
      sessionId: "native-session",
      walEpoch: "native-epoch",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(32)}` as CandidateKey["head"]["projectId"],
    }),
    derivationFingerprint: `dc1_b3:${"1".repeat(32)}`,
  });
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

const NATIVE_STATUS = Object.freeze({
  phase: "synchronized" as const,
  workspace: null,
  accepted: null,
  acknowledgement: null,
  candidateKey: null,
  confirmation: null,
  coldReason: null,
  diagnostics: Object.freeze([]),
  work: Object.freeze({
    capture: Object.freeze([]),
    authoring: Object.freeze([]),
    acknowledgement: Object.freeze([]),
    recovery: Object.freeze([]),
  }),
}) satisfies NativeWorkspaceBindingStatusV2;

function nativeInnerBinding(
  overrides: Partial<NativeWorkspaceBindingV2> = {},
): NativeWorkspaceBindingV2 {
  return {
    querySynchronization: vi.fn(async () => {
      throw new Error("watcher fixture does not query synchronization");
    }),
    start: vi.fn(async () => NATIVE_STATUS),
    refresh: vi.fn(async () => NATIVE_STATUS),
    pause: vi.fn(() => NATIVE_STATUS),
    resume: vi.fn(async () => NATIVE_STATUS),
    adoptAdmittedCapture: vi.fn(async () => NATIVE_STATUS),
    confirm: vi.fn(async () => NATIVE_STATUS),
    installAccepted: vi.fn(async () => {
      throw new Error("watcher fixture does not install accepted content");
    }),
    status: vi.fn(() => NATIVE_STATUS),
    subscribe: vi.fn(() => () => {}),
    detach: vi.fn(async () => Object.freeze({ ...NATIVE_STATUS, phase: "detached" })),
    ...overrides,
  };
}

function nativeConstruct(
  overrides: Partial<NativeWorkspaceBindingV2> = {},
  roots: readonly { realPath: string; projectPathPrefix: string }[] = [
    { realPath: "/workspace/native", projectPathPrefix: "" },
  ],
) {
  const watcher = fakeWatcher();
  const inner = nativeInnerBinding(overrides);
  const captureWork = Object.freeze({
    filesystem: Object.freeze({}),
    canonicalization: Object.freeze({}),
  }) as unknown as NativeWorkspaceCaptureWorkV2;
  const revision = Object.freeze({
    revision: 2 as const,
    ref: Object.freeze({
      attachmentId: "native-attachment",
      bindingIncarnation: 1,
      generation: 1,
      contentId: `b3:${"1".repeat(32)}` as const,
    }),
    watchCursors: Object.freeze([]),
    sources: Object.freeze([]),
    assets: Object.freeze([]),
  });
  const snapshotter: NativeWorkspaceSnapshotterV2 = {
    captureSavedRevision: vi.fn(async () => ({
      outcome: Object.freeze({ kind: "captured" as const, revision }),
      work: captureWork,
    })),
    verifyCurrent: vi.fn(async () => ({
      outcome: Object.freeze({ kind: "current" as const }),
      work: captureWork,
    })),
    close: vi.fn(async () => {}),
  };
  mocks.nativeInnerFactory.mockReturnValueOnce(inner);
  mocks.watch.mockReturnValueOnce(watcher);
  const dependencies = {
    lease: {
      attachmentId: "native-attachment",
      bindingIncarnation: 1,
      roots,
      token: "native-token",
      nextGeneration: () => 1,
      release: async () => {},
    },
    snapshotter,
  } as unknown as NativeWorkspaceBindingDependenciesV2;
  const binding = createNativeChokidarWorkspaceBindingV2(dependencies);
  const wrapped = mocks.nativeInnerFactory.mock.calls.at(-1)![0]
    .snapshotter as NativeWorkspaceSnapshotterV2;
  return { binding, inner, watcher, wrapped, revision, captureWork };
}

beforeEach(() => {
  mocks.nativeInnerFactory.mockReset();
  mocks.osType.mockReset();
  mocks.osType.mockReturnValue("Linux");
  mocks.watch.mockReset();
  vi.stubEnv("CHOKIDAR_USEPOLLING", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  mocks.osType.mockReset();
});

describe("final native Chokidar workspace binding", () => {
  test("observes both source and asset paths and ignores unrelated files", async () => {
    const { binding, inner, watcher } = nativeConstruct();
    const started = binding.start();
    await flushMicrotasks();
    watcher.emit("ready");
    await started;

    watcher.emit("change", "/workspace/native/src/app.tsx");
    await flushMicrotasks();
    watcher.emit("add", "/workspace/native/public/logo.png");
    await flushMicrotasks();
    watcher.emit("change", "/workspace/native/data.json");
    await flushMicrotasks();
    watcher.emit("change", "/workspace/native/src/data.json");
    await flushMicrotasks();
    watcher.emit("add", "/workspace/native/public/sounds/engine.ogg");
    await flushMicrotasks();
    // Finder's folder metadata is neither a source nor an asset.
    for (const path of ["src/.DS_Store", "public/.DS_Store", "src/routes/.DS_Store"]) {
      watcher.emit("add", `/workspace/native/${path}`);
      await flushMicrotasks();
      watcher.emit("change", `/workspace/native/${path}`);
      await flushMicrotasks();
    }

    expect(inner.refresh).toHaveBeenCalledTimes(3);
    const { ignored } = mocks.watch.mock.calls.at(-1)![1] as {
      ignored: (path: string, stats?: { isFile(): boolean }) => boolean;
    };
    expect(ignored("/workspace/native/public/.DS_Store", { isFile: () => true })).toBe(true);
    expect(ignored("/workspace/native/public/logo.png", { isFile: () => true })).toBe(false);
    await binding.detach();
    expect(watcher.close).toHaveBeenCalledOnce();
  });

  // Chokidar drops a `change` within 50 ms of the last one it emitted for the path (BUGS #1568).
  test("refreshes once more after a burst of changes, past chokidar's change throttle", async () => {
    const { binding, inner, watcher } = nativeConstruct();
    const started = binding.start();
    await flushMicrotasks();
    watcher.emit("ready");
    await started;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      watcher.emit("change", "/workspace/native/src/app.tsx");
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(40);
      watcher.emit("change", "/workspace/native/src/app.tsx");
      await flushMicrotasks();
      expect(inner.refresh).toHaveBeenCalledTimes(2);
      // A write chokidar dropped after the second event is seen by the one trailing refresh.
      await vi.advanceTimersByTimeAsync(74);
      expect(inner.refresh).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(inner.refresh).toHaveBeenCalledTimes(3);
      // Events reconcile every capture; the trailing hint only content the last capture lacks.
      expect(vi.mocked(inner.refresh).mock.calls).toEqual([
        [undefined, false],
        [undefined, false],
        [undefined, true],
      ]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(inner.refresh).toHaveBeenCalledTimes(3);
      // An `add` is not throttled and schedules none; a detach clears a pending one.
      watcher.emit("add", "/workspace/native/src/b.tsx");
      await flushMicrotasks();
      watcher.emit("change", "/workspace/native/src/b.tsx");
      await flushMicrotasks();
      expect(inner.refresh).toHaveBeenCalledTimes(5);
      await binding.detach();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(inner.refresh).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  test("an event during a changed-only refresh makes the next refresh full", async () => {
    const trailingRun = deferred<void>();
    let refreshes = 0;
    const { binding, inner, watcher } = nativeConstruct({
      refresh: vi.fn(async () => {
        refreshes += 1;
        if (refreshes === 2) await trailingRun.promise;
        return NATIVE_STATUS;
      }),
    });
    const started = binding.start();
    await flushMicrotasks();
    watcher.emit("ready");
    await started;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      watcher.emit("change", "/workspace/native/src/app.tsx");
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(75);
      expect(inner.refresh).toHaveBeenCalledTimes(2);
      // An `add` while the trailing hint's changed-only refresh runs.
      watcher.emit("add", "/workspace/native/src/b.tsx");
      await flushMicrotasks();
      trailingRun.resolve();
      await flushMicrotasks();
      expect(vi.mocked(inner.refresh).mock.calls).toEqual([
        [undefined, false],
        [undefined, true],
        [undefined, false],
      ]);
    } finally {
      vi.useRealTimers();
    }
    await binding.detach();
  });

  // Lease roots are real paths: a symlinked `public/` is watched at its target.
  test.each([
    {
      name: "a symlinked public/ by its lease root",
      roots: [
        { realPath: "/workspace/native/src", projectPathPrefix: "src" },
        { realPath: "/data/kart-assets", projectPathPrefix: "public" },
      ],
      path: "/data/kart-assets/sounds/engine.ogg",
      hinted: true,
    },
    {
      name: "not a public/ folder above the root",
      roots: [{ realPath: "/home/u/public/proj", projectPathPrefix: "" }],
      path: "/home/u/public/proj/src/a.json",
      hinted: false,
    },
  ])("judges a file under $name", async ({ roots, path, hinted }) => {
    const { binding, inner, watcher } = nativeConstruct({}, roots);
    const started = binding.start();
    await flushMicrotasks();
    watcher.emit("ready");
    await started;
    const { ignored } = mocks.watch.mock.calls.at(-1)![1] as {
      ignored: (path: string, stats: { isFile(): boolean }) => boolean;
    };

    watcher.emit("add", path);
    await flushMicrotasks();

    expect(ignored(path, { isFile: () => true })).toBe(!hinted);
    expect(inner.refresh).toHaveBeenCalledTimes(hinted ? 1 : 0);
    await binding.detach();
  });

  test("start is single-flight only while starting and later returns current status", async () => {
    const changed = Object.freeze({ ...NATIVE_STATUS, phase: "paused" as const });
    let current = NATIVE_STATUS as NativeWorkspaceBindingStatusV2;
    const { binding, inner, watcher } = nativeConstruct({
      refresh: vi.fn(async () => {
        current = changed;
        return changed;
      }),
      status: vi.fn(() => current),
    });
    const first = binding.start();
    expect(binding.start()).toBe(first);
    await flushMicrotasks();
    watcher.emit("ready");
    await expect(first).resolves.toBe(NATIVE_STATUS);

    await expect(binding.refresh()).resolves.toBe(changed);
    await expect(binding.start()).resolves.toBe(changed);
    expect(inner.start).toHaveBeenCalledOnce();
    expect(mocks.watch).toHaveBeenCalledOnce();
    await binding.detach();
  });

  test("polling fallback starts the native binding before any timer-only refresh", async () => {
    vi.stubEnv("CHOKIDAR_USEPOLLING", "true");
    let enteredStart = (): void => {};
    const startEntered = new Promise<void>((resolve) => {
      enteredStart = resolve;
    });
    let releaseStart = (): void => {};
    const startReleased = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const { binding, inner, wrapped, revision, captureWork } = nativeConstruct({
      start: vi.fn(async () => {
        enteredStart();
        await startReleased;
        return NATIVE_STATUS;
      }),
    });

    const starting = binding.start();
    await startEntered;
    await flushMicrotasks();
    expect(inner.refresh).not.toHaveBeenCalled();
    releaseStart();
    await expect(starting).resolves.toBe(NATIVE_STATUS);
    expect(inner.start).toHaveBeenCalledOnce();
    expect(mocks.watch).not.toHaveBeenCalled();
    await expect(wrapped.captureSavedRevision(new AbortController().signal)).resolves.toEqual({
      outcome: { kind: "captured", revision },
      work: captureWork,
    });
    await binding.detach();
  });

  test("watcher loss preserves capture work on the explicit observation-gap arm", async () => {
    const { binding, watcher, wrapped, revision, captureWork } = nativeConstruct();
    const started = binding.start();
    await flushMicrotasks();
    watcher.emit("ready");
    await started;

    watcher.emit("error", new Error("native watcher lost"));
    await flushMicrotasks();
    await expect(wrapped.captureSavedRevision(new AbortController().signal)).resolves.toEqual({
      outcome: {
        kind: "observation-gap",
        reason: "cursor-lost",
        current: revision,
      },
      work: captureWork,
    });
    await binding.detach();
  });

  test("does not expose an intermediate confirmation while newer dirty work is still refreshing", async () => {
    const first = Object.freeze({
      ...NATIVE_STATUS,
      phase: "awaiting-confirmation" as const,
      candidateKey: candidateKey("2"),
      confirmation: Object.freeze({ assessmentId: `aa2_b3:${"2".repeat(32)}` as const }),
    });
    const second = Object.freeze({
      ...NATIVE_STATUS,
      phase: "awaiting-confirmation" as const,
      candidateKey: candidateKey("3"),
      confirmation: Object.freeze({ assessmentId: `aa2_b3:${"3".repeat(32)}` as const }),
    });
    let current: NativeWorkspaceBindingStatusV2 = NATIVE_STATUS;
    const releaseFirst = deferred<void>();
    const enteredSecond = deferred<void>();
    const releaseSecond = deferred<void>();
    let refreshes = 0;
    const { binding, watcher } = nativeConstruct({
      refresh: vi.fn(async () => {
        refreshes += 1;
        if (refreshes === 1) {
          await releaseFirst.promise;
          current = first;
          return first;
        }
        enteredSecond.resolve();
        await releaseSecond.promise;
        current = second;
        return second;
      }),
      status: vi.fn(() => current),
    });
    const started = binding.start();
    await flushMicrotasks();
    watcher.emit("ready");
    await started;

    watcher.emit("change", "/workspace/native/src/schema.ts");
    await flushMicrotasks();
    watcher.emit("change", "/workspace/native/src/ops.server.ts");
    releaseFirst.resolve();
    await enteredSecond.promise;

    expect(binding.status()).toMatchObject({
      phase: "assessing",
      confirmation: null,
    });

    releaseSecond.resolve();
    await flushMicrotasks();
    expect(binding.status()).toBe(second);
    await binding.detach();
  });

  test("keeps an uncovered confirmation hidden across status-bearing operations until refresh covers it", async () => {
    const stale = Object.freeze({
      ...NATIVE_STATUS,
      phase: "awaiting-confirmation" as const,
      candidateKey: candidateKey("4"),
      confirmation: Object.freeze({ assessmentId: `aa2_b3:${"4".repeat(32)}` as const }),
    });
    const current = Object.freeze({
      ...NATIVE_STATUS,
      phase: "awaiting-confirmation" as const,
      candidateKey: candidateKey("5"),
      confirmation: Object.freeze({ assessmentId: `aa2_b3:${"5".repeat(32)}` as const }),
    });
    let innerStatus: NativeWorkspaceBindingStatusV2 = NATIVE_STATUS;
    let publish: ((status: NativeWorkspaceBindingStatusV2) => void) | undefined;
    const releaseFirst = deferred<void>();
    const enteredSecond = deferred<void>();
    const rejectSecond = deferred<void>();
    let refreshes = 0;
    const { binding, watcher } = nativeConstruct({
      refresh: vi.fn(async () => {
        refreshes += 1;
        if (refreshes === 1) {
          await releaseFirst.promise;
          innerStatus = stale;
          publish?.(stale);
          return stale;
        }
        if (refreshes === 2) {
          enteredSecond.resolve();
          await rejectSecond.promise;
          throw new Error("second refresh failed");
        }
        if (refreshes === 3) {
          innerStatus = current;
          publish?.(current);
          return current;
        }
        throw new Error("unexpected refresh");
      }),
      pause: vi.fn(() => {
        innerStatus = Object.freeze({ ...stale, phase: "paused" as const });
        return innerStatus;
      }),
      querySynchronization: vi.fn(async () =>
        Object.freeze({
          outcome: "held" as const,
          status: innerStatus,
          diagnostics: Object.freeze([]),
          work: NATIVE_STATUS.work,
        }),
      ),
      status: vi.fn(() => innerStatus),
      subscribe: vi.fn((listener) => {
        publish = listener;
        return () => {
          publish = undefined;
        };
      }),
    });
    const observed: NativeWorkspaceBindingStatusV2[] = [];
    binding.subscribe((status) => observed.push(status));
    const started = binding.start();
    await flushMicrotasks();
    watcher.emit("ready");
    await started;

    watcher.emit("change", "/workspace/native/src/schema.ts");
    await flushMicrotasks();
    watcher.emit("change", "/workspace/native/src/ops.server.ts");
    releaseFirst.resolve();
    await enteredSecond.promise;
    rejectSecond.resolve();
    await flushMicrotasks();

    expect(binding.status()).toMatchObject({ phase: "assessing", confirmation: null });
    expect(observed).not.toContainEqual(
      expect.objectContaining({
        phase: "awaiting-confirmation",
        confirmation: stale.confirmation,
      }),
    );

    expect(binding.pause()).toMatchObject({
      phase: "paused",
      confirmation: null,
    });
    await expect(binding.querySynchronization()).resolves.toMatchObject({
      status: { phase: "paused", confirmation: null },
    });
    expect(binding.status()).toMatchObject({ phase: "paused", confirmation: null });

    await expect(binding.refresh()).resolves.toBe(current);
    await flushMicrotasks();
    expect(binding.status()).toBe(current);
    expect(observed).toContainEqual(current);
    await binding.detach();
  });

  test("successful direct resume covers the current dirty epoch and publishes its confirmation", async () => {
    const stale = Object.freeze({
      ...NATIVE_STATUS,
      phase: "awaiting-confirmation" as const,
      candidateKey: candidateKey("6"),
      confirmation: Object.freeze({ assessmentId: `aa2_b3:${"6".repeat(32)}` as const }),
    });
    const current = Object.freeze({
      ...NATIVE_STATUS,
      phase: "awaiting-confirmation" as const,
      candidateKey: candidateKey("7"),
      confirmation: Object.freeze({ assessmentId: `aa2_b3:${"7".repeat(32)}` as const }),
    });
    let innerStatus: NativeWorkspaceBindingStatusV2 = NATIVE_STATUS;
    let publish: ((status: NativeWorkspaceBindingStatusV2) => void) | undefined;
    const { binding, watcher } = nativeConstruct({
      refresh: vi.fn(async () => {
        innerStatus = stale;
        publish?.(stale);
        throw new Error("monitor refresh failed");
      }),
      resume: vi.fn(async () => {
        innerStatus = current;
        publish?.(current);
        return current;
      }),
      status: vi.fn(() => innerStatus),
      subscribe: vi.fn((listener) => {
        publish = listener;
        return () => {
          publish = undefined;
        };
      }),
    });
    const observed: NativeWorkspaceBindingStatusV2[] = [];
    binding.subscribe((status) => observed.push(status));
    const started = binding.start();
    await flushMicrotasks();
    watcher.emit("ready");
    await started;

    watcher.emit("change", "/workspace/native/src/schema.ts");
    await flushMicrotasks();
    expect(binding.status()).toMatchObject({ phase: "assessing", confirmation: null });

    await expect(binding.resume()).resolves.toBe(current);
    expect(binding.status()).toBe(current);
    expect(observed).toContainEqual(current);
    await binding.detach();
  });
});
