// @vitest-environment jsdom
//
// Runtime signal continuity at install: capture at attempt entry, decide and seed inside
// `_$origin`, and the continuity report built from those decisions.
//
// EVERY SEAM HERE IS THE PRODUCTION ONE: `installClientExecution`, the emitted composition
// `_$at(_$ref(slot), __SITES.sN, kind)` through the real `wrapAt`, the real `_$sites` registration,
// the real `@solidjs/web` renderer, and `beginPatch(..., { mode: "prepare" })` + `commit()`, which
// is the one synchronous reveal the patch loader drives. The bodies are hand-written in the shape
// `identity-transform` emits (`_$origin("<slot>", "oN", createSignal(x))`).
//
// THE PLANS ARE HAND-BUILT, AND THAT IS CORRECT HERE. That a supplier really emits these facts was
// proved on really compiled revisions by the authoring join and seam suites;
// `client-runtime` cannot derive a plan at all. What is under test is what the installer does with
// a plan, which no supplier test reaches.
//
// WHAT THE FIRST-READ ASSERTIONS ARE. `seedUnobservedSignal` returning `true` is NOT proof of a
// pre-read transfer: it refuses a subscribed node but accepts one already read under `untrack`.
// Every preservation case here therefore records the value the successor body read from its OWN
// pair, from inside that body, and asserts that. A post-mount copy fails it.

import { afterEach, describe, expect, it } from "vitest";
import {
  createComponent,
  createContext,
  createMemo,
  createRoot,
  createSignal,
  flush,
  For,
  resetErrorHalt,
  Show,
  createStore,
  untrack,
  useContext,
  type Component,
} from "solid-js";
import { render, type JSX } from "@solidjs/web";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { asReleaseImageId, certifiedSourceTargetV1, runtimeSignalPlanV1 } from "@karst/atlas";
import type {
  AuthoredSiteAddress,
  ChainLinkFactV1,
  RuntimeSignalPlanV1,
  SignalContinuityReportV1,
  SignalOriginV1,
  SiteRecord,
  SiteTable,
  SlotId,
  UntaggedCreationV1,
} from "@karst/atlas";

import type { ForRetentionDescriptor } from "../../src/image-shared/for-retention";
import { resetChildOwners } from "../../src/image/child-owner";
import { ClientExecutionError } from "../../src/image/faults";
import { installClientExecution, type ClientExecutionContext } from "../../src/image/install";
import { beginPatch, type PatchWriteSet } from "../../src/image/patch-transaction";
import {
  beginSignalContinuityAttempt,
  type SignalContinuityAttempt,
} from "../../src/image/signal-continuity-install";
import { liveOriginKey, liveSignalOrigins } from "../../src/image/signal-origin";
import { clearSiteTables, setSiteModuleUrl } from "../../src/image/sites";
import type { MigrationRows } from "../../src/image/site-migration";
import { clearStableHosts } from "../../src/image/stable-host";

const APP = "app/main.tsx#App" as SlotId;
const ROW = "app/main.tsx#Row" as SlotId;
const PANEL = "app/main.tsx#Panel" as SlotId;

// ---------------------------------------------------------------------------
// Plan fixtures
// ---------------------------------------------------------------------------

const hex = (digit: string): string => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const ROSTER = `b3:${hex("4")}` as const;
const IMAGE = asReleaseImageId(`b3:${hex("6")}`);
const PREDECESSOR_IMAGE = asReleaseImageId(`b3:${hex("7")}`);
const FINGERPRINT = `b3:${hex("8")}` as const;

const SOURCE_TARGET = certifiedSourceTargetV1({
  revision: 1,
  head: {
    sessionId: "s1-runtime-task-3",
    walEpoch: "s1-runtime-task-3-v1",
    projectId: `npr2_b3:${hex("1")}` as const,
    seq: 1,
  },
  acceptedRevisionId: `apr2_b3:${hex("2")}`,
  acceptedTransitionId: `apt3_b3:${hex("3")}`,
  rosterId: ROSTER,
  correspondenceId: `pci1_b3:${hex("5")}`,
});

function address(localName: string, siteId: string): AuthoredSiteAddress {
  return {
    rosterId: ROSTER,
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "app/main.tsx", localName },
      },
      siteId,
    },
  };
}

const BODY = { kind: "body" } as const;
const passedChildren = (receiversSingleShot: boolean) =>
  ({ kind: "passed-children", receiversSingleShot }) as const;

function origin(row: {
  readonly slot: SlotId;
  readonly id: string;
  readonly at: AuthoredSiteAddress;
  readonly transferable?: boolean;
  readonly predecessor?: SignalOriginV1["predecessor"];
}): SignalOriginV1 {
  return {
    originId: row.id,
    declarationSlot: row.slot,
    declaration: row.at,
    fingerprint: FINGERPRINT,
    transferable: row.transferable ?? true,
    predecessor: row.predecessor ?? {
      kind: "preserved",
      originId: row.id,
      declarationSlot: row.slot,
    },
  };
}

const link = (
  declarationSlot: SlotId,
  site: string,
  kind: ChainLinkFactV1["kind"],
  placement: ChainLinkFactV1["placement"],
): ChainLinkFactV1 => ({ declarationSlot, site, kind, placement });

function planOf(
  origins: readonly SignalOriginV1[],
  links: readonly ChainLinkFactV1[],
  untagged: readonly UntaggedCreationV1[] = [],
): RuntimeSignalPlanV1 {
  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget: SOURCE_TARGET,
    imageId: IMAGE,
    predecessorImageId: PREDECESSOR_IMAGE,
    origins,
    links,
    untagged,
    moves: links
      .filter((link) => link.kind === "for")
      .map((link) => ({
        from: [{ kind: "for" as const, site: link.site }],
        to: [{ kind: "for" as const, site: link.site }],
      })),
  });
}

/** The installed plan a failed reveal restores under: `Row`'s `o0`, transferable, at App's `s1`. */
const rowInstalled = (): RuntimeSignalPlanV1 =>
  planOf(
    [
      origin({
        slot: ROW,
        id: "o0",
        at: address("Row", "s1"),
        predecessor: { kind: "none", reason: "unmatched-target" },
      }),
    ],
    [link(APP, "s1", "site", BODY)],
  );

