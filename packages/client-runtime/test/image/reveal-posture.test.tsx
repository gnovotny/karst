// @vitest-environment jsdom
//
// Issue #932 — "reveal posture does not survive owned deferred control flow".
// #929 — `latest(() => <Slot/>)` must carry posture across the deferred DOM read.
// #930 — one stock Solid `latest`; every import form probes the same flag.
//
// WHAT THIS FILE ASSERTS, AND WHY IT IS NOT A DOM TEST. #932's recorded symptom is a stale DOM,
// but every DOM sequence tried in jsdom is masked: a patch re-runs the containing body, and on
// that re-run `Show`'s memo evaluates INSIDE the body's frame again, which re-mints a correctly
// postured child. A DOM assertion here is a false green. What is NOT masked, and what the repair
// must fix, is the posture the child is minted with. This file asserts that directly.
//
// REAL EMITTED SHAPE. `identity-transform` emits `_$at(_$ref(Slot), __SITES.sN, "site")` and
// `_$at(Show|For, site, kind)`. A bare `_$ref` skips `wrapAt`'s owner/chain hop and is the
// shortcut that hid this once. Every case below goes through `store._$at`.
//
// THE INVARIANT: "the reveal policy is per subtree". A slot created
// anywhere inside a containing slot's subtree must take that subtree's reveal posture.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createComponent,
  createSignal,
  flush,
  For,
  latest,
  Show,
  resetErrorHalt,
  type Component,
} from "solid-js";
import { render } from "@solidjs/web";

import type { SiteRecord, SlotId } from "@karst/atlas";

import { clearFaults, setClientDiagnosticSink } from "../../src/image/faults";
import {
  currentClient,
  installClientExecution,
  type ClientExecutionContext,
} from "../../src/image/install";
import { LoaderFailure } from "../../src/image/patch-loader";
import { beginPatch } from "../../src/image/patch-transaction";
import { setRevealPostureSink, type RevealPosture } from "../../src/image/registry";
import { clearSiteTables, setSiteModuleUrl } from "../../src/image/sites";

const S0: SlotId = "app/main.tsx#S0";
const S1: SlotId = "app/main.tsx#S1";
const S2: SlotId = "app/main.tsx#S2";
const S3: SlotId = "app/main.tsx#S3";

const mounted = new Set<() => void>();

type Posture = { id: string; nested: boolean; stream: boolean; primed: boolean };

function row(posture: RevealPosture): Posture {
  return {
    id: posture.slot,
    nested: posture.nested,
    stream: posture.stream,
    primed: posture.primed,
  };
}

let everRecorded = false;

function captureAll(fn: () => void): Posture[] {
  const seen: Posture[] = [];
  setRevealPostureSink((posture) => void seen.push(row(posture)));
  try {
    fn();
    flush();
  } finally {
    setRevealPostureSink(undefined);
  }
  everRecorded ||= seen.length > 0;
  if (!everRecorded) {
    throw new Error(
      "test setup: registry.ts never called the reveal-posture sink. Do not stub it — a stand-in " +
        "that reports posture the real mint never computed measures nothing.",
    );
  }
  return seen;
}

function capture(fn: () => void, id: SlotId = S0): Posture[] {
  return captureAll(fn).filter((p) => p.id === id);
}

function mount(fn: () => unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const disposeRender = render(() => fn() as never, host);
  const dispose = () => {
    if (!mounted.delete(dispose)) return;
    disposeRender();
    host.remove();
  };
  mounted.add(dispose);
  return host;
}

function site(id: string, decl: SlotId): SiteRecord {
  return { id, nfId: `nf-${id}`, decl, span: [1, 0, 40, 0] };
}

function slotAt(store: ClientExecutionContext, id: SlotId, siteId: string, decl: SlotId = id) {
  return store._$at(store._$ref(id), site(siteId, decl), "site");
}

type Shape = "direct" | "show" | "for";

/**
 * A container S1 holding a nested reference to S0, mounted under Solid `latest` — so the
 * subtree's reveal posture is unambiguously "stream". `shape` decides ONLY how the nested
 * `_$at(_$ref(S0), site, "site")` is reached; `deferred` decides whether it is reached during
 * S1's body run, or by a later recompute driven by a signal write.
 */
