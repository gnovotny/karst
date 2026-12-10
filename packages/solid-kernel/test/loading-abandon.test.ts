/** @vitest-environment node */
// Karst fork (README "Recorded change set", server hydration.ts and signals.ts rows). An abandoned
// streamed render disposes its root while a `<Loading>` boundary's async retry loop still waits on a
// read. The loop must stop there: a pass under the disposed owner has no id, so its slots re-pend on
// every pass and the body re-runs up to the convergence budget. Since rc.14 (upstream #3750) the
// stopped instance releases its fragment entry once, with no content (a no-op in the renderer once
// the render is abandoned). Separately, a rejecting async memo
// whose serialized channel nobody consumes (a retried or abandoned discovery pass drops its buffered
// serializations) must not surface as an unhandled rejection, while a reader and the serializer
// still observe the rejection.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemo, createProjection, createRoot, ssrScope } from "../solid/src/server/index.js";
import { Loading } from "../solid/src/server/flow.js";
import { ssrHandleError } from "../solid/src/server/hydration.js";
import { sharedConfig } from "../solid/src/server/shared.js";

type Template = { t: string[]; h: Function[]; p: Promise<unknown>[] };

/** The renderer's node resolution, reduced to strings, arrays and function holes. */
function resolveNode(node: unknown, result: Template = { t: [""], h: [], p: [] }): Template {
  if (typeof node === "string" || typeof node === "number") result.t[result.t.length - 1] += String(node);
  else if (Array.isArray(node)) for (const child of node) resolveNode(child, result);
  else if (node !== null && typeof node === "object" && "t" in node) {
    const template = node as Template;
    result.t[result.t.length - 1] += template.t[0];
    result.t.push(...template.t.slice(1));
    result.h.push(...template.h);
    result.p.push(...template.p);
  }
  else if (typeof node === "function") {
    try {
      resolveNode((node as () => unknown)(), result);
    } catch (error) {
      const pending = ssrHandleError(error);
      if (!pending) throw error;
      result.h.push(node as Function);
      result.p.push(pending);
      result.t.push("");
    }
  }
  return result;
}

type Done = { value: unknown; error: unknown };

