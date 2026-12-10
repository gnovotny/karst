// @vitest-environment jsdom
//
// Runtime signal continuity, the integration: the REAL `createPatchLoader` in prepare mode, the
// REAL `beginPatch`/`commit()` reveal, the REAL `_$origin` port, and the thin
// `ClientInstallationResultV1` adapter over both.
//
// WHY A SEPARATE FILE FROM `patch-loader.test.ts`. That file mocks `beginPatch` for its whole
// module, so nothing there can exercise a reveal, a seed or a rollback. Everything below runs the
// landed transaction.
//
// WHAT THE FIRST-READ ASSERTIONS ARE. Every preservation and every rollback claim is recorded from
// INSIDE the body, as the value that body read from its own pair. Final DOM cannot tell a pre-read
// transfer from a post-mount copy, and cannot tell a correctly reset signal from one that was
// seeded out of a different signal and then overwritten.

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  createComponent,
  createContext,
  createEffect,
  createSignal,
  createStore,
  flush,
  For,
  getOwner,
  onCleanup,
  resetErrorHalt,
  Show,
  untrack,
  useContext,
  type Component,
} from "solid-js";
import { render, type JSX } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";

import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  runtimeSignalPlanV1,
  type AuthoredSiteAddress,
  type ChainLinkFactV1,
  type ClientExactReloadPort,
  type ClientExactReloadPreparation,
  type ClientInstallationResultV1,
  type PatchManifest,
  type ReleaseImageId,
  type ReloadScopeId,
  type ReloadStateCapsule,
  type RuntimeSignalPlanV1,
  type SignalOriginV1,
  type SiteRecord,
  type SiteTable,
  type SlotId,
  type UntaggedCreationV1,
} from "@karst/atlas";

import type { BeginNativeRouterQueryBindings } from "../../src/image-shared/module-execution";
import { resetChildOwners } from "../../src/image/child-owner";
import { ClientExecutionError } from "../../src/image/faults";
import { installClientPatch } from "../../src/image/client-installation";
import {
  installClientExecution,
  type ClientExecutionContext,
  type ClientModuleExecutionContext,
} from "../../src/image/install";
import {
  applyReservedPatch,
  createPatchLoader,
  type LoaderDiagnostic,
  type PatchLoader,
} from "../../src/image/patch-loader";
import { RELOAD_CONTINUITY_POLICY_ID } from "../../src/image/reload-carry";
import {
  liveOriginKey,
  liveSignalOrigins,
  type LiveSignalOrigin,
} from "../../src/image/signal-origin";
import { clearSiteTables, setSiteModuleUrl } from "../../src/image/sites";
import { clearStableHosts } from "../../src/image/stable-host";

// ---------------------------------------------------------------------------
// Identities
// ---------------------------------------------------------------------------

const hex = (digit: string): string => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const hash = (digit: string): string => `b3:${hex(digit)}`;
const IMAGE_A = asReleaseImageId(hash("1"));
const IMAGE_B = asReleaseImageId(hash("2"));
const IMAGE_C = asReleaseImageId(hash("3"));
const IMAGE_D = asReleaseImageId(hash("4"));
const LIBRARY_HASH = hash("a");
const PROJECT_ID = `npr2_b3:${hex("8")}` as const;
const ROSTER = `b3:${hex("6")}` as const;
const FINGERPRINT = `b3:${hex("9")}` as const;

const MODULE = "app/main.tsx";
const APP = `${MODULE}#App` as SlotId;
const ROW = `${MODULE}#Row` as SlotId;
const PANEL = `${MODULE}#Panel` as SlotId;

/** The cold plan's source target: `seq: 0` and no correspondence id, because it has no predecessor. */
const COLD_TARGET = certifiedSourceTargetV1({
  revision: 1,
  head: { sessionId: "s1-task-4", walEpoch: "s1-task-4-v1", projectId: PROJECT_ID, seq: 0 },
  acceptedRevisionId: `apr2_b3:${hex("4")}`,
  acceptedTransitionId: `apt3_b3:${hex("5")}`,
  rosterId: ROSTER,
});

const PATCH_TARGET = certifiedSourceTargetV1({
  revision: 1,
  head: { sessionId: "s1-task-4", walEpoch: "s1-task-4-v1", projectId: PROJECT_ID, seq: 1 },
  acceptedRevisionId: `apr2_b3:${hex("4")}`,
  acceptedTransitionId: `apt3_b3:${hex("5")}`,
  correspondenceId: `pci1_b3:${hex("7")}`,
  rosterId: ROSTER,
});

// ---------------------------------------------------------------------------
// Plan fixtures
// ---------------------------------------------------------------------------

function address(localName: string, siteId: string): AuthoredSiteAddress {
  return {
    rosterId: ROSTER,
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: MODULE, localName },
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

function plan(input: {
  readonly imageId: ReleaseImageId;
  readonly predecessorImageId: ReleaseImageId | null;
  readonly origins: readonly SignalOriginV1[];
  readonly links?: readonly ChainLinkFactV1[];
  readonly untagged?: readonly UntaggedCreationV1[];
}): RuntimeSignalPlanV1 {
  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget: input.predecessorImageId === null ? COLD_TARGET : PATCH_TARGET,
    imageId: input.imageId,
    predecessorImageId: input.predecessorImageId,
    origins: input.origins,
    links: input.links ?? [link(APP, "s1", "site", BODY)],
    untagged: input.untagged ?? [],
    moves: [],
  });
}

/** The plan installed by the cold boot: one `Row` origin, addressed but unpaired. */
const coldPlan = (...ids: readonly string[]): RuntimeSignalPlanV1 =>
  plan({
    imageId: IMAGE_A,
    predecessorImageId: null,
    origins: ids.map((id) =>
      origin({
        slot: ROW,
        id,
        at: address("Row", id === "o0" ? "s1" : "s2"),
        predecessor: { kind: "none", reason: "unmatched-target" },
      }),
    ),
  });

// ---------------------------------------------------------------------------
// Manifests
// ---------------------------------------------------------------------------

function delta(slot: SlotId, contentHash: string) {
  return { slot, url: clientModuleUrl(contentHash), hash: contentHash };
}

function manifest(input: {
  readonly imageId: ReleaseImageId;
  readonly predecessorImageId: ReleaseImageId;
  readonly deltas: PatchManifest["deltas"];
  readonly signalPlan: RuntimeSignalPlanV1;
  /** A different library hash is what makes the loader request exact replacement. */
  readonly libraryHash?: string;
  readonly removed?: readonly SlotId[];
}): PatchManifest {
  const library = input.libraryHash ?? LIBRARY_HASH;
  return admitPatchManifest({
    imageId: input.imageId,
    compilerExecutionId: input.imageId,
    projectId: PROJECT_ID,
    library: [{ url: clientModuleUrl(library), hash: library }],
    cold: { url: clientModuleUrl(hash("f")), hash: hash("f") },
    entry: APP,
    ecosystemTouched: [],
    predecessorImageId: input.predecessorImageId,
    deltas: input.deltas,
    removed: input.removed ?? [],
    sourceTarget: PATCH_TARGET,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget: PATCH_TARGET,
      imageId: input.imageId,
      predecessorImageId: input.predecessorImageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: input.signalPlan,
  });
}

// ---------------------------------------------------------------------------
// The mounted document and the loader over it
// ---------------------------------------------------------------------------

function record(id: string, decl: string): SiteRecord {
  return { id, nfId: `nf-${decl}-${id}`, decl, span: [1, 1, 1, 1] };
}

function table(decl: string, ...ids: readonly string[]): SiteTable {
  return Object.freeze(Object.fromEntries(ids.map((id) => [id, record(id, decl)])));
}

const NO_NATIVE_QUERY: BeginNativeRouterQueryBindings = () =>
  Object.freeze({
    binderFor: () => () => () => () =>
      Promise.reject(new Error("no native router query in this harness")),
    touchedSlots: new Set<SlotId>(),
    commit() {
      /* nothing bound */
    },
    abort() {
      /* nothing bound */
    },
  });

let store: ClientExecutionContext | undefined;
const disposers: Array<() => void> = [];

interface Harness {
  readonly client: ClientExecutionContext;
  readonly loader: PatchLoader;
  readonly host: HTMLElement;
  readonly reports: LoaderDiagnostic[];
  readonly modules: Map<string, unknown>;
  readonly sites: SiteTable;
  /** Every served URL the loader asked the broker for, in order. A retry would show up here. */
  readonly imports: string[];
}

/**
 * A spying `ClientExactReloadPort`, so a case can say "this document never reloaded" about the
 * only seam that can reload it.
 *
 * `calls` is the whole story in order; `capsules` holds what the loader asked to carry across.
 */
interface ExactReloadSpy {
  readonly port: ClientExactReloadPort;
  readonly calls: string[];
  readonly capsules: ReloadStateCapsule[];
}

function exactReloadSpy(): ExactReloadSpy {
  const calls: string[] = [];
  const capsules: ReloadStateCapsule[] = [];
  const port: ClientExactReloadPort = {
    reloadScopeId: "reload:s1-runtime" as ReloadScopeId,
    async resolveExactReload(intent) {
      calls.push("resolve");
      void intent;
      return Object.freeze({ ok: true as const });
    },
    async prepareExactReload(input) {
      calls.push("prepare");
      capsules.push(input.capsule);
      return Object.freeze({
        ok: true as const,
        preparation: Object.freeze({
          preparationId: "erp:1" as ClientExactReloadPreparation["preparationId"],
          intent: input.intent,
          recordDigest: hash("9") as ClientExactReloadPreparation["recordDigest"],
        }),
      });
    },
    replaceDocument() {
      calls.push("replace");
    },
  };
  return { port, calls, capsules };
}

/**
 * `App` places `Row` at `s1`; the cold declarations are registered exactly the way a cold module
 * would, then mounted, then a loader is created over that live document.
 */
function harness(
  coldBodies: (client: ClientExecutionContext, sites: SiteTable) => void,
  options: {
    readonly initialSignalPlan?: RuntimeSignalPlanV1;
    /** Make the host's `report` port throw for this code, the way a hostile shell would. */
    readonly reportThrowsOn?: string;
    /** The only seam that can replace this document. Absent by default, spied where it matters. */
    readonly exactReload?: ClientExactReloadPort;
  } = {},
): Harness {
  setSiteModuleUrl(MODULE);
  const client = installClientExecution();
  store = client;
  const sites = table("App", "s1", "s2", "s3", "s5", "s6");
  client._$sites(APP, sites);
  coldBodies(client, sites);

  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(client._$ref(APP) as Component, {}) as never, host);
  disposers.push(() => {
    dispose();
    host.remove();
  });
  flush();

  const reports: LoaderDiagnostic[] = [];
  const modules = new Map<string, unknown>();
  const imports: string[] = [];
  const loader = createPatchLoader({
    initialImageId: IMAGE_A,
    initialCompilerExecutionId: IMAGE_A,
    libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_HASH,
    initialSignalPlan: options.initialSignalPlan ?? coldPlan("o0"),
    ...(options.exactReload === undefined ? {} : { exactReload: options.exactReload }),
    moduleBroker: Object.freeze({
      async importServed(ref: { readonly url: string }) {
        imports.push(ref.url);
        const module = modules.get(ref.url);
        if (module === undefined) throw new Error(`missing module: ${ref.url}`);
        if (module instanceof Error) throw module;
        return module;
      },
      importAuthored: async () => {
        throw new Error("no authored dynamic import table in this harness");
      },
    }) as Parameters<typeof createPatchLoader>[0]["moduleBroker"],
    report: (diagnostic) => {
      reports.push(diagnostic);
      if (diagnostic.code === options.reportThrowsOn) {
        throw new Error(`hostile report port: ${diagnostic.code}`);
      }
    },
    installErrorHandler: () => ({ uninstall: () => undefined }),
    beginNativeRouterQueryBindings: NO_NATIVE_QUERY,
  });
  disposers.push(() => loader.dispose());
  return { client, loader, host, reports, modules, sites, imports };
}

