// @vitest-environment jsdom
//
// Runtime signal continuity — the REQUIRED useful-preservation cases, through the PRODUCTION
// matcher and installer, on really derived plans.
//
// WHAT THIS PROVES. Every case below runs authored TSX that the real compiler emitted, mounts it on
// the production `_$origin` port (`installClientExecution()`, no substitution), and lands a real
// successor image through the production transaction, deciding continuity with BOTH plans the
// daemon really derived for that transition: `RuntimeSignalPlanV1` (which origin continues which)
// and `CurrentClientApplicationPlanV1`. The signal plan's `moves` (chain moves) translate each captured
// predecessor chain forward; the application plan's `renames` are searched beside them and are empty
// on every real edit here. An earlier prototype proved the same seam with a TEST-LOCAL port; that port is gone.
//
// THE ORDER IS THE LOADER'S, and it is copied from `patch-loader.ts` rather than invented here:
//
//     beginPatch({write, add, remove}, {store, applicationPlan, report, mode: "prepare",
//                                       onRevealFailure})
//     -> land the successor module on `tx.view`
//     -> await tx.settled
//     -> validateRuntimeSignalPlan (its three refusals, before anything mutates)
//     -> beginSignalContinuityAttempt({store, plan, applicationPlan})   // capture, at entry
//     -> tx.commit()                                                     // the one reveal
//     -> attempt.report(), then attempt.close() in `finally`
//
// `withSignalContinuityAttempt` in the loader is those last three lines; `onRevealFailure` is
// `closeAttempt` there and here.
//
// HOW THE FIRST SUCCESSOR READ IS OBSERVED (`seedUnobservedSignal === true` is
// not that proof). Every fixture body reads its own signal once at the top and parks the value in a
// plain local:
//
//     const [draft, setDraft] = createSignal("");
//     const first = draft();
//     return <input data-first={first} ... />;
//
// The normalizer admits that form and the compiler emits `_$setAttribute(_el$, "data-first", first)`
// -- a synchronous, NON-reactive write of the value the body read FIRST, before any effect, and it
// never changes afterwards. `input.value` is a reactive effect and shows the CURRENT value, so
// `data-first` and `value` together separate a pre-read seed (both show the draft) from a post-mount
// copy (`value` shows the draft, `data-first` shows the authored initializer).
//
// BODY-RUN COUNTS come from the production index rather than an authored counter: one `_$origin`
// call per body run, so `liveSignalOrigins(store)` holds one live origin object per live signal, and
// a body that ran twice inside the attempt shows up as a second decision (a KST_SIGNAL_INSTALLATION_INCONSISTENT single-shot contradiction on an
// already claimed key). An untouched declaration keeps the IDENTICAL frozen `LiveSignalOrigin`
// object, which is the "never re-ran" witness this lane can give.
//
// TWO BOUNDED SUBSTITUTIONS, unchanged from the earlier prototype and both deliberate.
//
//   1. The emitted backend names bind to the VENDORED browser build
//      `packages/solid-kernel/web/web.js`. The emitted names bind to it directly, not through the
//      image's `web-backend.ts`, so the Karst `stableClone`/`noteInsert` host-retention wrappers are NOT on this path and a
//      patched declaration mints fresh DOM. Signal transfer is what this file measures. Host and
//      pair object identity for an untouched sibling (the full untouched-sibling case) is
//      `client-compiler/test/signal-continuity-install.test.tsx`'s, because stable-host retention is
//      on its path and not on this one; the untouched-sibling arm here is the lighter "never re-ran, kept its
//      value" half.
//   2. A real delta module defines exactly one slot; `publication.cold.bytes` is one whole-image
//      module defining every slot. Real per-slot delta bytes are out of scope here, so the successor run
//      wraps `tx.view._$define`/`_$sites` to drop slots outside the write set.
//
// THE PRESERVING WRAPPER NOW HOLDS. `<Editor />` -> `<Card><Editor /></Card>` changes the live
// chain from `s3` to `s3/s4`. `applicationPlan.renames` still cannot express that (it pairs
// equal-length paths of a certified `preserve` row, and wrapping a placement edits the declaration
// that holds it, so the certifier preserves nothing inside `App`). The signal-only site matcher pairs
// the editor anyway and the plan carries `s3 -> s3/s4`, which `translateSourceChain` applies to the
// captured source. The supplier half is measured in `runtime-signal-chain-moves.test.ts`.
//
// ITS OTHER HALF IS THE RETIREMENT CASE at the end of this file. When nothing pairs, the
// predecessor chain must not be left under its own text either: it would be handed to whatever the
// successor spells the same way.
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "node:util";

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createComponent, createSignal, flush, resetErrorHalt, type Component } from "solid-js";
import type {
  RuntimeSignalPlanV1,
  SignalContinuityReportV1,
  SiteTable,
  SlotId,
} from "@karst/atlas";

import * as webBackend from "../../solid-kernel/web/web.js";
import { resetChildOwners } from "../../client-runtime/src/image/child-owner";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import {
  beginSignalContinuityAttempt,
  type SignalContinuityAttempt,
} from "../../client-runtime/src/image/signal-continuity-install";
import {
  liveSignalOrigins,
  validateRuntimeSignalPlan,
  type LiveSignalOrigin,
} from "../../client-runtime/src/image/signal-origin";
import { clearSiteTables, setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import { clearStableHosts } from "../../client-runtime/src/image/stable-host";

import {
  ENTRY,
  IMAGE_B,
  MODULE,
  coldPlan,
  join,
  originAt,
  refKey,
  revision,
  rowFor,
  type Joined,
  type Revision,
} from "./runtime-signal-plan-harness";

// jsdom installs realm-local typed-array constructors while esbuild's native TextEncoder returns
// Node-realm bytes. The compiler correctly requires those two constructors to agree, so keep the
// compile lane on Node's pair while the mount itself remains a real jsdom HTMLElement.
Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: NodeTextEncoder });
Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: NodeTextDecoder });
Object.defineProperty(globalThis, "Uint8Array", {
  configurable: true,
  value: new NodeTextEncoder().encode("").constructor,
});

const EDITOR_SLOT = `${MODULE}#Editor` as SlotId;
const SIBLING_SLOT = `${MODULE}#Sibling` as SlotId;
const ROW_SLOT = `${MODULE}#Row` as SlotId;
const PANEL_SLOT = `${MODULE}#Panel` as SlotId;
const SCOPE_SLOT = `${MODULE}#<module-scope>` as SlotId;

// ---------------------------------------------------------------------------
// Executing the REAL published module.
// ---------------------------------------------------------------------------

const backendOps = webBackend as unknown as Record<string, unknown>;
/** Names the compiled module imports from the library that the backend lacks. */
const libraryOps: Record<string, unknown> = { createSignal };

/**
 * Turn `publication.cold.bytes` into its default initializer.
 *
 * The bytes are one ESM module: a single import line from the client library URL,
 * `function _$registerClientModule(...)`, `export default (client) => ...` and a trailing
 * `_$delegateEvents([...])`. Every imported name is bound from the browser backend or the library's
 * own re-exports, and an unresolvable name or a second import line fails loudly rather than quietly
 * binding `undefined`. The default export is renamed instead of returned early so the trailing
 * `_$delegateEvents` call still runs in module order.
 */
