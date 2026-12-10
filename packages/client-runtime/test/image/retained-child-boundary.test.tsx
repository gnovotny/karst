// @vitest-environment jsdom
//
// A retained child reports to the boundary that encloses its CURRENT claimant.
//
// A keyed `Show` retry builds a new `Errored`/`Loading` pair, and the hoisted child instance is
// reclaimed under it. Every owner names its boundary in its context record, and every provider
// below the child's detached root copies that record once, at creation. The root's record names a
// `ClaimantBoundary` instead of a concrete boundary, so each copy captures the forwarder and the
// reclaim retargets all of them. Without it, a child first built under a failed load stays
// behind the dead `Errored` fallback: its effects are held for a reveal that never comes, and it
// renders empty where stock renders the retried rows.
//
// Each case runs once with stock components and once through the authored emit
// `_$at(Component, site, "site")`, comparing the document after every stage.
import { describe, expect, test } from "vitest";
import {
  createComponent,
  createContext,
  createMemo,
  createSignal,
  Errored,
  flush,
  getOwner,
  Loading,
  setDetachedRootsHook,
  Show,
  useContext,
  type Component,
} from "solid-js";
import { createErrorBoundary } from "solid-js/internal";
import { render, type JSX } from "@solidjs/web";
import type { SiteRecord, SlotId } from "@karst/atlas";
import * as solidWeb from "@solidjs/web";
import * as solid from "solid-js";
import { getContext, setContext } from "solid-js/signals";
import { ClaimantBoundary } from "../../src/claimant-boundary";
import { installClientExecution } from "../../src/image/install";
import { imageBoundaryKey } from "../../src/image/solid-boundary";
import { clientSolidWebOf } from "../../src/shared-client-adapter";

const APP: SlotId = "app/main.tsx#App";
type Rows = readonly string[];
type Kit = { at: <C>(component: C, id: string, kind?: "site" | "show" | "for") => C };
type Owner = NonNullable<ReturnType<typeof getOwner>>;
interface Boundary {
  readonly _type: number;
  readonly _parent: Boundary | null;
}

const Ctx = createContext("none");
let constructions = 0;
/** An owner the child created once, at construction, below its provider. */
let inner: Owner | undefined;
/** The boundary enclosing the current attempt's content. */
let live: Boundary | undefined;

function Box(props: { children?: JSX.Element }) {
  constructions += 1;
  inner = getOwner()!;
  return <div class="box">{props.children}</div>;
}

/** Kobalte's shape: a provider between the root and readers built once, at construction. */
function Provided(props: { rows: Rows; children?: JSX.Element }) {
  constructions += 1;
  return (
    <Ctx value="inner">
      <Inner rows={props.rows}>{props.children}</Inner>
    </Ctx>
  );
}
function Inner(props: { rows: Rows; children?: JSX.Element }) {
  const label = createMemo(() => props.rows.join(","));
  inner = getOwner()!;
  return (
    <div class="inner">
      {useContext(Ctx)}:{label()}
      <span>{props.children}</span>
    </div>
  );
}

type Case = (kit: Kit, rows: () => Rows) => JSX.Element;
const CASES: Record<string, Case> = {
  plain: (k, rows) => {
    const B = k.at(Box, "s11");
    return (
      <B>
        <span>{rows().join(",")}</span>
      </B>
    );
  },
  nestedProvider: (k, rows) => {
    const P = k.at(Provided, "s11");
    return <P rows={rows()}>tail</P>;
  },
};

/** The first boundary with a status type on `owner`'s chain: a forwarder has none. */
function statusBoundary(owner: Owner): Boundary | undefined {
  let b = owner._context[imageBoundaryKey()] as Boundary | null | undefined;
  while (b != null && b._type === 0) b = b._parent;
  return b ?? undefined;
}

interface Load {
  readonly promise: Promise<Rows>;
  readonly resolve: (rows: Rows) => void;
  readonly reject: (error: unknown) => void;
}
function load(): Load {
  let resolve!: (rows: Rows) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Rows>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}