/** A module that redefines one declaration, with the site table it registers. */
function moduleFor(slot: SlotId, body: unknown, sites?: SiteTable): unknown {
  return {
    default(client: ClientModuleExecutionContext) {
      if (sites !== undefined) client._$sites(slot, sites);
      client._$define(slot, body);
    },
  };
}

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  store?.dispose();
  store = undefined;
  clearStableHosts();
  resetChildOwners();
  resetErrorHalt();
  clearSiteTables();
  setSiteModuleUrl(undefined);
  flush();
});

// ---------------------------------------------------------------------------
// Probes
// ---------------------------------------------------------------------------

interface Probe {
  /** What each body run read from its OWN pair, oldest first. Cleared by `take`. */
  take(): readonly unknown[];
  readonly set: readonly ((value: unknown) => void)[];
  body(
    client: ClientExecutionContext,
    options?: {
      /** The AUTHORING slot the emitted `_$origin` call names. Defaults to `ROW`. */
      readonly slot?: SlotId;
      readonly originId?: string;
      readonly initial?: unknown;
      readonly mark?: string;
    },
  ): () => JSX.Element;
}

function probe(cssClass: string): Probe {
  const reads: unknown[] = [];
  const set: ((value: unknown) => void)[] = [];
  return {
    take: () => {
      const taken = [...reads];
      reads.length = 0;
      return taken;
    },
    set,
    body:
      (client, options = {}) =>
      () => {
        const [draft, write] = client._$origin(
          options.slot ?? ROW,
          options.originId ?? "o0",
          createSignal(options.initial ?? ""),
        );
        set.push(write as (value: unknown) => void);
        reads.push(untrack(() => draft()));
        return (
          <i class={cssClass} data-mark={options.mark ?? "v1"}>
            {String(draft() as string | number)}
          </i>
        );
      },
  };
}

const texts = (host: HTMLElement, selector: string): readonly string[] =>
  [...host.querySelectorAll(selector)].map((node) => node.textContent ?? "");

const codes = (rows: readonly LoaderDiagnostic[]): readonly string[] => rows.map((row) => row.code);

// ---------------------------------------------------------------------------

describe("a prepared install through the loader", () => {
  it("hands the successor body the predecessor draft and reports one transfer", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    );
    handle.commit();
    flush();

    expect(row.take()).toEqual(["milk"]);
    expect(handle.continuity()).toMatchObject({ transferred: 1, totalResets: 0 });
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(h.host.querySelector(".row")?.getAttribute("data-mark")).toBe("v2");
    // A clean install publishes no continuity row at all.
    expect(codes(h.reports)).toEqual([]);
  });

  it("publishes exactly one KST_SIGNAL_STATE_REINITIALIZED for the resets and still commits", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () => [
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        createComponent(client._$at(client._$ref(ROW), sites.s2!, "site") as Component, {}),
      ]);
    });
    row.set[0]!("one");
    row.set[1]!("two");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    // `transferable: false` is the plan's own verdict; both live instances reset.
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1"), transferable: false })],
          links: [link(APP, "s1", "site", BODY), link(APP, "s2", "site", BODY)],
        }),
      }),
    );
    handle.commit();
    flush();

    expect(row.take()).toEqual(["", ""]);
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    expect(h.reports[0]).toEqual({
      code: "KST_SIGNAL_STATE_REINITIALIZED",
      fault: "user",
      // The frozen row's repair cell is `—`; `""` is this repository's sentinel for that, and
      // the shell drops the `repair` key entirely rather than claiming a repair the registry
      // does not list.
      repairId: "",
      params: {
        transferred: "0",
        totalResets: "2",
        listed: "2",
        truncated: "false",
        contradictions: "0",
        resets: [`${MODULE}#Row/s1|kind-incompatible`, `${MODULE}#Row/s1|kind-incompatible`],
      },
    });
    // NON-BLOCKING: the install is whole.
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(h.loader.failedSuccessorId).toBeNull();
    // The same rows ride on the handle's delivery list, which no caller reads as failure.
    expect(handle.failed).toEqual(h.reports);
  });

  it("reports an R5 twin as KST_SIGNAL_INSTALLATION_INCONSISTENT single-shot-contradicted, with no KST_SIGNAL_STATE_REINITIALIZED", async () => {
    // FORCED FALSE FACT: the plan says the receiver reads `props.children` once; the successor
    // `Panel` reads it twice. The first claimant keeps the draft, the twin initializes, the
    // update lands (state preservation never fails an update), and nothing about it is an
    // ordinary reset.
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(PANEL, ((props: { children?: JSX.Element }) => (
        <div class="panel">
          <i class="first">{props.children}</i>
        </div>
      )) as unknown as () => unknown);
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(PANEL), sites.s1!, "site") as Component, {
          get children() {
            return createComponent(
              client._$at(client._$ref(ROW), sites.s2!, "site") as Component,
              {},
            );
          },
        }),
      );
    });
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(PANEL, hash("b"));
    h.modules.set(
      d.url,
      moduleFor(PANEL, (props: { children?: JSX.Element }) => (
        <div class="panel">
          <i class="first">{props.children}</i>
          <b class="second">{props.children}</b>
        </div>
      )),
    );
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          links: [link(APP, "s1", "site", BODY), link(APP, "s2", "site", passedChildren(true))],
        }),
      }),
    );
    handle.commit();
    flush();

    expect(row.take()).toEqual(["milk", ""]);
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_INSTALLATION_INCONSISTENT"]);
    expect(h.reports[0]!.params).toEqual({ kind: "single-shot-contradicted" });
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(h.host.querySelector(".panel > .second")).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------

describe("preparation refusals", () => {
  interface Refusal {
    readonly name: string;
    readonly signalPlan: RuntimeSignalPlanV1;
    readonly kind: string;
  }

  const refusals: readonly Refusal[] = [
    {
      name: "a preserved reference the installed plan does not list",
      kind: "origin-inventory",
      signalPlan: plan({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        origins: [
          origin({
            slot: ROW,
            id: "o0",
            at: address("Row", "s1"),
            predecessor: { kind: "preserved", originId: "o7", declarationSlot: ROW },
          }),
        ],
      }),
    },
    // THE THIRD PREPARATION REFUSAL — a duplicate `(declarationSlot, originId)` — IS NOT REACHABLE HERE,
    // and that is a fact about the landed path rather than a gap. `applyOnce` runs
    // `admitPatchManifest`, which re-codecs `signalPlan` through `runtimeSignalPlanV1`, and the
    // codec refuses a duplicated origin itself ("runtime signal plan origin is duplicated"). So a
    // duplicate never survives admission to reach the loader's validation, exactly as
    // `signal-origin.ts` says ("second guards for a plan that never passed it"). Its pure-function
    // arm, including the five-into-one collapse, belongs to the live-origin suite
    // (`signal-origin-live.test.tsx`).
    {
      name: "a link naming a site the declaration's table does not hold",
      kind: "key-plan",
      signalPlan: plan({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        links: [link(APP, "s9", "site", BODY)],
      }),
    },
  ];

  for (const refusal of refusals) {
    it(`refuses ${refusal.name} with the predecessor untouched`, async () => {
      const row = probe("row");
      const h = harness((client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      });
      row.set[0]!("milk");
      flush();
      row.take();
      const installedPlanBefore = h.loader.installedSignalPlan;

      const bad = delta(ROW, hash("b"));
      h.modules.set(bad.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
      const handle = await applyReservedPatch(
        h.loader,
        manifest({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          deltas: [bad],
          signalPlan: refusal.signalPlan,
        }),
      );

      // ONE row per distinct refusal: the duplicate case would otherwise publish five identical
      // `origin-inventory` rows (two duplicates plus three unresolvable references).
      expect(codes(h.reports)).toEqual(["KST_SIGNAL_INSTALLATION_INCONSISTENT"]);
      expect(h.reports[0]!.params).toEqual({ kind: refusal.kind });

      // Closed handle: committing it does nothing, and nothing executed.
      handle.commit();
      flush();
      expect(handle.refused).toBe(true);
      expect(handle.landed).toEqual([]);
      expect(handle.continuity()).toBeUndefined();

      // Predecessor body, DOM and signal are exactly as they were.
      expect(row.take()).toEqual([]);
      expect(texts(h.host, ".row")).toEqual(["milk"]);
      expect(h.host.querySelector(".row")?.getAttribute("data-mark")).toBe("v1");
      expect(h.loader.installedImageId).toBe(IMAGE_A);
      expect(h.loader.installedSignalPlan).toBe(installedPlanBefore);
      expect(h.loader.failedSuccessorId).toBeNull();
      expect(h.loader.lastObservedImageId).toBe(IMAGE_A);

      // And the next valid patch still installs over the untouched predecessor.
      const good = delta(ROW, hash("c"));
      h.modules.set(good.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
      const next = await applyReservedPatch(
        h.loader,
        manifest({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          deltas: [good],
          signalPlan: plan({
            imageId: IMAGE_B,
            predecessorImageId: IMAGE_A,
            origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          }),
        }),
      );
      next.commit();
      flush();
      expect(row.take()).toEqual(["milk"]);
      expect(h.loader.installedImageId).toBe(IMAGE_B);
    });
  }

  it("reports only the load refusal when a delta the plan links into fails to load", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    // No module is registered for this delta, so its fetch fails and its site table, which would
    // hold `s1`, is never read.
    const missing = delta(ROW, hash("b"));
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [missing],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          links: [link(ROW, "s1", "site", BODY)],
        }),
      }),
    );

    expect(codes(h.reports)).toEqual(["KST_CLIENT_REVISION_DELIVERY_REFUSED"]);
    expect(h.reports[0]!.params).toMatchObject({ kind: "fetch" });
    expect(handle.refused).toBe(true);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });
});

// ---------------------------------------------------------------------------

describe("the installed signal plan", () => {
  it("advances only on a successful install", async () => {
    const row = probe("row");
    const h = harness(
      (client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { initialSignalPlan: coldPlan("o0") },
    );

    // B renumbers the token: the successor's only creation is `o1`.
    const first = delta(ROW, hash("b"));
    h.modules.set(first.url, moduleFor(ROW, row.body(h.client, { originId: "o1" })));
    const planB = plan({
      imageId: IMAGE_B,
      predecessorImageId: IMAGE_A,
      origins: [
        origin({
          slot: ROW,
          id: "o1",
          at: address("Row", "s1"),
          predecessor: { kind: "preserved", originId: "o0", declarationSlot: ROW },
        }),
      ],
    });
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [first],
        signalPlan: planB,
      }),
    );
    handle.commit();
    flush();
    expect(h.loader.installedSignalPlan).toEqual(planB);

    // C preserves `o1`, which only the NEW installed plan lists. Under the cold plan this would
    // have been an `origin-inventory` refusal.
    const second = delta(ROW, hash("c"));
    h.modules.set(second.url, moduleFor(ROW, row.body(h.client, { originId: "o1", mark: "v3" })));
    const planC = plan({
      imageId: IMAGE_C,
      predecessorImageId: IMAGE_B,
      origins: [origin({ slot: ROW, id: "o1", at: address("Row", "s1") })],
    });
    const next = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_B,
        deltas: [second],
        signalPlan: planC,
      }),
    );
    next.commit();
    flush();
    expect(codes(h.reports)).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_C);
    expect(h.loader.installedSignalPlan).toEqual(planC);
  });

  it("advances on a whole live install, which opens no attempt", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const planB = plan({
      imageId: IMAGE_B,
      predecessorImageId: IMAGE_A,
      origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
    });
    const result = await h.loader.applyPatch(
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: planB,
      }),
    );
    flush();

    expect(result.landed).toEqual([ROW]);
    // No capture, no seed, no report: the live path streams bodies across network awaits, so a
    // capture taken before them would be stale. The draft is simply gone.
    expect(row.take()).toEqual([""]);
    expect(codes(h.reports)).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(h.loader.installedSignalPlan).toEqual(planB);
  });
});

