// @vitest-environment jsdom
//
// The live-origin index behind `_$origin`, the chain-link side table
// that resolves each link to its `(declarationSlot, site)` fact, and the three client-side plan
// refusals.
//
// EVERY SEAM HERE IS THE PRODUCTION ONE: `installClientExecution`, the emitted composition
// `_$at(_$ref(slot), __SITES.sN, kind)` through the real `wrapAt`, the real `_$sites` registration,
// and the real `@solidjs/web` renderer. The bodies are hand-written in the shape
// `identity-transform` emits (`_$origin("<slot>", "oN", createSignal(x))`) rather than compiled
// here; the compile half is `signal-origin.test.ts`'s.
//
// WHY THE SITE TABLES ARE REGISTERED IN EVERY CASE. A `SiteRecord.decl` is a LOCAL name (`"App"`),
// and site ids repeat across the declarations of one module, so only `_$sites(slot, table)` knows
// which slot a record belongs to. A case that skipped the registration would
// assert `record: null` everywhere and prove nothing about link resolution.
import { afterEach, describe, expect, it } from "vitest";
import {
  createComponent,
  createRoot,
  createSignal,
  flush,
  For,
  runWithOwner,
  Show,
  type Component,
} from "solid-js";
import { render, type JSX } from "@solidjs/web";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  runtimeSignalPlanV1,
  showLink,
} from "@karst/atlas";
import type {
  AuthoredSiteAddress,
  RuntimeSignalPlanV1,
  SignalOriginV1,
  SiteRecord,
  SiteTable,
  SlotId,
} from "@karst/atlas";

import { resolvedChain } from "../../src/image/chain";
import type { ClientExecutionError } from "../../src/image/faults";
import { installClientExecution, type ClientExecutionContext } from "../../src/image/install";
import {
  liveOriginKey,
  liveSignalOrigins,
  validateRuntimeSignalPlan,
  type LiveSignalOrigin,
} from "../../src/image/signal-origin";
import { clearSiteTables, setSiteModuleUrl } from "../../src/image/sites";

const APP = "app/main.tsx#App" as SlotId;
const ROW = "app/main.tsx#Row" as SlotId;
const PANEL = "app/main.tsx#Panel" as SlotId;

function record(id: string, decl: string): SiteRecord {
  return { id, nfId: `nf-${decl}-${id}`, decl, span: [1, 1, 1, 1] };
}

function table(decl: string, ...ids: readonly string[]): SiteTable {
  return Object.freeze(Object.fromEntries(ids.map((id) => [id, record(id, decl)])));
}

// ---------------------------------------------------------------------------
// One store, one mounted document, torn down after each case.
// ---------------------------------------------------------------------------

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

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  store?.dispose();
  store = undefined;
  clearSiteTables();
  setSiteModuleUrl(undefined);
  flush();
});

function keys(client: ClientExecutionContext): readonly string[] {
  return [...liveSignalOrigins(client).keys()].sort();
}

/** The single live origin under `key`; fails the case when the key holds another count. */
function only(client: ClientExecutionContext, key: string): LiveSignalOrigin {
  const live = liveSignalOrigins(client).get(key);
  expect([...(live ?? [])]).toHaveLength(1);
  return [...live!][0]!;
}

/** The emitted creation of a leaf declaration, one signal per instance. */
function rowBody(client: ClientExecutionContext, value: string): () => unknown {
  return () => {
    const [draft] = client._$origin(ROW, "o0", createSignal(value));
    return <i class="row">{draft()}</i>;
  };
}

function at(
  client: ClientExecutionContext,
  component: unknown,
  site: SiteRecord,
  kind: "site" | "show" | "for" | "index",
): Component<Record<string, unknown>> {
  return client._$at(component as Component, site, kind) as Component<Record<string, unknown>>;
}

