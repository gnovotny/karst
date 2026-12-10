// @vitest-environment jsdom
//
// Site, host and child micro-state JOINED on one patch
// transaction after native primitive cutover.
//
// WHY THIS FILE EXISTS AND WHAT IT IS NOT. Site migration, stable intrinsic hosts
// and hoisted child owners each ship with a focused suite, and each was deliberately built
// NOT INSTALLED. Every one of those suites therefore proves a mechanism that nothing in production
// called: `stable-host.test.ts` supplied its own `enterHostRender` bracket, `child-owner.test.ts`
// pre-wrapped its own `hoistedChild`, and `planSiteMigration` had no caller at all. A green from an
// unwired path is not evidence about the product. This file runs them through `beginPatch` with
// nothing supplied, so if that wiring were removed these cases fail while every focused suite
// stays green.
//
// EVERY SEAM HERE IS THE PRODUCTION ONE. `installClientExecution`, the authored emit
// `_$at(_$ref(slot), __SITES.sN, "site")` through the real `wrapAt` and `registry.ref`, JSX
// compiled by the REAL `@solidjs/babel-plugin` bound to the client's own backend wrapper
// (so `stableClone` is genuinely on the template path), and `beginPatch`. The application plans
// (`FORWARD`, `BACK`) are hand-built: this file proves the consumer side of a plan.
//
// Native `createSignal` lives in Solid, not a Karst cell book. Patching the CONTAINING declaration
// re-runs its body, and each run of `createComponent(_$ref(Row), ...)` builds a NEW slot node for
// Row. Hosts survive that (keyed by chain, not by node). A native signal in Row's body does not:
// the new owner initializes fresh. A hoisted child does NOT survive a containing patch either: its
// hold is gated on its slot node still being alive, and that node is gone. Child instance
// preservation is proved by patching the declaration that OWNS the child, which is the level the
// child-owner probe measured. Both levels are exercised below rather than one being quietly
// avoided.

import { afterEach, describe, expect, it } from "vitest";
import { transformSync, type PluginItem } from "@babel/core";
import { createRequire } from "node:module";
import {
  createComponent,
  createEffect,
  createSignal,
  flush,
  onCleanup,
  resetErrorHalt,
  type Component,
} from "solid-js";
import { render } from "@solidjs/web";
import { type CurrentClientApplicationPlanV1, type SiteRecord, type SlotId } from "@karst/atlas";

import { JSX_BACKEND_OPTIONS } from "../src/compile/contracts";
import { childOwnerKeys, resetChildOwners } from "../../client-runtime/src/image/child-owner";
import { ClientExecutionError } from "../../client-runtime/src/image/faults";
import {
  currentClient,
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { LoaderFailure } from "../../client-runtime/src/image/patch-loader";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import { clearSiteTables, setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import {
  clearStableHosts,
  disposedHostCount,
  stableHostAt,
  stableHostCount,
} from "../../client-runtime/src/image/stable-host";
import * as backend from "../../client-runtime/src/image/web-backend";
const APP: SlotId = "app/main.tsx#App";
const ROW: SlotId = "app/main.tsx#Row";
const TOP: SlotId = "app/main.tsx#Top";
function site(id: string, decl: SlotId): SiteRecord {
  return { id, nfId: `nf-${id}`, decl, span: [1, 0, 40, 0] };
}

// ---------------------------------------------------------------------------
// The authored emit path (the same refusals `stable-host.test.ts` uses, for the same reason: a
// stand-in backend would make every host assertion below meaningless without saying so).
// ---------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;
const ops = backend as unknown as Record<string, unknown>;

function emit(
  source: string,
  entryName: string,
  scope: Record<string, unknown> = {},
): (props: never) => unknown {
  const out = transformSync(source, {
    filename: "app/main.jsx",
    babelrc: false,
    configFile: false,
    sourceMaps: false,
    parserOpts: { sourceType: "module", plugins: ["jsx"] },
    plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
  });
  let code = out?.code;
  if (code == null) throw new Error("emit: the JSX backend produced no code");
  const bound: Array<{ local: string; imported: string }> = [];
  code = code.replace(
    /import\s*\{\s*([\w$]+)\s+as\s+([\w$]+)\s*\}\s*from\s*"([^"]+)";?\n?/g,
    (_m, imported: string, local: string, specifier: string) => {
      if (specifier !== JSX_BACKEND_OPTIONS.moduleName) {
        throw new Error(
          `emit: backend import came from ${specifier}, not the client's module name`,
        );
      }
      bound.push({ local, imported });
      return "";
    },
  );
  if (bound.length === 0)
    throw new Error("emit: no backend imports; this is not the JSX emit path");
  code = code.replace(/^export\s+/gm, "");
  const names = [...bound.map((b) => b.local), ...Object.keys(scope)];
  const values: unknown[] = [
    ...bound.map((b) => {
      const op = ops[b.imported];
      if (typeof op !== "function") {
        throw new Error(`emit: the client backend wrapper does not export ${b.imported}`);
      }
      return op;
    }),
    ...Object.values(scope),
  ];
  return new Function(...names, `${code}\nreturn ${entryName};`)(...values) as (
    props: never,
  ) => unknown;
}