// ---------------------------------------------------------------------------
// The defect this block exists to pin: `_$origin` is a positional ordinal per declaration, so a
// deleted `createSignal` renumbers the rest, and a PREDECESSOR body re-run by the rollback carries
// tokens that mean something ELSE in the successor plan.
// ---------------------------------------------------------------------------

/**
 * FOUR DISTINCT VALUES, on purpose. `draft` initializes to `"draft-init"` and the user types
 * `"draft-user"`; `count` initializes to `1` and the user sets `42`. Nothing equals anything
 * else, so each assertion below distinguishes all three outcomes that matter: the transferred
 * USER value, the authored INITIALIZER, and the OTHER signal's value (the defect).
 */
const DRAFT_INIT = "draft-init";
const DRAFT_USER = "draft-user";
const COUNT_INIT = 1;
const COUNT_USER = 42;

interface Renumbered {
  readonly h: Harness;
  /** `[draft, count]` as each PREDECESSOR body run read them from its own pairs. */
  readonly predecessorReads: Array<readonly unknown[]>;
  /** What the SUCCESSOR body read from its one pair. */
  readonly successorReads: unknown[];
  /** Writers from the predecessor's FIRST body run. */
  readonly writeDraft: (value: string) => void;
  readonly writeCount: (value: number) => void;
}

/**
 * Predecessor `Row`: `o0` is a string draft, `o1` is a number count.
 * Successor `Row`: the string is deleted, so the count is the successor's `o0`, paired by the
 * daemon to the predecessor's `o1`.
 *
 * Both probes record from INSIDE the body, because that is the only place that can tell "the
 * authored initializer ran" from "something wrote this pair before the body read it".
 */
function renumbered(options: { readonly withPanel?: boolean } = {}): Renumbered {
  const predecessorReads: Array<readonly unknown[]> = [];
  const successorReads: unknown[] = [];
  const writers: Array<readonly [(value: string) => void, (value: number) => void]> = [];
  const h = harness(
    (client, sites) => {
      client._$define(ROW, () => {
        const [draft, setDraft] = client._$origin(ROW, "o0", createSignal(DRAFT_INIT));
        const [count, setCount] = client._$origin(ROW, "o1", createSignal(COUNT_INIT));
        writers.push([setDraft as (value: string) => void, setCount as (value: number) => void]);
        predecessorReads.push([untrack(() => draft()), untrack(() => count())]);
        return (
          <i class="row">
            <b class="name">{String(draft())}</b>
            <b class="count">{String(count())}</b>
          </i>
        );
      });
      if (options.withPanel === true) client._$define(PANEL, () => <i class="panel">panel</i>);
      client._$define(APP, () => [
        ...(options.withPanel === true
          ? [createComponent(client._$at(client._$ref(PANEL), sites.s3!, "site") as Component, {})]
          : []),
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      ]);
    },
    { initialSignalPlan: coldPlan("o0", "o1") },
  );

  // The user types and clicks before the patch arrives. Without this, "the initializer ran" and
  // "the value was preserved" are the same observation and the failure cases prove nothing.
  const [setDraft, setCount] = writers[0]!;
  setDraft(DRAFT_USER);
  setCount(COUNT_USER);
  flush();
  expect(predecessorReads).toEqual([[DRAFT_INIT, COUNT_INIT]]);
  expect(texts(h.host, ".name")).toEqual([DRAFT_USER]);
  expect(texts(h.host, ".count")).toEqual([String(COUNT_USER)]);
  predecessorReads.length = 0;

  return { h, predecessorReads, successorReads, writeDraft: setDraft, writeCount: setCount };
}

/** The successor `Row` module: one creation, `o0`, which continues the predecessor's `o1`. */
function renumberedRowModule(
  client: ClientExecutionContext,
  successorReads: unknown[],
  after?: () => never,
): unknown {
  return moduleFor(ROW, () => {
    const [count] = client._$origin(ROW, "o0", createSignal(0));
    successorReads.push(untrack(() => count()));
    after?.();
    return (
      <i class="row">
        <b class="count">{String(count())}</b>
      </i>
    );
  });
}

/** The renumbered successor's plan: its one origin `o0` continues predecessor `o1`. */
const renumberedPlan = (): RuntimeSignalPlanV1 =>
  plan({
    imageId: IMAGE_B,
    predecessorImageId: IMAGE_A,
    origins: [
      origin({
        slot: ROW,
        id: "o0",
        at: address("Row", "s2"),
        predecessor: { kind: "preserved", originId: "o1", declarationSlot: ROW },
      }),
    ],
  });

/**
 * The rollback restored each predecessor signal from ITS OWN pre-attempt value, and never from the
 * other one.
 *
 * The transaction may run the predecessor body twice: its per-slot fallback, before last-good is
 * back in the registry, reads authored initializers (nothing is seeded while a successor body could
 * still run); the run after the restore is the one that stays live and reads the user's values.
 * No run may pair a value with the wrong signal — under the SUCCESSOR plan's tokens the draft
 * (`o0`) would receive the count's 42.
 */
function expectOwnValuesRestored(reads: readonly (readonly unknown[])[]): void {
  expect(reads.length).toBeGreaterThan(0);
  for (const pair of reads.slice(0, -1)) expect(pair).toEqual([DRAFT_INIT, COUNT_INIT]);
  expect(reads.at(-1)).toEqual([DRAFT_USER, COUNT_USER]);
  for (const [draft, count] of reads) {
    expect(typeof draft).toBe("string");
    expect(typeof count).toBe("number");
  }
}

describe("token renumbering across an edit", () => {
  it("transfers the RIGHT signal's USER value when successor o0 continues predecessor o1", async () => {
    const { h, successorReads } = renumbered();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, renumberedRowModule(h.client, successorReads));
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: renumberedPlan(),
      }),
    );
    handle.commit();
    flush();

    // 42: the COUNT's user value, on the successor's first read. Not `1` (the count's own
    // initializer), not `0` (the successor's), and not either draft string.
    expect(successorReads).toEqual([COUNT_USER]);
    expect(handle.continuity()).toMatchObject({ transferred: 1, totalResets: 0 });
    expect(texts(h.host, ".count")).toEqual([String(COUNT_USER)]);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
  });

  it("restores each predecessor signal from its own value when the reveal fails", async () => {
    // THE NEGATIVE CASE. The rollback re-runs the PREDECESSOR body, whose
    // `_$origin(ROW, "o0", ...)` is the STRING draft. A hook that resolved that token against the
    // successor plan's `o0` — which continues the predecessor's NUMBER — would land 42 in the
    // string signal, silently (the measured defect). Rollback capture keys by the predecessor's
    // own `(slot, token, chain)` instead, so each signal gets its own value back.
    const { h, successorReads, predecessorReads } = renumbered();

    const d = delta(ROW, hash("b"));
    h.modules.set(
      d.url,
      renumberedRowModule(h.client, successorReads, () => {
        throw new Error("reveal-boom");
      }),
    );
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: renumberedPlan(),
      }),
    );
    expect(() => handle.commit()).toThrow();
    flush();

    expectOwnValuesRestored(predecessorReads);
    expect(texts(h.host, ".name")).toEqual([DRAFT_USER]);
    expect(texts(h.host, ".count")).toEqual([String(COUNT_USER)]);
    // Every re-created cell came back, so no rollback reset is published.
    expect(codes(h.reports)).not.toContain("KST_ROLLBACK_STATE_REINITIALIZED");
    // Terminal for this successor: no installed continuity report.
    expect(handle.continuity()).toBeUndefined();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
    expect([...h.loader.failedSlots].sort()).toEqual([ROW]);
  });

  it("does the same when a SIBLING body fails before the renumbered successor ever runs", async () => {
    // `Panel`'s delta is listed first, which is what decides the order: the reveal drain runs
    // the bodies in LAND order, and land order follows the import order the loader creates from
    // `m.deltas`. So `Panel`'s successor throws while `Row`'s successor has not run at all
    // (`successorReads` stays empty). The rollback still re-runs `Row`'s PREDECESSOR body,
    // which must be seeded by its own identities and never through the successor's tokens.
    const { h, successorReads, predecessorReads } = renumbered({ withPanel: true });

    const rowDelta = delta(ROW, hash("b"));
    const panelDelta = delta(PANEL, hash("c"));
    h.modules.set(rowDelta.url, renumberedRowModule(h.client, successorReads));
    h.modules.set(
      panelDelta.url,
      moduleFor(PANEL, () => {
        throw new Error("sibling-boom");
      }),
    );
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [panelDelta, rowDelta],
        signalPlan: renumberedPlan(),
      }),
    );
    expect(() => handle.commit()).toThrow();
    flush();

    expect(successorReads).toEqual([]);
    expectOwnValuesRestored(predecessorReads);
    expect(texts(h.host, ".name")).toEqual([DRAFT_USER]);
    expect(texts(h.host, ".count")).toEqual([String(COUNT_USER)]);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
  });
});

// ---------------------------------------------------------------------------
// Native rollback capture: a failed reveal seeds
// the re-run predecessor from the values its own cells held at attempt entry.
// ---------------------------------------------------------------------------

/** A value whose class a store snapshot cannot carry: `structuredClone` would make it a plain object. */
class Stamp {
  constructor(readonly value: number) {}
  label(): string {
    return `stamp-${this.value}`;
  }
}

const throwingRow = (): unknown =>
  moduleFor(ROW, () => {
    throw new Error("reveal-boom");
  });

/** A cold plan that lists `Row`'s origins, each transferable and addressed at its own site. */
const rowInventory = (...ids: readonly string[]): RuntimeSignalPlanV1 =>
  plan({
    imageId: IMAGE_A,
    predecessorImageId: null,
    origins: ids.map((id, index) =>
      origin({
        slot: ROW,
        id,
        at: address("Row", `s${index + 1}`),
        predecessor: { kind: "none", reason: "unmatched-target" },
      }),
    ),
  });

/** The successor plan for `Row`: each listed id preserved, the rest new (non-preserved). */
const rowSuccessorPlan = (
  imageId: ReleaseImageId,
  ids: readonly string[],
  preserved: readonly string[],
): RuntimeSignalPlanV1 =>
  plan({
    imageId,
    predecessorImageId: IMAGE_A,
    origins: ids.map((id, index) =>
      origin({
        slot: ROW,
        id,
        at: address("Row", `s${index + 1}`),
        ...(preserved.includes(id)
          ? {}
          : {
              predecessor: { kind: "none" as const, reason: "unmatched-target" as const },
            }),
      }),
    ),
  });

