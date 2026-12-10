// Karst fork: `createErrorBoundary(fn, fallback, { passThrough })` (README "Recorded change set",
// boundaries.ts passThrough row). An error boundary whose predicate answers true for an error does
// not collect it: the enclosing boundary does, with the error's original source, so that fallback
// heals when the source recomputes cleanly and its `reset()` re-runs the node that threw.
import { afterEach, describe, expect, it } from "vitest";
import {
  createErrorBoundary,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  flush,
  getOwner,
  resetErrorHalt,
  setCaughtErrorHook,
} from "@solidjs/signals";
import { nodeForAccessor } from "../signals/src/core/instrument.js";
import { STATUS_ERROR } from "../signals/src/core/constants.js";
import { globalQueue } from "../signals/src/core/scheduler.js";
import type { Computed } from "../signals/src/core/types.js";

afterEach(() => {
  setCaughtErrorHook(null);
  resetErrorHalt();
});

interface Mounted {
  shown(): unknown;
  outerError(): unknown;
  resetOuter(): void;
  asked: unknown[];
  dispose(): void;
}

/** An outer `Errored` around an inner pass-through boundary around `content`. */
function mount(content: () => unknown, passThrough: (error: unknown) => boolean): Mounted {
  let shown: unknown;
  let outerError: unknown;
  let resetOuter: () => void = () => undefined;
  const asked: unknown[] = [];
  const dispose = createRoot((dispose) => {
    const outer = createErrorBoundary(
      () => createErrorBoundary(content, () => "inner fallback", {
        passThrough: (error) => {
          asked.push(error);
          return passThrough(error);
        },
      }),
      (error, reset) => {
        outerError = error();
        resetOuter = reset;
        return "outer fallback";
      },
    );
    createRenderEffect(outer, (value) => {
      shown = value;
    });
    return dispose;
  });
  flush();
  return { shown: () => shown, outerError: () => outerError, resetOuter: () => resetOuter(), asked, dispose };
}

describe("error boundary passThrough", () => {
  it("leaves a content error to the enclosing boundary, which heals when its source recovers", () => {
    const boom = new Error("boom");
    const [fail, setFail] = createSignal(true);
    const view = mount(() => {
      const value = createMemo(() => {
        if (fail()) throw boom;
        return "content";
      });
      return value;
    }, () => true);
    expect(view.shown()).toBe("outer fallback");
    expect(view.outerError()).toBe(boom);
    expect(view.asked).toContain(boom);
    setFail(false);
    flush();
    expect(view.shown()).toBe("content");
    view.dispose();
  });

  it("lets the enclosing boundary's reset re-run the node that threw", () => {
    const boom = new Error("once");
    let attempts = 0;
    const view = mount(() => createMemo(() => {
      attempts += 1;
      if (attempts === 1) throw boom;
      return "retried";
    }), () => true);
    expect(view.shown()).toBe("outer fallback");
    view.resetOuter();
    flush();
    expect(attempts).toBe(2);
    expect(view.shown()).toBe("retried");
    view.dispose();
  });

  it("passes a later render-effect error by, and collects what the predicate refuses", () => {
    const passed = new Error("passed");
    const kept = new Error("kept");
    const [thrown, setThrown] = createSignal<Error | undefined>(undefined);
    const view = mount(() => {
      createRenderEffect(() => {
        const error = thrown();
        if (error !== undefined) throw error;
      }, () => undefined);
      return "content";
    }, (error) => error === passed);
    expect(view.shown()).toBe("content");
    setThrown(passed);
    flush();
    expect(view.shown()).toBe("outer fallback");
    expect(view.outerError()).toBe(passed);
    setThrown(undefined);
    flush();
    expect(view.shown()).toBe("content");
    setThrown(kept);
    flush();
    expect(view.shown()).toBe("inner fallback");
    view.dispose();
  });
});

// Karst fork: `setCaughtErrorHook` (README "Recorded change set", boundaries.ts caught-error row).
// The boundary that collects an error tells the hook, with the error and the node that threw; a
// pass-through boundary the error passes by does not. The client error hook names neither.
describe("caught error hook", () => {
  it("names the collecting boundary, the error and the node that threw, not a boundary it passed", () => {
    const boom = new Error("boom");
    const [fail, setFail] = createSignal(true);
    const told: { boundary: { _fallback?: boolean }; error: unknown; thrower: object }[] = [];
    setCaughtErrorHook((boundary, error, thrower) => {
      told.push({ boundary: boundary as { _fallback?: boolean }, error, thrower });
    });
    let memo: unknown;
    const view = mount(() => {
      memo = createMemo(() => {
        if (fail()) throw boom;
        return "content";
      });
      return memo;
    }, () => true);
    expect(view.shown()).toBe("outer fallback");
    expect(told.length).toBeGreaterThan(0);
    expect(new Set(told.map((row) => row.boundary)).size).toBe(1);
    expect(told.every((row) => row.error === boom)).toBe(true);
    const [{ boundary, thrower }] = told;
    expect(boundary._fallback).toBe(true);
    expect(thrower).toBe(nodeForAccessor(memo));
    setFail(false);
    flush();
    expect(view.shown()).toBe("content");
    expect(boundary._fallback).toBe(false);
    view.dispose();
  });

  it("is told by the inner boundary when it collects the error itself", () => {
    const kept = new Error("kept");
    const told: unknown[] = [];
    setCaughtErrorHook((_boundary, error) => {
      told.push(error);
    });
    const view = mount(() => {
      throw kept;
    }, () => false);
    expect(view.shown()).toBe("inner fallback");
    expect(told).toEqual(expect.arrayContaining([kept]));
    view.dispose();
  });

  // No public path found hands `caught` an unwrapped error (a thrown value, a `then` getter's
  // throw and an effect's are each recorded as a `StatusError` first), so this drives the
  // kernel's catch seam (`globalQueue.notify`) with one, as a reader reporting it would.
  it("names the node that threw, not a `source` field of the user's own error", () => {
    const own = { query: "a GraphQL source, not a node" };
    const thrown = Object.assign(new Error("user error"), { source: own });
    const throwers: object[] = [];
    setCaughtErrorHook((_boundary, _error, thrower) => {
      throwers.push(thrower);
    });
    let node: Computed<unknown> | undefined;
    const view = mount(() => {
      const value = createMemo(() => "content");
      node = nodeForAccessor(value) as Computed<unknown>;
      return value;
    }, () => false);
    expect(view.shown()).toBe("content");
    globalQueue.notify(node!, STATUS_ERROR, STATUS_ERROR, thrown);
    flush();
    expect(throwers).toEqual([node]);
    view.dispose();
  });

  it("names the node that read the error beside the one that threw it", () => {
    const boom = new Error("shared");
    const shared = createRoot(() =>
      createMemo((): string => {
        throw boom;
      }),
    );
    let readerNode: unknown;
    const told: { thrower: object; reader: object }[] = [];
    setCaughtErrorHook((_boundary, _error, thrower, _held, reader) => {
      told.push({ thrower, reader });
    });
    const view = mount(() => {
      createRenderEffect(
        () => {
          readerNode = getOwner();
          return shared();
        },
        () => undefined,
      );
      return "content";
    }, () => true);
    expect(view.shown()).toBe("outer fallback");
    expect(told.length).toBeGreaterThan(0);
    expect(told.every((row) => row.thrower === nodeForAccessor(shared))).toBe(true);
    expect(told.map((row) => row.reader)).toContain(readerNode);
    view.dispose();
  });
});