/** The ordinary one-Row plan: `Row`'s `o0` is preserved and its App placement is a body link. */
const rowPreserved = (...sites: readonly string[]): RuntimeSignalPlanV1 =>
  planOf(
    [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
    sites.map((site) => link(APP, site, "site", BODY)),
  );

// ---------------------------------------------------------------------------
// The mounted document
// ---------------------------------------------------------------------------

function record(id: string, decl: string): SiteRecord {
  return { id, nfId: `nf-${decl}-${id}`, decl, span: [1, 1, 1, 1] };
}

function table(decl: string, ...ids: readonly string[]): SiteTable {
  return Object.freeze(Object.fromEntries(ids.map((id) => [id, record(id, decl)])));
}

let store: ClientExecutionContext | undefined;
const disposers: Array<() => void> = [];

function install(): ClientExecutionContext {
  setSiteModuleUrl("app/main.tsx");
  store = installClientExecution();
  return store;
}

function mount(client: ClientExecutionContext): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(client._$ref(APP) as Component, {}) as never, host);
  disposers.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return host;
}

function at(
  client: ClientExecutionContext,
  component: unknown,
  site: SiteRecord,
  kind: "site" | "show" | "for" | "index",
  retention?: ForRetentionDescriptor,
): Component<Record<string, unknown>> {
  return client._$at(component as Component, site, kind, retention) as Component<
    Record<string, unknown>
  >;
}

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  store?.dispose();
  store = undefined;
  clearStableHosts();
  resetChildOwners();
  // A thrown successor body halts the reactive system; without this the NEXT case's writes are
  // silently ignored and its assertions measure the halt (micro-state-join.test.tsx says the same).
  resetErrorHalt();
  clearSiteTables();
  setSiteModuleUrl(undefined);
  flush();
});

// ---------------------------------------------------------------------------
// A probe: one authored declaration that creates a tagged signal and records what it first read
// ---------------------------------------------------------------------------

interface Probe {
  /** The value each body run read from its OWN pair, oldest first. Cleared by `take`. */
  take(): readonly string[];
  /** Every pair this declaration has created, oldest first. Identity matters for the untouched sibling. */
  readonly pairs: readonly unknown[];
  /** Setters, in creation order. */
  readonly set: readonly ((value: string) => void)[];
  body(
    client: ClientExecutionContext,
    options?: {
      /** The AUTHORING slot the emitted `_$origin` call names. Defaults to `ROW`. */
      readonly slot?: SlotId;
      readonly originId?: string;
      readonly mark?: string;
    },
  ): () => JSX.Element;
}

function probe(cssClass: string): Probe {
  const reads: string[] = [];
  const pairs: unknown[] = [];
  const set: ((value: string) => void)[] = [];
  return {
    take: () => {
      const taken = [...reads];
      reads.length = 0;
      return taken;
    },
    pairs,
    set,
    body:
      (client, options = {}) =>
      () => {
        const pair = client._$origin(
          options.slot ?? ROW,
          options.originId ?? "o0",
          createSignal(""),
        );
        const [draft, write] = pair;
        pairs.push(pair);
        set.push(write as (value: string) => void);
        // THE FIRST READ, recorded from inside the body. Untracked so recording it does not
        // subscribe the body itself — the claim is about WHEN the value is there, not about
        // reactivity, and a tracked read here would re-enter the body on every later write.
        reads.push(untrack(() => draft()) as string);
        return (
          <i class={cssClass} data-mark={options.mark ?? "v1"}>
            {draft() as string}
          </i>
        );
      },
  };
}

// ---------------------------------------------------------------------------
// One attempt over one prepared patch — the exact order the patch loader uses
// ---------------------------------------------------------------------------

interface Attempted {
  readonly report: SignalContinuityReportV1;
  /** The rollback's report, or `undefined` when the reveal did not fail. */
  readonly rollback: SignalContinuityReportV1 | undefined;
  /** What `commit()` threw, or `undefined`. A continuity reset never throws. */
  readonly thrown: unknown;
}

/**
 * prepare -> land -> settled -> BEGIN THE ATTEMPT -> commit -> close.
 *
 * The attempt opens after the modules are shape-checked and before the one reveal, because the
 * capture must see the predecessor's live values and no successor body has run yet. `close()` is in
 * a `finally`: a failed reveal must still detach the port.
 *
 * `onRevealFailure` and `onLastGoodRestored` are the production wiring (`patch-loader.ts`) and are
 * here for the same reason: a failed reveal restores last-good by re-running PREDECESSOR bodies,
 * whose `_$origin` tokens are the predecessor image's positional ordinals. Resolving those against
 * the successor plan can seed one authored signal from another, so the forward hook detaches before
 * the first such body runs, and rollback capture seeds by predecessor identity once last-good is
 * restored. The attempt object is reachable only after `beginPatch` returns, hence the mutable
 * reference.
 */
async function attemptPatch(
  client: ClientExecutionContext,
  ws: PatchWriteSet,
  bodies: readonly (readonly [SlotId, unknown])[],
  input: {
    readonly plan: RuntimeSignalPlanV1;
    readonly applicationPlan?: MigrationRows;
    /** The installed plan a failed reveal restores under; absent, nothing is restored. */
    readonly predecessorPlan?: RuntimeSignalPlanV1;
  },
): Promise<Attempted> {
  // A served revision carries its application plan with its signal plan (`client-manifest.ts`);
  // both are anchored at the entry's root, APP. Without one, no root is in the migration domain.
  input = {
    ...input,
    applicationPlan: input.applicationPlan ?? {
      renames: [],
      disposals: [],
      anchors: new Set([APP]),
    },
  };
  let open: SignalContinuityAttempt | undefined;
  const tx = beginPatch(ws, {
    store: client,
    applicationPlan: input.applicationPlan,
    report: () => undefined,
    mode: "prepare",
    onRevealFailure: () => open?.rollback(),
    onLastGoodRestored: () => open?.lastGoodRestored(),
  });
  for (const [slot, body] of bodies) tx.land(slot, body);
  await tx.settled;

  const attempt = beginSignalContinuityAttempt({
    store: client,
    plan: input.plan,
    applicationPlan: input.applicationPlan,
    predecessorPlan: input.predecessorPlan,
  });
  open = attempt;
  let thrown: unknown;
  try {
    tx.commit();
  } catch (error) {
    thrown = error;
  } finally {
    attempt.close();
  }
  flush();
  return { report: attempt.report(), rollback: attempt.rollbackReport(), thrown };
}

const clean = (
  report: SignalContinuityReportV1,
): {
  readonly transferred: number;
  readonly resets: readonly string[];
  readonly totalResets: number;
  readonly truncated: boolean;
  readonly contradictions: number;
} => ({
  transferred: report.transferred,
  resets: report.resets.map((row) => `${row.declaration.ref.siteId}:${row.reason}`),
  totalResets: report.totalResets,
  truncated: report.truncated,
  contradictions: report.contradictions,
});