describe("native rollback capture", () => {
  it("restores scalar, object-valued and nested non-preserved store cells after a failed reveal", async () => {
    const reads: Array<readonly unknown[]> = [];
    const writers: Array<{
      readonly name: (value: string) => void;
      readonly pick: (value: { readonly id: number }) => void;
      readonly todo: (
        edit: (draft: { items: { text: string; done: boolean }[]; meta: { n: number } }) => void,
      ) => void;
    }> = [];
    const h = harness(
      (client, sites) => {
        client._$define(ROW, () => {
          const [name, setName] = client._$origin(ROW, "o0", createSignal("init"));
          const [pick, setPick] = client._$origin(
            ROW,
            "o1",
            createSignal<{ readonly id: number }>({ id: 0 }),
          );
          const [todo, setTodo] = client._$origin(
            ROW,
            "o2",
            createStore({
              items: [{ text: "a", done: false }],
              meta: { n: 0 },
            }),
          );
          writers.push({
            name: setName as (value: string) => void,
            pick: setPick as (value: { readonly id: number }) => void,
            todo: setTodo as never,
          });
          reads.push([
            untrack(() => name()),
            untrack(() => pick()),
            untrack(() => JSON.stringify(todo)),
          ]);
          return (
            <i class="row">
              <b class="name">{name()}</b>
              <b class="items">{todo.items.map((item) => item.text).join(",")}</b>
            </i>
          );
        });
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { initialSignalPlan: rowInventory("o0", "o1", "o2") },
    );

    const chosen = { id: 7 };
    writers[0]!.name("typed");
    writers[0]!.pick(chosen);
    writers[0]!.todo((draft) => {
      draft.items.push({ text: "b", done: true });
      draft.meta.n = 2;
    });
    flush();
    const edited = JSON.stringify({
      items: [
        { text: "a", done: false },
        { text: "b", done: true },
      ],
      meta: { n: 2 },
    });
    expect(reads.at(-1)).toEqual([
      "init",
      { id: 0 },
      JSON.stringify({ items: [{ text: "a", done: false }], meta: { n: 0 } }),
    ]);
    reads.length = 0;

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, throwingRow());
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        // The store is NOT preserved by the successor, so only rollback capture snapshots it.
        signalPlan: rowSuccessorPlan(IMAGE_B, ["o0", "o1", "o2"], ["o0", "o1"]),
      }),
    );
    expect(() => handle.commit()).toThrow();
    flush();

    // The instance that stays live read every cell's pre-attempt value before its first read;
    // the object-valued signal carries its reference, the store a copy of its snapshot.
    const [name, pick, todo] = reads.at(-1)!;
    expect(name).toBe("typed");
    expect(pick).toBe(chosen);
    expect(todo).toBe(edited);
    expect(texts(h.host, ".name")).toEqual(["typed"]);
    expect(texts(h.host, ".items")).toEqual(["a,b"]);
    expect(codes(h.reports)).not.toContain("KST_ROLLBACK_STATE_REINITIALIZED");
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);

    // The restored store is a live store of its own: writes still render.
    writers.at(-1)!.todo((draft) => {
      draft.items.push({ text: "c", done: false });
    });
    flush();
    expect(texts(h.host, ".items")).toEqual(["a,b,c"]);
  });

  it("resets an uncapturable store from its initializer with KST_ROLLBACK_STATE_REINITIALIZED, and never blocks the update", async () => {
    const reads: Array<readonly unknown[]> = [];
    const writers: Array<{
      readonly name: (value: string) => void;
      readonly stamp: (edit: (draft: { when: Stamp }) => void) => void;
      readonly format: (edit: (draft: { format: () => string }) => void) => void;
    }> = [];
    const rowBody = (client: ClientExecutionContext, mark: string) => () => {
      const [name, setName] = client._$origin(ROW, "o0", createSignal("init"));
      const [stamp, setStamp] = client._$origin(ROW, "o1", createStore({ when: new Stamp(1) }));
      const [format, setFormat] = client._$origin(
        ROW,
        "o2",
        createStore({ format: () => "initial" }),
      );
      writers.push({
        name: setName as (value: string) => void,
        stamp: setStamp as never,
        format: setFormat as never,
      });
      reads.push([
        untrack(() => name()),
        // Through the store proxy `instanceof` is false even for the initializer; the method is
        // what a plain-object copy would lose.
        untrack(() => (typeof stamp.when.label === "function" ? stamp.when.label() : "de-classed")),
        untrack(() => format.format()),
      ]);
      return (
        <i class="row" data-mark={mark}>
          {name()}
        </i>
      );
    };
    const h = harness(
      (client, sites) => {
        client._$define(ROW, rowBody(client, "v1"));
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { initialSignalPlan: rowInventory("o0", "o1", "o2") },
    );

    writers[0]!.name("typed");
    writers[0]!.stamp((draft) => {
      draft.when = new Stamp(9);
    });
    writers[0]!.format((draft) => {
      draft.format = () => "edited";
    });
    flush();
    reads.length = 0;

    const bad = delta(ROW, hash("b"));
    h.modules.set(bad.url, throwingRow());
    const failing = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [bad],
        signalPlan: rowSuccessorPlan(IMAGE_B, ["o0", "o1", "o2"], ["o0"]),
      }),
    );
    expect(() => failing.commit()).toThrow();
    flush();

    // The capturable cell came back; the class-instance store and the function-holding store
    // restarted from their authored initializers instead of a silently de-classed copy.
    expect(reads.at(-1)).toEqual(["typed", "stamp-1", "initial"]);
    const notice = h.reports.find((row) => row.code === "KST_ROLLBACK_STATE_REINITIALIZED");
    expect(notice).toEqual({
      code: "KST_ROLLBACK_STATE_REINITIALIZED",
      fault: "user",
      repairId: "",
      params: {
        restored: "1",
        totalResets: "2",
        listed: "2",
        truncated: "false",
        resets: [
          `${MODULE}#Row/s2|capture-budget-exceeded`,
          `${MODULE}#Row/s3|capture-budget-exceeded`,
        ],
      },
    });
    // Published beside the failure, on the same delivery list.
    expect(failing.failed).toContainEqual(notice);

    // NOT BLOCKING: the next update over the same uncapturable cells installs, and the
    // capturable one still transfers forward.
    h.reports.length = 0;
    reads.length = 0;
    writers.at(-1)!.name("typed-again");
    flush();
    reads.length = 0;
    const good = delta(ROW, hash("c"));
    h.modules.set(good.url, moduleFor(ROW, rowBody(h.client, "v3")));
    const next = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_A,
        deltas: [good],
        signalPlan: rowSuccessorPlan(IMAGE_C, ["o0", "o1", "o2"], ["o0"]),
      }),
    );
    next.commit();
    flush();
    expect(h.loader.installedImageId).toBe(IMAGE_C);
    expect(reads).toEqual([["typed-again", "stamp-1", "initial"]]);
    expect(next.continuity()).toMatchObject({ transferred: 1 });
    expect(codes(h.reports)).not.toContain("KST_ROLLBACK_STATE_REINITIALIZED");
    expect(h.host.querySelector(".row")?.getAttribute("data-mark")).toBe("v3");
  });

  it("restores structured-clone built-ins faithfully and refuses a class instance inside a Map", async () => {
    const reads: Array<readonly unknown[]> = [];
    const writers: Array<{
      readonly data: (
        edit: (draft: {
          tags: Set<string>;
          index: Map<string, { n: number }>;
          when: Date;
          bytes: Uint8Array;
        }) => void,
      ) => void;
      readonly stamps: (edit: (draft: { byId: Map<string, Stamp> }) => void) => void;
    }> = [];
    const h = harness(
      (client, sites) => {
        client._$define(ROW, () => {
          const [data, setData] = client._$origin(
            ROW,
            "o0",
            createStore({
              tags: new Set(["a"]),
              index: new Map([["k", { n: 1 }]]),
              when: new Date(0),
              bytes: new Uint8Array([1]),
            }),
          );
          const [stamps, setStamps] = client._$origin(
            ROW,
            "o1",
            createStore({
              byId: new Map([["x", new Stamp(1)]]),
            }),
          );
          writers.push({ data: setData as never, stamps: setStamps as never });
          reads.push(
            untrack(() => [
              data.tags instanceof Set ? [...data.tags].join(",") : "not-a-set",
              data.index instanceof Map ? data.index.get("k")?.n : "not-a-map",
              data.when instanceof Date ? data.when.getTime() : "not-a-date",
              // Tag, not `instanceof`: under jsdom, `structuredClone` builds typed arrays in Node's
              // realm, which the test realm's `Uint8Array` does not recognize.
              Object.prototype.toString.call(data.bytes) === "[object Uint8Array]"
                ? Array.from(data.bytes).join(",")
                : "not-bytes",
              stamps.byId.get("x") instanceof Stamp ? stamps.byId.get("x")!.label() : "de-classed",
            ]),
          );
          return <i class="row">row</i>;
        });
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { initialSignalPlan: rowInventory("o0", "o1") },
    );

    writers[0]!.data((draft) => {
      draft.tags = new Set(["a", "b"]);
      draft.index = new Map([["k", { n: 2 }]]);
      draft.when = new Date(5);
      draft.bytes = new Uint8Array([1, 2]);
    });
    writers[0]!.stamps((draft) => {
      draft.byId = new Map([["x", new Stamp(9)]]);
    });
    flush();
    reads.length = 0;

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, throwingRow());
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: rowSuccessorPlan(IMAGE_B, ["o0", "o1"], []),
      }),
    );
    expect(() => handle.commit()).toThrow();
    flush();

    // Raw built-ins come back as themselves; the class instance inside the Map is refused
    // rather than copied as a plain object, so that store restarts from its initializer.
    expect(reads.at(-1)).toEqual(["a,b", 2, 5, "1,2", "stamp-1"]);
    expect(
      h.reports.find((row) => row.code === "KST_ROLLBACK_STATE_REINITIALIZED")?.params.resets,
    ).toEqual([`${MODULE}#Row/s2|capture-budget-exceeded`]);
  });

  it("restores the store of a declaration the failed patch removes", async () => {
    // The successor deletes `Panel` (and its placement in `App`) while a sibling `Row` body throws.
    // The rollback re-creates `Panel`, so its store must have been captured although no successor
    // body re-runs it.
    const reads: string[] = [];
    const writers: Array<(edit: (draft: { notes: string[] }) => void) => void> = [];
    const row = probe("row");
    const h = harness(
      (client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(PANEL, () => {
          const [notes, setNotes] = client._$origin(PANEL, "o0", createStore({ notes: ["seed"] }));
          writers.push(setNotes as never);
          reads.push(untrack(() => notes.notes.join(",")));
          return <i class="panel">{notes.notes.join(",")}</i>;
        });
        client._$define(APP, () => [
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
          createComponent(client._$at(client._$ref(PANEL), sites.s3!, "site") as Component, {}),
        ]);
      },
      {
        initialSignalPlan: plan({
          imageId: IMAGE_A,
          predecessorImageId: null,
          origins: [
            origin({
              slot: ROW,
              id: "o0",
              at: address("Row", "s1"),
              predecessor: { kind: "none", reason: "unmatched-target" },
            }),
            origin({
              slot: PANEL,
              id: "o0",
              at: address("Panel", "s1"),
              predecessor: { kind: "none", reason: "unmatched-target" },
            }),
          ],
          links: [link(APP, "s1", "site", BODY), link(APP, "s3", "site", BODY)],
        }),
      },
    );
    writers[0]!((draft) => {
      draft.notes.push("typed");
    });
    flush();
    reads.length = 0;

    const app = delta(APP, hash("b"));
    const bad = delta(ROW, hash("c"));
    h.modules.set(
      app.url,
      moduleFor(APP, () =>
        createComponent(h.client._$at(h.client._$ref(ROW), h.sites.s1!, "site") as Component, {}),
      ),
    );
    h.modules.set(bad.url, throwingRow());
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [app, bad],
        removed: [PANEL],
        signalPlan: rowSuccessorPlan(IMAGE_B, ["o0"], ["o0"]),
      }),
    );
    expect(() => handle.commit()).toThrow();
    flush();

    expect(reads.at(-1)).toBe("seed,typed");
    expect(texts(h.host, ".panel")).toEqual(["seed,typed"]);
    expect(codes(h.reports)).not.toContain("KST_ROLLBACK_STATE_REINITIALIZED");
  });

  it("restores again on a repeated failure, from a fresh capture, and the retry still transfers", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    row.set[0]!("first");
    flush();
    row.take();

    const failOnce = async (imageId: ReleaseImageId, digit: string): Promise<void> => {
      const d = delta(ROW, hash(digit));
      h.modules.set(d.url, throwingRow());
      const handle = await applyReservedPatch(
        h.loader,
        manifest({
          imageId,
          predecessorImageId: IMAGE_A,
          deltas: [d],
          signalPlan: rowSuccessorPlan(imageId, ["o0"], ["o0"]),
        }),
      );
      expect(() => handle.commit()).toThrow();
      flush();
    };

    await failOnce(IMAGE_B, "b");
    expect(row.take().at(-1)).toBe("first");
    expect(texts(h.host, ".row")).toEqual(["first"]);

    // The user keeps typing into the restored predecessor; the next attempt captures THAT.
    row.set.at(-1)!("second");
    flush();
    row.take();
    await failOnce(IMAGE_C, "c");
    expect(row.take().at(-1)).toBe("second");
    expect(texts(h.host, ".row")).toEqual(["second"]);
    expect(codes(h.reports)).not.toContain("KST_ROLLBACK_STATE_REINITIALIZED");

    const fixed = delta(ROW, hash("d"));
    h.modules.set(fixed.url, moduleFor(ROW, row.body(h.client, { mark: "v4" })));
    const retry = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_D,
        predecessorImageId: IMAGE_A,
        deltas: [fixed],
        signalPlan: rowSuccessorPlan(IMAGE_D, ["o0"], ["o0"]),
      }),
    );
    retry.commit();
    flush();
    expect(row.take()).toEqual(["second"]);
    expect(retry.continuity()).toMatchObject({ transferred: 1, totalResets: 0 });
    expect(h.loader.installedImageId).toBe(IMAGE_D);
    expect(h.host.querySelector(".row")?.getAttribute("data-mark")).toBe("v4");
  });

  it("never seeds a later mount from the rollback capture", async () => {
    const row = probe("row");
    const [visible, setVisible] = createSignal(true);
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () => (
        <Show when={visible()}>
          {createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {})}
        </Show>
      ));
    });
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, throwingRow());
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: rowSuccessorPlan(IMAGE_B, ["o0"], ["o0"]),
      }),
    );
    expect(() => handle.commit()).toThrow();
    flush();
    expect(row.take().at(-1)).toBe("milk");

    // A genuinely later mount at the SAME identity `(Row, o0, [s1])` initializes normally: the
    // capture was discarded when the reveal settled.
    setVisible(false);
    flush();
    expect(texts(h.host, ".row")).toEqual([]);
    setVisible(true);
    flush();
    expect(row.take()).toEqual([""]);
    expect(texts(h.host, ".row")).toEqual([""]);
  });
});