function streamingContext() {
  const done: Done[] = [];
  const pendingFragments = new Set<string>();
  const serialized = new Map<string, unknown>();
  const context = {
    async: true,
    noHydrate: false,
    escape: (value: unknown) => value,
    resolve: resolveNode,
    ssr: (t: string[], ...holes: unknown[]) => {
      const result: Template = { t: [""], h: [], p: [] };
      holes.forEach((hole, i) => { result.t[result.t.length - 1] += t[i]; resolveNode(hole, result); });
      result.t[result.t.length - 1] += t[t.length - 1];
      return result;
    },
    serialize(id: string, value: unknown) { serialized.set(id, value); },
    replace() {},
    block(_promise: Promise<unknown>) {},
    registerFragment(id: string) {
      pendingFragments.add(id);
      return (value?: unknown, error?: unknown) => {
        pendingFragments.delete(id);
        done.push({ value, error });
        return true;
      };
    },
  };
  return { context, done, serialized, pendingFragments };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

const turn = (ms = 0) => new Promise<void>((settle) => setTimeout(settle, ms));

let saved: unknown;
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
beforeEach(() => {
  saved = sharedConfig.context;
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  sharedConfig.context = saved as typeof sharedConfig.context;
});

/**
 * A boundary whose body reads a fresh promise per pass over one gate, as Router's `query()` does:
 * only the owner-id slot record lets a re-created read adopt the settled answer.
 */
function renderGated(gate: Promise<string>, runs: { count: number }): () => void {
  let dispose!: () => void;
  createRoot((d) => {
    dispose = d;
    const view = Loading({
      fallback: "waiting",
      get children() {
        runs.count += 1;
        const read = createMemo(() => gate.then((value) => value));
        return read();
      },
    } as never) as unknown as () => unknown;
    view();
  }, { id: "t" });
  return dispose;
}

describe("Loading retry loop after the render is abandoned", () => {
  it.each(["pending", "synchronous"] as const)("root disposal releases nested deferStream holds under a %s parent without content writes (#969)", async (parent) => {
    const { context, done } = streamingContext();
    const holds: Promise<unknown>[] = [];
    context.block = (promise: Promise<unknown>) => { holds.push(promise); };
    sharedConfig.context = context as never;
    const outer = deferred<string>();
    const inner = deferred<string>();
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      const view = Loading({
        fallback: "outer waiting",
        get children() {
          const nested = Loading({
            fallback: "inner waiting",
            get children() {
              const read = createMemo(() => inner.promise, { deferStream: true });
              return () => read();
            },
          } as never) as unknown as () => unknown;
          const child = nested();
          return parent === "pending" ? [createMemo(() => outer.promise)(), child] : child;
        },
      } as never) as unknown as () => unknown;
      view();
    }, { id: "t" });
    try {
      expect(holds).toHaveLength(1);
      let held = true;
      void holds[0]!.then(() => { held = false; });
      await turn();
      expect(held).toBe(true);
      dispose();
      await holds[0];
      expect(done).toEqual([]);
      inner.resolve("obsolete");
      outer.resolve("obsolete");
      await turn(10);
      // Each boundary still registered releases its entry once, empty (#3750).
      const release = { value: undefined, error: undefined };
      expect(done).toEqual(parent === "pending" ? [release, release] : [release]);
    } finally {
      dispose();
      inner.resolve("obsolete");
      outer.resolve("obsolete");
      await turn();
    }
  });

  it.each(["pending", "synchronous"] as const)("preserves a same-id %s inner successor (#969)", async (successor) => {
    const { context, pendingFragments, done } = streamingContext();
    sharedConfig.context = context as never;
    const outer = deferred<string>();
    const inner = deferred<string>();
    let retry = false;
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      const view = Loading({
        fallback: "outer waiting",
        get children() {
          const read = createMemo(() => outer.promise);
          const nested = Loading({
            fallback: "inner waiting",
            get children() {
              return retry && successor === "synchronous" ? "SYNC" : createMemo(() => inner.promise)();
            },
          } as never) as unknown as () => unknown;
          return [read(), nested()];
        },
      } as never) as unknown as () => unknown;
      view();
    }, { id: "t" });
    try {
      expect(pendingFragments.size).toBe(2);
      retry = true;
      outer.resolve("replacement");
      await turn(10);
      if (successor === "pending") {
        expect(pendingFragments.size).toBe(1);
        expect(done).toHaveLength(1);
        inner.resolve("ASYNC");
        await turn(10);
        expect(done).toContainEqual({ value: "ASYNC", error: undefined });
      } else {
        expect(done).toContainEqual({ value: "replacementSYNC", error: undefined });
      }
      expect(pendingFragments.size).toBe(0);
    } finally {
      dispose();
      inner.resolve("obsolete");
      await turn();
    }
  });

  it("settles an inner fragment omitted by the enclosing retry without waiting for its source (#969)", async () => {
    const { context, done, pendingFragments } = streamingContext();
    sharedConfig.context = context as never;
    const outer = deferred<string>();
    const inner = deferred<string>();
    let omitInner = false;
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      const view = Loading({
        fallback: "outer waiting",
        get children() {
          const read = createMemo(() => outer.promise);
          if (!omitInner) {
            const nested = Loading({
              fallback: "inner waiting",
              get children() { return createMemo(() => inner.promise)(); },
            } as never) as unknown as () => unknown;
            nested();
          }
          return read();
        },
      } as never) as unknown as () => unknown;
      view();
    }, { id: "t" });
    try {
      expect(pendingFragments.size).toBe(2);
      omitInner = true;
      outer.resolve("replacement");
      await turn(10);
      expect(done).toContainEqual({ value: "replacement", error: undefined });
      expect(pendingFragments.size).toBe(0);
    } finally {
      dispose();
      inner.resolve("obsolete");
      await turn();
    }
  });

  it("keeps an inner fragment a resumed hole retry does not revisit (#969, rc.14 hole resume)", async () => {
    // The hole's first accessor creates the inner boundary and returns a second accessor that
    // suspends. The retry resumes at that second accessor without re-running the first, so the
    // inner boundary stays live: its placeholder is in the output it returns, read only after the
    // hole's scope closes.
    const { context, done } = streamingContext();
    sharedConfig.context = context as never;
    const gate = deferred<string>();
    const inner = deferred<string>();
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      const view = Loading({
        fallback: "outer waiting",
        get children() {
          const read = createMemo(() => gate.promise);
          return [ssrScope(() => () => {
            const nested = Loading({
              fallback: "inner waiting",
              get children() { return createMemo(() => inner.promise)(); },
            } as never) as unknown as () => unknown;
            return () => [read(), nested];
          })];
        },
      } as never) as unknown as () => unknown;
      view();
    }, { id: "t" });
    try {
      gate.resolve("ready");
      await turn(10);
      inner.resolve("INNER");
      await turn(10);
      expect(done).toContainEqual({ value: "INNER", error: undefined });
      expect(done).not.toContainEqual({ value: "", error: undefined });
    } finally {
      dispose();
      await turn();
    }
  });

  it("completes the fragment when the render stays live", async () => {
    const { context, done } = streamingContext();
    sharedConfig.context = context as never;
    const gate = deferred<string>();
    const runs = { count: 0 };
    renderGated(gate.promise, runs);
    expect(runs.count).toBe(1);
    gate.resolve("ready");
    await turn(10);
    expect(runs.count).toBe(2);
    expect(done).toEqual([{ value: "ready", error: undefined }]);
  });

  it("runs no further pass and releases its entry without content once the root is disposed mid-retry", async () => {
    const { context, done } = streamingContext();
    sharedConfig.context = context as never;
    const gate = deferred<string>();
    const runs = { count: 0 };
    const dispose = renderGated(gate.promise, runs);
    expect(runs.count).toBe(1);
    dispose();
    gate.resolve("ready");
    await turn(50);
    expect(runs.count).toBe(1);
    expect(done).toEqual([{ value: undefined, error: undefined }]);
  });
});