// ---------------------------------------------------------------------------
// Trees
// ---------------------------------------------------------------------------

/** `App` renders one `Row` at `s1`. */
function oneRow(): {
  readonly client: ClientExecutionContext;
  readonly host: HTMLElement;
  readonly row: Probe;
  readonly sites: SiteTable;
} {
  const client = install();
  const sites = table("App", "s1");
  client._$sites(APP, sites);
  const row = probe("row");
  client._$define(ROW, row.body(client));
  client._$define(APP, () => createComponent(at(client, client._$ref(ROW), sites.s1!, "site"), {}));
  const host = mount(client);
  return { client, host, row, sites };
}

const texts = (host: HTMLElement, selector: string): readonly string[] =>
  [...host.querySelectorAll(selector)].map((node) => node.textContent ?? "");

// ---------------------------------------------------------------------------

describe("ordinary body edit", () => {
  it("hands the successor body the predecessor draft on its FIRST read", async () => {
    const { client, host, row } = oneRow();
    row.set[0]!("milk");
    flush();
    expect(texts(host, ".row")).toEqual(["milk"]);
    row.take();

    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, row.body(client, { mark: "v2" })]],
      { plan: rowPreserved("s1") },
    );

    // THE CLAIM. Not the final DOM — a post-mount copy would also end up showing "milk" — but the
    // value the successor body itself read from its own fresh pair, before anything else saw it.
    expect(row.take()).toEqual(["milk"]);
    expect(result.thrown).toBeUndefined();
    expect(clean(result.report)).toEqual({
      transferred: 1,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });
    // The edit really landed, and the transferred signal is still an ordinary writable one.
    expect(host.querySelector(".row")?.getAttribute("data-mark")).toBe("v2");
    row.set.at(-1)!("milk and eggs");
    flush();
    expect(texts(host, ".row")).toEqual(["milk and eggs"]);
  });

  it("transfers into a retained inner body re-run by an ENCLOSING patch", async () => {
    // Patching `App` re-runs `Row`'s body from the predecessor image's bytes
    // under a brand-new slot node, and that call must still be resolved against the successor plan.
    // One store-level port is what makes it reachable at all.
    const { client, host, row, sites } = oneRow();
    const rowBodyBefore = row.pairs.length;
    row.set[0]!("milk");
    flush();
    row.take();

    const result = await attemptPatch(
      client,
      { write: [APP], add: [], remove: [] },
      [
        [
          APP,
          () => (
            <section class="card">
              {createComponent(at(client, client._$ref(ROW), sites.s1!, "site"), {}) as JSX.Element}
            </section>
          ),
        ],
      ],
      { plan: rowPreserved("s1") },
    );

    // Row's body really did re-run (a new pair), and it read the old draft first.
    expect(row.pairs.length).toBe(rowBodyBefore + 1);
    expect(row.take()).toEqual(["milk"]);
    expect(clean(result.report).transferred).toBe(1);
    expect(host.querySelector(".card .row")?.textContent).toBe("milk");
  });
});

describe("instances and the untouched sibling", () => {
  it("keeps each instance's own value and never touches a sibling outside the write set", async () => {
    // `Panel` is a different declaration at `s3`; the patch writes `Row` only, so Panel's body
    // is never re-entered: same pair object, same live-origin entry, same subscription.
    const client = install();
    const sites = table("App", "s1", "s2", "s3");
    client._$sites(APP, sites);
    const row = probe("row");
    const panel = probe("panel");
    client._$define(ROW, row.body(client));
    client._$define(PANEL, panel.body(client, { slot: PANEL, originId: "o1" }));
    client._$define(APP, () => [
      createComponent(at(client, client._$ref(ROW), sites.s1!, "site"), {}),
      createComponent(at(client, client._$ref(ROW), sites.s2!, "site"), {}),
      createComponent(at(client, client._$ref(PANEL), sites.s3!, "site"), {}),
    ]);
    const host = mount(client);

    row.set[0]!("one");
    row.set[1]!("two");
    panel.set[0]!("side");
    flush();
    row.take();
    panel.take();

    const panelKey = liveOriginKey(PANEL, "o1", ["s3"]);
    const panelOriginBefore = [...liveSignalOrigins(client).get(panelKey)!][0];

    const plan = planOf(
      [
        origin({ slot: ROW, id: "o0", at: address("Row", "s1") }),
        origin({ slot: PANEL, id: "o1", at: address("Panel", "s1") }),
      ],
      [link(APP, "s1", "site", BODY), link(APP, "s2", "site", BODY), link(APP, "s3", "site", BODY)],
    );
    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, row.body(client, { mark: "v2" })]],
      { plan },
    );

    // Each instance kept its OWN value: the chain link separates them.
    expect(row.take()).toEqual(["one", "two"]);
    expect(clean(result.report).transferred).toBe(2);

    // The sibling: no body run, the same pair object, the same live-origin entry (so it was never
    // re-registered), and no decision was made about it at all.
    expect(panel.take()).toEqual([]);
    expect(panel.pairs).toHaveLength(1);
    expect([...liveSignalOrigins(client).get(panelKey)!][0]).toBe(panelOriginBefore);
    // Still one live subscription: its own setter still drives its own node, exactly once.
    panel.set[0]!("side edited");
    flush();
    expect(texts(host, ".panel")).toEqual(["side edited"]);
    expect(texts(host, ".row")).toEqual(["one", "two"]);
  });
});

// ---------------------------------------------------------------------------
// A receiver that may read `props.children` twice
// ---------------------------------------------------------------------------

/**
 * `App` places `Panel` at `s1` and passes a `Row` declared at `s2` as its children. Panel reads
 * `props.children` once, plus a second time inside a `<Show>` that is closed until `openLate`.
 *
 * Both reads produce the identical chain `s1/s2`, so only
 * the supplier's placement fact can separate them.
 */