// ---------------------------------------------------------------------------

describe("a reveal participant", () => {
  it("commits as the reveal starts, settles a revealed successor, and aborts only a failed reveal after the restore", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    row.set[0]!("first");
    flush();
    row.take();
    const log: string[] = [];
    const participant = (name: string) => ({
      commit: () => {
        log.push(`${name}:commit:${row.take().join(",")}`);
      },
      // Settle sees the successor installed and its bodies run; abort sees the restored predecessor.
      settle: () => {
        log.push(`${name}:settle:${h.loader.installedImageId === IMAGE_C}:${row.take().join(",")}`);
      },
      abort: () => {
        log.push(
          `${name}:abort:${texts(h.host, ".row").join(",")}:${h.loader.predecessorRestored}`,
        );
      },
    });

    const failing = delta(ROW, hash("b"));
    h.modules.set(failing.url, throwingRow());
    const failed = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [failing],
        signalPlan: rowSuccessorPlan(IMAGE_B, ["o0"], ["o0"]),
      }),
    );
    expect(() => failed.commit(participant("b"))).toThrow();
    // Committed before any body ran; aborted after the predecessor body re-ran with its value.
    expect(log).toEqual(["b:commit:", "b:abort:first:true"]);
    expect(row.take().at(-1)).toBe("first");

    const fixed = delta(ROW, hash("c"));
    h.modules.set(fixed.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const next = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_A,
        deltas: [fixed],
        signalPlan: rowSuccessorPlan(IMAGE_C, ["o0"], ["o0"]),
      }),
    );
    next.commit(participant("c"));
    flush();
    expect(log.slice(2)).toEqual(["c:commit:", "c:settle:true:first"]);
    expect(h.loader.predecessorRestored).toBe(false);
    expect(h.loader.installedImageId).toBe(IMAGE_C);
  });
});

describe("an exact reload a later release superseded", () => {
  it("leaves the failed successor out of the next reload's lineage", async () => {
    // BUGS #6620: B could not run in place, and its exact reload found C already promoted. A
    // capsule naming B as the failed successor reached C's document, whose write set does not
    // cover B's failed slots, and the import refused KST_RELOAD_STATE_REFUSED
    // `predecessor-mismatch`. No reload targets B, so the next one starts from A, and the port
    // reloads plainly (`inapplicable`) when C does not follow A.
    const row = probe("row");
    const intents: string[] = [];
    const capsules: ReloadStateCapsule[] = [];
    const port: ClientExactReloadPort = {
      reloadScopeId: "reload:s1-runtime" as ReloadScopeId,
      async resolveExactReload(intent) {
        intents.push(`${intent.predecessorImageId}>${intent.successorImageId}`);
        return Object.freeze({ ok: true as const });
      },
      async prepareExactReload(input) {
        capsules.push(input.capsule);
        if (input.intent.successorImageId === IMAGE_B)
          return Object.freeze({
            ok: false as const,
            superseded: true as const,
            diagnostic: Object.freeze({
              code: "KST_RELOAD_TARGET_UNAVAILABLE",
              fault: "system" as const,
              repairId: "reload-current-release",
              message: "KST_RELOAD_TARGET_UNAVAILABLE: selection-moved",
              params: Object.freeze({ reason: "selection-moved" }),
            }),
          });
        return Object.freeze({
          ok: true as const,
          preparation: Object.freeze({
            preparationId: "erp:1" as ClientExactReloadPreparation["preparationId"],
            intent: input.intent,
            recordDigest: hash("9") as ClientExactReloadPreparation["recordDigest"],
          }),
        });
      },
      replaceDocument() {
        /* the document stays in this harness */
      },
    };
    const h = harness(
      (client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { exactReload: port },
    );
    row.set[0]!("milk");
    flush();

    // B cannot run in place: the reveal restores A and asks for an exact reload into B.
    const notInPlace = delta(ROW, hash("b"));
    h.modules.set(
      notInPlace.url,
      moduleFor(ROW, () => {
        throw new ClientExecutionError(
          "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
          "module state written",
          "system",
        );
      }),
    );
    const failing = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [notInPlace],
        signalPlan: rowSuccessorPlan(IMAGE_B, ["o0"], ["o0"]),
      }),
    );
    expect(() => failing.commit()).toThrow();
    flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(intents).toEqual([`${IMAGE_A}>${IMAGE_B}`]);
    // No KST_RELOAD_STATE_REFUSED for a target a later release took over.
    expect(codes(h.reports)).not.toContain("KST_RELOAD_STATE_REFUSED");
    expect(codes(h.reports)).not.toContain("KST_RELOAD_TARGET_UNAVAILABLE");

    // C follows B and does not cover B's failed slot: it is cold, and its reload names A alone.
    const other = delta(PANEL, hash("c"));
    h.modules.set(
      other.url,
      moduleFor(PANEL, () => null),
    );
    await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_B,
        deltas: [other],
        signalPlan: plan({
          imageId: IMAGE_C,
          predecessorImageId: IMAGE_B,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    );
    expect(intents).toEqual([`${IMAGE_A}>${IMAGE_B}`, `${IMAGE_A}>${IMAGE_C}`]);
    expect(capsules.at(-1)).toMatchObject({
      predecessorImageId: IMAGE_A,
      lineage: { installedImageId: IMAGE_A, failedSuccessorId: null, failedSlots: [] },
    });
  });
});

describe("a covering retry over a failed successor", () => {
  it("installs, resets every origin as retained-chain-reset, and heals the lineage", async () => {
    // THE REGRESSION THIS PINS. B fails, so the document still runs A. The daemon's covering
    // retry C names B as its predecessor and its plan preserves B's inventory — which A's
    // installed plan does not list. Validating those references against A would refuse C, and
    // every later manifest on that lineage with it: an update cancelled over state
    // preservation, which is forbidden. Transferring instead is not an option either: A's live
    // `_$origin` ordinals carry no guarantee of meaning the same authored signals as a plan
    // written for B. So C installs with every origin reset, and the reset is REPORTED.
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    row.set[0]!("milk");
    flush();
    row.take();

    // B: the successor body throws. `failedSuccessorId` becomes B; A is still installed.
    const bad = delta(ROW, hash("b"));
    h.modules.set(
      bad.url,
      moduleFor(ROW, () => {
        throw new Error("reveal-boom");
      }),
    );
    const failing = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [bad],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    );
    expect(() => failing.commit()).toThrow();
    flush();
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
    h.reports.length = 0;
    row.take();

    // C: the covering retry. Its plan preserves `o1` of B, which A's plan never listed.
    const fix = delta(ROW, hash("c"));
    h.modules.set(fix.url, moduleFor(ROW, row.body(h.client, { originId: "o1", mark: "v3" })));
    const planC = plan({
      imageId: IMAGE_C,
      predecessorImageId: IMAGE_B,
      origins: [
        origin({
          slot: ROW,
          id: "o1",
          at: address("Row", "s1"),
          predecessor: { kind: "preserved", originId: "o1", declarationSlot: ROW },
        }),
      ],
    });
    const retry = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_B,
        deltas: [fix],
        signalPlan: planC,
      }),
    );
    retry.commit();
    flush();

    // It LANDED, nothing transferred, and every reset says why.
    expect(h.loader.installedImageId).toBe(IMAGE_C);
    expect(h.loader.failedSuccessorId).toBeNull();
    expect(retry.continuity()).toMatchObject({ transferred: 0, totalResets: 1 });
    expect(row.take()).toEqual([""]);
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    expect(h.reports[0]!.params.resets).toEqual([`${MODULE}#Row/s1|retained-chain-reset`]);

    // The lineage is healed: the REAL plan is installed, not the all-reset derivation, so D
    // preserves normally.
    expect(h.loader.installedSignalPlan).toEqual(planC);
    row.set.at(-1)!("eggs");
    flush();
    h.reports.length = 0;
    const after = delta(ROW, hash("d"));
    h.modules.set(after.url, moduleFor(ROW, row.body(h.client, { originId: "o1", mark: "v4" })));
    const next = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_D,
        predecessorImageId: IMAGE_C,
        deltas: [after],
        signalPlan: plan({
          imageId: IMAGE_D,
          predecessorImageId: IMAGE_C,
          origins: [origin({ slot: ROW, id: "o1", at: address("Row", "s1") })],
        }),
      }),
    );
    next.commit();
    flush();
    expect(row.take()).toEqual(["eggs"]);
    expect(next.continuity()).toMatchObject({ transferred: 1, totalResets: 0 });
    expect(codes(h.reports)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("a hostile report port", () => {
  it("cannot turn a committed install into a failure", async () => {
    // The notices are emitted after `installedImageId`, the installed plan and the policy have
    // all advanced. An unguarded emit would make `commit()` throw for a running install, and the
    // adapter would then report `failed` / `halted` for it.
    const row = probe("row");
    const h = harness(
      (client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { reportThrowsOn: "KST_SIGNAL_STATE_REINITIALIZED" },
    );
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const result = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [
            origin({
              slot: ROW,
              id: "o0",
              at: address("Row", "s1"),
              transferable: false,
            }),
          ],
        }),
      }),
    });
    flush();

    expect(result.kind).toBe("installed");
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(row.take()).toEqual([""]);
    expect(h.host.querySelector(".row")?.getAttribute("data-mark")).toBe("v2");
  });
});

// ---------------------------------------------------------------------------

