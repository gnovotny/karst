// @vitest-environment jsdom
import { createRouter, memoryHistory, query } from "@solidjs/router";
import { createEffect, createMemo, createSignal } from "solid-js";
import { render } from "../../solid-kernel/web/web.js";
import { afterEach, describe, expect, test, vi } from "vitest";

import census from "../release-input-census.json" with { type: "json" };
import { withLiveRefresh } from "../src/exports/reactive-data/index.js";
import * as reactiveDataModule from "../src/exports/reactive-data/index.js";

afterEach(() => {
  vi.restoreAllMocks();
  query.clear();
  document.body.replaceChildren();
  delete (globalThis as Record<PropertyKey, unknown>)[
    Symbol.for("karst.reactive-data.provider.v1")
  ];
});

function load(value = "ready") {
  return async () => value;
}

async function drain(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** One reading computation whose arguments come from signals, as a search box re-runs it. */
function readInMemo(read: () => unknown): void {
  const value = createMemo(async () => read());
  createEffect(
    () => value(),
    () => undefined,
  );
}

function recordingDriver() {
  const subs: Array<{ readonly key: string; stopped: boolean }> = [];
  return {
    subs,
    live: () => subs.filter((sub) => !sub.stopped).map((sub) => sub.key),
    driver: {
      subscribe(queryRef: { readonly key: string }, args: readonly unknown[]) {
        const sub = { key: `${queryRef.key}:${JSON.stringify(args)}`, stopped: false };
        subs.push(sub);
        return () => {
          expect(sub.stopped).toBe(false);
          sub.stopped = true;
        };
      },
    },
  };
}

function mountLive(
  run: () => void,
  driver?: {
    subscribe: (
      queryRef: { readonly key: string },
      args: readonly unknown[],
      onRefresh: () => void,
    ) => () => void;
  },
): () => void {
  const Router = createRouter({
    history: memoryHistory(),
    routes: [
      {
        path: "/",
        component: () => {
          if (driver === undefined) {
            run();
            return null;
          }
          return withLiveRefresh.Context({
            value: { revision: 1, refresh: driver },
            get children() {
              run();
              return null;
            },
          });
        },
      },
    ],
  });
  return render(() => Router({}), document.body);
}

describe("withLiveRefresh", () => {
  test("carries the exact inner Router query as non-enumerable integration identity", () => {
    const inner = query(load(), "tasks");
    const live = withLiveRefresh(inner);
    const descriptor = Object.getOwnPropertyDescriptor(
      live,
      Symbol.for("karst.reactive-data.refresh-source.v1"),
    );
    expect(descriptor).toEqual(
      expect.objectContaining({
        value: inner,
        enumerable: false,
        configurable: false,
        writable: false,
      }),
    );
    expect(live).not.toBe(inner);
    expect(live.keyFor).toBe(inner.keyFor);
  });
  test("exports the three reactive-data helpers and no legacy constructor", () => {
    expect(Object.keys(reactiveDataModule).sort()).toEqual([
      "createOptimisticView",
      "withLiveRefresh",
      "withOptimism",
    ]);
    expect(reactiveDataModule).not.toHaveProperty("liveQuery");
  });

  test("census records the portable reactive-data export and removes the old entry", () => {
    const reactiveData = census.projectExports.find(
      (row) => row.specifier === "karst/reactive-data",
    );
    expect(reactiveData?.runtimeExports).toEqual([
      "withLiveRefresh",
      "withOptimism",
      "createOptimisticView",
    ]);
    expect(reactiveData?.typeExports).toContain("OptimisticListView");
    expect(reactiveData?.disposition).toBe("deliberately-exported");
    expect(reactiveData?.output).toBe("dist/reactive-data/index.js");
    expect(reactiveData?.declarations).toBe("dist/reactive-data/index.d.ts");
    expect(
      reactiveData?.sources.some((source) =>
        source.path.endsWith("src/exports/reactive-data/index.ts"),
      ),
    ).toBe(true);
    expect(census.projectExports.some((row) => row.specifier === "karst/live-query")).toBe(false);
  });

  test("returns a callable-compatible wrapper that keeps the Router key and cache identity", async () => {
    const inner = query(load("cached"), "tasks");
    const live = withLiveRefresh(inner);
    expect(live.key).toBe(inner.key);
    expect(live.key).toBe("tasks");
    expect(live.keyFor()).toBe(inner.keyFor());
    await expect(live()).resolves.toBe("cached");
    expect(query.get(live.keyFor())).toBe("cached");
    query.set(inner.keyFor(), "same-cache");
    expect(query.get(live.keyFor())).toBe("same-cache");
  });

  test("does not start polling without an owning Solid scope", async () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const live = withLiveRefresh(query(load(), "tasks"));
    await expect(live()).resolves.toBe("ready");
    expect(interval).not.toHaveBeenCalled();
  });

  test("omitted options poll every 30 seconds while the owner is live", () => {
    const interval = vi
      .spyOn(globalThis, "setInterval")
      .mockReturnValue(1 as unknown as ReturnType<typeof setInterval>);
    const live = withLiveRefresh(query(load(), "tasks"));
    const dispose = mountLive(() => {
      void live();
    });
    try {
      expect(interval).toHaveBeenCalledWith(expect.any(Function), 30_000);
    } finally {
      dispose();
    }
  });

  test("pollIntervalMs overrides the 30-second default", () => {
    const interval = vi
      .spyOn(globalThis, "setInterval")
      .mockReturnValue(2 as unknown as ReturnType<typeof setInterval>);
    const live = withLiveRefresh(query(load(), "tasks"), { pollIntervalMs: 1_000 });
    const dispose = mountLive(() => {
      void live();
    });
    try {
      expect(interval).toHaveBeenCalledWith(expect.any(Function), 1_000);
    } finally {
      dispose();
    }
  });

  test("overlapping ticks coalesce into one scheduled revalidation", async () => {
    const interval = vi
      .spyOn(globalThis, "setInterval")
      .mockReturnValue(3 as unknown as ReturnType<typeof setInterval>);
    const microtasks: Array<() => void> = [];
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((task) => {
      microtasks.push(task);
    });
    const live = withLiveRefresh(query(load(), "tasks"), { pollIntervalMs: 50 });
    const dispose = mountLive(() => {
      void live();
    });
    try {
      const tick = interval.mock.calls[0]![0] as () => void;
      const before = microtasks.length;
      tick();
      tick();
      expect(microtasks).toHaveLength(before + 1);
    } finally {
      dispose();
    }
  });

  test("owner disposal stops polling", () => {
    const timer = 99 as unknown as ReturnType<typeof setInterval>;
    vi.spyOn(globalThis, "setInterval").mockReturnValue(timer);
    const clear = vi.spyOn(globalThis, "clearInterval");
    const live = withLiveRefresh(query(load(), "tasks"));
    const dispose = mountLive(() => {
      void live();
    });
    dispose();
    expect(clear).toHaveBeenCalledWith(timer);
  });

  test("refuses non-finite, zero, and negative pollIntervalMs before starting a timer", () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const inner = query(load(), "tasks");
    for (const pollIntervalMs of [
      0,
      -1,
      -50,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(() => withLiveRefresh(inner, { pollIntervalMs })).toThrow(/finite positive number/u);
    }
    expect(interval).not.toHaveBeenCalled();
  });

  test("failed polling retains the last successful Router value and never publishes the error as data", async () => {
    let loads = 0;
    const inner = query(async () => {
      loads += 1;
      if (loads > 1) throw new Error("poll-fail");
      return "ok";
    }, "tasks");
    const interval = vi
      .spyOn(globalThis, "setInterval")
      .mockReturnValue(7 as unknown as ReturnType<typeof setInterval>);
    const live = withLiveRefresh(inner, { pollIntervalMs: 50 });
    const dispose = mountLive(() => {
      void live();
    });
    try {
      await expect(live()).resolves.toBe("ok");
      expect(query.get(live.keyFor())).toBe("ok");
      const tick = interval.mock.calls[0]![0] as () => void;
      tick();
      await Promise.resolve();
      await Promise.resolve();
      expect(query.get(live.keyFor())).toBe("ok");
      await expect(live()).rejects.toThrow(/poll-fail/u);
      expect(query.get(live.keyFor())).toBe("ok");
      expect(loads).toBeGreaterThan(1);
    } finally {
      dispose();
    }
  });

  test("an available provider suppresses polling and requests revalidation of the same query key", async () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const notifies: Array<() => void> = [];
    let unsubscribed = 0;
    let loads = 0;
    const live = withLiveRefresh(
      query(async () => {
        loads += 1;
        return `v${loads}`;
      }, "tasks"),
    );
    const dispose = mountLive(
      () => {
        void live();
      },
      {
        subscribe(queryRef, args, onRefresh) {
          expect(queryRef.key).toBe("tasks");
          expect(args).toEqual([]);
          notifies.push(onRefresh);
          return () => {
            unsubscribed += 1;
            notifies.length = 0;
          };
        },
      },
    );
    try {
      expect(interval).not.toHaveBeenCalled();
      expect(notifies).toHaveLength(1);
      await expect(live()).resolves.toMatch(/^v\d+$/u);
      const before = loads;
      notifies[0]!();
      await expect(live()).resolves.toBe(`v${before + 1}`);
    } finally {
      dispose();
    }
    expect(unsubscribed).toBe(1);
  });

  test("an argument change inside one owner stops the keys the next run no longer reads", async () => {
    const recorded = recordingDriver();
    const live = withLiveRefresh(query(async (search: string) => search, "tasks"));
    const [search, setSearch] = createSignal("x");
    const dispose = mountLive(() => readInMemo(() => live(search())), recorded.driver);
    try {
      await drain();
      expect(recorded.live()).toEqual(['tasks:["x"]']);
      setSearch("xy");
      await drain();
      expect(recorded.live()).toEqual(['tasks:["xy"]']);
      setSearch("xyz");
      await drain();
      expect(recorded.live()).toEqual(['tasks:["xyz"]']);
    } finally {
      dispose();
    }
    expect(recorded.subs).toHaveLength(3);
    expect(recorded.live()).toEqual([]);
  });

  test("a re-run with unchanged arguments keeps its one subscription until disposal", async () => {
    const recorded = recordingDriver();
    const live = withLiveRefresh(query(async (state: string) => state, "tasks"));
    const [tick, setTick] = createSignal(0);
    const dispose = mountLive(
      () =>
        readInMemo(() => {
          tick();
          return live("open");
        }),
      recorded.driver,
    );
    try {
      await drain();
      for (let i = 1; i <= 3; i += 1) {
        setTick(i);
        await drain();
      }
      expect(recorded.subs).toHaveLength(1);
      expect(recorded.live()).toEqual(['tasks:["open"]']);
    } finally {
      dispose();
    }
    expect(recorded.live()).toEqual([]);
  });

  test("polling follows argument changes and disposal clears every interval", async () => {
    let nextTimer = 100;
    const interval = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation(() => (nextTimer += 1) as unknown as ReturnType<typeof setInterval>);
    const clear = vi.spyOn(globalThis, "clearInterval");
    const live = withLiveRefresh(query(async (search: string) => search, "tasks"));
    const [search, setSearch] = createSignal("x");
    const [tick, setTick] = createSignal(0);
    const dispose = mountLive(() =>
      readInMemo(() => {
        tick();
        return live(search());
      }),
    );
    try {
      await drain();
      setTick(1);
      await drain();
      expect(interval).toHaveBeenCalledTimes(1);
      expect(clear).not.toHaveBeenCalled();
      setSearch("xy");
      await drain();
      setSearch("xyz");
      await drain();
      expect(interval).toHaveBeenCalledTimes(3);
      expect(clear.mock.calls.map((call) => call[0])).toEqual([101, 102]);
    } finally {
      dispose();
    }
    expect(clear.mock.calls.map((call) => call[0])).toEqual([101, 102, 103]);
  });

  test("uses the Karst-installed provider with the exact query arguments", () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const subscribe = vi.fn((_queryRef, args: readonly unknown[], _onRefresh) => {
      expect(args).toEqual(["open"]);
      return () => undefined;
    });
    (globalThis as Record<PropertyKey, unknown>)[Symbol.for("karst.reactive-data.provider.v1")] =
      Object.freeze({ revision: 1, refresh: { subscribe } });
    const inner = query(async (state: string) => state, "tasks");
    const live = withLiveRefresh(inner);
    const dispose = mountLive(() => {
      void live("open");
    });
    expect(subscribe).toHaveBeenCalledOnce();
    expect(interval).not.toHaveBeenCalled();
    dispose();
  });

  test("scopes the installed provider to the exact inner query invocation", async () => {
    const inner = query(async (state: string) => `value:${state}`, "tasks");
    const invoke = vi.fn((_queryRef, _args: readonly unknown[], run: () => unknown) => run());
    (globalThis as Record<PropertyKey, unknown>)[Symbol.for("karst.reactive-data.provider.v1")] =
      Object.freeze({ revision: 1, refresh: { subscribe: () => null, invoke } });
    const live = withLiveRefresh(inner);

    await expect(live("cached-or-invoked")).resolves.toBe("value:cached-or-invoked");
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke.mock.calls[0]![0]).toBe(inner);
    expect(invoke.mock.calls[0]![1]).toEqual(["cached-or-invoked"]);
  });
});