function panelWithChildren(options: { readonly twice: boolean }): {
  readonly client: ClientExecutionContext;
  readonly host: HTMLElement;
  readonly row: Probe;
  readonly openLate: () => void;
} {
  const client = install();
  const sites = table("App", "s1", "s2");
  client._$sites(APP, sites);
  const row = probe("row");
  const [open, setOpen] = createSignal(false);
  const panelBody = (twice: boolean) => (props: { children?: JSX.Element }) => (
    <div class="panel">
      <i class="first">{props.children}</i>
      {twice
        ? (createComponent(Show as unknown as Component<Record<string, unknown>>, {
            get when() {
              return open();
            },
            get children() {
              return props.children;
            },
          }) as JSX.Element)
        : null}
    </div>
  );
  client._$define(ROW, row.body(client));
  client._$define(PANEL, panelBody(options.twice) as unknown as () => unknown);
  client._$define(APP, () =>
    createComponent(at(client, client._$ref(PANEL), sites.s1!, "site"), {
      get children() {
        return createComponent(at(client, client._$ref(ROW), sites.s2!, "site"), {});
      },
    }),
  );
  const host = mount(client);
  return {
    client,
    host,
    row,
    openLate: () => {
      setOpen(true);
      flush();
    },
  };
}

describe("unproved placement", () => {
  it("resets the whole group from its first target, and a late duplicate just initializes", async () => {
    const { client, host, row, openLate } = panelWithChildren({ twice: true });
    row.set[0]!("milk");
    flush();
    row.take();

    // The supplier could not prove the receiver reads its children once, so the group is
    // unproved — even though exactly one source is live right now.
    const plan = planOf(
      [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
      [link(APP, "s1", "site", BODY), link(APP, "s2", "site", passedChildren(false))],
    );
    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, row.body(client, { mark: "v2" })]],
      { plan },
    );

    // The FIRST target initializes too. No speculative seed, and the update still lands.
    expect(row.take()).toEqual([""]);
    expect(result.thrown).toBeUndefined();
    expect(clean(result.report)).toEqual({
      transferred: 0,
      resets: ["s1:ambiguous-origin"],
      totalResets: 1,
      truncated: false,
      contradictions: 0,
    });
    expect(host.querySelector(".row")?.getAttribute("data-mark")).toBe("v2");

    // The attempt is closed. A duplicate that arrives now registers, initializes normally, and
    // is not in the report — carried values are never a cache for later mounts.
    const before = clean(result.report);
    openLate();
    expect(row.take()).toEqual([""]);
    expect(texts(host, ".row")).toEqual(["", ""]);
    expect(before).toEqual(clean(result.report));
  });
});