describe("the ClientInstallationResultV1 adapter", () => {
  const arm = (result: ClientInstallationResultV1<LoaderDiagnostic>): string => result.kind;

  it("returns installed with the landed slots and the continuity report", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const result = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    });
    flush();

    expect(arm(result)).toBe("installed");
    if (result.kind !== "installed") throw new Error("unreachable");
    expect(result.imageId).toBe(IMAGE_B);
    expect(result.landed).toEqual([ROW]);
    expect(result.continuity.transferred).toBe(1);
    expect(row.take()).toEqual(["milk"]);
  });

  it("returns refused for a preparation refusal, with nothing executed", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const result = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          links: [link(APP, "s9", "site", BODY)],
        }),
      }),
    });

    expect(arm(result)).toBe("refused");
    if (result.kind !== "refused") throw new Error("unreachable");
    expect(codes(result.diagnostics)).toEqual(["KST_SIGNAL_INSTALLATION_INCONSISTENT"]);
    expect(row.take()).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
  });

  it("returns failed with halted / restoration-not-built and no remaining effects", async () => {
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
      );
    });
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(
      d.url,
      moduleFor(ROW, () => {
        throw new Error("reveal-boom");
      }),
    );
    const result = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    });
    flush();

    expect(arm(result)).toBe("failed");
    if (result.kind !== "failed") throw new Error("unreachable");
    expect(result.recovery).toEqual({
      revision: 1,
      sourceImageId: IMAGE_A,
      failedTargetImageId: IMAGE_B,
      outcome: {
        kind: "halted",
        reason: "restoration-not-built",
        haltCode: "KST_ACTIVATION_TRANSACTION_FAILED",
      },
      remaining: { entries: [], totalKnown: 0, totalPossible: 0, truncated: false },
    });
    expect(codes(result.diagnostics)).toContain("KST_ACTIVATION_TRANSACTION_FAILED");
    // Terminal for this successor: still in this document, no reload, no retry.
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);

    // The hook is detached and the next accept converges. It is a COVERING RETRY — its
    // predecessor is the failed image B, not the installed A — so it lands with everything reset
    // rather than refusing: see "a covering retry over a failed successor" for why nothing
    // may transfer across that lineage.
    row.take();
    row.set.at(-1)!("eggs");
    flush();
    h.reports.length = 0;
    const fixed = delta(ROW, hash("c"));
    h.modules.set(fixed.url, moduleFor(ROW, row.body(h.client, { mark: "v3" })));
    const next = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_B,
        deltas: [fixed],
        signalPlan: plan({
          imageId: IMAGE_C,
          predecessorImageId: IMAGE_B,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    });
    flush();
    expect(arm(next)).toBe("installed");
    if (next.kind !== "installed") throw new Error("unreachable");
    expect(next.continuity).toMatchObject({ transferred: 0, totalResets: 1 });
    expect(row.take()).toEqual([""]);
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    expect(h.reports[0]!.params.resets).toEqual([`${MODULE}#Row/s1|retained-chain-reset`]);
    expect(h.loader.installedImageId).toBe(IMAGE_C);
  });
});

// ---------------------------------------------------------------------------
// The untouched sibling, through the REAL loader, with stable hosts on the path
// ---------------------------------------------------------------------------
//
// The landed install-level case (`signal-continuity-install.test.tsx` > "keeps each instance's
// own value and never touches a sibling outside the write set") proves one commit against a
// hand-driven `beginPatch`. This one proves the full claim: the sibling
// survives TWO consecutive commits AND a refused preparation, driven by `createPatchLoader`, and
// what survives is not just a value — it is the same owner, the same pair object, the same host
// element, and ONE live subscription reached through the SAME authored handler.
//
// MUTATIONS THIS CASE CONTROLS (each applied and measured; see the task record):
//   · remount-all — the sibling's body re-runs, so `pairs` grows and the owner/pair change.
//   · dispose-unchanged — the sibling's owner is disposed: `disposals` moves and the handler's
//     write no longer reaches the DOM.
//   · premature publication — `installedImageId` advances over the refused preparation.
// A duplicated subscription is caught by `effectRuns`, a duplicated dispatch by `handlerCalls`.

interface Editor {
  /** Every pair this declaration's body created, oldest first. One entry means one body run. */
  readonly pairs: unknown[];
  /** The owner each body run executed under; object identity is the claim. */
  readonly owners: unknown[];
  /** What each body run read from its OWN pair, oldest first. Cleared by `take`. */
  take(): readonly unknown[];
  /** One entry per run of this editor's ONE effect. A second subscription doubles them. */
  readonly effectRuns: string[];
  /** How many times the authored input handler ran. A duplicate dispatch moves it by two. */
  readonly handlerCalls: () => number;
  /** Disposals of the body's managed resource. A disposed sibling moves it. */
  readonly disposals: () => number;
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

/**
 * An authored editor: one tagged signal, one delegated input handler that writes it, one effect
 * that reads it, and one managed resource.
 *
 * The handler takes no event on purpose. Its written value is derived from its OWN call count, so a
 * duplicate dispatch is visible in the DOM (`right-2` after one keystroke) and not only in a
 * counter.
 */
function editor(cssClass: string): Editor {
  const pairs: unknown[] = [];
  const owners: unknown[] = [];
  const reads: unknown[] = [];
  const effectRuns: string[] = [];
  let calls = 0;
  let disposed = 0;
  return {
    pairs,
    owners,
    effectRuns,
    handlerCalls: () => calls,
    disposals: () => disposed,
    take: () => {
      const taken = [...reads];
      reads.length = 0;
      return taken;
    },
    body:
      (client, options = {}) =>
      () => {
        const pair = client._$origin(
          options.slot ?? ROW,
          options.originId ?? "o0",
          createSignal(""),
        );
        const [draft, write] = pair as [() => string, (value: string) => void];
        pairs.push(pair);
        owners.push(getOwner());
        reads.push(untrack(() => draft()));
        onCleanup(() => {
          disposed += 1;
        });
        createEffect(
          () => draft(),
          (value: string) => {
            effectRuns.push(value);
          },
        );
        return (
          <label class={cssClass} data-mark={options.mark ?? "v1"}>
            <input
              class={`${cssClass}-input`}
              onInput={() => {
                calls += 1;
                write(`${cssClass}-${calls}`);
              }}
            />
            <b class={`${cssClass}-text`}>{draft()}</b>
          </label>
        );
      },
  };
}

/** One keystroke in the real DOM, through the delegated handler the body registered. */
function keystroke(input: HTMLInputElement): void {
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flush();
}

/** The inventory a cold boot publishes, so a successor may preserve these origins. */
function coldInventory(
  ...rows: readonly { readonly slot: SlotId; readonly id: string; readonly name: string }[]
): RuntimeSignalPlanV1 {
  return plan({
    imageId: IMAGE_A,
    predecessorImageId: null,
    origins: rows.map((row) =>
      origin({
        slot: row.slot,
        id: row.id,
        at: address(row.name, "s1"),
        predecessor: { kind: "none", reason: "unmatched-target" },
      }),
    ),
  });
}

describe("an untouched sibling across two commits and a refused preparation", () => {
  it("keeps its owner, pair, host node and one live subscription, with no duplicate dispatch", async () => {
    const left = editor("left");
    const right = editor("right");
    const h = harness(
      (client, sites) => {
        client._$define(ROW, left.body(client));
        client._$define(PANEL, right.body(client, { slot: PANEL, originId: "o1" }));
        client._$define(APP, () => [
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
          createComponent(client._$at(client._$ref(PANEL), sites.s3!, "site") as Component, {}),
        ]);
      },
      {
        initialSignalPlan: coldInventory(
          { slot: ROW, id: "o0", name: "Row" },
          { slot: PANEL, id: "o1", name: "Panel" },
        ),
      },
    );

    // The user types in BOTH editors before any patch arrives.
    const leftInput = h.host.querySelector(".left-input") as HTMLInputElement;
    const rightInput = h.host.querySelector(".right-input") as HTMLInputElement;
    keystroke(leftInput);
    keystroke(rightInput);
    expect(texts(h.host, ".right-text")).toEqual(["right-1"]);
    left.take();
    right.take();

    // Everything the sibling must still BE after each of the three transitions below.
    const rightPair = right.pairs[0];
    const rightOwner = right.owners[0];
    const rightHost = h.host.querySelector(".right") as HTMLElement;
    const rightKey = liveOriginKey(PANEL, "o1", ["s3"]);
    const rightOrigin = [...liveSignalOrigins(h.client).get(rightKey)!][0] as LiveSignalOrigin;
    const effectsBefore = right.effectRuns.length;

    /** Everything the untouched-sibling claim says, measured after one transition. */
    const expectSiblingIntact = (typedValue: string, dispatches: number): void => {
      // Never re-entered: one body run, one pair, one owner.
      expect(right.take()).toEqual([]);
      expect(right.pairs).toHaveLength(1);
      expect(right.pairs[0]).toBe(rightPair);
      expect(right.owners[0]).toBe(rightOwner);
      expect(right.disposals()).toBe(0);
      // Never re-registered: the SAME live-origin object under the same key, and only it.
      const live = [...liveSignalOrigins(h.client).get(rightKey)!];
      expect(live).toHaveLength(1);
      expect(live[0]).toBe(rightOrigin);
      // The same host element and the same input node the handler was registered on.
      expect(h.host.querySelector(".right")).toBe(rightHost);
      expect(h.host.querySelector(".right-input")).toBe(rightInput);
      // ONE live subscription, reached through the SAME authored handler: one dispatch moves
      // the handler exactly once and the effect exactly once.
      keystroke(rightInput);
      expect(right.handlerCalls()).toBe(dispatches);
      expect(right.effectRuns).toHaveLength(effectsBefore + dispatches - 1);
      expect(texts(h.host, ".right-text")).toEqual([typedValue]);
    };

    // ---- commit 1 -------------------------------------------------------
    const first = delta(ROW, hash("b"));
    h.modules.set(first.url, moduleFor(ROW, left.body(h.client, { mark: "v2" })));
    const patchPlan = (imageId: ReleaseImageId, predecessor: ReleaseImageId) =>
      plan({
        imageId,
        predecessorImageId: predecessor,
        origins: [
          origin({ slot: ROW, id: "o0", at: address("Row", "s1") }),
          origin({ slot: PANEL, id: "o1", at: address("Panel", "s1") }),
        ],
        links: [link(APP, "s1", "site", BODY), link(APP, "s3", "site", BODY)],
      });
    const one = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [first],
        signalPlan: patchPlan(IMAGE_B, IMAGE_A),
      }),
    );
    one.commit();
    flush();

    // The patched side really moved and kept ITS draft; the sibling was untouched.
    expect(left.take()).toEqual(["left-1"]);
    expect(h.host.querySelector(".left")?.getAttribute("data-mark")).toBe("v2");
    expect(one.continuity()).toMatchObject({ transferred: 1, totalResets: 0 });
    expectSiblingIntact("right-2", 2);

    // ---- commit 2 -------------------------------------------------------
    const second = delta(ROW, hash("c"));
    h.modules.set(second.url, moduleFor(ROW, left.body(h.client, { mark: "v3" })));
    const two = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_B,
        deltas: [second],
        signalPlan: patchPlan(IMAGE_C, IMAGE_B),
      }),
    );
    two.commit();
    flush();

    expect(left.take()).toEqual(["left-1"]);
    expect(h.host.querySelector(".left")?.getAttribute("data-mark")).toBe("v3");
    expectSiblingIntact("right-3", 3);

    // ---- a REFUSED preparation -----------------------------------------
    h.reports.length = 0;
    const refused = delta(ROW, hash("d"));
    h.modules.set(refused.url, moduleFor(ROW, left.body(h.client, { mark: "v4" })));
    const bad = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_D,
        predecessorImageId: IMAGE_C,
        deltas: [refused],
        signalPlan: plan({
          imageId: IMAGE_D,
          predecessorImageId: IMAGE_C,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          // A link naming a site `App`'s table does not hold: the `key-plan` refusal.
          links: [link(APP, "s9", "site", BODY)],
        }),
      }),
    );
    bad.commit();
    flush();

    expect(bad.refused).toBe(true);
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_INSTALLATION_INCONSISTENT"]);
    expect(h.loader.installedImageId).toBe(IMAGE_C);
    // The patched side did not move either, and the sibling is still exactly itself.
    expect(left.take()).toEqual([]);
    expect(h.host.querySelector(".left")?.getAttribute("data-mark")).toBe("v3");
    expectSiblingIntact("right-4", 4);
  });
});