describe("an async memo's serialized channel", () => {
  it("does not surface an unread rejection as unhandled; the serializer and a reader still see it", async () => {
    const { context, serialized } = streamingContext();
    sharedConfig.context = context as never;
    const boom = new Error("authored");
    let read!: () => unknown;
    createRoot(() => {
      read = createMemo(async () => {
        await turn();
        throw boom;
      });
    }, { id: "t" });
    const channels = [...serialized.values()];
    expect(channels).toHaveLength(1);
    await turn(20);
    expect(unhandled).toEqual([]);
    await expect(channels[0] as Promise<unknown>).rejects.toBe(boom);
    expect(() => read()).toThrow(boom);
  });
});

describe("the shared server deferred observes unread terminal rejections", () => {
  it.each([
    "hybrid iterable memo",
    "streaming iterable memo",
    "pending-read projection",
    "hybrid iterable projection",
    "streaming iterable projection",
    "promise projection",
  ] as const)("%s preserves the failure for late readers and channels", async (shape) => {
    const { context, serialized } = streamingContext();
    sharedConfig.context = context as never;
    const boom = new Error(shape);
    let read!: () => unknown;
    let dispose!: () => void;
    const fail = async () => { await turn(); throw boom; };
    createRoot((d) => {
      dispose = d;
      if (shape.endsWith("memo")) {
        read = createMemo(async function* () {
          await fail();
          yield "unreachable";
        }, { ssrSource: shape.startsWith("hybrid") ? "hybrid" : "server" });
      } else {
        const options = { ssrSource: shape.startsWith("hybrid") ? "hybrid" as const : "server" as const };
        const pending = shape === "pending-read projection" ? createMemo(fail) : undefined;
        const state = shape.includes("iterable")
          ? createProjection(async function* () {
            await fail();
            yield { value: "unreachable" };
          }, { value: "seed" }, options)
          : createProjection(() => {
            if (pending !== undefined) { pending(); return { value: "unreachable" }; }
            return fail();
          }, { value: "seed" }, options);
        read = () => state.value;
      }
    }, { id: "t" });
    try {
      const channels = [...serialized.values()];
      // A sync projection that only waited on a pending source is not serialized (upstream
      // #5150): the pending-read shape's one channel is its memo's.
      expect(channels).toHaveLength(1);
      // Neither a reader nor a serializer subscribes until after terminal rejection.
      await turn(20);
      expect(unhandled).toEqual([]);
      let readError: unknown;
      try { read(); } catch (error) { readError = error; }
      expect(readError).toBe(boom);
      for (const channel of channels) {
        const outcome = Symbol.asyncIterator in Object(channel)
          ? (channel as AsyncIterable<unknown>)[Symbol.asyncIterator]().next()
          : channel as Promise<unknown>;
        await expect(outcome).rejects.toBe(boom);
      }
    } finally {
      dispose();
    }
  });
});