describe("a twin in a transferred group", () => {
  it("keeps the first claimant, initializes the twin, counts one contradiction, and lands", async () => {
    // FORCED FALSE FACT: the plan says the receiver reads `props.children` exactly once, and the
    // successor Panel reads it twice. That is the only way two targets claim one key inside one
    // attempt; a true fact would have reset the group instead.
    const { client, host, row } = panelWithChildren({ twice: false });
    row.set[0]!("milk");
    flush();
    row.take();

    const plan = planOf(
      [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
      [link(APP, "s1", "site", BODY), link(APP, "s2", "site", passedChildren(true))],
    );
    const result = await attemptPatch(
      client,
      { write: [PANEL], add: [], remove: [] },
      [
        [
          PANEL,
          (props: { children?: JSX.Element }) => (
            <div class="panel">
              <i class="first">{props.children}</i>
              <b class="second">{props.children}</b>
            </div>
          ),
        ],
      ],
      { plan },
    );

    // First claimant keeps the draft; the twin runs its own authored initializer.
    expect(row.take()).toEqual(["milk", ""]);
    expect(result.thrown).toBeUndefined();
    expect(clean(result.report)).toEqual({
      transferred: 1,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 1,
    });
    // The update LANDED: both reads rendered and the successor markup is present.
    expect(host.querySelector(".panel > .second")).not.toBeNull();
    expect(texts(host, ".row")).toEqual(["milk", ""]);
  });
});

describe("keyed lists and renames", () => {
  it("keeps each surviving key's value through a reorder, a removal and an addition", async () => {
    const client = install();
    const sites = table("App", "s5", "s6");
    client._$sites(APP, sites);
    const row = probe("row");
    client._$define(ROW, row.body(client));
    const appBody = (items: readonly string[]) => () =>
      createComponent(at(client, For, sites.s5!, "for", { selectorPath: [] }), {
        each: items,
        keyed: (item: string) => item,
        children: () => createComponent(at(client, client._$ref(ROW), sites.s6!, "site"), {}),
      });
    client._$define(APP, appBody(["a", "b", "c"]));
    const host = mount(client);

    row.set[0]!("A");
    row.set[1]!("B");
    row.set[2]!("C");
    flush();
    expect(texts(host, ".row")).toEqual(["A", "B", "C"]);
    row.take();
    const removed = [...liveSignalOrigins(client).values()]
      .flatMap((rows) => [...rows])
      .find((origin) => origin.read() === "B")!;

    const plan = planOf(
      [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
      [link(APP, "s5", "for", BODY), link(APP, "s6", "site", BODY)],
    );
    // `c` and `a` survive with new positions, `b` leaves, `d` arrives.
    const result = await attemptPatch(
      client,
      { write: [APP], add: [], remove: [] },
      [[APP, appBody(["c", "a", "d"])]],
      { plan },
    );

    // Each surviving key kept its OWN draft, in its new position. Position selected nothing:
    // `c` moved from last to first and still reads "C".
    expect(row.take()).toEqual(["C", "A", ""]);
    expect(texts(host, ".row")).toEqual(["C", "A", ""]);
    expect(clean(result.report)).toEqual({
      transferred: 2,
      resets: ["s1:unmatched-source"],
      totalResets: 1,
      truncated: false,
      contradictions: 0,
    });
    // The departed key's value went with its owner; nothing cached it for `d`.
    expect([...liveSignalOrigins(client).values()].flatMap((rows) => [...rows])).not.toContain(
      removed,
    );
  });

  it("finds the captured source under the successor's renamed site", async () => {
    const client = install();
    const sites = table("App", "s1", "s2");
    client._$sites(APP, sites);
    const row = probe("row");
    client._$define(ROW, row.body(client));
    const appBody = (site: SiteRecord) => () =>
      createComponent(at(client, client._$ref(ROW), site, "site"), {});
    client._$define(APP, appBody(sites.s1!));
    mount(client);
    row.set[0]!("milk");
    flush();
    row.take();

    const applicationPlan = {
      renames: [
        {
          declarationSlot: APP,
          from: [{ kind: "site" as const, site: "s1" }],
          to: [{ kind: "site" as const, site: "s2" }],
        },
      ],
      disposals: [],
    };
    const result = await attemptPatch(
      client,
      { write: [APP], add: [], remove: [] },
      [[APP, appBody(sites.s2!)]],
      // The successor's own link is `s2`; without the rename the capture would still be filed
      // under `s1` and this would read as `unmatched-source`.
      { plan: rowPreserved("s2"), applicationPlan },
    );

    expect(row.take()).toEqual(["milk"]);
    expect(clean(result.report).transferred).toBe(1);
    expect(liveSignalOrigins(client).has(liveOriginKey(ROW, "o0", ["s2"]))).toBe(true);
  });
});

describe("roots outside the plan's anchor", () => {
  // The plan's renames and moves are anchored at the entry's root. PANEL is bare-mounted, so it is
  // another root instance, where its own `s1` / `s5` have the same text as the entry's.

  it("captures another root's origin under its own chain, not the entry's renamed one", async () => {
    // PANEL is its own top-level mount, a root that outlives the patch of both declarations.
    const client = install();
    const sites = table("App", "s1", "s2");
    const panelSites = table("Panel", "s1");
    client._$sites(APP, sites);
    client._$sites(PANEL, panelSites);
    const row = probe("row");
    client._$define(ROW, row.body(client));
    const panelBody = () => () =>
      createComponent(at(client, client._$ref(ROW), panelSites.s1!, "site"), {});
    client._$define(PANEL, panelBody());
    const appBody = (site: SiteRecord) => () =>
      createComponent(at(client, client._$ref(ROW), site, "site"), {});
    client._$define(APP, appBody(sites.s1!));
    const host = mount(client);
    const panelHost = document.createElement("div");
    document.body.appendChild(panelHost);
    const disposePanel = render(
      () => createComponent(client._$ref(PANEL) as Component, {}) as never,
      panelHost,
    );
    disposers.push(() => {
      disposePanel();
      panelHost.remove();
    });
    flush();
    row.set[0]!("app");
    row.set[1]!("panel");
    flush();
    row.take();

    const result = await attemptPatch(
      client,
      { write: [APP, PANEL], add: [], remove: [] },
      [
        [APP, appBody(sites.s2!)],
        [PANEL, panelBody()],
      ],
      {
        plan: planOf(
          [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          [link(APP, "s2", "site", BODY), link(PANEL, "s1", "site", BODY)],
        ),
        applicationPlan: {
          renames: [
            {
              declarationSlot: APP,
              from: [{ kind: "site" as const, site: "s1" }],
              to: [{ kind: "site" as const, site: "s2" }],
            },
          ],
          disposals: [],
        },
      },
    );

    // Translated by text, the panel's value was filed under `s2`: the panel's Row found no source
    // under its own `s1` and reset.
    expect(result.thrown).toBeUndefined();
    expect([...texts(host, ".row"), ...texts(panelHost, ".row")]).toEqual(["app", "panel"]);
    expect(clean(result.report).transferred).toBe(2);
  });

  it("resets the origins of a bare mount the patch re-creates, never joining them by name", async () => {
    // App's re-run re-creates the bare PANEL mount: a fresh root. Joined by (declaration, origin,
    // chain within the root) alone, the only live `Row` origin at `s1` passed its value to the new
    // mount although nothing proves the two mounts correspond.
    const client = install();
    const panelSites = table("Panel", "s1");
    client._$sites(PANEL, panelSites);
    const row = probe("row");
    client._$define(ROW, row.body(client));
    client._$define(PANEL, () =>
      createComponent(at(client, client._$ref(ROW), panelSites.s1!, "site"), {}),
    );
    const appBody = () => () => createComponent(client._$ref(PANEL) as Component, {});
    client._$define(APP, appBody());
    const host = mount(client);
    row.set[0]!("typed");
    flush();
    row.take();

    const result = await attemptPatch(
      client,
      { write: [APP], add: [], remove: [] },
      [[APP, appBody()]],
      {
        plan: planOf(
          [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          [link(PANEL, "s1", "site", BODY)],
        ),
      },
    );

    expect(result.thrown).toBeUndefined();
    expect(texts(host, ".row")).not.toEqual(["typed"]);
    expect(clean(result.report)).toMatchObject({ transferred: 0, resets: ["s1:unmatched-source"] });
  });

  it("does not let an entry list move carry another root's list onto a different list", async () => {
    const client = install();
    const sites = table("App", "s5", "s6");
    const panelSites = table("Panel", "s5", "s7");
    client._$sites(APP, sites);
    client._$sites(PANEL, panelSites);
    // A new native list instance calls its component; a reused one does not. One `For` binding, as
    // the emitted module has: reuse requires the same component.
    const constructed: string[] = [];
    const Counted = (props: Parameters<typeof For>[0]) => {
      constructed.push(String((props.each as readonly string[])[0]));
      return For(props);
    };
    const list = (site: SiteRecord) =>
      createComponent(at(client, Counted, site, "for", { selectorPath: [] }), {
        each: [`${site.decl}:${site.id}`],
        keyed: (item: string) => item,
        children: () => {
          const node = document.createElement("u");
          node.dataset.list = site.id;
          return node;
        },
      });
    client._$define(PANEL, () => [list(panelSites.s5!), list(panelSites.s7!)]);
    const appBody = () => [list(sites.s5!), createComponent(client._$ref(PANEL) as Component, {})];
    client._$define(APP, appBody);
    const host = mount(client);
    expect(constructed).toEqual(["App:s5", "Panel:s5", "Panel:s7"]);
    constructed.length = 0;

    // The entry's own list moves `s5 -> s7`. Applied to PANEL's root by text, PANEL's `s5` list
    // became the one candidate for PANEL's `s7`, which reused it instead of constructing its own.
    const plan = runtimeSignalPlanV1({
      revision: 1,
      sourceTarget: SOURCE_TARGET,
      imageId: IMAGE,
      predecessorImageId: PREDECESSOR_IMAGE,
      origins: [],
      links: [
        link(APP, "s5", "for", BODY),
        link(APP, "s7", "for", BODY),
        link(PANEL, "s5", "for", BODY),
        link(PANEL, "s7", "for", BODY),
      ],
      untagged: [],
      moves: [
        {
          from: [{ kind: "for" as const, site: "s5" }],
          to: [{ kind: "for" as const, site: "s7" }],
        },
      ],
    });
    const result = await attemptPatch(
      client,
      { write: [APP], add: [], remove: [] },
      [[APP, appBody]],
      {
        plan,
        applicationPlan: { renames: [], disposals: [], anchors: new Set([APP]) },
      },
    );

    expect(result.thrown).toBeUndefined();
    expect([...host.querySelectorAll("u")].map((node) => node.dataset.list)).toEqual([
      "s5",
      "s5",
      "s7",
    ]);
    expect(constructed).toEqual(["App:s5", "Panel:s5", "Panel:s7"]);
  });
});

describe("reset reasons and the report", () => {
  it("names each reason and prints the rows in canonical address order", async () => {
    const client = install();
    const sites = table("App", "s1");
    client._$sites(APP, sites);
    const reads: string[] = [];
    // DECISION ORDER IS o2, o1, o0 — deliberately the reverse of the canonical address order, so a
    // report that printed execution order would fail this case.
    const body = () => {
      const [untaggedDraft] = client._$origin(ROW, "o2", createSignal("x"));
      const [policyDraft] = client._$origin(ROW, "o1", createSignal("y"));
      const [kindDraft] = client._$origin(ROW, "o0", createSignal("z"));
      reads.push(
        untrack(() => untaggedDraft()) as string,
        untrack(() => policyDraft()) as string,
        untrack(() => kindDraft()) as string,
      );
      return <i class="row">ok</i>;
    };
    client._$define(ROW, body);
    client._$define(APP, () =>
      createComponent(at(client, client._$ref(ROW), sites.s1!, "site"), {}),
    );
    mount(client);
    reads.length = 0;

    const plan = planOf(
      [
        // `o0` continues a declaration but is not a plain signal state.
        origin({ slot: ROW, id: "o0", at: address("Row", "s1"), transferable: false }),
        // `o1`'s static half was already decided against by the daemon.
        origin({
          slot: ROW,
          id: "o1",
          at: address("Row", "s2"),
          predecessor: { kind: "none", reason: "explicit-policy-reset" },
        }),
        // `o2` is absent: an untagged creation, listed in the key plan instead.
      ],
      [link(APP, "s1", "site", BODY)],
      [{ declarationSlot: ROW, site: address("Row", "s3") }],
    );
    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, body]],
      { plan },
    );

    expect(reads).toEqual(["x", "y", "z"]);
    expect(clean(result.report)).toEqual({
      transferred: 0,
      resets: [
        "s1:kind-incompatible", // o0, decided last
        "s2:explicit-policy-reset", // o1
        "s3:untagged-creation", // o2, decided first, addressed from the key plan
      ],
      totalResets: 3,
      truncated: false,
      contradictions: 0,
    });
  });

  it("initializes a signal whose value is a function and reports function-value", async () => {
    const { client, host, row } = oneRow();
    // A setter treats a function argument as an updater, so the closure is wrapped once.
    const closure = () => "predecessor";
    row.set[0]!((() => closure) as never);
    flush();
    row.take();

    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, row.body(client, { mark: "v2" })]],
      { plan: rowPreserved("s1") },
    );

    // The successor reads its own authored initializer, not the predecessor's closure.
    expect(row.take()).toEqual([""]);
    expect(result.thrown).toBeUndefined();
    expect(clean(result.report)).toEqual({
      transferred: 0,
      resets: ["s1:function-value"],
      totalResets: 1,
      truncated: false,
      contradictions: 0,
    });
    expect(host.querySelector(".row")?.getAttribute("data-mark")).toBe("v2");
  });

  it("caps the reset rows at 64 and still reports the true total", async () => {
    const keys = Array.from({ length: 65 }, (_, index) => `k${index}`);
    const client = install();
    const sites = table("App", "s5", "s6");
    client._$sites(APP, sites);
    const row = probe("row");
    client._$define(ROW, row.body(client));
    client._$define(APP, () =>
      createComponent(at(client, For, sites.s5!, "for"), {
        each: keys,
        keyed: (item: string) => item,
        children: () => createComponent(at(client, client._$ref(ROW), sites.s6!, "site"), {}),
      }),
    );
    mount(client);
    row.take();

    const plan = planOf(
      [origin({ slot: ROW, id: "o0", at: address("Row", "s1"), transferable: false })],
      [link(APP, "s5", "for", BODY), link(APP, "s6", "site", BODY)],
    );
    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, row.body(client, { mark: "v2" })]],
      { plan },
    );

    expect(result.report.resets).toHaveLength(64);
    expect(result.report.totalResets).toBe(65);
    expect(result.report.truncated).toBe(true);
    expect(result.report.transferred).toBe(0);
    expect(row.take()).toHaveLength(65);
  });
});

