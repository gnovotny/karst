// @vitest-environment jsdom
import { action, createRouter, memoryHistory, query, useAction } from "@solidjs/router";
import { render } from "../../solid-kernel/web/web.js";
import { createEffect } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createOptimisticView,
  withLiveRefresh,
  withOptimism,
  type OptimisticListView,
  type OptimisticScalarView,
} from "../src/exports/reactive-data/index.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function mount(build: () => void): () => void {
  const Router = createRouter({
    history: memoryHistory(),
    routes: [
      {
        path: "/",
        component: () => {
          build();
          return null;
        },
      },
    ],
  });
  return render(() => Router({}), document.body);
}

async function drain() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

afterEach(() => {
  vi.restoreAllMocks();
  query.clear();
  document.body.replaceChildren();
  delete (globalThis as Record<PropertyKey, unknown>)[
    Symbol.for("karst.reactive-data.provider.v1")
  ];
});

describe("native reactive data", () => {
  test("preserves the native action identity and predicts a scalar once", async () => {
    const gate = deferred<number>();
    const count = query(async () => 0, "count-predict");
    const original = action(async (_amount: number) => gate.promise, "increment-predict");
    const optimistic = withOptimism(original, {
      updates: [
        { query: count, args: () => [], predict: ([amount]) => [{ op: "add", by: amount }] },
      ],
    });
    expect(optimistic).toBe(original);
    expect(
      Object.getOwnPropertyDescriptor(original, Symbol.for("karst.reactive-data.optimism.v1"))
        ?.enumerable,
    ).toBe(false);
    let view!: OptimisticScalarView;
    let run!: (amount: number) => Promise<number>;
    const dispose = mount(() => {
      view = createOptimisticView(count, () => []);
      run = useAction(optimistic);
    });
    try {
      await drain();
      expect(view.mode).toBe("native");
      expect(view.value()).toBe(0);
      const pending = run(2);
      await drain();
      expect(view.value()).toBe(2);
      expect(view.pending()).toEqual([
        expect.objectContaining({ status: "native-held", operation: 0 }),
      ]);
      gate.resolve(2);
      await pending;
      await drain();
      expect(view.pending()).toEqual([]);
    } finally {
      dispose();
    }
  });

  test("two list views receive one action and expose temporary rows without canonical IDs", async () => {
    const gate = deferred<{ id: number }>();
    const tasks = query(async () => [{ id: 1, title: "Before" }], "tasks-predict");
    const create = withOptimism(
      action(async (_title: string) => gate.promise, "create-predict"),
      {
        updates: [
          {
            query: tasks,
            args: () => [],
            predict: ([title]) => [
              { op: "insert", row: { title }, resultKey: (result) => result.id },
            ],
          },
        ],
      },
    );
    let first!: OptimisticListView<Record<string, unknown>, string | number>;
    let second!: OptimisticListView<Record<string, unknown>, string | number>;
    let run!: (title: string) => Promise<{ id: number }>;
    const dispose = mount(() => {
      first = createOptimisticView(tasks, () => [], { key: "id" });
      second = createOptimisticView(tasks, () => [], { key: "id" });
      run = useAction(create);
    });
    try {
      await drain();
      const pending = run("Now");
      await drain();
      for (const view of [first, second]) {
        expect(view.rows().map((row) => row.data.title)).toEqual(["Before", "Now"]);
        expect(view.rows()[1]).toEqual(
          expect.objectContaining({ id: undefined, provisional: true }),
        );
        expect(view.pending()).toHaveLength(1);
      }
      gate.resolve({ id: 2 });
      await pending;
    } finally {
      dispose();
    }
  });

  test("disjoint edits predict together and retain separate native markers", async () => {
    const firstGate = deferred<void>();
    const secondGate = deferred<void>();
    let calls = 0;
    const tasks = query(
      async () => [
        { id: 1, title: "One" },
        { id: 2, title: "Two" },
      ],
      "tasks-disjoint",
    );
    const save = withOptimism(
      action(async (_id: number, _title: string) => {
        calls += 1;
        return calls === 1 ? firstGate.promise : secondGate.promise;
      }, "save-disjoint"),
      {
        updates: [
          {
            query: tasks,
            args: () => [],
            predict: ([id, title]) => [{ op: "set", key: id, fields: { title } }],
          },
        ],
      },
    );
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    let run!: (id: number, title: string) => Promise<void>;
    const dispose = mount(() => {
      view = createOptimisticView(tasks, () => [], { key: "id" });
      createEffect(
        () => view.rows().map((row) => row.data.title),
        () => undefined,
      );
      run = useAction(save);
    });
    try {
      await drain();
      expect(view.rows().map((row) => row.data.title)).toEqual(["One", "Two"]);
      const a = run(1, "A").catch(() => undefined);
      await drain();
      const b = run(2, "B");
      await drain();
      expect(calls).toBe(2);
      expect(view.rows().map((row) => row.data.title)).toEqual(["A", "B"]);
      expect(view.pending()).toHaveLength(2);
      secondGate.reject(new Error("rejected"));
      await b.catch(() => undefined);
      await drain();
      firstGate.resolve();
      await a;
      await drain();
      expect(view.pending()).toHaveLength(0);
    } finally {
      dispose();
    }
  });

  test("matches query identity before a shared Router key and preserves .with arguments", async () => {
    const gate = deferred<void>();
    const original = query(async (_scope: string) => 0, "shared-count");
    const other = query(async (_scope: string) => 100, "shared-count");
    const increment = withOptimism(
      action(async (_scope: string, _amount: number) => gate.promise, "bound-increment"),
      {
        updates: [
          {
            query: original,
            args: ([scope]) => [scope],
            predict: ([, amount]) => [{ op: "add", by: amount }],
          },
        ],
      },
    );
    let first!: OptimisticScalarView;
    let second!: OptimisticScalarView;
    let run!: (amount: number) => Promise<void>;
    const dispose = mount(() => {
      first = createOptimisticView(original, () => ["alpha"] as [string]);
      second = createOptimisticView(other, () => ["alpha"] as [string]);
      run = useAction(increment.with("alpha"));
    });
    try {
      await drain();
      const pending = run(3);
      await drain();
      expect(first.value()).toBe(3);
      expect(first.pending()).toHaveLength(1);
      expect(second.pending()).toHaveLength(0);
      gate.resolve();
      await pending;
    } finally {
      dispose();
    }
  });

  test("an invalid later operation publishes a fault without a partial native write", async () => {
    const gate = deferred<void>();
    const tasks = query(async () => [{ id: 1, title: "Old" }], "invalid-predict");
    const save = withOptimism(
      action(async () => gate.promise, "invalid-save"),
      {
        updates: [
          {
            query: tasks,
            args: () => [],
            predict: () => [
              { op: "set", key: 1, fields: { title: "New" } },
              { op: "add", key: 1, field: "title", by: 1 },
            ],
          },
        ],
      },
    );
    let view!: OptimisticListView<Record<string, unknown>, string | number>;
    let run!: () => Promise<void>;
    const dispose = mount(() => {
      view = createOptimisticView(tasks, () => [], { key: "id" });
      run = useAction(save);
    });
    try {
      await drain();
      const pending = run();
      await drain();
      expect(view.rows()[0]?.data.title).toBe("Old");
      expect(view.fault()?.code).toBe("KST_OPTIMISTIC_PREDICTION_INVALID");
      expect(view.fault()?.params).toEqual(
        expect.objectContaining({ operation: 1, reason: "numeric-overflow" }),
      );
      expect(view.pending()).toHaveLength(0);
      gate.resolve();
      await pending;
    } finally {
      dispose();
    }
  });

  test.each([
    ["neither", false, false, "native", true],
    ["refresh only", true, false, "native", false],
    ["optimism only", false, true, "managed", true],
    ["both", true, true, "managed", false],
  ] as const)(
    "%s provider combination selects independent refresh and optimism modes",
    async (_name, hasRefresh, hasOptimism, expectedMode, polls) => {
      const interval = vi
        .spyOn(globalThis, "setInterval")
        .mockReturnValue(1 as unknown as ReturnType<typeof setInterval>);
      const subscribe = vi.fn(() => () => undefined);
      const bindView = vi.fn(() => () => undefined);
      if (hasRefresh || hasOptimism) {
        (globalThis as Record<PropertyKey, unknown>)[
          Symbol.for("karst.reactive-data.provider.v1")
        ] = {
          revision: 1,
          ...(hasRefresh ? { refresh: { subscribe } } : {}),
          ...(hasOptimism ? { optimism: { bindView } } : {}),
        };
      }
      const count = query(async () => 0, "independent-drivers");
      const live = withLiveRefresh(count, { pollIntervalMs: 17 });
      let mode!: "native" | "managed";
      const dispose = mount(() => {
        void live();
        mode = createOptimisticView(count, () => []).mode;
      });
      try {
        await drain();
        expect(mode).toBe(expectedMode);
        expect(subscribe).toHaveBeenCalledTimes(hasRefresh ? 1 : 0);
        expect(bindView).toHaveBeenCalledTimes(hasOptimism ? 1 : 0);
        expect(interval).toHaveBeenCalledTimes(polls ? 1 : 0);
        if (polls) expect(interval).toHaveBeenCalledWith(expect.any(Function), 17);
      } finally {
        dispose();
      }
    },
  );

  /** Mounts one read of `live` under a refresh provider installed globally or through the Context. */
  function mountUnder(source: "global" | "context", subscribe: () => unknown, live: () => unknown) {
    const provider = { revision: 1 as const, refresh: { subscribe } };
    if (source === "global") {
      (globalThis as Record<PropertyKey, unknown>)[Symbol.for("karst.reactive-data.provider.v1")] =
        provider;
    }
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => {
            void live();
            return null;
          },
        },
      ],
    });
    return render(
      () =>
        source === "global"
          ? Router({})
          : withLiveRefresh.Context({
              value: provider as never,
              get children() {
                return Router({});
              },
            }),
      document.body,
    );
  }

  test.each(["global", "context"] as const)(
    "a %s refresh provider that returns nothing for a query leaves it polling",
    async (source) => {
      const interval = vi
        .spyOn(globalThis, "setInterval")
        .mockReturnValue(1 as unknown as ReturnType<typeof setInterval>);
      const subscribe = vi.fn(() => null);
      const live = withLiveRefresh(
        query(async () => 0, `${source}-refresh-declines`),
        { pollIntervalMs: 17 },
      );
      const dispose = mountUnder(source, subscribe, live);
      try {
        await drain();
        expect(subscribe).toHaveBeenCalledOnce();
        expect(interval).toHaveBeenCalledWith(expect.any(Function), 17);
      } finally {
        dispose();
      }
    },
  );

  test.each(["global", "context"] as const)(
    "a %s refresh provider whose subscribe throws faults the read and never polls",
    (source) => {
      const interval = vi
        .spyOn(globalThis, "setInterval")
        .mockReturnValue(1 as unknown as ReturnType<typeof setInterval>);
      const fault = new Error(
        "KST_QUERY_CAPABILITY_INVALID: live query provider ownership is ambiguous",
      );
      const subscribe = vi.fn(() => {
        throw fault;
      });
      const live = withLiveRefresh(
        query(async () => 0, `${source}-refresh-throws`),
        { pollIntervalMs: 17 },
      );
      // With no `<Errored>` boundary, Solid's halt rethrows the driver's own error.
      let thrown: unknown;
      try {
        mountUnder(source, subscribe, live)();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(fault);
      expect(subscribe).toHaveBeenCalledOnce();
      expect(interval).not.toHaveBeenCalled();
    },
  );

  test("two roots keep their scoped refresh and optimism providers separate", async () => {
    const globalBind = vi.fn(() => () => undefined);
    (globalThis as Record<PropertyKey, unknown>)[Symbol.for("karst.reactive-data.provider.v1")] = {
      revision: 1,
      optimism: { bindView: globalBind },
    };
    const refreshSubscribe = vi.fn(() => () => undefined);
    const managedBind = vi.fn(() => () => undefined);
    const count = query(async () => 0, "two-scoped-roots");
    const live = withLiveRefresh(count);
    const mountScoped = (
      provider: {
        revision: 1;
        refresh?: { subscribe: typeof refreshSubscribe };
        optimism?: { bindView: typeof managedBind };
      },
      build: () => void,
    ) => {
      const host = document.createElement("div");
      document.body.append(host);
      const Router = createRouter({
        history: memoryHistory(),
        routes: [
          {
            path: "/",
            component: () => {
              build();
              return null;
            },
          },
        ],
      });
      return render(
        () =>
          withLiveRefresh.Context({
            value: provider,
            get children() {
              return Router({});
            },
          }),
        host,
      );
    };
    let refreshMode!: "native" | "managed";
    let optimisticMode!: "native" | "managed";
    const stopRefresh = mountScoped(
      { revision: 1, refresh: { subscribe: refreshSubscribe } },
      () => {
        void live();
        refreshMode = createOptimisticView(count, () => []).mode;
      },
    );
    const stopOptimism = mountScoped({ revision: 1, optimism: { bindView: managedBind } }, () => {
      optimisticMode = createOptimisticView(count, () => []).mode;
    });
    try {
      await drain();
      expect(refreshMode).toBe("native");
      expect(optimisticMode).toBe("managed");
      expect(refreshSubscribe).toHaveBeenCalledOnce();
      expect(managedBind).toHaveBeenCalledOnce();
      expect(globalBind).not.toHaveBeenCalled();
      stopRefresh();
      expect(managedBind).toHaveBeenCalledOnce();
    } finally {
      stopOptimism();
    }
  });
});