function graph(shape: Shape, deferred: boolean) {
  const store = installClientExecution();
  const [visible, setVisible] = createSignal(!deferred);
  const Child = slotAt(store, S0, "s2", S1);
  const ShowAt = store._$at(Show as never, site("s1", S1), "show");
  const ForAt = store._$at(For as never, site("s1", S1), "for");
  store._$define(S0, () => "A0");
  store._$define(
    S1,
    shape === "direct"
      ? () => (
          <span data-slot={S1}>
            A1({visible() ? createComponent(Child as Component, {}) : null})
          </span>
        )
      : shape === "show"
        ? () => (
            <span data-slot={S1}>
              A1(
              {createComponent(ShowAt as Component, {
                get when() {
                  return visible();
                },
                get children() {
                  return createComponent(Child as Component, {});
                },
              })}
              )
            </span>
          )
        : () => (
            <span data-slot={S1}>
              A1(
              {createComponent(ForAt as Component, {
                get each() {
                  return visible() ? [1] : [];
                },
                get children() {
                  return () => createComponent(Child as Component, {});
                },
              })}
              )
            </span>
          ),
  );
  const Root = slotAt(store, S1, "s1", S1);
  const atMount = capture(() => {
    mount(() => <div>{latest(() => createComponent(Root as Component, {})) as never}</div>);
  });
  return {
    store,
    atMount,
    revealChild: () => capture(() => setVisible(true)),
  };
}

const WHOLE_SUBTREE: Posture = { id: S0, nested: true, stream: true, primed: true };

afterEach(() => {
  while (mounted.size > 0) mounted.values().next().value!();
  try {
    currentClient().dispose();
  } catch {
    /* no installed client */
  }
  setClientDiagnosticSink(undefined);
  clearFaults();
  clearSiteTables();
  setSiteModuleUrl(undefined);
  resetErrorHalt();
  flush();
  vi.restoreAllMocks();
});

describe("#932 reveal posture across owned deferred control flow", () => {
  it("CONTROL: a child reached inside the containing body's frame takes the subtree's posture", () => {
    expect(graph("direct", false).atMount[0]).toEqual(WHOLE_SUBTREE);
  });

  it("CONTROL: the owner-chain carrier is subtree-scoped and already survives deferral", () => {
    expect(graph("show", true).revealChild()[0]?.nested).toBe(true);
  });

  it("REPRO: a Show that becomes true after the body returned mints a bare, unprimed child", () => {
    expect(graph("show", true).revealChild()[0]).toEqual(WHOLE_SUBTREE);
  });

  it("REPRO: a For whose list grows after the body returned mints a bare, unprimed child", () => {
    expect(graph("for", true).revealChild()[0]).toEqual(WHOLE_SUBTREE);
  });

  it("REPRO: a plain expression child re-evaluated after the body returned is equally affected", () => {
    expect(graph("direct", true).revealChild()[0]).toEqual(WHOLE_SUBTREE);
  });

  it("a Show already true at mount is minted inside the frame IN JSDOM ONLY", () => {
    expect(graph("show", false).atMount[0]).toEqual(WHOLE_SUBTREE);
  });
});

describe("#929 authored latest(() => Slot) across the deferred DOM read", () => {
  it("mints stream posture when the slot is created inside latest", () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    const Slot = slotAt(store, S0, "s1");
    const minted = capture(() => {
      mount(() => <div>{latest(() => createComponent(Slot as Component, {})) as never}</div>);
    });
    expect(minted[0]).toEqual({ id: S0, nested: false, stream: true, primed: false });
  });

  it("streams the successor while a sibling slot still holds last-good", async () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    store._$define(S3, () => "A3");
    const Blocker = slotAt(store, S0, "s1");
    const Created = slotAt(store, S3, "s1");
    const host = mount(() => {
      const blocker = createComponent(Blocker as Component, {});
      const created = latest(() => createComponent(Created as Component, {}));
      return (
        <>
          <span data-slot={S0}>{blocker as never}</span>
          <span data-reader="created-inside">{created as never}</span>
        </>
      );
    });
    flush();
    expect(host.querySelector('[data-reader="created-inside"]')?.textContent).toBe("A3");

    const tx = beginPatch(
      { write: [S0, S3], add: [], remove: [] },
      { store, report: () => undefined },
    );
    tx.land(S3, () => "B3");
    flush();
    expect(host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("A0");
    expect(host.querySelector('[data-reader="created-inside"]')?.textContent).toBe("B3");

    tx.land(S0, () => "B0");
    await expect(tx.settled).resolves.toEqual({ landed: [S3, S0], failed: [] });
    flush();
    expect(host.querySelector(`[data-slot="${S0}"]`)?.textContent).toBe("B0");
    expect(host.querySelector('[data-reader="created-inside"]')?.textContent).toBe("B3");
  });
});