describe("live-origin registration", () => {
  it("registers a top-level creation under its slot and the empty chain", () => {
    const client = install();
    client._$define(APP, () => {
      const [draft] = client._$origin(APP, "o0", createSignal("typed"));
      return <p>{draft()}</p>;
    });
    const host = mount(client);

    expect(host.textContent).toBe("typed");
    const key = liveOriginKey(APP, "o0", []);
    expect(keys(client)).toEqual([key]);
    const origin = only(client, key);
    expect(origin.declarationSlot).toBe(APP);
    expect(origin.originId).toBe("o0");
    expect(origin.chain).toEqual([]);
    expect(origin.read()).toBe("typed");
  });

  it("registers a creation that runs outside any slot body under its AUTHORING slot", () => {
    // The emitted slot is the compiler's, so a creation the author wrote in `App` but that runs
    // with no slot body on the stack at all is still `App`'s `o0`. The compiler marks every such
    // creation `transferable: false`, so it resets with a reported reason instead of vanishing —
    // which is what the port did while it derived the slot from the executing body.
    const client = install();
    let returned: unknown;
    let created: unknown;
    const dispose = createRoot((disposeRoot) => {
      created = createSignal("loose");
      returned = client._$origin(APP, "o0", created);
      return disposeRoot;
    });
    expect(returned).toBe(created);
    const key = liveOriginKey(APP, "o0", []);
    expect(keys(client)).toEqual([key]);
    expect(only(client, key).declarationSlot).toBe(APP);

    // The entry leaves with the owner that created it; nothing sweeps the index.
    dispose();
    flush();
    expect(keys(client)).toEqual([]);
  });

  it("returns the pair untouched and registers nothing for a malformed slot argument", () => {
    // A non-empty string is all the port checks. Anything else did not come from this compiler,
    // so there is no plan row to address — and there is deliberately no fallback to the executing
    // slot, which would file the creation under a declaration that did not author it.
    const client = install();
    const pair = createSignal("loose");
    createRoot((disposeRoot) => {
      expect(client._$origin("" as SlotId, "o0", pair)).toBe(pair);
      expect(client._$origin(undefined as unknown as SlotId, "o0", pair)).toBe(pair);
      expect(client._$origin(7 as unknown as SlotId, "o0", pair)).toBe(pair);
      disposeRoot();
    });
    expect(keys(client)).toEqual([]);
  });

  it("returns the pair of an ownerless creation inside a slot body without throwing", () => {
    // `runWithOwner(null, ...)` is valid Solid. There is no chain to read and no owner to clean the
    // entry up, so the port must neither throw nor register a source that could never leave.
    const client = install();
    let returned: unknown;
    let created: unknown;
    client._$define(APP, () => {
      runWithOwner(null, () => {
        created = createSignal("loose");
        returned = client._$origin(APP, "o0", created);
      });
      return <p>ok</p>;
    });
    const host = mount(client);
    expect(host.textContent).toBe("ok");
    expect(returned).toBe(created);
    expect(keys(client)).toEqual([]);
  });

  it("separates two authoring slots that share one ordinal in one executing body", () => {
    // THE DEFECT THIS KEYING EXISTS FOR. `Panel`'s body reads `props.children` — a creation
    // authored in `App` — and then creates its own signal. Both are `o0`. Keyed by the executing
    // body they collide on `(Panel, o0)`: the first arrival claims the key and `Panel`'s own
    // creation is the one that looks like a duplicate. Keyed by the authoring slot they are two
    // keys, which is what they are.
    const client = install();
    const sites = table("App", "s1");
    client._$sites(APP, sites);
    client._$define(PANEL, (props: { children?: JSX.Element }) => {
      const read = props.children;
      const [own] = client._$origin(PANEL, "o0", createSignal("panel"));
      return (
        <div>
          <i>{read}</i>
          <b>{own()}</b>
        </div>
      );
    });
    client._$define(APP, () =>
      createComponent(at(client, client._$ref(PANEL), sites.s1!, "site"), {
        get children() {
          const [fromApp] = client._$origin(APP, "o0", createSignal("app"));
          return <em>{fromApp()}</em>;
        },
      }),
    );
    const host = mount(client);

    expect(host.querySelector("i em")?.textContent).toBe("app");
    expect(host.querySelector("b")?.textContent).toBe("panel");
    // Two distinct keys, each holding exactly one live origin.
    const appKey = liveOriginKey(APP, "o0", ["s1"]);
    const panelKey = liveOriginKey(PANEL, "o0", ["s1"]);
    expect(keys(client)).toEqual([appKey, panelKey].sort());
    expect(only(client, appKey).declarationSlot).toBe(APP);
    expect(only(client, panelKey).declarationSlot).toBe(PANEL);
    // Both ran inside `Panel`'s body, under the identical chain: the slot is the only thing that
    // separates them, and it cannot come from the stack.
    expect(only(client, appKey).chain.map((link) => link.text)).toEqual(["s1"]);
    expect(only(client, panelKey).chain.map((link) => link.text)).toEqual(["s1"]);
  });

  it("separates two instances of one declaration by their chain links", () => {
    const client = install();
    const sites = table("App", "s1", "s2");
    client._$sites(APP, sites);
    client._$define(ROW, rowBody(client, "row"));
    client._$define(APP, () => [
      createComponent(at(client, client._$ref(ROW), sites.s1!, "site"), {}),
      createComponent(at(client, client._$ref(ROW), sites.s2!, "site"), {}),
    ]);
    mount(client);

    const first = liveOriginKey(ROW, "o0", ["s1"]);
    const second = liveOriginKey(ROW, "o0", ["s2"]);
    expect(keys(client)).toEqual([first, second].sort());
    // The link's fact is the DECLARING slot's site, not the executing slot's: `App` holds both
    // placements, `Row` holds the creation.
    expect(only(client, first).chain).toEqual([
      { text: "s1", record: { declarationSlot: APP, site: "s1" } },
    ]);
    expect(only(client, second).chain).toEqual([
      { text: "s2", record: { declarationSlot: APP, site: "s2" } },
    ]);
  });

  it("carries the receiver's link into a forwarded child", () => {
    const client = install();
    const sites = table("App", "s1", "s2");
    client._$sites(APP, sites);
    const Card = (props: { children?: JSX.Element }) => <div class="card">{props.children}</div>;
    client._$define(ROW, rowBody(client, "carded"));
    client._$define(APP, () =>
      createComponent(at(client, Card, sites.s1!, "site"), {
        get children() {
          return createComponent(at(client, client._$ref(ROW), sites.s2!, "site"), {});
        },
      }),
    );
    const host = mount(client);

    expect(host.querySelector(".card .row")?.textContent).toBe("carded");
    const key = liveOriginKey(ROW, "o0", ["s1", "s2"]);
    expect(keys(client)).toEqual([key]);
    expect(only(client, key).chain.map((link) => link.record)).toEqual([
      { declarationSlot: APP, site: "s1" },
      { declarationSlot: APP, site: "s2" },
    ]);
  });

  it("files a twice-read forwarded child under one key with two live entries", () => {
    // Both reads of `props.children` re-install the AUTHORING site's chain, so
    // the chain cannot separate them. Two entries under one key is what stops the index from
    // silently dropping one of two live signals.
    const client = install();
    const sites = table("App", "s1", "s2");
    client._$sites(APP, sites);
    // The receiver is a DECLARATION. A plain ecosystem receiver would be hoisted by the child
    // owner and its stabilized props view collapses the second read into the first, so
    // it cannot show this at all.
    client._$define(PANEL, (props: { children?: JSX.Element }) => (
      <div>
        <i>{props.children}</i>
        <b>{props.children}</b>
      </div>
    ));
    client._$define(ROW, rowBody(client, "twice"));
    client._$define(APP, () =>
      createComponent(at(client, client._$ref(PANEL), sites.s1!, "site"), {
        get children() {
          return createComponent(at(client, client._$ref(ROW), sites.s2!, "site"), {});
        },
      }),
    );
    const host = mount(client);

    expect(host.querySelectorAll(".row")).toHaveLength(2);
    const key = liveOriginKey(ROW, "o0", ["s1", "s2"]);
    expect(keys(client)).toEqual([key]);
    expect([...liveSignalOrigins(client).get(key)!]).toHaveLength(2);
  });

  it("keys a Show branch, and drops its entry when the branch closes", () => {
    const client = install();
    const sites = table("App", "s3", "s4");
    client._$sites(APP, sites);
    const [open, setOpen] = createSignal(true);
    client._$define(ROW, rowBody(client, "shown"));
    client._$define(APP, () =>
      createComponent(at(client, Show, sites.s3!, "show"), {
        get when() {
          return open();
        },
        get children() {
          return createComponent(at(client, client._$ref(ROW), sites.s4!, "site"), {});
        },
      }),
    );
    mount(client);

    const key = liveOriginKey(ROW, "o0", [showLink("s3", true), "s4"]);
    expect(keys(client)).toEqual([key]);
    expect(only(client, key).chain.map((link) => [link.text, link.record])).toEqual([
      [showLink("s3", true), { declarationSlot: APP, site: "s3" }],
      ["s4", { declarationSlot: APP, site: "s4" }],
    ]);

    // The branch owner's cleanup is what removes the entry — nothing sweeps the index.
    setOpen(false);
    flush();
    expect(keys(client)).toEqual([]);
  });

  it("separates native For row occurrences and disposes removed rows", () => {
    const client = install();
    const sites = table("App", "s5", "s6");
    client._$sites(APP, sites);
    const [items, setItems] = createSignal<readonly string[]>(["a", "b"]);
    client._$define(ROW, (props: { label: string }) => {
      const [draft] = client._$origin(ROW, "o0", createSignal(props.label));
      return <i class="row">{draft()}</i>;
    });
    client._$define(APP, () =>
      createComponent(at(client, For, sites.s5!, "for"), {
        get each() {
          return items();
        },
        keyed: (item: string) => item,
        children: (item: () => string) =>
          createComponent(at(client, client._$ref(ROW), sites.s6!, "site"), { label: item() }),
      }),
    );
    mount(client);

    const byLabel = new Map(keys(client).map((key) => [only(client, key).read(), key]));
    expect([...byLabel.keys()].sort()).toEqual(["a", "b"]);
    const a = only(client, byLabel.get("a")!);
    const b = only(client, byLabel.get("b")!);
    expect(a.chain[0]?.text).toMatch(/^s5\[%o[1-9]\d*\]$/);
    expect(b.chain[0]?.text).toMatch(/^s5\[%o[1-9]\d*\]$/);
    expect(a.chain[0]?.text).not.toBe(b.chain[0]?.text);
    expect(a.chain.map((link) => link.record)).toEqual([
      { declarationSlot: APP, site: "s5" },
      { declarationSlot: APP, site: "s6" },
    ]);

    // A removed row disposes its owner, and the entry goes with it.
    setItems(["b"]);
    flush();
    expect(keys(client)).toEqual([byLabel.get("b")]);
    expect(only(client, byLabel.get("b")!)).toBe(b);
  });

  it("resolves every link of a nested Show/For chain", () => {
    const client = install();
    const sites = table("App", "s3", "s5", "s6");
    client._$sites(APP, sites);
    client._$define(ROW, rowBody(client, "nested"));
    client._$define(APP, () =>
      createComponent(at(client, Show, sites.s3!, "show"), {
        when: true,
        get children() {
          return createComponent(at(client, For, sites.s5!, "for"), {
            each: ["a"],
            keyed: (item: string) => item,
            children: () => createComponent(at(client, client._$ref(ROW), sites.s6!, "site"), {}),
          });
        },
      }),
    );
    mount(client);

    const [key] = keys(client);
    expect(keys(client)).toHaveLength(1);
    const origin = only(client, key!);
    expect(origin.chain[0]?.text).toBe(showLink("s3", true));
    expect(origin.chain[1]?.text).toMatch(/^s5\[%o[1-9]\d*\]$/);
    expect(origin.chain[2]?.text).toBe("s6");
    expect(key).toBe(
      liveOriginKey(
        ROW,
        "o0",
        origin.chain.map((link) => link.text),
      ),
    );
    expect(origin.chain.map((link) => link.record?.site)).toEqual(["s3", "s5", "s6"]);
  });

  it("resolves two declarations that mint the same site id to different records", () => {
    // `App/s3` and `Panel/s3` collide in the chain TEXT, which is exactly why the runtime keeps
    // the record: the two links select different `links` rows.
    const client = install();
    const appSites = table("App", "s3");
    const panelSites = table("Panel", "s3");
    client._$sites(APP, appSites);
    client._$sites(PANEL, panelSites);
    client._$define(ROW, rowBody(client, "collided"));
    client._$define(PANEL, () =>
      createComponent(at(client, client._$ref(ROW), panelSites.s3!, "site"), {}),
    );
    client._$define(APP, () =>
      createComponent(at(client, client._$ref(PANEL), appSites.s3!, "site"), {}),
    );
    mount(client);

    const key = liveOriginKey(ROW, "o0", ["s3", "s3"]);
    expect(keys(client)).toEqual([key]);
    expect(only(client, key).chain).toEqual([
      { text: "s3", record: { declarationSlot: APP, site: "s3" } },
      { text: "s3", record: { declarationSlot: PANEL, site: "s3" } },
    ]);
  });

  it("empties the index when the document is disposed", () => {
    const client = install();
    const sites = table("App", "s1");
    client._$sites(APP, sites);
    client._$define(ROW, rowBody(client, "gone"));
    client._$define(APP, () =>
      createComponent(at(client, client._$ref(ROW), sites.s1!, "site"), {}),
    );
    mount(client);
    expect(keys(client)).toEqual([liveOriginKey(ROW, "o0", ["s1"])]);

    while (disposers.length > 0) disposers.pop()?.();
    flush();
    expect(keys(client)).toEqual([]);
  });
});