const turn = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
};

interface Run {
  readonly seen: Readonly<Record<string, string>>;
  readonly built: number;
  /** After the retry: the child's construction-time owner reports to the retry's boundary. */
  readonly routed: boolean;
}

async function run(
  name: string,
  wrapped: boolean,
  failFirst: boolean,
  hoistShow: boolean,
): Promise<Run> {
  document.body.replaceChildren();
  constructions = 0;
  inner = undefined;
  live = undefined;
  const store = installClientExecution();
  const site = (id: string): SiteRecord => ({
    id,
    nfId: `n-${id}`,
    decl: APP,
    span: [1, 0, 20, 0],
  });
  const kit: Kit = {
    at: (component, id, kind = "site") =>
      (wrapped
        ? store._$at(component as Component, site(id), kind)
        : component) as typeof component,
  };
  const loads = [load(), load(), load()];
  const [version, setVersion] = createSignal(0);
  const [attempt, setAttempt] = createSignal(1);
  store._$define(APP, () => {
    const rows = createMemo(() => loads[version()]!.promise);
    // `Errored` and `Loading` stay in the authored tree either way (`chain.ts`); `Show` may hoist.
    const ShowAt = hoistShow ? kit.at(Show, "s1", "show") : Show;
    const ErroredAt = kit.at(Errored, "s2");
    const LoadingAt = kit.at(Loading, "s3");
    return (
      <section>
        <ShowAt when={attempt()} keyed>
          {(_attempt: number) => (
            <ErroredAt fallback={<div role="alert">failed</div>}>
              <LoadingAt fallback={<p>loading</p>}>
                {(() => {
                  live = getOwner()!._context[imageBoundaryKey()] as Boundary;
                  return CASES[name]!(kit, rows);
                })()}
              </LoadingAt>
            </ErroredAt>
          )}
        </ShowAt>
      </section>
    );
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(store._$ref(APP) as Component, {}), host);
  const seen: Record<string, string> = {};
  const snap = (label: string) => {
    seen[label] = host.innerHTML;
  };
  let routed = false;
  try {
    flush();
    snap("mount");
    if (failFirst) loads[0]!.reject(new Error("offline"));
    else loads[0]!.resolve(["a"]);
    await turn();
    snap("first");
    setVersion(1);
    setAttempt(2);
    flush();
    snap("retry pending");
    routed = inner !== undefined && live !== undefined && statusBoundary(inner) === live;
    loads[1]!.resolve(["b", "c"]);
    await turn();
    snap("retry landed");
    setVersion(2);
    flush();
    snap("refetch pending");
    loads[2]!.resolve([]);
    await turn();
    snap("refetch landed");
  } catch (error) {
    seen.thrown = String(error);
  } finally {
    try {
      dispose();
    } catch {
      /* ignore */
    }
    store.dispose();
  }
  return { seen, built: constructions, routed };
}

describe("the boundary key probe", () => {
  test("finds the kernel's boundary key and reads the enclosing boundary through it", () => {
    const key = imageBoundaryKey();
    expect(typeof key).toBe("symbol");
    expect(imageBoundaryKey()).toBe(key);
    let inside: unknown;
    let outside: unknown;
    const host = document.createElement("div");
    const dispose = render(() => {
      outside = getOwner()!._context[key];
      return (
        <Loading fallback="wait">
          {(() => {
            inside = getOwner()!._context[key];
            return "ok";
          })()}
        </Loading>
      );
    }, host);
    dispose();
    expect(outside).toBeUndefined();
    expect(inside).toMatchObject({ _type: 1, _parent: null });
  });

  test("binds an interpreted library's key with its runtime", () => {
    const bound = clientSolidWebOf({ ...solidWeb, ...solid } as unknown as Record<string, unknown>);
    expect(bound.ok && bound.web.boundaryKey).toBe(imageBoundaryKey());
  });
});

describe("a retained child claimed after its Errored is gone", () => {
  // BUGS #1610: behind the Errored's fallback the child's effect is withdrawn. The Errored is
  // disposed and the child stays unclaimed for a flush (an interpreted library instance held
  // across an update phase); the claim that follows hands it the effect back.
  test("re-runs the effect the disposed Errored withdrew at the later claim", () => {
    const key = imageBoundaryKey();
    const log: string[] = [];
    const [fails, setFails] = createSignal(false);
    let forwarder: ClaimantBoundary | undefined;
    let root: Owner | undefined;
    const mount = () =>
      solid.createRoot((dispose) => {
        solid.createRenderEffect(
          createErrorBoundary(
            () => {
              const claimant = getOwner()!;
              if (forwarder === undefined) {
                forwarder = new ClaimantBoundary(key, claimant);
                solid.runWithOwner(null, () =>
                  solid.createRoot(() => {
                    root = getOwner()!;
                    root._context = forwarder!.context(claimant._context);
                    solid.createEffect(
                      () => "r",
                      (value, prev) => {
                        log.push(`run ${value} prev ${String(prev)}`);
                        return () => log.push("cleanup");
                      },
                    );
                  }),
                );
              } else forwarder.retarget(claimant);
              return createMemo(() => {
                if (fails()) throw new Error("broken");
                return "content";
              });
            },
            () => "fallback",
          ),
          () => {},
        );
        return dispose;
      });
    setDetachedRootsHook(() => (root === undefined ? [] : [root]));
    try {
      const first = mount();
      flush();
      log.length = 0;
      setFails(true);
      flush();
      expect(log).toEqual(["cleanup"]);
      log.length = 0;
      setFails(false);
      first();
      flush();
      expect(log).toEqual([]);
      const second = mount();
      flush();
      expect(log).toEqual(["run r prev undefined"]);
      second();
    } finally {
      setDetachedRootsHook(null);
    }
  });
});

describe("a slot body's component boundary", () => {
  test("restores only the boundary entry of the slot node's context after the body", () => {
    // The body runs with its slot node's context naming the component error boundary, and the
    // record goes back afterwards. A context entry the body itself set on its slot node stays.
    const CHILD: SlotId = "app/main.tsx#Child";
    const Mark = createContext("none");
    const store = installClientExecution();
    let slot: Owner | undefined;
    let during: unknown;
    store._$define(CHILD, () => {
      slot = getOwner()!;
      during = slot._context[imageBoundaryKey()];
      setContext(Mark, "body");
      return <span>child</span>;
    });
    store._$define(APP, () => <div>{createComponent(store._$ref(CHILD) as Component, {})}</div>);
    const host = document.createElement("div");
    const dispose = render(() => createComponent(store._$ref(APP) as Component, {}), host);
    try {
      flush();
      expect(host.textContent).toBe("child");
      expect(during).toMatchObject({ _type: 2 });
      expect(slot!._context[imageBoundaryKey()]).not.toBe(during);
      expect(getContext(Mark, slot!)).toBe("body");
    } finally {
      dispose();
      store.dispose();
    }
  });
});

describe.each(Object.keys(CASES))("a retained %s child across a keyed Show retry", (name) => {
  test.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    "reports to the retry's boundary (failed first load: %s, hoisted Show: %s)",
    async (failFirst, hoistShow) => {
      const stock = await run(name, false, failFirst, hoistShow);
      const wrapped = await run(name, true, failFirst, hoistShow);
      expect(stock.seen.thrown).toBeUndefined();
      // The retry reclaims the one hoisted instance; stock builds one per attempt. Both report to
      // the boundary the retry built, including from below the child's own provider.
      expect({ stock: stock.built, wrapped: wrapped.built }).toEqual({ stock: 2, wrapped: 1 });
      expect({ stock: stock.routed, wrapped: wrapped.routed }).toEqual({
        stock: true,
        wrapped: true,
      });
      const { "retry pending": stockPending, ...stockSettled } = stock.seen;
      const { "retry pending": wrappedPending, ...wrappedSettled } = wrapped.seen;
      expect(wrappedSettled).toEqual(stockSettled);
      // Known divergence while the retry is pending. A stock child is built inside the new
      // `Loading`'s first pass, goes pending there, and the fallback shows. The reclaimed child is
      // already built: the new `Loading` shows content first, and its pending read arrives after,
      // so the boundary holds the frame (it has shown content) and the previous frame stays.
      expect(stockPending).toBe("<section><p>loading</p></section>");
      // rc.21: a child that read the failed first load through its own memo holds nothing, so the
      // retry's frame shows it with that read empty until the retry lands (BUGS.md).
      if (name === "nestedProvider" && failFirst) {
        expect(wrappedPending).toBe(
          '<section><div class="inner"><!--$-->inner<!--/-->:<!--$--><!--/--><span>tail</span></div></section>',
        );
      } else {
        expect(wrappedPending).toBe(wrapped.seen.first);
      }
    },
  );
});