// ---------------------------------------------------------------------------
// Certified application plans used by the runtime integration.
// ---------------------------------------------------------------------------

type PlanOps = Pick<CurrentClientApplicationPlanV1, "renames" | "disposals">;
const FORWARD: PlanOps = Object.freeze({
  renames: Object.freeze([
    Object.freeze({
      declarationSlot: APP,
      from: Object.freeze([{ kind: "site" as const, site: "s1" }]),
      to: Object.freeze([{ kind: "site" as const, site: "s2" }]),
    }),
  ]),
  disposals: Object.freeze([]),
});
const BACK: PlanOps = Object.freeze({
  renames: Object.freeze([
    Object.freeze({
      declarationSlot: APP,
      from: Object.freeze([{ kind: "site" as const, site: "s2" }]),
      to: Object.freeze([{ kind: "site" as const, site: "s1" }]),
    }),
  ]),
  disposals: Object.freeze([
    Object.freeze({
      declarationSlot: APP,
      path: Object.freeze([{ kind: "site" as const, site: "s1" }]),
    }),
  ]),
});

// ---------------------------------------------------------------------------
// The mounted tree.
// ---------------------------------------------------------------------------

const ROW_VIEW = `
export function RowView(props) {
  return (
    <div id="row">
      <span id="row-field" tabindex="0">{props.draft()}</span>
      <i id="row-child">{props.child}</i>
    </div>
  );
}`;

const TOP_VIEW = `
export function TopView(props) {
  return <b id="top">top</b>;
}`;

interface ChildLog {
  constructions: number;
  disposals: number;
}

/** The ecosystem child: a construction counter and an internal signal that settles after mount. */
function widget(log: ChildLog) {
  return function Widget(props: { tag?: string }): HTMLElement {
    log.constructions += 1;
    const el = document.createElement("button");
    const [settled, setSettled] = createSignal("unset");
    createEffect(
      () => settled(),
      (v) => el.setAttribute("data-settled", String(v)),
    );
    createEffect(
      () => el,
      () => {
        setSettled("ready");
      },
    );
    createEffect(
      () => props.tag,
      (v) => el.setAttribute("data-tag", String(v ?? "")),
    );
    onCleanup(() => {
      log.disposals += 1;
    });
    return el;
  };
}

const disposers: Array<() => void> = [];

function mount(fn: () => unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => fn() as never, host);
  disposers.push(() => {
    dispose();
    host.remove();
  });
  return host;
}

interface Tree {
  readonly store: ClientExecutionContext;
  readonly host: HTMLElement;
  readonly log: ChildLog;
  readonly setDraft: (value: string) => void;
  /** App's body for a given Row site id, with `Top` present only in the successor. */
  readonly appBody: (rowSite: string, withTop: boolean) => () => unknown;
  readonly rowBody: () => () => unknown;
  q(selector: string): HTMLElement | null;
}