describe("chain link resolution", () => {
  it("answers an untabled chain with unresolved links instead of throwing", () => {
    expect(resolvedChain([])).toEqual([]);
    expect(resolvedChain(Object.freeze(["s1", "show:s2:t"]))).toEqual([
      { text: "s1", record: null },
      { text: "show:s2:t", record: null },
    ]);
  });

  it("leaves a link unresolved when its declaration never registered a site table", () => {
    const client = install();
    // No `_$sites(APP, …)`: the record exists but nothing binds it to a slot.
    const site = record("s1", "App");
    client._$define(ROW, rowBody(client, "unbound"));
    client._$define(APP, () => createComponent(at(client, client._$ref(ROW), site, "site"), {}));
    mount(client);

    const key = liveOriginKey(ROW, "o0", ["s1"]);
    expect(only(client, key).chain).toEqual([{ text: "s1", record: null }]);
  });
});

// ---------------------------------------------------------------------------
// Plan validation.
// ---------------------------------------------------------------------------

const hex = (digit: string): string => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const ROSTER = `b3:${hex("4")}` as const;
const IMAGE = asReleaseImageId(`b3:${hex("6")}`);
const PREDECESSOR_IMAGE = asReleaseImageId(`b3:${hex("7")}`);
const FINGERPRINT = `b3:${hex("8")}` as const;