function loadCold(bytes: Uint8Array): (client: ClientExecutionContext) => void {
  let code = new NodeTextDecoder().decode(bytes);
  const imports = [...code.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";?\n/gmu)];
  if (imports.length !== 1) {
    throw new Error(`emitted module has ${imports.length} import lines, expected one`);
  }
  const names: string[] = [];
  const values: unknown[] = [];
  for (const clause of imports[0]![1]!.split(",")) {
    const [imported, local] = clause.trim().split(/\s+as\s+/u);
    const op = backendOps[imported!] ?? libraryOps[imported!];
    if (typeof op !== "function") {
      throw new Error(`emitted module imports ${imported}, which the backend does not export`);
    }
    names.push(local ?? imported!);
    values.push(op);
  }
  code = code.replace(imports[0]![0], "").replace(/^export default /mu, "const _$moduleInit = ");
  return new Function(...names, `${code}\nreturn _$moduleInit;`)(...values) as (
    client: ClientExecutionContext,
  ) => void;
}

const render = (
  webBackend as unknown as {
    render: (fn: () => unknown, el: Element) => () => void;
  }
).render;

// ---------------------------------------------------------------------------
// Tying the plans to the emission and the correspondence they claim to describe.
// ---------------------------------------------------------------------------

/**
 * Refuse a signal plan that is not derivable from THIS publication's emitted facts and THIS
 * transition's certified correspondence.
 *
 * Without it, a hand-edited `receiversSingleShot: true` or a hand-edited `predecessor` reads exactly
 * like a supplier-emitted one and every transfer assertion below would be measuring the fixture. The
 * check does not call `deriveRuntimeSignalPlanV1`; it recomputes each part from a different
 * producer's output:
 *
 *   - `origins` rows against the compiler's own `signalFacts.origins`;
 *   - `links` placements against `signalFacts.links` joined with the effects lane's `receiverFacts`;
 *   - and, the part the earlier prototype did not check, every `predecessor` against the CERTIFIER's authored-site
 *     rows: a `preserved` reference must name the origin the predecessor image emitted at the
 *     corresponding declaration row, that row must be continuous (`preserve` or `break`, never
 *     `add`), and the two fingerprints must be equal and non-null. `none` is checked the other way
 *     round: no continuous, equal-fingerprint counterpart may exist.
 *
 * Site-id uniqueness across the link table is NOT asserted any more. The earlier prototype port resolved a live
 * chain link by bare site id and needed that property; the production matcher resolves it through
 * the chain's own side-table record, `(declarationSlot, site)`.
 */
function assertSupplierPlan(joined: Joined, previous: Revision, current: Revision): void {
  const plan = joined.plan;
  expect(plan.imageId).toBe(IMAGE_B);
  expect(plan.sourceTarget.rosterId).toBe(current.roster.rosterId);
  expect(plan.sourceTarget.head).toEqual(current.roster.head);
  expect(plan.origins).toHaveLength(current.publication.signalFacts.origins.length);
  for (const origin of plan.origins) {
    expect(origin.declaration.rosterId).toBe(current.roster.rosterId);
    const emitted = current.publication.signalFacts.origins.find(
      (row) => row.declarationSlot === origin.declarationSlot && row.originId === origin.originId,
    );
    expect(emitted).toBeDefined();
    const rosterRow = current.roster.rows.find(
      (row) => refKey(row.ref) === refKey(emitted!.declaration.ref),
    );
    expect(rosterRow?.kind).toBe("declaration");
    expect(rosterRow?.contentId).toBe(emitted!.declaration.contentId);
    expect(origin.declaration).toEqual({
      rosterId: current.roster.rosterId,
      ref: emitted!.declaration.ref,
    });
    expect(origin.fingerprint).toBe(emitted!.fingerprint);
    expect(origin.transferable).toBe(emitted!.transferable);

    // The predecessor half, recomputed from the certifier's rows and the predecessor's emission.
    const transition = rowFor(joined.authoredSites, "next", origin.declaration.ref);
    const continuous =
      transition !== undefined && (transition.kind === "preserve" || transition.kind === "break");
    const counterpart =
      !continuous || !("previous" in transition)
        ? undefined
        : previous.publication.signalFacts.origins.find(
            (row) =>
              row.declaration.ref.siteId === transition.previous.siteId &&
              JSON.stringify(row.declaration.ref.container) ===
                JSON.stringify(transition.previous.container),
          );
    const compatible =
      counterpart !== undefined &&
      counterpart.fingerprint !== null &&
      counterpart.fingerprint === origin.fingerprint;
    if (origin.predecessor.kind === "preserved") {
      expect(compatible).toBe(true);
      expect({
        originId: origin.predecessor.originId,
        declarationSlot: origin.predecessor.declarationSlot,
      }).toEqual({
        originId: counterpart!.originId,
        declarationSlot: counterpart!.declarationSlot,
      });
    } else {
      expect(compatible).toBe(false);
    }
  }
  const derived = current.publication.signalFacts.links.map((link) => ({
    declarationSlot: link.declarationSlot,
    site: link.site,
    kind: link.kind,
    placement:
      link.placement.kind === "passed-children"
        ? {
            kind: "passed-children" as const,
            receiversSingleShot: link.placement.receivers.every(
              (slot) => current.publication.receiverFacts.get(slot)?.childrenReadOnce === true,
            ),
          }
        : link.placement,
  }));
  expect(plan.links).toEqual(derived);
}

// ---------------------------------------------------------------------------
// Mounting a revision and patching it, exactly the way the loader does.
// ---------------------------------------------------------------------------

const teardown: Array<() => void> = [];

interface Mounted {
  readonly store: ClientExecutionContext;
  readonly host: HTMLElement;
  /** The predecessor's own derived plan: the inventory a `preserved` reference is checked against. */
  readonly installedPlan: RuntimeSignalPlanV1;
  readonly siteTables: ReadonlyMap<SlotId, SiteTable>;
  q(selector: string): HTMLElement | null;
  all(selector: string): HTMLElement[];
  role(name: string): HTMLInputElement;
}

/**
 * Install a store, run the image's real module against it and render the entry.
 *
 * The store is the production one and `_$origin` is the production port: nothing is substituted.
 * `_$sites` is wrapped only to REMEMBER the predecessor's site tables, which the loader reads back
 * out of its registry for `validateRuntimeSignalPlan`; the call is forwarded unchanged.
 */
function mount(current: Revision): Mounted {
  const store = installClientExecution();
  const siteTables = new Map<SlotId, SiteTable>();
  setSiteModuleUrl(current.publication.cold.url);
  loadCold(current.publication.cold.bytes)({
    ...store,
    _$sites: (id, table) => {
      siteTables.set(id, table);
      store._$sites(id, table);
    },
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(store._$ref(ENTRY) as Component, {}), host);
  flush();
  teardown.push(() => {
    dispose();
    host.remove();
    store.dispose();
  });
  return {
    store,
    host,
    siteTables,
    installedPlan: coldPlan(current),
    q: (selector) => host.querySelector(selector),
    all: (selector) => [...host.querySelectorAll<HTMLElement>(selector)],
    role: (name) => host.querySelector(`[data-role="${name}"]`) as HTMLInputElement,
  };
}

interface PatchOptions {
  /** `false` runs the reveal with NO attempt open: the "transfer disabled" control. */
  readonly openAttempt?: boolean;
  /** `false` omits `onRevealFailure`, leaving the hook attached through the rollback. */
  readonly detachOnRevealFailure?: boolean;
  /** A substituted plan, for the forged-fact control. Defaults to the really derived one. */
  readonly plan?: RuntimeSignalPlanV1;
}

interface PatchResult {
  readonly settled: { landed: SlotId[]; failed: SlotId[] };
  readonly reported: readonly { readonly code: string }[];
  readonly refusals: readonly string[];
  /** The published report. `undefined` exactly when the reveal failed, as in the loader. */
  readonly report: SignalContinuityReportV1 | undefined;
  /** The report the loader DISCARDS on failure, kept here so the failure path can be inspected. */
  readonly discarded: SignalContinuityReportV1 | undefined;
  readonly error: unknown;
}

/**
 * Land a successor image over `write` and reveal it, in the loader's order.
 *
 * `publication.cold.bytes` defines every slot, so the view drops definitions and site tables outside
 * the write set (substitution 2 above); everything else is production.
 */
async function patch(
  mounted: Mounted,
  successor: Revision,
  joined: Joined,
  write: readonly SlotId[],
  options: PatchOptions = {},
): Promise<PatchResult> {
  const reported: { readonly code: string }[] = [];
  const plan = options.plan ?? joined.plan;
  const successorSiteTables = new Map<SlotId, SiteTable>();
  let openAttempt: SignalContinuityAttempt | undefined;
  const closeAttempt = (): void => {
    const attempt = openAttempt;
    openAttempt = undefined;
    attempt?.close();
  };

  const tx = beginPatch(
    { write, add: [], remove: [] },
    {
      store: mounted.store,
      applicationPlan: joined.applicationPlan,
      report: (row) => reported.push(row),
      mode: "prepare",
      ...(options.detachOnRevealFailure === false ? {} : { onRevealFailure: closeAttempt }),
    },
  );
  const inWrite = new Set(write);
  setSiteModuleUrl(successor.publication.cold.url);
  loadCold(successor.publication.cold.bytes)({
    ...tx.view,
    _$define: (id, body) => {
      if (inWrite.has(id)) tx.view._$define(id, body);
    },
    _$sites: (id, table) => {
      if (!inWrite.has(id)) return;
      successorSiteTables.set(id, table);
      tx.view._$sites(id, table);
    },
  });
  const settled = await tx.settled;

  // The loader's preparation validation, in the loader's place: after the successor tables are
  // known and before anything mutates.
  const tables = new Map<SlotId, SiteTable>();
  for (const link of plan.links) {
    if (tables.has(link.declarationSlot)) continue;
    const table =
      successorSiteTables.get(link.declarationSlot) ?? mounted.siteTables.get(link.declarationSlot);
    if (table !== undefined) tables.set(link.declarationSlot, table);
  }
  const refusals = validateRuntimeSignalPlan({
    plan,
    installedPlan: mounted.installedPlan,
    siteTables: tables,
  }).map((refusal) => `${refusal.code} ${String((refusal.params as { kind?: string }).kind)}`);

  let report: SignalContinuityReportV1 | undefined;
  let discarded: SignalContinuityReportV1 | undefined;
  let error: unknown;
  if (options.openAttempt === false) {
    tx.commit();
  } else {
    const attempt = beginSignalContinuityAttempt({
      store: mounted.store,
      plan,
      applicationPlan: joined.applicationPlan,
    });
    openAttempt = attempt;
    try {
      tx.commit();
      report = attempt.report();
    } catch (failure) {
      error = failure;
      // What the loader does with a failed reveal: discard the report, abort the transaction.
      discarded = attempt.report();
      tx.abort();
    } finally {
      closeAttempt();
    }
  }
  flush();
  return { settled, reported, refusals, report, discarded, error };
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
  flush();
}

/** Every live `_$origin` call of one declaration, newest last. One per body run. */
const originsOf = (store: ClientExecutionContext, slot: SlotId): LiveSignalOrigin[] =>
  [...liveSignalOrigins(store).values()]
    .flatMap((set) => [...set])
    .filter((origin) => origin.declarationSlot === slot);

const chainsOf = (store: ClientExecutionContext, slot: SlotId): string[] =>
  originsOf(store, slot)
    .map((origin) => origin.chain.map((link) => link.text).join("/"))
    .sort();

const firstRead = (element: HTMLElement | null): string | null =>
  element === null ? null : element.getAttribute("data-first");

const rowAt = (mounted: Mounted, key: string): HTMLInputElement =>
  mounted.q(`[data-label="${key}"]`) as HTMLInputElement;

describe("module-scope signal on really derived plans", () => {
  const source = (getter: string, setter: string, initial: string, title: string) =>
    `import { createSignal } from "solid-js";\n` +
    `const [${getter}, ${setter}] = createSignal(${initial});\n` +
    `export function App(props: {}) {\n` +
    `  const first = ${getter}();\n` +
    `  return <button data-role="scope" data-first={first} title="${title}" ` +
    `onClick={() => ${setter}(${getter}() + 1)}>{String(${getter}())}</button>;\n` +
    `}\n`;

  it("keeps an unchanged scope signal object and seeds an edited scope before its first read", async () => {
    const [before, unrelated, edited] = await Promise.all([
      revision(source("count", "setCount", "0", "a"), 0, "a"),
      revision(source("count", "setCount", "0", "b"), 1, "b"),
      revision(source("count", "setCount", "1", "a"), 1, "c"),
    ]);
    const unrelatedPlan = await join(before, unrelated);
    const editedPlan = await join(before, edited);
    const unchanged = mount(before);
    for (let n = 0; n < 7; n += 1) {
      unchanged.q('[data-role="scope"]')!.click();
      flush();
    }
    const accessor = originsOf(unchanged.store, SCOPE_SLOT)[0]?.read;
    expect(accessor).toBeDefined();
    const unrelatedResult = await patch(unchanged, unrelated, unrelatedPlan, [ENTRY]);
    expect(unrelatedResult.settled).toEqual({ landed: [ENTRY], failed: [] });
    expect(originsOf(unchanged.store, SCOPE_SLOT)[0]?.read).toBe(accessor);
    expect(unchanged.q('[data-role="scope"]')?.textContent).toBe("7");

    const changed = mount(before);
    for (let n = 0; n < 7; n += 1) {
      changed.q('[data-role="scope"]')!.click();
      flush();
    }
    const editedResult = await patch(changed, edited, editedPlan, [SCOPE_SLOT, ENTRY]);
    expect(editedResult.settled).toEqual({ landed: [SCOPE_SLOT, ENTRY], failed: [] });
    expect(editedResult.refusals).toEqual([]);
    expect(editedResult.report?.transferred).toBe(1);
    expect(changed.q('[data-role="scope"]')?.getAttribute("data-first")).toBe("7");
    expect(changed.q('[data-role="scope"]')?.textContent).toBe("7");
  }, 300_000);

  it("reports the plan reason when scope shape or either binder changes", async () => {
    const before = await revision(source("count", "setCount", "0", "a"), 0, "a");
    const variants = await Promise.all([
      revision(source("count", "setCount", '"zero"', "b"), 1, "b"),
      revision(source("total", "setCount", "0", "b"), 1, "c"),
      revision(source("count", "setTotal", "0", "b"), 1, "d"),
    ]);
    for (const [index, current] of variants.entries()) {
      const joined = await join(before, current);
      const reason = index === 0 ? "state-incompatible" : "unmatched-target";
      expect(originAt(joined.plan, SCOPE_SLOT)[0]?.predecessor).toEqual({ kind: "none", reason });
      const mounted = mount(before);
      for (let n = 0; n < 3; n += 1) {
        mounted.q('[data-role="scope"]')!.click();
        flush();
      }
      const result = await patch(mounted, current, joined, [SCOPE_SLOT, ENTRY]);
      expect(result.settled).toEqual({ landed: [SCOPE_SLOT, ENTRY], failed: [] });
      expect(result.refusals).toEqual([]);
      expect(result.report?.resets.map((row) => row.reason)).toEqual([reason]);
      expect(mounted.q('[data-role="scope"]')?.getAttribute("data-first")).toBe(
        index === 0 ? "zero" : "0",
      );
    }
  }, 300_000);

  it("an exact image installed in a fresh store starts with a fresh scope signal", async () => {
    const exact = await revision(source("count", "setCount", "0", "a"), 0, "a");
    const first = mount(exact);
    first.q('[data-role="scope"]')!.click();
    flush();
    expect(first.q('[data-role="scope"]')?.textContent).toBe("1");
    const reopened = mount(exact);
    expect(reopened.q('[data-role="scope"]')?.textContent).toBe("0");
    expect(originsOf(reopened.store, SCOPE_SLOT)[0]?.read).not.toBe(
      originsOf(first.store, SCOPE_SLOT)[0]?.read,
    );
  }, 300_000);
});

afterEach(() => {
  while (teardown.length > 0) teardown.pop()?.();
  clearStableHosts();
  resetChildOwners();
  resetErrorHalt();
  clearSiteTables();
  setSiteModuleUrl(undefined);
  flush();
});

// ---------------------------------------------------------------------------
// Fixtures: real authored TSX, one compile per revision.
// ---------------------------------------------------------------------------

/** The first-read witness, in every fixture body. See the header. */
const editorBody = (extra: string) => `export function Editor(props: {}) {
  const [draft, setDraft] = createSignal("");
  const first = draft();
  return <input data-role="editor"${extra} data-first={first} value={draft()} onInput={(e) => setDraft(e.target.value)} />;
}`;

const SIBLING = `export function Sibling(props: {}) {
  const [note, setNote] = createSignal("");
  const first = note();
  return <input data-role="sibling" data-first={first} value={note()} onInput={(e) => setNote(e.target.value)} />;
}`;

/** Body edit and the light untouched-sibling arm: one edited editor, one untouched sibling. */
const pair = (extra: string) => `import { createSignal } from "solid-js";

${editorBody(extra)}

${SIBLING}

export function App(props: {}) {
  return <div><Editor /><Sibling /></div>;
}
`;

/** Identity break: the same module with an incompatible state fingerprint. */
const RETYPED = `import { createSignal } from "solid-js";

export function Editor(props: {}) {
  const [draft, setDraft] = createSignal(0);
  const first = String(draft());
  return <input data-role="editor" data-first={first} value={String(draft())} onInput={() => setDraft(1)} />;
}

${SIBLING}

export function App(props: {}) {
  return <div><Editor /><Sibling /></div>;
}
`;

/** Preserving wrapper: `Card` renders its child through one nonduplicating placement. */
const wrapper = (body: string) => `import { createSignal } from "solid-js";

${editorBody("")}

export function Card(props: { children?: Children }) {
  return <section>{props.children}</section>;
}

export function App(props: {}) {
  return ${body};
}
`;

/**
 * Chain-move retirement: one bare editor, and a second bare editor added beside it.
 *
 * Nothing separates the two successor editors from each other, so nothing pairs and the
 * predecessor's `s3` is RETIRED. Without that row the captured draft stays filed under `s3` and is
 * handed to whichever editor the successor spells `s3` — which may be the one the author just
 * wrote. This is the never-silently-succeed-wrong case for the wrapper machinery above.
 */
const twin = (body: string) => `import { createSignal } from "solid-js";

${editorBody("")}

export function App(props: {}) {
  return ${body};
}
`;

/**
 * Ambiguity: one proved editor and one unknown-multiplicity editor.
 *
 * `Panel` reads `props.children` twice; the second read is under a `<Show>` that is false at install
 * and flipped afterwards, so the duplicate arrives LATE - after the moment a speculative seed would
 * have had to commit.
 */
const caseB = (appBody: string) => `import { createSignal, Show } from "solid-js";

${editorBody("")}

export function Panel(props: { children?: Children; extra?: boolean }) {
  return <section>{props.children}<Show when={props.extra}>{props.children}</Show></section>;
}

export function App(props: {}) {
  const [extra, setExtra] = createSignal(false);
  return ${appBody};
}
`;

const CASE_B_BODY = `<div>
      <Editor />
      <Panel extra={extra()}><Editor /></Panel>
      <button onClick={() => setExtra(true)}>more</button>
    </div>`;

const CASE_B_BODY_AFTER = `<div class="page">
      <Editor />
      <Panel extra={extra()}><Editor /></Panel>
      <button onClick={() => setExtra(true)}>more</button>
    </div>`;

/**
 * Native list: a filtered `<For>` whose native row occurrences each hold one signal.
 *
 * The item list lives in `App`, which stays OUT of the write set, so the list itself is not a
 * transfer subject at all: its signal is never re-created and the rows that survive the edit are the
 * rows Solid itself kept. `shuffle` reorders (c before a), filters `b` out and adds `d`; `add`
 * appends `e` after the patch.
 */
const keyed = (extra: string) => `import { createSignal, For } from "solid-js";

export function Row(props: { label: string }) {
  const [draft, setDraft] = createSignal("");
  const first = draft();
  return <input${extra} data-first={first} data-label={props.label} value={draft()} onInput={(e) => setDraft(e.target.value)} />;
}

export function App(props: {}) {
  const [items, setItems] = createSignal([{ id: "a", on: true }, { id: "b", on: true }, { id: "c", on: true }]);
  return (
    <ul>
      <For each={items().filter((item) => item.on)} keyed={(item) => item.id}>
        {(item) => <li><Row label={item().id} /></li>}
      </For>
      <button data-role="shuffle" onClick={() => setItems([{ id: "c", on: true }, { id: "a", on: true }, { id: "b", on: false }, { id: "d", on: true }])}>shuffle</button>
      <button data-role="add" onClick={() => setItems([{ id: "c", on: true }, { id: "a", on: true }, { id: "b", on: false }, { id: "d", on: true }, { id: "e", on: true }])}>add</button>
    </ul>
  );
}
`;

/**
 * Token renumbering, and the failure case.
 *
 * The predecessor declares `count` ABOVE `draft`, so the emitted tokens are `count` = `o0` and
 * `draft` = `o1`. The successor deletes `count`, so ITS `draft` is `o0`: the join must really report
 * successor `o0` as preserved from predecessor `o1`, and the value that arrives must be the string
 * draft and not the number. `setCount(7)` rides the same input handler so the user's two values are
 * distinct from each other and from both authored initializers (`0` and `""`).
 */
const renumber = (head: string, handler: string, guard: string, early = "") =>
  `import { createSignal } from "solid-js";

export function Editor(props: { gate?: string }) {
${early}${head}  const [draft, setDraft] = createSignal("");
  const first = draft();
${guard}  return <input data-role="editor" data-count={${head === "" ? '"gone"' : "String(count())"}} data-first={first} value={draft()} onInput={${handler}} />;
}

export function App(props: {}) {
  return <div><Editor /></div>;
}
`;

const RENUMBER_BEFORE = renumber(
  "  const [count, setCount] = createSignal(0);\n",
  "(e) => { setCount(7); setDraft(e.target.value); }",
  "",
);
const RENUMBER_AFTER = renumber("", "(e) => setDraft(e.target.value)", "");
/** The same successor, whose body throws on the value it was just handed. */
const RENUMBER_THROWS = renumber(
  "",
  "(e) => setDraft(e.target.value)",
  '  if (first === "boom") {\n    throw new Error("reveal failure");\n  }\n',
);
/**
 * The same successor, throwing BEFORE it creates its signal.
 *
 * `App` never passes `gate`, so the guard always fires. It exists for one control: because this
 * body never reaches `_$origin`, no source key is claimed, and the predecessor bodies that re-run
 * during the rollback meet an unclaimed capture. That is the state in which an attached hook seeds
 * one authored signal from another (predecessor `o0` is `count`; the successor plan's `o0` row
 * continues `o1`, the string draft), which is exactly what `onRevealFailure` prevents.
 */
const RENUMBER_THROWS_EARLY = renumber(
  "",
  "(e) => setDraft(e.target.value)",
  "",
  '  if (props.gate === undefined) {\n    throw new Error("reveal failure");\n  }\n',
);

/**
 * THE CROSS-SLOT ORDINAL COLLISION.
 *
 * `oN` is an ordinal local to the declaration the compiler was tagging, so `App`'s `o0` and
 * `Panel`'s `o0` are two different authored signals. `Panel` here runs BOTH of them: it calls the
 * callable prop `label` — a closure authored in `App` — before creating its own signal, so `App`'s
 * creation executes with `Panel`'s body on the stack and under `Panel`'s live chain. Nothing but
 * the slot the compiler bound into the call separates the two.
 *
 * The edit is `App`-only: the author gives `label` a signal of its own. `Panel` is byte-identical,
 * so its origin is `preserved` and transferable; `App`'s new creation has no counterpart
 * (`unmatched-target`) and is not even transferable (it is inside a closure, not the slot body).
 */
const PANEL_CALLABLE = `export function Panel(props: { label: () => string }) {
  const shown = props.label();
  const [own, setOwn] = createSignal("");
  const first = own();
  return <section><b data-role="label">{shown}</b><input data-role="own" data-first={first} value={own()} onInput={(e) => setOwn(e.target.value)} /></section>;
}`;

const crossSlot = (label: string) => `import { createSignal } from "solid-js";

${PANEL_CALLABLE}

export function App(props: {}) {
  ${label}
  return <div><Panel label={label} /></div>;
}
`;

const CROSS_BEFORE = crossSlot('const label = () => "note";');
const CROSS_AFTER = crossSlot(
  'const label = () => { const [text] = createSignal("app"); return text(); };',
);

interface Fixtures {
  readonly editBefore: Revision;
  readonly editAfter: Revision;
  readonly editJoined: Joined;
  readonly retyped: Revision;
  readonly retypedJoined: Joined;
  readonly wrapBefore: Revision;
  readonly wrapAfter: Revision;
  readonly wrapJoined: Joined;
  readonly twinBefore: Revision;
  readonly twinAfter: Revision;
  readonly twinJoined: Joined;
  readonly insertAfter: Revision;
  readonly insertJoined: Joined;
  readonly bBefore: Revision;
  readonly bAfter: Revision;
  readonly bJoined: Joined;
  readonly keyBefore: Revision;
  readonly keyAfter: Revision;
  readonly keyJoined: Joined;
  readonly numBefore: Revision;
  readonly numAfter: Revision;
  readonly numJoined: Joined;
  readonly numThrows: Revision;
  readonly numThrowsJoined: Joined;
  readonly numEarly: Revision;
  readonly numEarlyJoined: Joined;
  readonly crossBefore: Revision;
  readonly crossAfter: Revision;
  readonly crossJoined: Joined;
}

let fixtures: Fixtures;

beforeAll(async () => {
  const [
    editBefore,
    editAfter,
    retyped,
    wrapBefore,
    wrapAfter,
    twinBefore,
    twinAfter,
    insertAfter,
    bBefore,
    bAfter,
    keyBefore,
    keyAfter,
    numBefore,
    numAfter,
    numThrows,
    numEarly,
    crossBefore,
    crossAfter,
  ] = await Promise.all([
    revision(pair(""), 0, "a"),
    // Body edit: one attribute inside Editor's JSX. The `createSignal` statement is untouched.
    revision(pair(' placeholder="Todo"'), 1, "b"),
    revision(RETYPED, 1, "c"),
    revision(wrapper("<div><Editor /></div>"), 0, "d"),
    revision(wrapper("<div><Card><Editor /></Card></div>"), 1, "e"),
    revision(twin("<div><Editor /></div>"), 0, "7"),
    revision(twin("<div><Editor /><Editor /></div>"), 1, "8"),
    revision(twin("<div><p>note</p><Editor /></div>"), 1, "9"),
    revision(caseB(CASE_B_BODY), 0, "f"),
    revision(caseB(CASE_B_BODY_AFTER), 1, "0"),
    revision(keyed(""), 0, "1"),
    revision(keyed(' placeholder="row"'), 1, "2"),
    revision(RENUMBER_BEFORE, 0, "3"),
    revision(RENUMBER_AFTER, 1, "4"),
    revision(RENUMBER_THROWS, 1, "5"),
    revision(RENUMBER_THROWS_EARLY, 1, "6"),
    revision(CROSS_BEFORE, 0, "b"),
    revision(CROSS_AFTER, 1, "c"),
  ]);
  const [
    editJoined,
    retypedJoined,
    wrapJoined,
    twinJoined,
    insertJoined,
    bJoined,
    keyJoined,
    numJoined,
    numThrowsJoined,
    numEarlyJoined,
    crossJoined,
  ] = await Promise.all([
    join(editBefore, editAfter),
    join(editBefore, retyped),
    join(wrapBefore, wrapAfter),
    join(twinBefore, twinAfter),
    join(twinBefore, insertAfter),
    join(bBefore, bAfter),
    join(keyBefore, keyAfter),
    join(numBefore, numAfter),
    join(numBefore, numThrows),
    join(numBefore, numEarly),
    join(crossBefore, crossAfter),
  ]);
  fixtures = {
    editBefore,
    editAfter,
    editJoined,
    retyped,
    retypedJoined,
    wrapBefore,
    wrapAfter,
    wrapJoined,
    twinBefore,
    twinAfter,
    twinJoined,
    insertAfter,
    insertJoined,
    bBefore,
    bAfter,
    bJoined,
    keyBefore,
    keyAfter,
    keyJoined,
    numBefore,
    numAfter,
    numJoined,
    numThrows,
    numThrowsJoined,
    numEarly,
    numEarlyJoined,
    crossBefore,
    crossAfter,
    crossJoined,
  };
}, 600_000);

// ---------------------------------------------------------------------------

describe("required useful preservation, through the real matcher and installer", () => {
  it("body edit: the draft is present on the successor body's FIRST read", async () => {
    const { editBefore, editAfter, editJoined } = fixtures;
    assertSupplierPlan(editJoined, editBefore, editAfter);

    // THE REAL PLANS, asserted before anything is mounted.
    const [origin] = originAt(editJoined.plan, EDITOR_SLOT);
    expect(origin?.predecessor).toEqual({
      kind: "preserved",
      originId: "o0",
      declarationSlot: EDITOR_SLOT,
    });
    expect(origin?.transferable).toBe(true);
    // Both editors sit directly in App's body: one single-shot `site` link each.
    expect(
      editJoined.plan.links.map((link) => [link.declarationSlot, link.kind, link.placement]),
    ).toEqual([
      [ENTRY, "site", { kind: "body" }],
      [ENTRY, "site", { kind: "body" }],
    ]);
    expect(editJoined.applicationPlan.renames).toEqual([]);

    const app = mount(editBefore);
    type(app.role("editor"), "milk");
    type(app.role("sibling"), "keep");
    const siblingBefore = app.role("sibling");
    const [siblingOriginBefore] = originsOf(app.store, SIBLING_SLOT);

    const result = await patch(app, editAfter, editJoined, [EDITOR_SLOT]);
    expect(result.settled).toEqual({ landed: [EDITOR_SLOT], failed: [] });
    expect(result.refusals).toEqual([]);
    expect(result.reported).toEqual([]);

    // The successor markup landed, and the draft was already there at the body's first read.
    const editor = app.role("editor");
    expect(editor.getAttribute("placeholder")).toBe("Todo");
    expect(firstRead(editor)).toBe("milk");
    expect(editor.value).toBe("milk");
    expect(result.report).toEqual({
      transferred: 1,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });

    // Still an ordinary writable signal afterwards — and the first-read witness is a plain local,
    // so later writes move `value` and leave `data-first` where the body read it.
    type(app.role("editor"), "milk and eggs");
    expect(app.role("editor").value).toBe("milk and eggs");
    expect(firstRead(app.role("editor"))).toBe("milk");

    // Untouched sibling (light): the sibling is outside the write set, so its body never re-ran. Its live origin is
    // the IDENTICAL object, its DOM node the identical node, its first-read witness still the one it
    // recorded at mount, and its value is untouched. One decision total says the same thing from the
    // installer's side: the sibling never reached `_$origin` during the attempt.
    expect(app.role("sibling")).toBe(siblingBefore);
    expect(originsOf(app.store, SIBLING_SLOT)[0]).toBe(siblingOriginBefore);
    expect(firstRead(siblingBefore)).toBe("");
    expect(siblingBefore.value).toBe("keep");
    type(app.role("sibling"), "keep going");
    expect(app.role("sibling").value).toBe("keep going");
  });

  it("preserving wrapper: the chain move carries the draft across the wrap", async () => {
    const { wrapBefore, wrapAfter, wrapJoined } = fixtures;
    assertSupplierPlan(wrapJoined, wrapBefore, wrapAfter);

    // THE SUPPLIER'S SIGNAL HALF. `Editor` is byte-identical across the wrap, so its origin is
    // `preserved`, and `Card` reads `props.children` once, so the new `passed-children` placement
    // is proved single-shot.
    expect(originAt(wrapJoined.plan, EDITOR_SLOT).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: "o0",
        declarationSlot: EDITOR_SLOT,
      },
    ]);
    expect(wrapAfter.publication.receiverFacts.get(`${MODULE}#Card` as SlotId)).toEqual({
      childrenReadOnce: true,
    });
    expect(wrapJoined.plan.links.map((link) => [link.site, link.kind, link.placement])).toEqual([
      ["s3", "site", { kind: "body" }],
      ["s4", "site", { kind: "passed-children", receiversSingleShot: true }],
    ]);

    // THE TRANSLATION HALF, which is the chain move's. The predecessor's editor is at runtime path [s3]; the
    // successor's is at [s3, s4] (Card at s3, the passed child at s4). The application plan still
    // DISPOSES the old path, because a DOM host that gains a link really did move under a new
    // parent — a signal is not a DOM host, and the same shape change gets a translation.
    expect(wrapJoined.applicationPlan.renames).toEqual([]);
    expect(wrapJoined.applicationPlan.disposals).toEqual([
      {
        path: [{ kind: "site", site: "s3" }],
        declarationSlot: ENTRY,
      },
    ]);
    expect(wrapJoined.plan.moves).toEqual([
      {
        from: [{ kind: "site", site: "s3" }],
        to: [
          { kind: "site", site: "s3" },
          { kind: "site", site: "s4" },
        ],
      },
    ]);

    const app = mount(wrapBefore);
    type(app.role("editor"), "milk");
    expect(chainsOf(app.store, EDITOR_SLOT)).toEqual(["s3"]);

    const result = await patch(app, wrapAfter, wrapJoined, [ENTRY]);
    expect(result.settled).toEqual({ landed: [ENTRY], failed: [] });
    expect(result.refusals).toEqual([]);

    // The successor's chain is one link longer, the captured source was translated onto it, and
    // the draft is there on the successor body's FIRST read.
    expect(chainsOf(app.store, EDITOR_SLOT)).toEqual(["s3/s4"]);
    expect(app.q("section")).not.toBeNull();
    expect(firstRead(app.role("editor"))).toBe("milk");
    expect(app.role("editor").value).toBe("milk");
    expect(result.report).toEqual({
      transferred: 1,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });

    // MUTATION: with the move table emptied, the same patch files the source under `s3` and
    // nothing at `s3/s4` finds it. This is exactly the state this case was in before the chain-move matcher.
    const withoutMoves = await patch(mount(wrapBefore), wrapAfter, wrapJoined, [ENTRY], {
      plan: { ...wrapJoined.plan, moves: [] },
    });
    expect(withoutMoves.report?.transferred).toBe(0);
    expect(withoutMoves.report?.resets.map((row) => row.reason)).toEqual(["unmatched-source"]);
  });

  it("preserving wrapper: still an ordinary writable signal afterwards", async () => {
    const { wrapBefore, wrapAfter, wrapJoined } = fixtures;
    const app = mount(wrapBefore);
    type(app.role("editor"), "milk");
    const result = await patch(app, wrapAfter, wrapJoined, [ENTRY]);
    expect(result.settled).toEqual({ landed: [ENTRY], failed: [] });
    expect(result.error).toBeUndefined();
    expect(firstRead(app.role("editor"))).toBe("milk");
    type(app.role("editor"), "milk and eggs");
    expect(app.role("editor").value).toBe("milk and eggs");
  });

  it("chain-move renumbering: an element inserted above the editor keeps the draft", async () => {
    const { twinBefore, insertAfter, insertJoined } = fixtures;
    assertSupplierPlan(insertJoined, twinBefore, insertAfter);

    // Site ids are positional per declaration, so one inserted paragraph turns the editor's `s3`
    // into `s4` WITHOUT changing the shape of its path. `App` breaks by the name contract, which
    // keeps its sites continuous: the certifier preserves the editor and the application
    // plan renames its placement; the chain move carries the signal along the same pair.
    expect(insertJoined.applicationPlan.renames).toEqual([
      {
        from: [{ kind: "site", site: "s3" }],
        to: [{ kind: "site", site: "s4" }],
        declarationSlot: `${MODULE}#App`,
      },
    ]);
    expect(insertJoined.plan.moves).toEqual([
      {
        from: [{ kind: "site", site: "s3" }],
        to: [{ kind: "site", site: "s4" }],
      },
    ]);

    const app = mount(twinBefore);
    type(app.role("editor"), "milk");
    expect(chainsOf(app.store, EDITOR_SLOT)).toEqual(["s3"]);

    const result = await patch(app, insertAfter, insertJoined, [ENTRY]);
    expect(result.settled).toEqual({ landed: [ENTRY], failed: [] });
    expect(result.refusals).toEqual([]);
    expect(chainsOf(app.store, EDITOR_SLOT)).toEqual(["s4"]);
    expect(app.q("p")?.textContent).toBe("note");
    expect(firstRead(app.role("editor"))).toBe("milk");
    expect(app.role("editor").value).toBe("milk");
    expect(result.report?.transferred).toBe(1);
  });

  it("chain-move retirement: a second bare editor added beside the first takes nobody's draft", async () => {
    const { twinBefore, twinAfter, twinJoined } = fixtures;
    assertSupplierPlan(twinJoined, twinBefore, twinAfter);

    // THE SUPPLIER REFUSES TO PAIR. One editor versus two indistinguishable ones: same head, same
    // (empty) descendant topology, no static attribute to tell them apart. So the predecessor
    // placement is retired rather than translated.
    expect(twinJoined.applicationPlan.renames).toEqual([]);
    expect(twinJoined.plan.moves).toEqual([{ from: [{ kind: "site", site: "s3" }], to: null }]);
    // Its own origin is still `preserved`: `Editor` was not edited at all. Only WHERE the live
    // value is filed is in doubt, which is exactly what a retirement says.
    expect(originAt(twinJoined.plan, EDITOR_SLOT).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: "o0",
        declarationSlot: EDITOR_SLOT,
      },
    ]);

    const app = mount(twinBefore);
    type(app.role("editor"), "milk");
    expect(chainsOf(app.store, EDITOR_SLOT)).toEqual(["s3"]);

    const result = await patch(app, twinAfter, twinJoined, [ENTRY]);
    expect(result.settled).toEqual({ landed: [ENTRY], failed: [] });
    expect(result.refusals).toEqual([]);

    // Two editors, both empty on their first read: the draft went nowhere.
    const editors = app.all('[data-role="editor"]') as HTMLInputElement[];
    expect(editors).toHaveLength(2);
    expect(editors.map(firstRead)).toEqual(["", ""]);
    expect(editors.map((input) => input.value)).toEqual(["", ""]);
    expect(result.report?.transferred).toBe(0);
    expect(result.report?.resets.map((row) => row.reason)).toEqual([
      "unmatched-source",
      "unmatched-source",
    ]);
    // Both editors still work.
    type(editors[1]!, "eggs");
    expect((app.all('[data-role="editor"]') as HTMLInputElement[])[1]!.value).toBe("eggs");

    // MUTATION, and the whole reason the retirement row exists: drop it and the captured draft,
    // still filed under `s3`, is transferred into whichever editor the SUCCESSOR spells `s3`.
    const mutated = mount(twinBefore);
    type(mutated.role("editor"), "milk");
    const wrong = await patch(mutated, twinAfter, twinJoined, [ENTRY], {
      plan: { ...twinJoined.plan, moves: [] },
    });
    expect(wrong.report?.transferred).toBe(1);
    expect((mutated.all('[data-role="editor"]') as HTMLInputElement[]).map(firstRead)).toEqual([
      "milk",
      "",
    ]);
  });

  it("native list: each surviving occurrence keeps its own draft across a row-body edit", async () => {
    const { keyBefore, keyAfter, keyJoined } = fixtures;
    assertSupplierPlan(keyJoined, keyBefore, keyAfter);

    // THE REAL PLAN: the row's signal is preserved, the `For` link is `for`/`body` and the row
    // placement is a plain single-shot `site`, so a row's chain is (native occurrence, site).
    expect(originAt(keyJoined.plan, ROW_SLOT).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: "o0",
        declarationSlot: ROW_SLOT,
      },
    ]);
    expect(
      keyJoined.plan.links.map((link) => [
        link.declarationSlot,
        link.site,
        link.kind,
        link.placement,
      ]),
    ).toEqual([
      [ENTRY, "s4", "for", { kind: "body" }],
      [ENTRY, "s6", "site", { kind: "body" }],
    ]);
    expect(keyJoined.applicationPlan.renames).toEqual([]);

    const app = mount(keyBefore);
    expect(app.all("input")).toHaveLength(3);
    type(rowAt(app, "a"), "A");
    type(rowAt(app, "b"), "B");
    // Equal value, different key.
    type(rowAt(app, "c"), "A");
    const originalChains = chainsOf(app.store, ROW_SLOT);
    expect(originalChains).toHaveLength(3);
    expect(new Set(originalChains).size).toBe(3);
    const removedChain = originsOf(app.store, ROW_SLOT)
      .find((origin) => origin.read() === "B")
      ?.chain.map((link) => link.text)
      .join("/");
    expect(removedChain).toBeDefined();

    // Reorder (c before a), filter `b` out, add `d` — all BEFORE the patch, on the untouched App.
    (app.q('[data-role="shuffle"]') as HTMLElement).click();
    flush();
    expect(app.all("[data-label]").map((row) => row.getAttribute("data-label"))).toEqual([
      "c",
      "a",
      "d",
    ]);
    // The removed row was disposed; surviving native occurrences keep their tokens, and the
    // added row gets a fresh one. Opaque tokens do not spell the authored semantic key.
    const survivingChains = chainsOf(app.store, ROW_SLOT);
    expect(survivingChains).toHaveLength(3);
    expect(survivingChains.every((chain) => /^s4\[%o[1-9]\d*\]\/s6$/.test(chain))).toBe(true);
    expect(survivingChains).not.toContain(removedChain);
    expect(survivingChains.filter((chain) => originalChains.includes(chain))).toHaveLength(2);
    expect(survivingChains.filter((chain) => !originalChains.includes(chain))).toHaveLength(1);
    // Every live link resolved to its own `(declarationSlot, site)` record through the chain side
    // table; without those records the `for` and `site` rows could not be told apart.
    expect(originsOf(app.store, ROW_SLOT)[0]!.chain.map((link) => link.record)).toEqual([
      { declarationSlot: ENTRY, site: "s4" },
      { declarationSlot: ENTRY, site: "s6" },
    ]);

    const result = await patch(app, keyAfter, keyJoined, [ROW_SLOT]);
    expect(result.settled).toEqual({ landed: [ROW_SLOT], failed: [] });
    expect(result.refusals).toEqual([]);

    // One decision per live row, all transferred: three bodies ran, once each. A body or predicate
    // evaluated twice would claim an already claimed key and show up as a contradiction.
    expect(result.report).toEqual({
      transferred: 3,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });
    expect(chainsOf(app.store, ROW_SLOT)).toEqual(survivingChains);
    expect(app.all("[data-label]")).toHaveLength(3);
    expect(rowAt(app, "c").getAttribute("placeholder")).toBe("row");
    // Each surviving key's own draft, on the row body's first read.
    expect(firstRead(rowAt(app, "c"))).toBe("A");
    expect(firstRead(rowAt(app, "a"))).toBe("A");
    expect(firstRead(rowAt(app, "d"))).toBe("");

    // Equal values under different keys never became one signal.
    type(rowAt(app, "a"), "A2");
    expect(rowAt(app, "a").value).toBe("A2");
    expect(rowAt(app, "c").value).toBe("A");

    // A key added AFTER publication initializes normally: the capture is gone with the attempt.
    (app.q('[data-role="add"]') as HTMLElement).click();
    flush();
    expect(firstRead(rowAt(app, "e"))).toBe("");
    expect(rowAt(app, "e").value).toBe("");
    const afterAdd = chainsOf(app.store, ROW_SLOT);
    expect(afterAdd).toHaveLength(4);
    expect(afterAdd.filter((chain) => survivingChains.includes(chain))).toEqual(survivingChains);
    expect(afterAdd.filter((chain) => !survivingChains.includes(chain))).toHaveLength(1);
  });

  it("ambiguity control: the unproved group initializes and still activates", async () => {
    const { bBefore, bAfter, bJoined } = fixtures;
    assertSupplierPlan(bJoined, bBefore, bAfter);

    // `Panel` reads `props.children` twice, so the effects lane refuses it and the join emits an
    // unproved `passed-children` row for `s6`.
    expect(bAfter.publication.receiverFacts.get(`${MODULE}#Panel` as SlotId)).toEqual({
      childrenReadOnce: false,
    });
    expect(bJoined.plan.links.map((link) => [link.site, link.kind, link.placement])).toEqual([
      ["s4", "site", { kind: "body" }],
      ["s5", "site", { kind: "body" }],
      ["s6", "site", { kind: "passed-children", receiversSingleShot: false }],
      ["s3", "show", { kind: "body" }],
    ]);

    const app = mount(bBefore);
    const before = app.all("input") as HTMLInputElement[];
    expect(before).toHaveLength(2);
    type(before[0]!, "proved");
    type(before[1]!, "unproved");

    // `App` is the only edited declaration. Its re-run rebuilds both `Editor` instances from the
    // RETAINED predecessor body, which is why one port has to serve both images.
    const result = await patch(app, bAfter, bJoined, [ENTRY]);
    expect(result.settled).toEqual({ landed: [ENTRY], failed: [] });
    expect(result.refusals).toEqual([]);
    expect(app.q("div.page")).not.toBeNull();

    // App's own `extra` signal and the directly placed editor transfer; the editor behind the
    // two-read receiver does not, and its FIRST target initializes from the authored `""` although
    // exactly one source was live.
    const after = app.all("input") as HTMLInputElement[];
    expect(after).toHaveLength(2);
    expect(firstRead(after[0]!)).toBe("proved");
    expect(firstRead(after[1]!)).toBe("");
    expect(after[1]!.value).toBe("");
    expect(result.report?.transferred).toBe(2);
    expect(result.report?.resets.map((row) => row.reason)).toEqual(["ambiguous-origin"]);
    expect(result.report?.contradictions).toBe(0);

    // The delayed duplicate. Nothing is reset, retried or thrown afterwards, and the second
    // `<Editor/>` of the unproved group initializes normally too.
    (app.q("button") as HTMLElement).click();
    flush();
    const withDuplicate = app.all("input") as HTMLInputElement[];
    expect(withDuplicate.map((input) => input.value)).toEqual(["proved", "", ""]);
    // Both reads of `props.children` produce the identical chain, which is why only the supplier's
    // placement fact can separate them.
    expect(chainsOf(app.store, EDITOR_SLOT)).toEqual(["s4", "s5/s6", "s5/s6"]);
  });

  it("token renumbering: successor `o0` takes predecessor `o1`'s value, not its own token's", async () => {
    const { numBefore, numAfter, numJoined } = fixtures;
    assertSupplierPlan(numJoined, numBefore, numAfter);

    // THE REAL PLAN. The predecessor emits `o0` (count) and `o1` (draft); the successor deletes
    // `count`, so its draft is `o0` — and the join really says `o0` continues `o1`.
    expect(numBefore.publication.signalFacts.origins.map((row) => row.originId)).toEqual([
      "o0",
      "o1",
    ]);
    expect(numAfter.publication.signalFacts.origins.map((row) => row.originId)).toEqual(["o0"]);
    expect(originAt(numJoined.plan, EDITOR_SLOT).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: "o1",
        declarationSlot: EDITOR_SLOT,
      },
    ]);

    const app = mount(numBefore);
    // One handler, two distinct user values, both different from the authored initializers.
    type(app.role("editor"), "milk");
    expect(app.role("editor").getAttribute("data-count")).toBe("7");

    const result = await patch(app, numAfter, numJoined, [EDITOR_SLOT]);
    expect(result.settled).toEqual({ landed: [EDITOR_SLOT], failed: [] });
    expect(result.refusals).toEqual([]);
    expect(result.report).toEqual({
      transferred: 1,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });

    // The RIGHT value: `o1`'s string, never `o0`'s 7.
    const editor = app.role("editor");
    expect(editor.getAttribute("data-count")).toBe("gone");
    expect(firstRead(editor)).toBe("milk");
    expect(editor.value).toBe("milk");
  });

  it("cross-slot ordinals: a creation authored in App keeps App's key inside Panel's body", async () => {
    const { crossBefore, crossAfter, crossJoined } = fixtures;
    assertSupplierPlan(crossJoined, crossBefore, crossAfter);

    // THE REAL PLAN. Two rows, both `o0`, and they are different authored signals. `Panel`'s is
    // continuous and transferable; `App`'s is new, non-transferable and continues nothing.
    expect(
      crossJoined.plan.origins.map((row) => [
        row.declarationSlot,
        row.originId,
        row.transferable,
        row.predecessor,
      ]),
    ).toEqual([
      [ENTRY, "o0", false, { kind: "none", reason: "unmatched-target" }],
      [PANEL_SLOT, "o0", true, { kind: "preserved", originId: "o0", declarationSlot: PANEL_SLOT }],
    ]);

    const app = mount(crossBefore);
    type(app.role("own"), "milk");
    expect(app.q('[data-role="label"]')?.textContent).toBe("note");
    expect(originsOf(app.store, PANEL_SLOT).map((origin) => origin.originId)).toEqual(["o0"]);
    expect(originsOf(app.store, ENTRY)).toEqual([]);

    // `App` is the only edited declaration; its re-run rebuilds `Panel` from the retained
    // predecessor body, so `Panel`'s body runs `props.label()` (App's creation) FIRST and its
    // own `createSignal` second — the order that makes the collision reachable.
    const result = await patch(app, crossAfter, crossJoined, [ENTRY]);
    expect(result.settled).toEqual({ landed: [ENTRY], failed: [] });
    expect(result.refusals).toEqual([]);

    // THE DRAFT IS STILL PANEL'S, on Panel's own body's first read.
    const own = app.role("own");
    expect(firstRead(own)).toBe("milk");
    expect(own.value).toBe("milk");
    // And App's creation got its own authored initializer, not the user's draft.
    expect(app.q('[data-role="label"]')?.textContent).toBe("app");

    // IT REGISTERED, under APP's slot, with the same live chain Panel's own creation has. The
    // slot is the only thing that separates the two keys, and it came from the emitted call.
    expect(originsOf(app.store, ENTRY).map((origin) => origin.originId)).toEqual(["o0"]);
    expect(chainsOf(app.store, ENTRY)).toEqual(chainsOf(app.store, PANEL_SLOT));

    // One transfer (Panel), one reported reset with App's real plan reason, no contradiction.
    expect(result.report).toEqual({
      transferred: 1,
      resets: [
        {
          declaration: crossJoined.plan.origins[0]!.declaration,
          reason: "unmatched-target",
        },
      ],
      totalResets: 1,
      truncated: false,
      contradictions: 0,
    });

    // WHAT THE DEFECT PRODUCED, for the record. Keyed by the EXECUTING body, App's creation was
    // filed as `(Panel, o0)`. It ran first, so it was decided against Panel's `preserved`,
    // transferable row, found Panel's one captured source and was seeded with "milk": the label
    // read `milk` instead of `app`. Panel's own creation then found the key claimed and was
    // counted as a non-blocking single-shot contradiction (`contradictions: 1`), so the draft
    // was gone from the input as well. Every check that should have stopped it -- fingerprint,
    // `transferable`, single-shot -- had been read off the wrong row.
    type(app.role("own"), "milk and eggs");
    expect(app.role("own").value).toBe("milk and eggs");
  });

  it("identity break: an incompatible fingerprint resets with the plan's own reason", async () => {
    const { editBefore, retyped, retypedJoined } = fixtures;
    assertSupplierPlan(retypedJoined, editBefore, retyped);

    // `createSignal("")` -> `createSignal(0)`: both proved, and different. The daemon decided this
    // statically and the runtime returns its reason unchanged.
    expect(originAt(retypedJoined.plan, EDITOR_SLOT).map((row) => row.predecessor)).toEqual([
      { kind: "none", reason: "state-incompatible" },
    ]);

    const app = mount(editBefore);
    type(app.role("editor"), "milk");

    const result = await patch(app, retyped, retypedJoined, [EDITOR_SLOT]);
    expect(result.settled).toEqual({ landed: [EDITOR_SLOT], failed: [] });
    expect(result.refusals).toEqual([]);
    expect(result.report?.transferred).toBe(0);
    expect(result.report?.resets.map((row) => row.reason)).toEqual(["state-incompatible"]);
    expect(result.report?.truncated).toBe(false);
    // The authored initializer, visible on the first read, and the update activated.
    expect(firstRead(app.role("editor"))).toBe("0");
    expect(app.role("editor").value).toBe("0");
  });

  it("failure honesty: a successor body that throws leaves last-good on its own initializers", async () => {
    const { numBefore, numThrows, numThrowsJoined } = fixtures;
    assertSupplierPlan(numThrowsJoined, numBefore, numThrows);

    const app = mount(numBefore);
    type(app.role("editor"), "boom");
    expect(app.role("editor").getAttribute("data-count")).toBe("7");

    const result = await patch(app, numThrows, numThrowsJoined, [EDITOR_SLOT]);
    // THE SEED REACHED THE SUCCESSOR BODY: its guard fires only on the transferred "boom", so the
    // throw is itself evidence of a pre-read transfer. `commit()` re-raised after restoring
    // last-good, and the report of a failed reveal is discarded rather than published.
    expect((result.error as { code?: string }).code).toBe("KST_ACTIVATION_TRANSACTION_FAILED");
    expect(result.report).toBeUndefined();
    expect(result.settled.failed).toEqual([]);

    // No signal restoration is built: the restored predecessor runs its OWN bodies from
    // their authored initializers. What must never happen is one authored signal receiving
    // another's value — here the renumbering makes predecessor `o0` (count, a number) resolve
    // against the successor plan's `o0` row (preserved from `o1`, a string), which is exactly the
    // hazard `onRevealFailure` exists to prevent. In THIS shape the successor claimed that source
    // key before throwing, so the claimed-key check would also have refused the mis-seed; the
    // control pair at the end of this file uses a successor that throws before `_$origin`, where
    // nothing is claimed and the damage is real.
    const editor = app.role("editor");
    expect(editor.getAttribute("data-count")).toBe("0");
    expect(firstRead(editor)).toBe("");
    expect(editor.value).toBe("");
    // The document is still the predecessor's and still interactive.
    type(app.role("editor"), "after");
    expect(app.role("editor").value).toBe("after");
    expect(app.role("editor").getAttribute("data-count")).toBe("7");
  });
});