// ---------------------------------------------------------------------------
// The non-blocking resets a real plan produces, through the loader
// ---------------------------------------------------------------------------
//
// The refusals above are the preparation arm: nothing runs. These are the other arm — a plan that
// is perfectly valid and says "this one cannot be preserved". The update must LAND, the reset
// must be REPORTED, and nothing may reach the exact-reload port.

describe("resets reported by a landed install", () => {
  it("reports an unproved placement as a non-blocking ambiguous-origin reset", async () => {
    const row = probe("row");
    const reload = exactReloadSpy();
    // `App` places `Panel` at `s1` and passes a `Row` declared at `s2` as its children.
    const h = harness(
      (client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(PANEL, ((props: { children?: JSX.Element }) => (
          <div class="panel">{props.children}</div>
        )) as unknown as () => unknown);
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(PANEL), sites.s1!, "site") as Component, {
            get children() {
              return createComponent(
                client._$at(client._$ref(ROW), sites.s2!, "site") as Component,
                {},
              );
            },
          }),
        );
      },
      { exactReload: reload.port },
    );
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          // The supplier could not prove the receiver reads `props.children` once, so the group is
          // unproved even though exactly one source is live.
          links: [link(APP, "s1", "site", BODY), link(APP, "s2", "site", passedChildren(false))],
        }),
      }),
    );
    handle.commit();
    flush();

    // The first target initializes — no speculative seed — and the update LANDS.
    expect(row.take()).toEqual([""]);
    expect(handle.continuity()).toMatchObject({ transferred: 0, totalResets: 1 });
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    expect(h.reports[0]!.params.resets).toEqual([`${MODULE}#Row/s1|ambiguous-origin`]);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(h.host.querySelector(".row")?.getAttribute("data-mark")).toBe("v2");
    // Ambiguity is not a reload decision.
    expect(reload.calls).toEqual([]);
  });

  it("reports an incompatible fingerprint as an ordinary reset and still installs", async () => {
    const row = probe("row");
    const reload = exactReloadSpy();
    const h = harness(
      (client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { exactReload: reload.port },
    );
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          // The daemon already decided this one: unequal or null fingerprint.
          origins: [
            origin({
              slot: ROW,
              id: "o0",
              at: address("Row", "s1"),
              predecessor: { kind: "none", reason: "state-incompatible" },
            }),
          ],
        }),
      }),
    );
    handle.commit();
    flush();

    expect(row.take()).toEqual([""]);
    expect(handle.continuity()).toMatchObject({ transferred: 0, totalResets: 1 });
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    expect(h.reports[0]!.params.resets).toEqual([`${MODULE}#Row/s1|state-incompatible`]);
    expect(h.loader.installedImageId).toBe(IMAGE_B);
    expect(reload.calls).toEqual([]);
  });

  it("prints the reset rows in canonical address order, not decision order", async () => {
    // DECISION ORDER IS o2, o1, o0 — deliberately the reverse of the canonical address order, so a
    // report that printed execution order fails this case.
    const reads: string[] = [];
    const body = (client: ClientExecutionContext) => () => {
      const [untagged] = client._$origin(ROW, "o2", createSignal("x"));
      const [policy] = client._$origin(ROW, "o1", createSignal("y"));
      const [kind] = client._$origin(ROW, "o0", createSignal("z"));
      reads.push(
        untrack(() => untagged()) as string,
        untrack(() => policy()) as string,
        untrack(() => kind()) as string,
      );
      return <i class="row">ok</i>;
    };
    const h = harness(
      (client, sites) => {
        client._$define(ROW, body(client));
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { initialSignalPlan: coldPlan("o0", "o1") },
    );
    reads.length = 0;

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, body(h.client)));
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [
            // `o0` continues a declaration but is not a plain signal state.
            origin({ slot: ROW, id: "o0", at: address("Row", "s1"), transferable: false }),
            // `o1`'s static half was already decided against by the daemon.
            origin({
              slot: ROW,
              id: "o1",
              at: address("Row", "s2"),
              predecessor: { kind: "none", reason: "explicit-policy-reset" },
            }),
            // `o2` is absent from `origins`: an untagged creation, addressed from the key plan.
          ],
          untagged: [{ declarationSlot: ROW, site: address("Row", "s3") }],
        }),
      }),
    );
    handle.commit();
    flush();

    expect(reads).toEqual(["x", "y", "z"]);
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    expect(h.reports[0]!.params).toEqual({
      transferred: "0",
      totalResets: "3",
      listed: "3",
      truncated: "false",
      contradictions: "0",
      resets: [
        `${MODULE}#Row/s1|kind-incompatible`, // o0, decided LAST
        `${MODULE}#Row/s2|explicit-policy-reset`, // o1
        `${MODULE}#Row/s3|untagged-creation`, // o2, decided FIRST
      ],
    });
    expect(h.loader.installedImageId).toBe(IMAGE_B);
  });

  it("caps the published rows at 64 and still reports the true total", async () => {
    const keys = Array.from({ length: 65 }, (_, index) => `k${index}`);
    const row = probe("row");
    const h = harness((client, sites) => {
      client._$define(ROW, row.body(client));
      client._$define(APP, () =>
        createComponent(client._$at(For, sites.s5!, "for") as Component, {
          each: keys,
          keyed: (item: string) => item,
          children: () =>
            createComponent(client._$at(client._$ref(ROW), sites.s6!, "site") as Component, {}),
        }),
      );
    });
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [
            origin({
              slot: ROW,
              id: "o0",
              at: address("Row", "s1"),
              transferable: false,
            }),
          ],
          links: [link(APP, "s5", "for", BODY), link(APP, "s6", "site", BODY)],
        }),
      }),
    );
    handle.commit();
    flush();

    expect(handle.continuity()).toMatchObject({
      transferred: 0,
      totalResets: 65,
      truncated: true,
    });
    expect(codes(h.reports)).toEqual(["KST_SIGNAL_STATE_REINITIALIZED"]);
    const params = h.reports[0]!.params as Record<string, unknown>;
    expect(params.totalResets).toBe("65");
    // `listed` is published beside `totalResets` so a capped list reads as a cap rather than a
    // list that is short for no visible reason.
    expect(params.listed).toBe("64");
    expect(params.truncated).toBe("true");
    expect(params.resets).toHaveLength(64);
    expect(new Set(params.resets as readonly string[])).toEqual(
      new Set([`${MODULE}#Row/s1|kind-incompatible`]),
    );
    expect(h.loader.installedImageId).toBe(IMAGE_B);
  });
});

// ---------------------------------------------------------------------------
// A failed ordinary patch stays in THIS document
// ---------------------------------------------------------------------------

