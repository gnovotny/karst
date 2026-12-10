// Karst fork (BUGS #1610; README "Recorded change set", boundaries.ts withdraw row): the content of
// an error boundary stays alive behind its fallback, but the cleanups of its user and tracked
// effects run once the fallback is shown, and those effects re-run at the reveal as a first run.
// A modal's writes outside its region (body `pointer-events`, page `aria-hidden`) go with it.
import { afterEach, describe, expect, it } from "vitest";
import {
  createEffect,
  createErrorBoundary,
  createLoadingBoundary,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  flush,
  getOwner,
  onSettled,
  resetErrorHalt,
  runWithOwner,
  setDetachedRootsHook,
} from "@solidjs/signals";

afterEach(() => {
  resetErrorHalt();
  setDetachedRootsHook(null);
});

/** Records what each effect ran and cleaned up, in order. */
function journal() {
  const log: string[] = [];
  const effect = (name: string, source: () => unknown) =>
    createEffect(source, (value, prev) => {
      log.push(`${name} run ${String(value)} prev ${String(prev)}`);
      return () => log.push(`${name} cleanup`);
    });
  return { log, effect };
}

describe("an error boundary's fallback withdraws its content's effects", () => {
  it("runs their cleanups once the fallback shows and re-runs them as a first run at recovery", () => {
    const { log, effect } = journal();
    const [fail, setFail] = createSignal(false);
    const [count, setCount] = createSignal(1);
    let shown: unknown;
    const dispose = createRoot((dispose) => {
      effect("outside", () => "x");
      const view = createErrorBoundary(
        () => {
          effect("content", count);
          onSettled(() => {
            log.push("settled run");
            return () => log.push("settled cleanup");
          });
          createRenderEffect(
            () => "r",
            () => () => log.push("render cleanup"),
          );
          return createMemo(() => {
            if (fail()) throw new Error("broken");
            return "content";
          });
        },
        () => {
          effect("fallback", () => "f");
          return "fallback";
        },
      );
      createRenderEffect(view, (value) => {
        shown = value;
      });
      return dispose;
    });
    flush();
    expect(log).toEqual(["outside run x prev undefined", "content run 1 prev undefined", "settled run"]);
    log.length = 0;

    setFail(true);
    flush();
    expect(shown).toBe("fallback");
    // Disposal order: the latest created first.
    expect(log).toEqual(["settled cleanup", "content cleanup", "fallback run f prev undefined"]);
    log.length = 0;

    // Behind the fallback a change runs nothing; the reveal runs the latest value as a first run.
    setCount(2);
    flush();
    expect(log).toEqual([]);
    setFail(false);
    flush();
    expect(shown).toBe("content");
    expect(log).toEqual(["fallback cleanup", "content run 2 prev undefined", "settled run"]);
    log.length = 0;

    setCount(3);
    flush();
    expect(log).toEqual(["content cleanup", "content run 3 prev 2"]);
    log.length = 0;
    dispose();
    expect(log).toEqual(["render cleanup", "settled cleanup", "content cleanup", "outside cleanup"]);
  });

  it("re-runs them at a reset and runs no cleanup twice when disposed behind the fallback", () => {
    const { log, effect } = journal();
    let attempts = 0;
    let reset = () => {};
    let shown: unknown;
    const [fail, setFail] = createSignal(false);
    const dispose = createRoot((dispose) => {
      const view = createErrorBoundary(
        () => {
          effect("content", () => "c");
          return createMemo(() => {
            attempts += 1;
            if (fail()) throw new Error("broken");
            return `attempt ${attempts}`;
          });
        },
        (_error, again) => {
          reset = again;
          return "fallback";
        },
      );
      createRenderEffect(view, (value) => {
        shown = value;
      });
      return dispose;
    });
    flush();
    setFail(true);
    flush();
    expect(log).toEqual(["content run c prev undefined", "content cleanup"]);
    log.length = 0;
    setFail(false);
    reset();
    flush();
    expect(shown).toMatch(/^attempt/);
    expect(log).toEqual(["content run c prev undefined"]);
    log.length = 0;
    setFail(true);
    flush();
    expect(log).toEqual(["content cleanup"]);
    log.length = 0;
    dispose();
    expect(log).toEqual([]);
  });

  it("leaves effects behind a Loading fallback alone", async () => {
    const { log, effect } = journal();
    const [key, setKey] = createSignal(0);
    let resolve = (_value: string) => {};
    let shown: unknown;
    const dispose = createRoot((dispose) => {
      const view = createLoadingBoundary(
        () => {
          effect("content", () => "c");
          return createMemo(() =>
            key() === 0 ? "ready" : new Promise<string>((done) => (resolve = done)),
          );
        },
        () => "loading",
        { on: () => key() },
      );
      createRenderEffect(view, (value) => {
        shown = value;
      });
      return dispose;
    });
    flush();
    expect(shown).toBe("ready");
    setKey(1);
    flush();
    await Promise.resolve();
    flush();
    expect(shown).toBe("loading");
    resolve("later");
    await Promise.resolve();
    flush();
    expect(log).toEqual(["content run c prev undefined"]);
    dispose();
  });

  it("gives each effect to its nearest shown boundary across nested fallbacks", () => {
    const { log, effect } = journal();
    const [outerFails, setOuterFails] = createSignal(false);
    const [innerFails, setInnerFails] = createSignal(false);
    let shown: unknown;
    const dispose = createRoot((dispose) => {
      const view = createErrorBoundary(
        () => {
          effect("outer", () => "o");
          const inner = createErrorBoundary(
            () => {
              effect("inner", () => "i");
              return createMemo(() => {
                if (innerFails()) throw new Error("inner");
                return "content";
              });
            },
            () => "inner fallback",
          );
          return createMemo(() => {
            if (outerFails()) throw new Error("outer");
            return inner();
          });
        },
        () => "outer fallback",
      );
      createRenderEffect(view, (value) => {
        shown = value;
      });
      return dispose;
    });
    flush();
    log.length = 0;
    setInnerFails(true);
    flush();
    expect(log).toEqual(["inner cleanup"]);
    log.length = 0;
    setOuterFails(true);
    flush();
    expect(shown).toBe("outer fallback");
    expect(log).toEqual(["outer cleanup"]);
    log.length = 0;
    // The outer reveal runs its own effect; the inner one waits for the inner reveal.
    setOuterFails(false);
    flush();
    expect(shown).toBe("inner fallback");
    expect(log).toEqual(["outer run o prev undefined"]);
    log.length = 0;
    setInnerFails(false);
    flush();
    expect(shown).toBe("content");
    expect(log).toEqual(["inner run i prev undefined"]);
    dispose();
  });

  it("withdraws the effects of two boundaries that fail in one flush, and nothing for a fail undone in it", () => {
    const { log, effect } = journal();
    const [fails, setFails] = createSignal(false);
    const dispose = createRoot((dispose) => {
      for (const name of ["a", "b"]) {
        const view = createErrorBoundary(
          () => {
            effect(name, () => name);
            return createMemo(() => {
              if (fails()) throw new Error(name);
              return name;
            });
          },
          () => "fallback",
        );
        createRenderEffect(view, () => {});
      }
      return dispose;
    });
    flush();
    log.length = 0;
    setFails(true);
    setFails(false);
    flush();
    expect(log).toEqual([]);
    setFails(true);
    flush();
    expect(log).toEqual(["b cleanup", "a cleanup"]);
    log.length = 0;
    setFails(false);
    flush();
    expect(log).toEqual(["a run a prev undefined", "b run b prev undefined"]);
    dispose();
  });

  // A detached root naming the current boundary by context, as a Karst retained child does; its
  // claim repoints the forwarder and tells the boundary it left (`ClaimantBoundary.retarget`).
  it.each(["the disposing flush", "a later flush"])(
    "runs an effect a disposed boundary held when its detached root outlives it (claimed in %s)",
    (when) => {
      const { log, effect } = journal();
      const [fails, setFails] = createSignal(false);
      let target: { _reclaimed?: () => void } | undefined;
      const forward = {
        _type: 0,
        _readers: new Map(),
        _fallback: false,
        _reveal: null,
        get _parent() {
          return target;
        },
      };
      let root: { _context: Record<symbol, unknown> } | undefined;
      setDetachedRootsHook(() => (root ? [root] : []));
      let shown: unknown;
      const mount = (label: string) =>
        createRoot((dispose) => {
          createRenderEffect(
            createErrorBoundary(
              () => {
                const context = (getOwner() as unknown as typeof root)!._context;
                const key = Object.getOwnPropertySymbols(context).find(
                  (k) => (context[k] as { _fallback?: unknown } | null)?._fallback !== undefined,
                )!;
                const left = target;
                target = context[key] as typeof target;
                left?._reclaimed?.();
                if (root === undefined)
                  runWithOwner(null, () =>
                    createRoot(() => {
                      root = getOwner() as unknown as typeof root;
                      root!._context = { ...context, [key]: forward };
                      effect("retained", () => "r");
                    }),
                  );
                return createMemo(() => {
                  if (fails()) throw new Error("broken");
                  return label;
                });
              },
              () => "fallback",
            ),
            (value) => {
              shown = value;
            },
          );
          return dispose;
        });
      const first = mount("first");
      flush();
      log.length = 0;
      setFails(true);
      flush();
      expect(shown).toBe("fallback");
      expect(log).toEqual(["retained cleanup"]);
      log.length = 0;
      // A keyed retry: the old boundary goes, a new one claims the retained root.
      setFails(false);
      first();
      if (when === "a later flush") {
        flush();
        expect(log).toEqual([]);
      }
      const second = mount("second");
      flush();
      expect(shown).toBe("second");
      expect(log).toEqual(["retained run r prev undefined"]);
      second();
    },
  );
});