const HEAD = {
  sessionId: "s1-runtime-task-1",
  walEpoch: "s1-runtime-task-1-v1",
  projectId: `npr2_b3:${hex("1")}` as const,
};

/** The installed (opening) image: seq 0, and therefore no correspondence. */
const COLD_TARGET = certifiedSourceTargetV1({
  revision: 1,
  head: { ...HEAD, seq: 0 },
  acceptedRevisionId: `apr2_b3:${hex("2")}`,
  acceptedTransitionId: `apt3_b3:${hex("3")}`,
  rosterId: ROSTER,
});

const SOURCE_TARGET = certifiedSourceTargetV1({
  revision: 1,
  head: { ...HEAD, seq: 1 },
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

function origin(predecessor: SignalOriginV1["predecessor"], localName = "Row"): SignalOriginV1 {
  return {
    originId: "o0",
    declarationSlot: ROW,
    declaration: address(localName, "s1"),
    fingerprint: FINGERPRINT,
    transferable: true,
    predecessor,
  };
}

function planOf(
  origins: readonly SignalOriginV1[],
  links: RuntimeSignalPlanV1["links"],
  predecessorImageId: RuntimeSignalPlanV1["predecessorImageId"] = PREDECESSOR_IMAGE,
): RuntimeSignalPlanV1 {
  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget: predecessorImageId === null ? COLD_TARGET : SOURCE_TARGET,
    imageId: predecessorImageId === null ? PREDECESSOR_IMAGE : IMAGE,
    predecessorImageId,
    origins,
    links,
    untagged: [],
    moves: [],
  });
}