describe("negative controls", () => {
  // The earlier prototype control "a port that skips the single-shot check" is gone: skipping that check is now a
  // mutation of the production matcher, and it belongs to its own suite
  // (`client-compiler/test/signal-continuity.test.ts`), not to a port this file no longer
  // owns.

  it("transfer disabled: with no attempt open the same patch loses the draft", async () => {
    const { editBefore, editAfter, editJoined } = fixtures;
    const app = mount(editBefore);
    type(app.role("editor"), "milk");

    // Everything else is identical; only `beginSignalContinuityAttempt` is not called.
    const result = await patch(app, editAfter, editJoined, [EDITOR_SLOT], { openAttempt: false });
    expect(result.settled).toEqual({ landed: [EDITOR_SLOT], failed: [] });
    expect(result.report).toBeUndefined();

    const editor = app.role("editor");
    expect(editor.getAttribute("placeholder")).toBe("Todo");
    expect(firstRead(editor)).toBe("");
    expect(editor.value).toBe("");
  });

  it("a forged supplier fact is caught, and is not harmless if used", async () => {
    const { bBefore, bAfter, bJoined } = fixtures;
    const index = bJoined.plan.links.findIndex(
      (link) => link.placement.kind === "passed-children" && !link.placement.receiversSingleShot,
    );
    expect(index).toBeGreaterThanOrEqual(0);
    const forged: RuntimeSignalPlanV1 = {
      ...bJoined.plan,
      links: bJoined.plan.links.map((link, at) =>
        at === index
          ? { ...link, placement: { kind: "passed-children" as const, receiversSingleShot: true } }
          : link,
      ),
    };
    expect(() => assertSupplierPlan({ ...bJoined, plan: forged }, bBefore, bAfter)).toThrow();

    // And it is not a harmless edit: with the forged fact the twin receives the draft, which is
    // exactly what the ambiguity rule forbids.
    const app = mount(bBefore);
    const before = app.all("input") as HTMLInputElement[];
    type(before[0]!, "proved");
    type(before[1]!, "unproved");
    const result = await patch(app, bAfter, bJoined, [ENTRY], { plan: forged });
    expect(firstRead((app.all("input") as HTMLInputElement[])[1]!)).toBe("unproved");
    expect(result.report?.transferred).toBe(3);
  });

  it("without onRevealFailure the rollback is decided against the successor plan", async () => {
    const { numBefore, numEarly, numEarlyJoined } = fixtures;
    // The successor throws BEFORE `_$origin`, so nothing claims the captured draft.
    expect(originAt(numEarlyJoined.plan, EDITOR_SLOT).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: "o1",
        declarationSlot: EDITOR_SLOT,
      },
    ]);

    const app = mount(numBefore);
    type(app.role("editor"), "boom");
    expect(app.role("editor").getAttribute("data-count")).toBe("7");

    const result = await patch(app, numEarly, numEarlyJoined, [EDITOR_SLOT], {
      detachOnRevealFailure: false,
    });
    expect(result.error).toBeInstanceOf(Error);

    // THE WRONG SEED REALLY HAPPENS, with the hook left attached through the restore. The restored
    // predecessor body creates `o0` (`count`, a number) and the SUCCESSOR plan's `o0` row continues
    // `o1` (`draft`, a string), so a transfer is decided and the captured string is written into
    // `count` — one authored signal seeded from another. It is counted below: the successor never
    // reached `_$origin` at all, so every decision in this report is a rollback decision, and one of
    // them is a `transfer`.
    expect(result.discarded).toEqual({
      transferred: 1,
      resets: [],
      // `o1` has no row in the successor plan: `untagged-creation`, once per restore run, and with
      // no authored address to name, which is what sets `truncated`.
      totalResets: 2,
      truncated: true,
      // The second restore run finds the source key already claimed by the first: a twin.
      contradictions: 1,
    });

    // WHAT THE USER SEES IS NEVERTHELESS "0", and the reason is an accident rather than a rule: the
    // transaction runs last-good TWICE, and the SURVIVING run is the second one, whose `count` was
    // refused as that twin. The first run's `count` did hold "boom". The loader does not rely on
    // that ordering; it detaches, which is the next case.
    expect(app.role("editor").getAttribute("data-count")).toBe("0");
  });

  it("with onRevealFailure the same rollback decides nothing at all", async () => {
    const { numBefore, numEarly, numEarlyJoined } = fixtures;
    const app = mount(numBefore);
    type(app.role("editor"), "boom");

    const result = await patch(app, numEarly, numEarlyJoined, [EDITOR_SLOT]);
    expect(result.error).toBeInstanceOf(Error);

    // The same patch, with the production option the loader passes: the hook is detached before the
    // first predecessor body re-runs, the restored bodies use their own authored initializers, and
    // the discarded report holds no decision at all (the successor never reached `_$origin`).
    expect(app.role("editor").getAttribute("data-count")).toBe("0");
    expect(app.role("editor").value).toBe("");
    expect(result.discarded).toEqual({
      transferred: 0,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });
  });
});