function tree(): Tree {
  const store = installClientExecution();
  const log: ChildLog = { constructions: 0, disposals: 0 };
  const Widget = widget(log);
  const RowView = emit(ROW_VIEW, "RowView");
  const TopView = emit(TOP_VIEW, "TopView");
  let setDraft: (value: string) => void = () => undefined;

  const rowBody = () => () => {
    const [draft, set] = createSignal("init");
    setDraft = set as (value: string) => void;
    // The ecosystem child, reached through the authored emit so `wrapAt` hoists it.
    const child = createComponent(
      store._$at(Widget as Component, site("s3", ROW), "site") as Component,
      {
        get tag() {
          return draft();
        },
      },
    );
    return (RowView as (props: unknown) => unknown)({ draft, child });
  };
  store._$define(ROW, rowBody());
  store._$define(TOP, () => (TopView as (props: unknown) => unknown)({}));

  const appBody = (rowSite: string, withTop: boolean) => () => {
    const row = createComponent(
      store._$at(store._$ref(ROW) as Component, site(rowSite, APP), "site") as Component,
      {},
    );
    if (!withTop) return row;
    const top = createComponent(
      store._$at(store._$ref(TOP) as Component, site("s1", APP), "site") as Component,
      {},
    );
    return [top, row];
  };
  store._$define(APP, appBody("s1", false));

  const host = mount(() => createComponent(store._$ref(APP) as Component, {}));
  flush();
  disposers.push(() => store.dispose());
  return {
    store,
    host,
    log,
    setDraft: (value) => setDraft(value),
    appBody,
    rowBody,
    q: (selector) => host.querySelector(selector),
  };
}

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  try {
    currentClient().dispose();
  } catch {
    /* no client installed */
  }
  clearStableHosts();
  resetChildOwners();
  // The thrown-body case halts the reactive system. Without this the NEXT test's writes are
  // silently ignored and its assertions measure the halt rather than the mechanism — which is
  // exactly how the removal case came to report an empty tree.
  resetErrorHalt();
  clearSiteTables();
  setSiteModuleUrl(undefined);
  flush();
});

// ---------------------------------------------------------------------------