describe("attempt lifetime", () => {
  it("does not link the successor to the predecessor through the capture", async () => {
    // The capture reads every live accessor. A TRACKED read would subscribe whatever is reading,
    // which turns a copy into a permanent dependency. Nothing here may
    // make the predecessor's setter reach the successor's body.
    const { client, host, row } = oneRow();
    const predecessorSet = row.set[0]!;
    predecessorSet("milk");
    flush();
    row.take();

    await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, row.body(client, { mark: "v2" })]],
      { plan: rowPreserved("s1") },
    );
    expect(row.take()).toEqual(["milk"]);
    const pairsAfterReveal = row.pairs.length;

    predecessorSet("late write to the old signal");
    flush();

    expect(row.pairs).toHaveLength(pairsAfterReveal);
    expect(texts(host, ".row")).toEqual(["milk"]);
  });

  it("refuses a second open attempt and drops everything at close", async () => {
    const { client, row } = oneRow();
    row.set[0]!("milk");
    flush();

    const first = beginSignalContinuityAttempt({ store: client, plan: rowPreserved("s1") });
    expect(() => beginSignalContinuityAttempt({ store: client, plan: rowPreserved("s1") })).toThrow(
      /already open/,
    );
    first.close();
    first.close(); // idempotent

    // Detached: a body that runs after close is registered and decided about by nobody.
    const second = beginSignalContinuityAttempt({ store: client, plan: rowPreserved("s1") });
    second.close();
    expect(clean(second.report())).toEqual({
      transferred: 0,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });

    // And a plain patch with NO attempt open transfers nothing and still lands.
    const tx = beginPatch(
      { write: [ROW], add: [], remove: [] },
      {
        store: client,
        report: () => undefined,
        mode: "prepare",
      },
    );
    row.take();
    tx.land(ROW, row.body(client, { mark: "v2" }));
    await tx.settled;
    tx.commit();
    flush();
    expect(row.take()).toEqual([""]);
  });

  it("halts the reveal when the tagged endpoint is not a plain signal", async () => {
    // `seedUnobservedSignal` writes only an unobserved plain signal node. The emitted form makes a
    // refusal unreachable — MEASURED: a slot body is not a tracking scope, so even a read inside
    // the body leaves `_subs === null`, and the only remaining refusal is an endpoint that is not
    // a plain signal at all. A plan that calls such an endpoint `transferable` contradicts
    // Karst's own binding proof, so the disposition is halt, not a reset.
    const { client, host, row } = oneRow();
    row.set[0]!("milk");
    flush();
    row.take();

    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [
        [
          ROW,
          () => {
            const [source] = createSignal("");
            const view = createMemo(() => source());
            client._$origin(ROW, "o0", [view, () => undefined]);
            return <i class="row">{view()}</i>;
          },
        ],
      ],
      { plan: rowPreserved("s1") },
    );

    // The originating diagnostic survives the transaction's restore: `commit()` re-raises the coded
    // error rather than a generic structural failure, which is what the patch loader needs to report.
    expect(result.thrown).toBeInstanceOf(ClientExecutionError);
    expect((result.thrown as ClientExecutionError).code).toBe(
      "KST_SIGNAL_INSTALLATION_INCONSISTENT",
    );
    expect((result.thrown as ClientExecutionError).params).toEqual({ kind: "endpoint-binding" });
    // Nothing was seeded for the refused endpoint, and last-good is back on screen with a fresh
    // body. No installed plan was supplied, so the rollback restores nothing either.
    expect(texts(host, ".row")).toEqual([""]);
  });

  it("stays consistent after a failed reveal, and the next attempt still transfers", async () => {
    const { client, host, row } = oneRow();
    row.set[0]!("milk");
    flush();
    row.take();
    const key = liveOriginKey(ROW, "o0", ["s1"]);

    const failed = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [
        [
          ROW,
          () => {
            throw new Error("reveal-boom");
          },
        ],
      ],
      { plan: rowPreserved("s1"), predecessorPlan: rowInstalled() },
    );
    expect(failed.thrown).toBeInstanceOf(ClientExecutionError);
    expect((failed.thrown as ClientExecutionError).code).toBe("KST_ACTIVATION_TRANSACTION_FAILED");

    // The index holds exactly the last-good origin: the successor never registered one, and the
    // re-run predecessor body registered exactly one.
    expect([...liveSignalOrigins(client).keys()]).toEqual([key]);
    expect([...liveSignalOrigins(client).get(key)!]).toHaveLength(1);
    // Last-good re-ran its own body and the draft came back before its first read.
    expect(texts(host, ".row")).toEqual(["milk"]);
    expect(row.take().at(-1)).toBe("milk");
    // THE ROLLBACK IS NOT PART OF THE FORWARD REPORT. `onRevealFailure` detaches the forward hook
    // before the first predecessor body re-runs: a predecessor body carries the PREDECESSOR
    // image's `_$origin` ordinals, and resolving them against the successor plan is how one
    // authored signal ends up holding another's value. The forward counts describe an install
    // that never happened; the rollback has its own report.
    expect(clean(failed.report)).toEqual({
      transferred: 0,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });
    expect(clean(failed.rollback!)).toEqual({
      transferred: 1,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });
    row.set.at(-1)!("eggs");
    flush();

    const retry = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, row.body(client, { mark: "v2" })]],
      { plan: rowPreserved("s1") },
    );
    expect(row.take()).toEqual(["eggs"]);
    expect(clean(retry.report).transferred).toBe(1);
    expect(retry.rollback).toBeUndefined();
  });

  it("seeds a rollback only after last-good is restored, and drops the capture at close", () => {
    // `_$sites` re-swaps every live node of a declaration, so it re-runs the predecessor `Row`
    // body on its own node, at its own chain, with no patch involved. That isolates the three
    // rollback phases from the transaction that normally drives them.
    const { client, host, row } = oneRow();
    row.set[0]!("milk");
    flush();
    row.take();
    const rerunRow = (): void => {
      client._$sites(ROW, table("Row"));
      flush();
    };

    const attempt = beginSignalContinuityAttempt({
      store: client,
      plan: rowPreserved("s1"),
      predecessorPlan: rowInstalled(),
    });
    expect(attempt.rollbackReport()).toBeUndefined();

    // Detached, but last-good is not back in the registry yet: either image's body could be
    // running, so nothing is seeded. Here a successor-only token `o2` (a body that gained a
    // signal) is created beside the predecessor's re-run; neither is seeded, and if the restore
    // never came both would be reported, `o2` without an address.
    attempt.rollback();
    rerunRow();
    const disposeSuccessorOnly = createRoot((dispose) => {
      client._$origin(ROW, "o2", createSignal("successor-only"));
      return dispose;
    });
    expect(row.take()).toEqual([""]);
    expect(clean(attempt.rollbackReport()!)).toMatchObject({
      transferred: 0,
      resets: ["s1:ambiguous-origin"],
      totalResets: 2,
      truncated: true,
    });

    // Restored: the pre-restore rows are discarded, so `o2`, which no predecessor cell ever was,
    // is not reported. The re-run is seeded from the value captured at entry — not from the
    // initializer the unrestored run just showed.
    attempt.lastGoodRestored();
    rerunRow();
    disposeSuccessorOnly();
    expect(row.take()).toEqual(["milk"]);
    expect(texts(host, ".row")).toEqual(["milk"]);
    expect(clean(attempt.rollbackReport()!)).toEqual({
      transferred: 1,
      resets: [],
      totalResets: 0,
      truncated: false,
      contradictions: 0,
    });

    // Closed: the capture is gone, so a later run at the same identity initializes normally.
    attempt.close();
    rerunRow();
    expect(row.take()).toEqual([""]);
    expect(clean(attempt.rollbackReport()!).transferred).toBe(1);
  });
});