describe("a failed ordinary patch", () => {
  it("leaves every unaffected owner live, reports halted, and never reloads or retries", async () => {
    const left = editor("left");
    const right = editor("right");
    const reload = exactReloadSpy();
    const h = harness(
      (client, sites) => {
        client._$define(ROW, left.body(client));
        client._$define(PANEL, right.body(client, { slot: PANEL, originId: "o1" }));
        client._$define(APP, () => [
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
          createComponent(client._$at(client._$ref(PANEL), sites.s3!, "site") as Component, {}),
        ]);
      },
      {
        exactReload: reload.port,
        initialSignalPlan: coldInventory(
          { slot: ROW, id: "o0", name: "Row" },
          { slot: PANEL, id: "o1", name: "Panel" },
        ),
      },
    );
    const rightInput = h.host.querySelector(".right-input") as HTMLInputElement;
    keystroke(rightInput);
    const rightPair = right.pairs[0];
    const rightOwner = right.owners[0];
    const rightHost = h.host.querySelector(".right");
    const effectsBefore = right.effectRuns.length;
    right.take();
    left.take();

    const bad = delta(ROW, hash("b"));
    h.modules.set(
      bad.url,
      moduleFor(ROW, () => {
        throw new Error("reveal-boom");
      }),
    );
    const result = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [bad],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    });
    flush();

    // The honest report: nothing was restored and nothing claims otherwise.
    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") throw new Error("unreachable");
    expect(result.recovery.outcome).toEqual({
      kind: "halted",
      reason: "restoration-not-built",
      haltCode: "KST_ACTIVATION_TRANSACTION_FAILED",
    });
    expect(result.recovery.remaining).toEqual({
      entries: [],
      totalKnown: 0,
      totalPossible: 0,
      truncated: false,
    });

    // STILL IN THIS DOCUMENT: no reload was requested and no reload seam was touched at all.
    expect(reload.calls).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(h.loader.failedSuccessorId).toBe(IMAGE_B);
    // AND NO RETRY: the loader imported the failing delta exactly once and stopped.
    expect(h.imports).toEqual([bad.url]);

    // Every unaffected owner and managed resource is live: same pair, same owner, same host,
    // nothing disposed, and the sibling's own handler still drives its own subscription once.
    expect(right.pairs).toHaveLength(1);
    expect(right.pairs[0]).toBe(rightPair);
    expect(right.owners[0]).toBe(rightOwner);
    expect(right.disposals()).toBe(0);
    expect(h.host.querySelector(".right")).toBe(rightHost);
    keystroke(rightInput);
    expect(right.handlerCalls()).toBe(2);
    expect(right.effectRuns).toHaveLength(effectsBefore + 1);
    expect(texts(h.host, ".right-text")).toEqual(["right-2"]);

    // And the next accept converges. It is a covering retry over the failed image, so every
    // origin resets: see "a covering retry over a failed successor" for why.
    h.reports.length = 0;
    const fixed = delta(ROW, hash("c"));
    h.modules.set(fixed.url, moduleFor(ROW, left.body(h.client, { mark: "v3" })));
    const next = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_B,
        deltas: [fixed],
        signalPlan: plan({
          imageId: IMAGE_C,
          predecessorImageId: IMAGE_B,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    });
    flush();
    expect(next.kind).toBe("installed");
    expect(h.loader.installedImageId).toBe(IMAGE_C);
    expect(reload.calls).toEqual([]);
    expect(h.host.querySelector(".left")?.getAttribute("data-mark")).toBe("v3");
  });

  it("halts on an endpoint-binding contradiction with the predecessor still installed", async () => {
    // The representative in-reveal `KST_SIGNAL_INSTALLATION_INCONSISTENT`: the plan calls an endpoint `transferable` that is not
    // a plain signal state. The disposition for a contradiction found during the reveal is halt,
    // and the ORIGINATING code must survive the transaction's restore — `KST_ACTIVATION_TRANSACTION_FAILED` alone would tell
    // the authoring model a generic structural failure happened.
    const reload = exactReloadSpy();
    const row = probe("row");
    const h = harness(
      (client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
        );
      },
      { exactReload: reload.port },
    );
    row.set[0]!("milk");
    flush();
    row.take();

    const d = delta(ROW, hash("b"));
    h.modules.set(
      d.url,
      moduleFor(ROW, () => {
        const [source] = createSignal("");
        // Not a plain signal pair: a computed read paired with a write that does nothing.
        h.client._$origin(ROW, "o0", [() => source(), () => undefined]);
        return <i class="row">{source()}</i>;
      }),
    );
    const result = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
      }),
    });
    flush();

    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") throw new Error("unreachable");
    expect(result.recovery.outcome).toEqual({
      kind: "halted",
      reason: "restoration-not-built",
      haltCode: "KST_SIGNAL_INSTALLATION_INCONSISTENT",
    });
    const contradiction = result.diagnostics.find(
      (diagnostic) => diagnostic.code === "KST_SIGNAL_INSTALLATION_INCONSISTENT",
    );
    expect(contradiction).toMatchObject({
      code: "KST_SIGNAL_INSTALLATION_INCONSISTENT",
      fault: "system",
      repairId: "report-system-fault",
      params: { kind: "endpoint-binding" },
    });
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(reload.calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The document boundary
// ---------------------------------------------------------------------------
//
// Which decisions reach exact reload is settled elsewhere: the library-hash change in
// `native-exact-reload.test.ts` ("routes a library-hash patch through the exact port and does not
// call bare reload") and the module-history cost/budget decision in `patch-loader.test.ts`
// ("prepares one exact replacement with the identity capsule before importing any delta"). What is
// proved here is the other half — that the continuity outcomes never select it, and that when a
// reload IS selected the capsule carries identity only.

describe("the exact-reload boundary", () => {
  it("is never selected by a reset, an ambiguity or a contradiction, and still works after", async () => {
    const row = probe("row");
    const reload = exactReloadSpy();
    const h = harness(
      (client, sites) => {
        client._$define(ROW, row.body(client));
        client._$define(PANEL, ((props: { children?: JSX.Element }) => (
          <div class="panel">
            <i class="first">{props.children}</i>
          </div>
        )) as unknown as () => unknown);
        client._$define(APP, () =>
          createComponent(client._$at(client._$ref(PANEL), sites.s1!, "site") as Component, {
            get children() {
              return createComponent(
                client._$at(client._$ref(ROW), sites.s2!, "site") as Component,
                {},
              );
            },
          }),
        );
      },
      { exactReload: reload.port },
    );
    row.set[0]!("milk");
    flush();
    row.take();

    // 1 — an ordinary reset.
    const reset = delta(ROW, hash("b"));
    h.modules.set(reset.url, moduleFor(ROW, row.body(h.client, { mark: "v2" })));
    const first = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [reset],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [
            origin({
              slot: ROW,
              id: "o0",
              at: address("Row", "s1"),
              transferable: false,
            }),
          ],
          links: [link(APP, "s1", "site", BODY), link(APP, "s2", "site", passedChildren(true))],
        }),
      }),
    );
    first.commit();
    flush();
    expect(first.continuity()).toMatchObject({ totalResets: 1 });
    expect(reload.calls).toEqual([]);

    // 2 — an ambiguity.
    const ambiguous = delta(ROW, hash("c"));
    h.modules.set(ambiguous.url, moduleFor(ROW, row.body(h.client, { mark: "v3" })));
    const second = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_C,
        predecessorImageId: IMAGE_B,
        deltas: [ambiguous],
        signalPlan: plan({
          imageId: IMAGE_C,
          predecessorImageId: IMAGE_B,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          links: [link(APP, "s1", "site", BODY), link(APP, "s2", "site", passedChildren(false))],
        }),
      }),
    );
    second.commit();
    flush();
    expect(second.continuity()).toMatchObject({ totalResets: 1, transferred: 0 });
    expect(reload.calls).toEqual([]);

    // 3 — a single-shot contradiction: the successor `Panel` reads `props.children` twice although the
    // plan says once. It lands with one contradiction and no reload.
    row.set.at(-1)!("eggs");
    flush();
    row.take();
    const twin = delta(PANEL, hash("d"));
    h.modules.set(
      twin.url,
      moduleFor(PANEL, (props: { children?: JSX.Element }) => (
        <div class="panel">
          <i class="first">{props.children}</i>
          <b class="second">{props.children}</b>
        </div>
      )),
    );
    const third = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_D,
        predecessorImageId: IMAGE_C,
        deltas: [twin],
        signalPlan: plan({
          imageId: IMAGE_D,
          predecessorImageId: IMAGE_C,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          links: [link(APP, "s1", "site", BODY), link(APP, "s2", "site", passedChildren(true))],
        }),
      }),
    );
    third.commit();
    flush();
    expect(third.continuity()).toMatchObject({ contradictions: 1 });
    expect(reload.calls).toEqual([]);
    expect(h.loader.installedImageId).toBe(IMAGE_D);

    // THE PORT WAS WIRED ALL ALONG: a library-hash change in the same document reaches it.
    const later = delta(ROW, hash("e"));
    h.modules.set(later.url, moduleFor(ROW, row.body(h.client, { mark: "v5" })));
    await applyReservedPatch(
      h.loader,
      manifest({
        imageId: asReleaseImageId(hash("7")),
        predecessorImageId: IMAGE_D,
        deltas: [later],
        signalPlan: plan({
          imageId: asReleaseImageId(hash("7")),
          predecessorImageId: IMAGE_D,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
          links: [link(APP, "s1", "site", BODY), link(APP, "s2", "site", passedChildren(true))],
        }),
        libraryHash: hash("8"),
      }),
    );
    expect(reload.calls).toEqual(["resolve", "prepare", "replace"]);
  });

  it("carries identity only and never consumes the live-origin index", async () => {
    const left = probe("left");
    const rightProbe = probe("right");
    const reload = exactReloadSpy();
    const h = harness(
      (client, sites) => {
        client._$define(ROW, left.body(client));
        client._$define(PANEL, rightProbe.body(client, { slot: PANEL, originId: "o1" }));
        client._$define(APP, () => [
          createComponent(client._$at(client._$ref(ROW), sites.s1!, "site") as Component, {}),
          createComponent(client._$at(client._$ref(PANEL), sites.s3!, "site") as Component, {}),
        ]);
      },
      {
        exactReload: reload.port,
        initialSignalPlan: coldInventory(
          { slot: ROW, id: "o0", name: "Row" },
          { slot: PANEL, id: "o1", name: "Panel" },
        ),
      },
    );
    // Two distinctive live values. If any of them is serialized, the assertions below say so.
    left.set[0]!("milk-draft");
    rightProbe.set[0]!("eggs-draft");
    flush();
    left.take();
    rightProbe.take();

    const indexBefore = new Map(
      [...liveSignalOrigins(h.client)].map(([key, live]) => [key, [...live]] as const),
    );
    expect(indexBefore.size).toBe(2);

    const d = delta(ROW, hash("b"));
    h.modules.set(d.url, moduleFor(ROW, left.body(h.client, { mark: "v2" })));
    const handle = await applyReservedPatch(
      h.loader,
      manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas: [d],
        signalPlan: plan({
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          origins: [origin({ slot: ROW, id: "o0", at: address("Row", "s1") })],
        }),
        // A library this document never evaluated: the one decision that reaches exact reload.
        libraryHash: hash("8"),
      }),
    );

    expect(handle).toMatchObject({ replacementRequested: true, refused: true });
    expect(reload.calls).toEqual(["resolve", "prepare", "replace"]);
    // No delta was even fetched, so no successor body ran and no attempt was opened.
    expect(h.imports).toEqual([]);
    expect(left.take()).toEqual([]);
    expect(rightProbe.take()).toEqual([]);

    // IDENTITY ONLY. The exact members, and nothing that could be a carried value.
    expect(reload.capsules).toHaveLength(1);
    expect(reload.capsules[0]).toEqual({
      projectId: "reload:s1-runtime",
      predecessorImageId: IMAGE_A,
      continuityPolicyId: RELOAD_CONTINUITY_POLICY_ID,
      lineage: {
        installedImageId: IMAGE_A,
        failedSuccessorId: null,
        failedSlots: [],
        lastObservedImageId: IMAGE_A,
      },
    });
    const serialized = JSON.stringify(reload.capsules[0]);
    expect(serialized).not.toContain("milk-draft");
    expect(serialized).not.toContain("eggs-draft");
    expect(serialized).not.toContain("o0");
    expect(serialized).not.toContain(ROW);

    // The live-origin index was neither consumed nor cleared: same keys, same entry objects.
    const indexAfter = new Map(
      [...liveSignalOrigins(h.client)].map(([key, live]) => [key, [...live]] as const),
    );
    expect([...indexAfter.keys()]).toEqual([...indexBefore.keys()]);
    for (const [key, entries] of indexBefore) {
      const after = indexAfter.get(key) ?? [];
      expect(after).toHaveLength(entries.length);
      for (let index = 0; index < entries.length; index += 1) {
        expect(after[index]).toBe(entries[index]);
      }
    }
    // And the predecessor is still the installed image with its own plan.
    expect(h.loader.installedImageId).toBe(IMAGE_A);
    expect(texts(h.host, ".left")).toEqual(["milk-draft"]);
    expect(texts(h.host, ".right")).toEqual(["eggs-draft"]);
  });
});

// ---------------------------------------------------------------------------

// A context provider kept at its site would serve its first `value` for ever (BUGS #6617), so a
// re-run that passes another value mounts a new provider and its children again. That restarts
// their state, and the install reports it as a non-blocking KST_CLIENT_STATE_RESET row per
// provider.
describe("a context provider a reveal remounts", () => {
  const Desk = createContext<string>("none");
  const consumer = () => <b class="desk">{useContext(Desk)}</b>;
  const placeAt = (client: ClientExecutionContext, sites: SiteTable, value: string) => () =>
    ["s1", "s3"].map((id) =>
      createComponent(client._$at(Desk as never, sites[id]!, "site") as Component, {
        value: `${value}-${id}`,
        get children() {
          return createComponent(
            client._$at(client._$ref(ROW), sites[id === "s1" ? "s2" : "s5"]!, "site") as Component,
            {},
          );
        },
      }),
    );
  const install = async (h: Harness, value: string, row?: () => unknown) => {
    const deltas = [delta(APP, hash("b"))];
    h.modules.set(deltas[0]!.url, moduleFor(APP, placeAt(h.client, h.sites, value)));
    if (row !== undefined) {
      deltas.push(delta(ROW, hash("c")));
      h.modules.set(deltas[1]!.url, moduleFor(ROW, row));
    }
    const result = await installClientPatch(h.loader, {
      revision: 1,
      manifest: manifest({
        imageId: IMAGE_B,
        predecessorImageId: IMAGE_A,
        deltas,
        signalPlan: plan({ imageId: IMAGE_B, predecessorImageId: IMAGE_A, origins: [] }),
      }),
    });
    flush();
    return result;
  };
  const mountDesk = () =>
    harness((client, sites) => {
      client._$define(ROW, consumer);
      client._$define(APP, placeAt(client, sites, "one"));
    });

  it("reports each provider that took another value, and still installs", async () => {
    const h = mountDesk();
    expect(texts(h.host, ".desk")).toEqual(["one-s1", "one-s3"]);

    const result = await install(h, "two");

    expect(result.kind).toBe("installed");
    expect(texts(h.host, ".desk")).toEqual(["two-s1", "two-s3"]);
    expect(h.reports).toEqual(
      ["s1", "s3"].map((site, index) => ({
        code: "KST_CLIENT_STATE_RESET",
        fault: "user",
        repairId: "inspect-state-reset",
        params: {
          declaration: "App",
          primitive: "context-provider",
          index,
          derived: false,
          site,
        },
      })),
    );
  });

  it("reports nothing when the providers keep their values", async () => {
    const h = mountDesk();

    const result = await install(h, "one");

    expect(result.kind).toBe("installed");
    expect(texts(h.host, ".desk")).toEqual(["one-s1", "one-s3"]);
    expect(codes(h.reports)).not.toContain("KST_CLIENT_STATE_RESET");
  });

  it("reports nothing for a failed reveal and its rollback", async () => {
    const h = mountDesk();

    const result = await install(h, "two", () => {
      throw new Error("reveal-boom");
    });

    expect(result.kind).toBe("failed");
    expect(texts(h.host, ".desk")).toEqual(["one-s1", "one-s3"]);
    expect(codes(h.reports)).not.toContain("KST_CLIENT_STATE_RESET");
  });
});