describe("a retained child across a retry under an outer Loading", () => {
  // The retry's pass is held by `gate` outside it (unless `held` is false), and the retry's new
  // `Loading` shows its fallback for `rows`. Stock has two instances: the first attempt's, parked
  // on screen until the pass commits, and the retry's, under the retry's boundaries. The retained
  // instance is both: its render updates apply while the first attempt's frame shows it, and its
  // errors and its own pending reads go where stock's retry instance's go.
  const [count, setCount] = createSignal(0);
  let throwAt: number | undefined;
  function Counter(props: { rows?: Rows }) {
    constructions += 1;
    return (
      <div class="box">
        count=
        {(() => {
          const value = count();
          if (value === throwAt) throw new Error("count");
          return value;
        })()}
        {props.rows?.join(",")}
      </div>
    );
  }
  interface Gate {
    readonly promise: Promise<string>;
    readonly resolve: (value: string) => void;
  }
  function gateLoad(): Gate {
    let resolve!: (value: string) => void;
    const promise = new Promise<string>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  interface RetryOptions {
    /** The count the child throws at. */
    readonly throwAt?: number;
    /** The first load fails. */
    readonly failFirst?: boolean;
    /** The child reads the rows too. */
    readonly childReadsRows?: boolean;
    /** `gate` goes pending with the retry and holds its pass; default true. */
    readonly held?: boolean;
  }

  interface Control {
    readonly options: RetryOptions;
    readonly rows: readonly Load[];
    readonly gates: readonly Gate[];
    setAttempt(value: number): void;
    setRowsVersion(value: number): void;
    setGateVersion(value: number): void;
    snap(label: string): void;
  }
  type Script = (control: Control) => Promise<void>;
  const write = (control: Control, value: number, label: string) => {
    setCount(value);
    flush();
    control.snap(label);
  };

  /** One retry, held by `gate` unless `held` is false. */
  const oneRetry: Script = async (c) => {
    c.setAttempt(2);
    c.setRowsVersion(1);
    if (c.options.held !== false) c.setGateVersion(1);
    flush();
    c.snap("retry");
    write(c, 1, "write");
    c.gates[1]!.resolve("g1");
    await turn();
    c.snap("gate landed");
    c.rows[1]!.resolve(["b"]);
    await turn();
    c.snap("rows landed");
    write(c, 2, "write after");
  };

  async function retryRun(
    wrapped: boolean,
    options: RetryOptions = {},
    script: Script = oneRetry,
  ): Promise<{ seen: Record<string, string>; built: number }> {
    document.body.replaceChildren();
    constructions = 0;
    throwAt = options.throwAt;
    setCount(0);
    flush();
    const store = installClientExecution();
    const site = (id: string): SiteRecord => ({
      id,
      nfId: `n-${id}`,
      decl: APP,
      span: [1, 0, 20, 0],
    });
    const at = <C,>(component: C, id: string, kind: "site" | "show" = "site") =>
      (wrapped ? store._$at(component as Component, site(id), kind) : component) as C;
    const rows = [load(), load(), load()];
    const gates = [gateLoad(), gateLoad(), gateLoad()];
    const [rowsVersion, setRowsVersion] = createSignal(0);
    const [gateVersion, setGateVersion] = createSignal(0);
    const [attempt, setAttempt] = createSignal(1);
    store._$define(APP, () => {
      const rowsRead = createMemo(() => rows[rowsVersion()]!.promise);
      const gate = createMemo(() => gates[gateVersion()]!.promise);
      const ShowAt = at(Show, "s1", "show");
      const ErroredAt = at(Errored, "s2");
      const LoadingAt = at(Loading, "s3");
      const OuterAt = at(Loading, "s9");
      return (
        <OuterAt fallback={<p>outer</p>}>
          <section>
            <i>{gate()}</i>
            <ShowAt when={attempt()} keyed>
              {(_attempt: number) => {
                const C = at(Counter, "s11");
                return (
                  <ErroredAt fallback={<p>failed</p>}>
                    <LoadingAt fallback={<p>loading</p>}>
                      {options.childReadsRows === true ? <C rows={rowsRead()} /> : <C />}
                      <b>{rowsRead().join(",")}</b>
                    </LoadingAt>
                  </ErroredAt>
                );
              }}
            </ShowAt>
          </section>
        </OuterAt>
      );
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = render(() => createComponent(store._$ref(APP) as Component, {}), host);
    const seen: Record<string, string> = {};
    const snap = (label: string) => {
      seen[label] = host.innerHTML;
    };
    try {
      flush();
      if (options.failFirst === true) rows[0]!.reject(new Error("offline"));
      else rows[0]!.resolve(["a"]);
      gates[0]!.resolve("g0");
      await turn();
      snap("first");
      await script({ options, rows, gates, setAttempt, setRowsVersion, setGateVersion, snap });
    } catch (error) {
      seen.thrown = String(error);
    } finally {
      try {
        dispose();
      } catch {
        /* ignore */
      }
      store.dispose();
    }
    return { seen, built: constructions };
  }

  test("keeps updating the visible child until the held retry commits, as stock does", async () => {
    const stock = await retryRun(false);
    const wrapped = await retryRun(true);
    expect({ stock: stock.built, wrapped: wrapped.built }).toEqual({ stock: 2, wrapped: 1 });
    expect(wrapped.seen).toEqual(stock.seen);
    expect(wrapped.seen.write).toContain("count=<!--$-->1<!--/-->");
    expect(wrapped.seen["gate landed"]).toContain("<p>loading</p>");
  });

  test("keeps updating the visible child that also reads the retry's pending rows, as stock does", async () => {
    const stock = await retryRun(false, { childReadsRows: true });
    const wrapped = await retryRun(true, { childReadsRows: true });
    expect({ stock: stock.built, wrapped: wrapped.built }).toEqual({ stock: 2, wrapped: 1 });
    expect(wrapped.seen).toEqual(stock.seen);
    expect(wrapped.seen.write).toContain("count=<!--$-->1<!--/-->");
    expect(wrapped.seen["gate landed"]).toContain("<p>loading</p>");
  });

  test("delivers an error the visible child raises to the retry's Errored before the pass lands (#1341)", async () => {
    const stock = await retryRun(false, { throwAt: 1 });
    const wrapped = await retryRun(true, { throwAt: 1 });
    expect({ stock: stock.built, wrapped: wrapped.built }).toEqual({ stock: 2, wrapped: 1 });
    // rc.21: the error shows as soon as it is raised, while the pass stays held. Stock's parked
    // instance has a zombie `Errored` that cannot redraw, so its frame keeps the last good value
    // until the pass lands (BUGS.md).
    const { write: wrappedWrite, ...wrappedRest } = wrapped.seen;
    const { write: stockWrite, ...stockRest } = stock.seen;
    expect(wrappedRest).toEqual(stockRest);
    expect(stockWrite).toContain("count=");
    expect(wrappedWrite).toContain("<p>failed</p>");
    expect(wrapped.seen["rows landed"]).toContain("<p>failed</p>");
  });

  test("lets the retry's Loading catch the child's own pending read, as stock does", async () => {
    // The child's own read goes pending in the retry's first pass: the retry's fresh `Loading`
    // catches it and shows its fallback, and nothing holds the frame.
    const stock = await retryRun(false, { childReadsRows: true, held: false });
    const wrapped = await retryRun(true, { childReadsRows: true, held: false });
    expect({ stock: stock.built, wrapped: wrapped.built }).toEqual({ stock: 2, wrapped: 1 });
    expect(wrapped.seen).toEqual(stock.seen);
    expect(wrapped.seen.retry).toContain("<p>loading</p>");
  });

  test("lets the retry's Loading catch the child's pending read when the first frame hid it", async () => {
    // The first attempt's `Errored` shows its fallback, so the child is not on screen: its pending
    // read belongs to the retry's `Loading`, which shows its fallback once `gate` lands, as stock's.
    const stock = await retryRun(false, { failFirst: true, childReadsRows: true });
    const wrapped = await retryRun(true, { failFirst: true, childReadsRows: true });
    expect({ stock: stock.built, wrapped: wrapped.built }).toEqual({ stock: 2, wrapped: 1 });
    expect(wrapped.seen).toEqual(stock.seen);
    expect(wrapped.seen["gate landed"]).toContain("<p>loading</p>");
  });

  // A second retry before the held pass commits disposes the first retry's frame at once (it never
  // committed). The child stays on screen in the parked frame, updating, until the pass commits.
  test("keeps the parked frame's child when a second retry supersedes the held one, as stock does", async () => {
    const twoRetries: Script = async (c) => {
      c.setAttempt(2);
      c.setRowsVersion(1);
      c.setGateVersion(1);
      flush();
      c.snap("retry");
      write(c, 1, "write");
      c.setAttempt(3);
      flush();
      c.snap("second retry");
      write(c, 2, "write again");
      c.gates[1]!.resolve("g1");
      await turn();
      c.snap("gate landed");
      c.rows[1]!.resolve(["b"]);
      await turn();
      c.snap("rows landed");
      write(c, 3, "write after");
    };
    const stock = await retryRun(false, { childReadsRows: true }, twoRetries);
    const wrapped = await retryRun(true, { childReadsRows: true }, twoRetries);
    expect({ stock: stock.built, wrapped: wrapped.built }).toEqual({ stock: 3, wrapped: 1 });
    expect(wrapped.seen).toEqual(stock.seen);
    expect(wrapped.seen["write again"]).toContain("count=<!--$-->2<!--/--><!--$-->a<!--/-->");
  });

  test("keeps a committed retry's child when a held retry after it is superseded, as stock does", async () => {
    // The parked frame is itself a retry that reclaimed the child and committed.
    const committedThenTwo: Script = async (c) => {
      c.setAttempt(2);
      c.setRowsVersion(1);
      c.setGateVersion(1);
      flush();
      c.rows[1]!.resolve(["b"]);
      c.gates[1]!.resolve("g1");
      await turn();
      c.snap("retry committed");
      c.setAttempt(3);
      c.setRowsVersion(2);
      c.setGateVersion(2);
      flush();
      c.snap("retry");
      write(c, 1, "write");
      c.setAttempt(4);
      flush();
      c.snap("second retry");
      write(c, 2, "write again");
      c.gates[2]!.resolve("g2");
      await turn();
      c.snap("gate landed");
      c.rows[2]!.resolve(["c"]);
      await turn();
      c.snap("rows landed");
      write(c, 3, "write after");
    };
    const stock = await retryRun(false, {}, committedThenTwo);
    const wrapped = await retryRun(true, {}, committedThenTwo);
    expect({ stock: stock.built, wrapped: wrapped.built }).toEqual({ stock: 4, wrapped: 1 });
    expect(wrapped.seen).toEqual(stock.seen);
    expect(wrapped.seen["write again"]).toContain("count=<!--$-->2<!--/-->");
  });
});