describe("store rollback", () => {
  it("restores each re-run of a store body from its own copy of the capture", () => {
    // A store's raw is its identity, and plain stores share one wrapper per nested object. The
    // rollback may re-run one last-good body more than once; seeding each re-created store with
    // the same captured object would make the second seed refuse, or join two stores' rows.
    const client = install();
    const sites = table("App", "s1");
    client._$sites(APP, sites);
    const stores: { items: string[] }[] = [];
    const setters: ((fn: (draft: { items: string[] }) => void) => void)[] = [];
    client._$define(ROW, () => {
      const [list, setList] = client._$origin(
        ROW,
        "o0",
        createStore<{ items: string[] }>({ items: [] }),
      ) as ReturnType<typeof createStore<{ items: string[] }>>;
      stores.push(list);
      setters.push(setList);
      return <i class="row">{list.items.join(",")}</i>;
    });
    client._$define(APP, () =>
      createComponent(at(client, client._$ref(ROW), sites.s1!, "site"), {}),
    );
    mount(client);
    setters[0]!((draft) => {
      draft.items.push("milk");
    });
    flush();
    const rerunRow = (): void => {
      client._$sites(ROW, table("Row"));
      flush();
    };

    const attempt = beginSignalContinuityAttempt({
      store: client,
      plan: rowPreserved("s1"),
      predecessorPlan: rowInstalled(),
    });
    attempt.rollback();
    attempt.lastGoodRestored();
    rerunRow();
    rerunRow();
    attempt.close();
    expect(clean(attempt.rollbackReport()!)).toMatchObject({ transferred: 1, resets: [] });
    const [first, second] = stores.slice(-2);
    expect(JSON.stringify(first!.items)).toBe('["milk"]');
    expect(JSON.stringify(second!.items)).toBe('["milk"]');
    setters.at(-1)!((draft) => {
      draft.items.push("eggs");
    });
    flush();
    expect(JSON.stringify(second!.items)).toBe('["milk","eggs"]');
    expect(JSON.stringify(first!.items)).toBe('["milk"]');
  });
});