const PRESERVED = { kind: "preserved", originId: "o0", declarationSlot: ROW } as const;
const APP_TABLE = new Map<SlotId, SiteTable>([[APP, table("App", "s1")]]);
const BODY_LINK = Object.freeze({
  declarationSlot: APP,
  site: "s1",
  kind: "site" as const,
  placement: { kind: "body" as const },
});

function expectOneRefusal(refusals: readonly ClientExecutionError[], kind: string): void {
  expect(refusals).toHaveLength(1);
  expect(refusals[0]!.code).toBe("KST_SIGNAL_INSTALLATION_INCONSISTENT");
  expect(refusals[0]!.params).toEqual({ kind });
}

describe("runtime signal plan validation", () => {
  it("accepts a plan whose preserved reference and links are both installed", () => {
    const installedPlan = planOf([origin({ kind: "none", reason: "unmatched-target" })], [], null);
    const plan = planOf([origin(PRESERVED)], [BODY_LINK]);
    expect(validateRuntimeSignalPlan({ plan, installedPlan, siteTables: APP_TABLE })).toEqual([]);
  });

  it("refuses a preserved reference the installed plan does not list", () => {
    const installedPlan = planOf(
      [{ ...origin({ kind: "none", reason: "unmatched-target" }), originId: "o9" }],
      [],
      null,
    );
    const plan = planOf([origin(PRESERVED)], [BODY_LINK]);
    const refusals = validateRuntimeSignalPlan({ plan, installedPlan, siteTables: APP_TABLE });
    expectOneRefusal(refusals, "origin-inventory");
    expect(refusals[0]!.fault).toBe("system");
    expect(refusals[0]!.repairId).toBe("report-system-fault");
    // Pure: the plans it read are exactly what they were, and a second call says the same.
    expect(plan.origins[0]!.predecessor).toEqual(PRESERVED);
    expect(installedPlan.origins.map((row) => row.originId)).toEqual(["o9"]);
    expect(validateRuntimeSignalPlan({ plan, installedPlan, siteTables: APP_TABLE })).toHaveLength(
      1,
    );
  });

  it("refuses a preserved reference with no installed plan at all", () => {
    // Nothing is installed, so the inventory is empty and every claim is absent from it.
    const plan = planOf([origin(PRESERVED)], [BODY_LINK]);
    expectOneRefusal(
      validateRuntimeSignalPlan({ plan, installedPlan: undefined, siteTables: APP_TABLE }),
      "origin-inventory",
    );
  });

  it("refuses a preserved reference on a cold plan that never passed the codec", () => {
    // Built structurally: `runtimeSignalPlanV1` refuses this on the decode path, so the validator
    // is the second guard and must not read `predecessorImageId: null` as permission.
    const cold = planOf([origin({ kind: "none", reason: "unmatched-target" })], [BODY_LINK], null);
    const plan: RuntimeSignalPlanV1 = {
      ...cold,
      origins: [{ ...cold.origins[0]!, predecessor: PRESERVED }],
    };
    expectOneRefusal(
      validateRuntimeSignalPlan({ plan, installedPlan: undefined, siteTables: APP_TABLE }),
      "origin-inventory",
    );
  });

  it("leaves a cold plan with no preserved reference alone", () => {
    const plan = planOf([origin({ kind: "none", reason: "unmatched-target" })], [BODY_LINK], null);
    expect(
      validateRuntimeSignalPlan({ plan, installedPlan: undefined, siteTables: APP_TABLE }),
    ).toEqual([]);
  });

  it("refuses a duplicate (declarationSlot, originId)", () => {
    // Built structurally: `runtimeSignalPlanV1` already refuses this pair on the decode path, so
    // the only way one reaches preparation is a plan that was never re-decoded.
    const decoded = planOf([origin(PRESERVED)], [BODY_LINK]);
    const plan: RuntimeSignalPlanV1 = {
      ...decoded,
      origins: [decoded.origins[0]!, decoded.origins[0]!],
    };
    const installedPlan = planOf([origin({ kind: "none", reason: "unmatched-target" })], [], null);
    const refusals = validateRuntimeSignalPlan({ plan, installedPlan, siteTables: APP_TABLE });
    // Exactly the duplicate — the preserved reference and the link are both fine.
    expectOneRefusal(refusals, "origin-inventory");
    expect(() => runtimeSignalPlanV1(plan)).toThrow(/duplicated/);
  });

  it("refuses a links entry for a site the image's table lacks", () => {
    const installedPlan = planOf([origin({ kind: "none", reason: "unmatched-target" })], [], null);
    const plan = planOf([origin(PRESERVED)], [{ ...BODY_LINK, site: "s9" }]);
    expectOneRefusal(
      validateRuntimeSignalPlan({ plan, installedPlan, siteTables: APP_TABLE }),
      "key-plan",
    );
  });

  it("refuses a links entry for a declaration with no registered site table", () => {
    const installedPlan = planOf([origin({ kind: "none", reason: "unmatched-target" })], [], null);
    const plan = planOf([origin(PRESERVED)], [{ ...BODY_LINK, declarationSlot: PANEL }]);
    expectOneRefusal(
      validateRuntimeSignalPlan({ plan, installedPlan, siteTables: APP_TABLE }),
      "key-plan",
    );
  });
});