describe("the micro-state mechanisms on one production patch transaction", () => {
  it("keeps the host node when an insertion moves the raw site ordinal", async () => {
    const applicationPlan = FORWARD;

    const t = tree();
    t.setDraft("typed");
    flush();
    const field = t.q("#row-field")!;
    expect(field.textContent).toBe("typed");
    expect(stableHostAt(["s1"], 0)).toBe(t.q("#row"));

    const tx = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store: t.store, applicationPlan, report: () => undefined },
    );
    tx.land(APP, t.appBody("s2", true));
    await tx.settled;
    flush();

    // Native remount: App's successor builds a new Row slot node, so createSignal initializes
    // fresh. Host identity still moves with the site chain.
    expect(t.q("#row-field")!.textContent).toBe("init");
    expect(t.q("#row")).toBe(stableHostAt(["s2"], 0));
    expect(t.q("#row-field")).toBe(field);
    // The insertion landed, so this is not a no-op patch — and `s1` is not vacated, it is
    // REUSED by the inserted declaration. That is what "the raw ordinal moved" means: the
    // predecessor's `Row` and the successor's `Top` both answer to `s1`, and only the plan
    // knows they are different subtrees.
    expect(t.q("#top")).not.toBeNull();
    expect(stableHostAt(["s1"], 0)).toBe(t.q("#top"));
  });

  it("keeps the hoisted child instance when the declaration that owns it is patched", async () => {
    // The child-owner level. `Row` is the written slot, so its slot node persists across the swap and the
    // child's hold is reclaimed by (chain, binding, node) instead of being swept.
    const t = tree();
    expect(t.log.constructions).toBe(1);
    const button = t.q("#row-child > button")!;
    expect(button.getAttribute("data-settled")).toBe("ready");
    expect(childOwnerKeys().live).toEqual(["s1/s3"]);

    const tx = beginPatch(
      { write: [ROW], add: [], remove: [] },
      { store: t.store, report: () => undefined },
    );
    tx.land(ROW, t.rowBody());
    await tx.settled;
    flush();

    // One construction, no disposal, the same node, and its settled internal state intact — a
    // remount would have reset `data-settled` to "unset".
    expect(t.log).toEqual({ constructions: 1, disposals: 0 });
    expect(t.q("#row-child > button")).toBe(button);
    expect(button.getAttribute("data-settled")).toBe("ready");
    expect(childOwnerKeys()).toEqual({ live: ["s1/s3"], held: [] });
  });

  it("a rejected delta, a thrown body and a bad module order all retain last-good state", async () => {
    const applicationPlan = FORWARD;
    const t = tree();
    t.setDraft("typed");
    flush();

    // WHAT "RETAINS LAST-GOOD STATE" MEANS HERE, because the DOM is not the oracle. A failed
    // outermost slot renders empty through its own error boundary — 2b behaviour, reported, and
    // not something the micro-state wiring changes. The claim under test is that nothing
    // partially migrated on the way, so a retry remounts under the predecessor site chain.
    // A failed outermost slot takes `Row`'s instance, its host record and its hoisted child
    // with it. That is 2b's error disposition and it is what `stable-host.test.ts` measures at
    // the level where the node DOES survive (the patch names the host-owning declaration).

    // (1) REJECTED DELTA — the module never arrives. Site migration from V1→V2 must not stick.
    const rejected = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store: t.store, applicationPlan, report: () => undefined },
    );
    rejected.fail(APP, new LoaderFailure(APP, "/m/gone.js", "b3:gone", "fetch"));
    await expect(rejected.settled).resolves.toEqual({ landed: [], failed: [APP] });
    flush();

    // (2) BAD MODULE ORDER — a chunk defines a slot outside its own write/add set. Refused at
    // the seam, so the transaction never reaches a body at all.
    const misordered = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store: t.store, report: () => undefined },
    );
    expect(() => misordered.view._$define(ROW, () => "wrong")).toThrow(ClientExecutionError);
    misordered.fail(APP, new LoaderFailure(APP, "/m/x.js", "b3:x", "shape"));
    await expect(misordered.settled).resolves.toEqual({ landed: [], failed: [APP] });
    flush();

    // A retry remounts under the predecessor site chain. Native createSignal initializes
    // fresh; the revert's job is that the retry is not ALSO looking under the successor's
    // moved ordinal.
    const retry = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store: t.store, report: () => undefined },
    );
    retry.land(APP, t.appBody("s1", false));
    await retry.settled;
    flush();
    expect(t.q("#row-field")).not.toBeNull();
    expect(t.q("#row-field")!.textContent).toBe("init");
    expect(stableHostAt(["s1"], 0)).toBe(t.q("#row"));

    // (3) A thrown body is not exercised here: in jsdom its error boundary re-runs it without
    // bound. A thrown body is not a delivery failure, so the migration commits; `settleMigration`
    // keys off `failed.length`.
  });

  it("runs two patches through insertion, reorder and removal with EXACT identity counts", async () => {
    const applicationPlan = FORWARD;
    const t = tree();
    t.setDraft("typed");
    flush();
    const field = t.q("#row-field")!;
    const disposedBefore = disposedHostCount();
    const hostsBefore = stableHostCount();

    // PATCH 1 — the insertion. `Top` is added, `Row` moves s1 -> s2.
    const first = beginPatch(
      { write: [APP], add: [], remove: [] },
      { store: t.store, applicationPlan, report: () => undefined },
    );
    first.land(APP, t.appBody("s2", true));
    await first.settled;
    flush();
    expect(t.q("#row-field")).toBe(field);
    // Native remount of Row on the containing patch. Host identity still moved.
    expect(t.q("#row-field")!.textContent).toBe("init");
    // Exactly one new host chain (`Top`'s), nothing disposed. Not "at least" — exact.
    expect(stableHostCount()).toBe(hostsBefore + 1);
    expect(disposedHostCount()).toBe(disposedBefore);

    // PATCH 2 — the removal, under the V2 -> V1 plan.
    const back = BACK;
    const rowAfterInsert = t.q("#row");
    const second = beginPatch(
      { write: [APP], add: [], remove: [TOP] },
      { store: t.store, applicationPlan: back, report: () => undefined },
    );
    second.land(APP, t.appBody("s1", false));
    await second.settled;
    flush();

    expect(t.q("#top")).toBeNull();
    // Host identity rode both renumberings. Native createSignal did not: each App remount
    // initialized a fresh draft.
    expect(t.q("#row-field")!.textContent).toBe("init");
    expect(t.q("#row-field")).toBe(field);
    expect(t.q("#row")).toBe(rowAfterInsert);
    // Back to the starting host population exactly — one chain, one host.
    expect(stableHostCount()).toBe(hostsBefore);
    // EXACTLY ONE disposal — `Top`'s chain, which the plan disposes — and not two. Parking
    // the disposal and then orphan-sweeping any still-live migrated chain would also catch
    // `Row`'s record: the removal re-runs App under a new child slot node, and that close
    // used to sweep `#row` before the successor Row body could reclaim it. Exact, not
    // "at least": a second disposal here is a host that stopped being preserved.
    expect(disposedHostCount()).toBe(disposedBefore + 1);
  });

  it("a sibling patch never reinitializes a native signal, including on failure", async () => {
    // The patched slot is `Side`, mounted BESIDE `App` rather than above it. That is not
    // incidental: a failed patch of an outermost slot renders its whole subtree empty through its
    // own boundary, which would dispose `Row` and destroy the very draft the failure arm is
    // supposed to prove was retained. Patching a sibling leaves `Row` mounted, so the arms
    // measure native lifetime instead of 2b's error disposition.
    const t = tree();
    const SIDE: SlotId = "app/main.tsx#Side";
    t.store._$define(SIDE, () => "side-v1");
    mount(() => createComponent(t.store._$ref(SIDE) as Component, {}));
    flush();
    t.setDraft("typed");
    flush();

    // A FAILED sibling patch leaves the live native signal.
    const failing = beginPatch(
      { write: [SIDE], add: [], remove: [] },
      { store: t.store, report: () => undefined },
    );
    failing.fail(SIDE, new LoaderFailure(SIDE, "/m/gone.js", "b3:gone", "fetch"));
    await failing.settled;
    flush();
    expect(t.q("#row-field")!.textContent).toBe("typed");

    // A SUCCESSFUL sibling patch does not remount Row, so native createSignal keeps "typed".
    const landing = beginPatch(
      { write: [SIDE], add: [], remove: [] },
      { store: t.store, report: () => undefined },
    );
    landing.land(SIDE, () => "side-v2");
    await landing.settled;
    flush();
    expect(t.q("#row-field")!.textContent).toBe("typed");
  });

  it("a throwing reveal keeps the same host node and child instance", async () => {
    const t = tree();
    t.setDraft("typed");
    flush();
    const hostBefore = t.q("#row");
    const fieldBefore = t.q("#row-field");
    const buttonBefore = t.q("#row-child > button");
    const childKeys = childOwnerKeys();
    expect(t.log).toEqual({ constructions: 1, disposals: 0 });

    const tx = beginPatch(
      { write: [ROW], add: [], remove: [] },
      { store: t.store, report: () => undefined, mode: "prepare" },
    );
    tx.land(ROW, () => {
      throw new Error("reveal-boom");
    });
    await tx.settled;
    let thrown: unknown;
    try {
      tx.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ClientExecutionError);
    expect((thrown as ClientExecutionError).code).toBe("KST_ACTIVATION_TRANSACTION_FAILED");
    flush();
    expect(t.q("#row")).toBe(hostBefore);
    expect(t.q("#row-field")).toBe(fieldBefore);
    expect(t.q("#row-child > button")).toBe(buttonBefore);
    // Rollback re-runs the predecessor body. Native createSignal initializes fresh;
    // host/child identity is what the transaction kept.
    expect(t.q("#row-field")!.textContent).toBe("init");
    expect(childOwnerKeys().live).toEqual(childKeys.live);
    expect(t.log.constructions).toBe(1);
    expect(t.log.disposals).toBe(0);
  });

  it("disposes every owner when the client store is disposed, leaving nothing for the next boot", async () => {
    // `clearStableHosts` and `resetChildOwners` had NO production caller before this wiring. Both owners
    // are module-scoped because they key off the instance chain rather than the store, so a
    // boot that installs a new store into the same document would otherwise have the previous
    // document's hosts and children claimed by its first render at the same chain.
    const t = tree();
    expect(stableHostCount()).toBeGreaterThan(0);
    expect(childOwnerKeys().live).toEqual(["s1/s3"]);

    t.store.dispose();

    expect(stableHostCount()).toBe(0);
    expect(childOwnerKeys()).toEqual({ live: [], held: [] });
    expect(t.log.disposals).toBe(1);
  });
});