describe("store seed shape", () => {
  type Shape = { a?: number };
  const storeRow =
    (
      client: ClientExecutionContext,
      make: () => Shape,
      mark: string,
      setters: ((fn: (draft: Shape) => void) => void)[] = [],
    ) =>
    () => {
      const [store, setStore] = client._$origin(
        ROW,
        "o0",
        createStore<Shape>(make()),
      ) as ReturnType<typeof createStore<Shape>>;
      setters.push(setStore);
      return (
        <i class="row">
          {mark}:{String(store.a)}
        </i>
      );
    };
  const mountStoreRow = (make: () => Shape) => {
    const client = install();
    const sites = table("App", "s1");
    client._$sites(APP, sites);
    const setters: ((fn: (draft: Shape) => void) => void)[] = [];
    client._$define(ROW, storeRow(client, make, "v1", setters));
    client._$define(APP, () =>
      createComponent(at(client, client._$ref(ROW), sites.s1!, "site"), {}),
    );
    const host = mount(client);
    setters[0]!((draft) => {
      draft.a = 5;
    });
    flush();
    return { client, host };
  };

  it("transfers into a null-prototype root, whose capture is a plain clone", async () => {
    const { client, host } = mountStoreRow(() => Object.create(null) as Shape);
    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, storeRow(client, () => Object.create(null) as Shape, "v2")]],
      { plan: rowPreserved("s1") },
    );
    expect(result.thrown).toBeUndefined();
    expect(clean(result.report)).toMatchObject({ transferred: 1, resets: [] });
    expect(texts(host, ".row")).toEqual(["v2:5"]);
  });

  it("resets a store whose new backing does not fit the captured shape, and the update lands", async () => {
    class Box {
      a = 0;
    }
    const { client, host } = mountStoreRow(() => ({ a: 1 }));
    const result = await attemptPatch(
      client,
      { write: [ROW], add: [], remove: [] },
      [[ROW, storeRow(client, () => new Box(), "v2")]],
      { plan: rowPreserved("s1") },
    );
    expect(result.thrown).toBeUndefined();
    expect(clean(result.report)).toMatchObject({
      transferred: 0,
      resets: ["s1:state-incompatible"],
    });
    expect(texts(host, ".row")).toEqual(["v2:0"]);
  });
});

describe("retained native list boundaries", () => {
  it("evaluates each, rows and a later fallback under the successor provider", async () => {
    const client = install();
    const sites = table("App", "s5", "s6");
    client._$sites(APP, sites);
    const row = probe("row");
    client._$define(ROW, row.body(client));
    const Context = createContext({ label: "missing", rows: () => [] as string[] });
    const [before] = createSignal(["a", "b", "c"]);
    const [after, setAfter] = createSignal(["c", "a", "d"]);
    const ForAt = at(client, For, sites.s5!, "for", { selectorPath: [] });
    const app = (label: string, rows: () => string[]) => () =>
      createComponent(Context, {
        value: { label, rows },
        get children() {
          return createComponent(ForAt, {
            get each() {
              return useContext(Context).rows();
            },
            keyed: (value: string) => value,
            get fallback() {
              return <b>{useContext(Context).label}</b>;
            },
            children: () => (
              <section data-context={useContext(Context).label}>
                {
                  createComponent(
                    at(client, client._$ref(ROW), sites.s6!, "site"),
                    {},
                  ) as JSX.Element
                }
              </section>
            ),
          }) as JSX.Element;
        },
      });
    client._$define(APP, app("old", before));
    const host = mount(client);
    row.set.forEach((set, i) => set(["A", "B", "C"][i]!));
    flush();
    row.take();
    const result = await attemptPatch(
      client,
      { write: [APP], add: [], remove: [] },
      [[APP, app("new", after)]],
      {
        plan: planOf(
          [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          [link(APP, "s5", "for", BODY), link(APP, "s6", "site", BODY)],
        ),
      },
    );
    expect(result.thrown).toBeUndefined();
    expect(texts(host, ".row")).toEqual(["C", "A", ""]);
    expect([...host.querySelectorAll("section")].map((node) => node.dataset.context)).toEqual([
      "new",
      "new",
      "new",
    ]);
    setAfter([]);
    flush();
    expect(host.textContent).toBe("new");
  });

  it("does not select a predecessor from duplicate list addresses", async () => {
    const client = install();
    const sites = table("App", "s5", "s6");
    client._$sites(APP, sites);
    const row = probe("row");
    client._$define(ROW, row.body(client));
    const ForAt = at(client, For, sites.s5!, "for", { selectorPath: [] });
    const list = () =>
      createComponent(ForAt, {
        each: ["a"],
        keyed: (value: string) => value,
        children: () => createComponent(at(client, client._$ref(ROW), sites.s6!, "site"), {}),
      });
    client._$define(APP, () => [list(), list()]);
    const host = mount(client);
    row.set[0]!("first");
    row.set[1]!("second");
    flush();
    row.take();
    const result = await attemptPatch(
      client,
      { write: [APP], add: [], remove: [] },
      [[APP, () => list()]],
      {
        plan: planOf(
          [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          [link(APP, "s5", "for", BODY), link(APP, "s6", "site", BODY)],
        ),
      },
    );
    expect(result.thrown).toBeUndefined();
    expect(texts(host, ".row")).toEqual([""]);
    expect(result.report.transferred).toBe(0);
  });
});