describe("exact-Solid latest identity", () => {
  it("named, aliased, namespace, and destructured latest all mint stream posture", async () => {
    const solid = await import("solid-js");
    const { latest: named } = solid;
    const aliased = named;
    const ns = solid;
    const { latest: destructured } = ns;
    expect(named).toBe(ns.latest);
    expect(named).toBe(destructured);
    expect(named).toBe(aliased);

    const store = installClientExecution();
    store._$define(S0, () => "A0");
    const Slot = slotAt(store, S0, "s1");
    const run = (fn: typeof named) =>
      capture(() => {
        mount(() => <div>{fn(() => createComponent(Slot as Component, {})) as never}</div>);
      });
    expect(run(named)[0]).toEqual({ id: S0, nested: false, stream: true, primed: false });
    expect(run(aliased)[0]).toEqual({ id: S0, nested: false, stream: true, primed: false });
    expect(run(ns.latest)[0]).toEqual({ id: S0, nested: false, stream: true, primed: false });
    expect(run(destructured)[0]).toEqual({ id: S0, nested: false, stream: true, primed: false });
  });

  it("a higher-order wrapper around latest still mints stream posture", () => {
    const wrap = <T,>(fn: () => T): T => latest(fn);
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    const Slot = slotAt(store, S0, "s1");
    const minted = capture(() => {
      mount(() => <div>{wrap(() => createComponent(Slot as Component, {})) as never}</div>);
    });
    expect(minted[0]).toEqual({ id: S0, nested: false, stream: true, primed: false });
  });

  it("a bare read holds rather than streams", () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    const Slot = slotAt(store, S0, "s1");
    const minted = capture(() => {
      mount(() => <div>{createComponent(Slot as Component, {}) as never}</div>);
    });
    expect(minted[0]).toEqual({ id: S0, nested: false, stream: false, primed: false });
  });

  it("Solid latest around a nested first-read streams the child", () => {
    const store = installClientExecution();
    store._$define(S0, () => "A0");
    const Child = slotAt(store, S0, "s2", S1);
    store._$define(S1, () => (
      <span data-slot={S1}>{latest(() => createComponent(Child as Component, {})) as never}</span>
    ));
    const Root = slotAt(store, S1, "s1");
    const minted = capture(() => {
      mount(() => <div>{createComponent(Root as Component, {}) as never}</div>);
    });
    expect(minted[0]).toEqual({ id: S0, nested: true, stream: true, primed: true });
  });
});

describe("nested ownership and rollback", () => {
  it("a grandchild under a streaming parent takes the subtree posture", () => {
    const store = installClientExecution();
    store._$define(S2, () => "A2");
    const Grandchild = slotAt(store, S2, "s3", S0);
    store._$define(S0, () => createComponent(Grandchild as Component, {}));
    const Child = slotAt(store, S0, "s2", S1);
    store._$define(S1, () => createComponent(Child as Component, {}));
    const Root = slotAt(store, S1, "s1");
    const minted = captureAll(() => {
      mount(() => <div>{latest(() => createComponent(Root as Component, {})) as never}</div>);
    });
    expect(minted.find((p) => p.id === S0)).toEqual({
      id: S0,
      nested: true,
      stream: true,
      primed: true,
    });
    expect(minted.find((p) => p.id === S2)).toEqual({
      id: S2,
      nested: true,
      stream: true,
      primed: true,
    });
  });

  it("a Show-deferred grandchild under a streaming parent is not permanently stale", () => {
    const store = installClientExecution();
    const [visible, setVisible] = createSignal(false);
    store._$define(S2, () => "A2");
    const Grandchild = slotAt(store, S2, "s3", S0);
    const ShowAt = store._$at(Show as never, site("s1", S0), "show");
    store._$define(S0, () =>
      createComponent(ShowAt as Component, {
        get when() {
          return visible();
        },
        get children() {
          return createComponent(Grandchild as Component, {});
        },
      }),
    );
    const Child = slotAt(store, S0, "s2", S1);
    store._$define(S1, () => createComponent(Child as Component, {}));
    const Root = slotAt(store, S1, "s1");
    mount(() => <div>{latest(() => createComponent(Root as Component, {})) as never}</div>);
    flush();
    const minted = capture(() => setVisible(true), S2);
    expect(minted[0]).toEqual({ id: S2, nested: true, stream: true, primed: true });
  });

  it("a rejected delta keeps last-good output and the streaming subtree posture", async () => {
    const store = installClientExecution();
    const [visible, setVisible] = createSignal(false);
    store._$define(S0, () => "A0");
    const Child = slotAt(store, S0, "s2", S1);
    const ShowAt = store._$at(Show as never, site("s1", S1), "show");
    store._$define(S1, () =>
      createComponent(ShowAt as Component, {
        get when() {
          return visible();
        },
        get children() {
          return createComponent(Child as Component, {});
        },
      }),
    );
    const Root = slotAt(store, S1, "s1");
    const host = mount(() => (
      <div data-root>{latest(() => createComponent(Root as Component, {})) as never}</div>
    ));
    flush();

    const tx = beginPatch({ write: [S0], add: [], remove: [] }, { store, report: () => undefined });
    tx.fail(S0, new LoaderFailure(S0, "/m/gone.js", "b3:gone", "fetch"));
    await tx.settled;
    flush();
    expect(host.textContent).toBe("");

    const minted = capture(() => setVisible(true));
    expect(minted[0]).toEqual(WHOLE_SUBTREE);
  });
});
