// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/onSettled.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

import {
  createEffect,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  createTrackedEffect,
  flush,
  onCleanup,
  onSettled,
  resetErrorHalt
} from "../src/index.js";

afterEach(() => flush());

it("should run callback after flush", () => {
  const log: string[] = [];

  createRoot(() => {
    log.push("sync");
    onSettled(() => {
      log.push("settled");
    });
    log.push("after onSettled call");
  });

  expect(log).toEqual(["sync", "after onSettled call"]);
  flush();
  expect(log).toEqual(["sync", "after onSettled call", "settled"]);
});

it("observes ref writes from the render phase before a dynamically created callback", () => {
  const seen: (string | undefined)[] = [];
  const tracked: (string | undefined)[] = [];
  const cleanup = vi.fn();
  let open!: (value: boolean) => void;
  const dispose = createRoot(dispose => {
    const [opened, setOpened] = createSignal(false);
    open = setOpened;
    createMemo(() => {
      if (!opened()) return;
      const [ref, setRef] = createSignal<string | undefined>(undefined, { ownedWrite: true });
      onSettled(() => { seen.push(ref()); return cleanup; });
      createTrackedEffect(() => { tracked.push(ref()); });
      createRenderEffect(() => "content", value => { setRef(value); }, { schedule: true });
    });
    return dispose;
  });
  flush();
  open(true);
  flush();
  expect(seen).toEqual(["content"]);
  // Stock: a tracked effect re-runs for a same-pass write (#4598); onSettled alone is one-shot.
  expect(tracked).toEqual([undefined, "content"]);
  flush();
  expect(seen).toEqual(["content"]);
  expect(cleanup).not.toHaveBeenCalled();
  dispose();
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it("waits for render-phase ref writes without an owner", () => {
  const seen: (string | undefined)[] = [];
  let ref!: () => string | undefined;
  const dispose = createRoot(dispose => {
    const [value, setValue] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    ref = value;
    createRenderEffect(() => "content", next => { setValue(next); }, { schedule: true });
    return dispose;
  });
  onSettled(() => { seen.push(ref()); });
  flush();
  expect(seen).toEqual(["content"]);
  dispose();
});

it("does not fire a deferred callback after its owner is disposed", () => {
  const setup = vi.fn();
  const dispose = createRoot(dispose => {
    const [, setRef] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    onSettled(setup);
    createRenderEffect(() => "content", value => { setRef(value); }, { schedule: true });
    // This user effect follows the first onSettled attempt in the queue.
    createEffect(() => true, () => { dispose(); });
    return dispose;
  });
  flush();
  expect(setup).not.toHaveBeenCalled();
  dispose();
});

it("does not wait on an unrelated parked async transition", async () => {
  let land!: (value: string) => void;
  const flight = new Promise<string>(resolve => { land = resolve; });
  let change!: (value: boolean) => void;
  const disposeAsync = createRoot(dispose => {
    const [loading, setLoading] = createSignal(false);
    change = setLoading;
    const value = createMemo(() => loading() ? flight : "ready");
    createRenderEffect(value, () => {});
    return dispose;
  });
  flush();
  change(true);
  flush();
  const seen: (string | undefined)[] = [];
  const dispose = createRoot(dispose => {
    const [ref, setRef] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    onSettled(() => { seen.push(ref()); });
    createRenderEffect(() => "content", value => { setRef(value); }, { schedule: true });
    return dispose;
  });
  flush();
  expect(seen).toEqual(["content"]);
  land("done");
  await flight;
  await Promise.resolve();
  flush();
  expect(seen).toEqual(["content"]);
  dispose();
  disposeAsync();
});

it("should run without owner", () => {
  const log: string[] = [];

  onSettled(() => {
    log.push("settled");
  });

  expect(log).toEqual([]);
  flush();
  expect(log).toEqual(["settled"]);
});

it("should run nested callbacks without owner", () => {
  const log: string[] = [];

  onSettled(() => {
    log.push("outer");
    onSettled(() => {
      log.push("inner");
    });
  });

  flush();
  expect(log).toEqual(["outer", "inner"]);
});

it("should run nested callbacks inside an owner", () => {
  const log: string[] = [];

  createRoot(() => {
    onSettled(() => {
      log.push("outer");
      onSettled(() => {
        log.push("inner");
      });
    });
  });

  flush();
  expect(log).toEqual(["outer", "inner"]);
});

it("should throw when owner-backed onSettled calls flush reentrantly", () => {
  const log: string[] = [];
  const values: number[] = [];

  createRoot(() => {
    const [count, setCount] = createSignal(0);

    createEffect(
      () => count(),
      v => {
        values.push(v);
      }
    );

    onSettled(() => {
      log.push("outer");
      onSettled(() => {
        log.push("inner");
      });
      setCount(v => v + 5);
      flush();
      setCount(v => v + 5);
      setCount(v => v + 5);
    });
  });

  expect(() => flush()).toThrow(
    "Cannot call flush() from inside onSettled or createTrackedEffect. flush() is not reentrant there."
  );
  expect(log).toEqual(["outer"]);
  expect(values[0]).toBe(0);
  expect(values.at(-1)).toBe(0);
  resetErrorHalt();
});

it("should forbid onCleanup inside owner-backed onSettled", () => {
  createRoot(() => {
    onSettled(() => {
      expect(() => onCleanup(() => {})).toThrow(
        "Cannot use onCleanup inside createTrackedEffect or onSettled; return a cleanup function instead"
      );
    });
  });

  flush();
});

it("should call cleanup when disposed", () => {
  const cleanup = vi.fn();

  const dispose = createRoot(d => {
    onSettled(() => cleanup);
    return d;
  });

  flush();
  expect(cleanup).toHaveBeenCalledTimes(0);

  dispose();
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it("should reject a returned cleanup in an unowned scope (#2766)", () => {
  const cleanup = vi.fn();

  // No owner: an out-of-band fire has no owner lifecycle to bind a cleanup to.
  // Returning one is a dev-mode error; the cleanup is never run.
  onSettled(() => cleanup);

  expect(() => flush()).toThrow("[SETTLED_CLEANUP_UNOWNED]");
  expect(cleanup).toHaveBeenCalledTimes(0);
  resetErrorHalt();
});

it("should reject a returned cleanup from a nested onSettled (#2766)", () => {
  const cleanup = vi.fn();

  // The inner onSettled fires out of band from a children-forbidden owner, so
  // it lands on the unowned path — a returned cleanup must not silently bind to
  // the outer owner's lifecycle. Composing a setup-with-teardown helper here is
  // the reporter's mistake; the fix is to call it from an owned scope instead.
  createRoot(() => {
    onSettled(() => {
      onSettled(() => cleanup);
    });
  });

  expect(() => flush()).toThrow("[SETTLED_CLEANUP_UNOWNED]");
  expect(cleanup).toHaveBeenCalledTimes(0);
  resetErrorHalt();
});

it("should throw on invalid cleanup values", () => {
  createRoot(() => {
    // @ts-ignore intentionally invalid to exercise the dev runtime error path
    onSettled(async () => {});
  });

  expect(() => flush()).toThrow(
    "onSettled callback returned an invalid cleanup value. Return a cleanup function or undefined."
  );
  resetErrorHalt();
});

it("should wait for async to settle before running", async () => {
  const log: string[] = [];
  let resolve: (v: string) => void;
  const promise = new Promise<string>(r => (resolve = r));

  createRoot(() => {
    const $async = createMemo(async () => {
      return await promise;
    });

    // onSettled waits for async to settle - doesn't run while pending
    onSettled(() => {
      log.push("settled: " + $async());
    });
  });

  flush();
  // Callback doesn't run while async is pending
  expect(log).toEqual([]);

  resolve!("resolved");
  await new Promise(r => setTimeout(r, 10));
  flush();
  // Now it runs with the resolved value
  expect(log).toContain("settled: resolved");
});

it("should not track normal signal reads", () => {
  const [$x, setX] = createSignal(0);
  const log: number[] = [];

  createRoot(() => {
    onSettled(() => {
      log.push($x());
    });
  });

  flush();
  expect(log).toEqual([0]);

  // Changing the signal should NOT trigger onSettled again
  setX(1);
  flush();
  expect(log).toEqual([0]);
});

it("should call cleanup on re-run after async settles", async () => {
  const cleanup = vi.fn();
  const effect = vi.fn();
  let resolve: (v: string) => void;
  const promise = new Promise<string>(r => (resolve = r));

  createRoot(() => {
    const $async = createMemo(async () => {
      return await promise;
    });

    onSettled(() => {
      effect($async());
      return cleanup;
    });
  });

  flush();
  // First run aborts due to pending async
  expect(effect).toHaveBeenCalledTimes(0);
  expect(cleanup).toHaveBeenCalledTimes(0);

  resolve!("done");
  await new Promise(r => setTimeout(r, 10));
  flush();
  // Now callback runs
  expect(effect).toHaveBeenCalledWith("done");
});
