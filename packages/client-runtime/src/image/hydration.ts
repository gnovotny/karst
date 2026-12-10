// Whole-root native hydration of the first cold root, exactly once per document
// (`docs/specs/client-delivery.md#server-rendering`).
//
// THREE JOBS, ALL SCOPED TO ONE HYDRATING COLD STORE, ONCE PER DOCUMENT.
//
// 1. Lowering parity. The server render lowers the plan's client-only declarations to native
//    `clientOnly` and its derived regions to native `Loading`. Both allocate hydration ids, so the
//    browser must insert the same two primitives at the same positions or every later key misses
//    (a server-only `Loading` misses every key below the root; a server-only `clientOnly`
//    makes the component and its following siblings mis-hydrate). The lowering is installed at the
//    cold module's `_$at` seam, and each render decides whether to apply it: only while native
//    hydration is claiming server nodes there. Anything rendered after that (a `Show` flipping on,
//    a failed server fragment rendering fresh, a remount) renders exactly as after a cold CSR boot,
//    and successor delta bodies receive the real store.
//
// 2. Mismatch detection. Solid's production `getNextElement` clones a detached node on a key miss
//    and reports nothing; the original server node stays in the document, so node-identity checks
//    pass while the page is dead. Two independent witnesses fail the outcome: a server key still in
//    `sharedConfig.registry` when native hydration ends (a server node nothing adopted), and a
//    template factory called while claiming (a client node that found no server node; counted by
//    `web-backend.ts`'s `getNextElement`).
//
//    A progressive response streams the document, so the check runs twice. The ROOT outcome is read
//    the moment the root claim completes (after any lazy-module preload): misses so far, and server
//    keys left unclaimed outside every streamed boundary (its keys are claimed when its fragment
//    resumes). The FULL outcome is read at native hydration end, which a held boundary (kernel
//    `_$HY.fr.hold`) no longer blocks: every key left unclaimed outside held boundaries, and every
//    miss.
//
// 3. Failed-fragment recovery. A server async section that rejected ships Solid's failed-fragment
//    marker and `_$HY.r["<id>_fr"]` settles rejected (`s === 2`); so does a section Solid's
//    truncation sweep failed after a deadline witness. Detection is lazy because a streamed
//    rejection can arrive after `hydrate` returned: every boundary created while claiming keeps its
//    own peeked id, and when its content renders the record decides whether this is a fresh render
//    of a failed fragment. A probe inside that content then confirms when it has settled. A fresh
//    render that fails again never confirms. `failedBoundaries` is final at hydration end.
//    LIMIT (for recovery reports): only boundaries this module creates or sees are probed - derived-region
//    `Loading`s and authored `<Loading>` reached through an `_$at` site. A failed boundary created
//    inside library code (an ecosystem component's own `Loading`) is listed in `failedBoundaries`
//    but never probed, so its `recovered(id)` stays pending. The caller must bound the wait.
//
// 4. Held sections stay held: a refused page never renders a held section in the browser.
//    The kernel holds a refused or incomplete document's pending
//    sections by hydration id, but a boundary re-created later (an ancestor `Show` toggled) takes a
//    fresh id. Each streamed boundary created while claiming is therefore also recorded under its
//    plan region occurrence, and a later render of that occurrence shows its fallback while any of
//    its declarations is unsettled: until the decision, and for good once one is held.
//    LIMIT: as in 3, only boundaries reached through an `_$at` site are recorded.

import { createComponent, createSignal, getOwner, Loading, Show, type Component } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import { installedPageObservation } from "../page-observation";
import { workMark } from "@karst/crypto/work";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import { peekNextChildId } from "solid-js/signals";
import { clientOnly } from "@solidjs/web";
import type {
  ClientHydrationOutcomeV1,
  ClientHydrationRootOutcomeV1,
  ClientRevisionHydrationV1,
  SiteRecord,
  SlotId,
} from "@karst/atlas";

import type { ForRetentionDescriptor } from "../image-shared/for-retention";
import { beginDocumentHydration, endDocumentHydration } from "./document-hydration";
import { ClientExecutionError } from "./faults";
import { probeHydrationRecovery } from "./hydration-recovery";
import { noteRouterHydration } from "./managed-query-read";
import type { ClientModuleExecutionContext } from "./install";
import { KST_HYDRATION_FAILED } from "./patch-codes";
import { slotOfSiteRecord } from "./sites";
import { hydrationClaiming, observeHydrationMisses } from "./web-backend";

type HydrationRecords = Record<string, unknown>;

/**
 * Solid replays a hydrated memo under `subFetch`, which swaps the global `Promise` for an inert
 * mock; a region's settle wait may be created there.
 */
const NativePromise = Promise;

/**
 * One hydration per document. The server nodes can be adopted once; a second `hydrate` over the
 * same mount (a retry after a rolled-back mismatch, a second boot door) would claim nothing and
 * clone everything. Set when a session actually starts native `hydrate`.
 */
let documentHydrationStarted = false;

/** The live `_$HY.r`; `open` refuses a document whose hydration already ended. */
function hydrationRecords(open = false): HydrationRecords | undefined {
  const hy = (globalThis as { _$HY?: { r?: unknown; done?: unknown } })._$HY;
  if (hy === null || typeof hy !== "object" || (open && hy.done === true)) return undefined;
  const records = hy.r;
  return records !== null && typeof records === "object"
    ? (records as HydrationRecords)
    : undefined;
}

/** A streamed boundary's `<id>_fr` settle mark: 1 resolved, 2 rejected, 3 held; else pending. */
function fragmentState(records: HydrationRecords | undefined, id: string): unknown {
  const record = records?.[`${id}_fr`];
  return record !== null && typeof record === "object" ? (record as { s?: unknown }).s : undefined;
}

/** Streamed boundary ids of this render; with `state`, only those whose settle mark is `state`. */
function fragmentsOf(renderId: string, state?: number): readonly string[] {
  const records = hydrationRecords();
  if (records === undefined) return Object.freeze([]);
  const ids: string[] = [];
  for (const key of Object.keys(records)) {
    if (key.length <= 3 || !key.endsWith("_fr") || !key.startsWith(renderId)) continue;
    const id = key.slice(0, -3);
    if (state === undefined || fragmentState(records, id) === state) ids.push(id);
  }
  return Object.freeze(ids.sort());
}

/**
 * Boundary ids whose server fragment failed: `_$HY.r` keys `<id>_fr` settled rejected (`s === 2`,
 * seroval's settled-rejected mark, or Solid's truncation sweep). Final once hydration ended.
 */
export function failedHydrationBoundaries(renderId: string): readonly string[] {
  return fragmentsOf(renderId, 2);
}

/** A `<id>_fr` declaration that settled resolved (1) or rejected (2); pending or held (3) is not. */
function recordSettled(record: object): boolean {
  const state = (record as { s?: unknown }).s;
  return state === 1 || state === 2;
}

/** Server keys still in the claim registry, except those inside one of `boundaries`. */
function unclaimedOutside(registry: Map<string, unknown>, boundaries: readonly string[]): string[] {
  return [...registry.keys()].filter((key) => !boundaries.some((id) => key.startsWith(id))).sort();
}

export interface HydrationSession {
  /** The module client the cold initializer receives instead of the plain one. */
  lower(client: ClientModuleExecutionContext): ClientModuleExecutionContext;
  /**
   * Run native `hydrate` once: `mount` receives fresh `hydrate` options (`hydrate` writes into
   * them) and must call `hydrate` with them. Marks the document hydrated, counts key misses,
   * and settles `rootOutcome` after the root claim (synchronously without lazy assets). If `mount`
   * throws, the document's hydration ends as failed (client-only content never waits on it) and
   * the throw propagates; the outcomes then stay unsettled.
   */
  hydrate<T>(mount: (options: { renderId: string }) => T): T;
  /** The root pass; a permanent reactive halt rejects with its exact terminal value. */
  readonly rootOutcome: Promise<ClientHydrationRootOutcomeV1>;
  /** Native hydration end: every streamed boundary resumed, failed or was held. */
  readonly outcome: Promise<ClientHydrationOutcomeV1>;
}

function refusal(message: string, params: Record<string, string | number>): ClientExecutionError {
  return new ClientExecutionError(
    KST_HYDRATION_FAILED,
    message,
    "system",
    params,
    "report-system-fault",
  );
}

/**
 * Open the hydration of one cold root. Throws KST_HYDRATION_FAILED before any authored code runs when the
 * document carries no live hydration records (`no-hydration-document`: `_$HY` absent or already
 * done; native `hydrate` would otherwise throw untyped or silently render over the server nodes),
 * or when this document already started a hydration (`hydration-already-started`).
 */
export function openHydrationSession(input: ClientRevisionHydrationV1): HydrationSession {
  const renderId = input.renderId;
  if (documentHydrationStarted) {
    throw refusal("this document's server nodes were already hydrated once", {
      reason: "hydration-already-started",
      renderId,
    });
  }
  if (hydrationRecords(true) === undefined) {
    throw refusal("document carries no live hydration records", {
      reason: "no-hydration-document",
      renderId,
    });
  }
  const clientOnlySlots = new Set<string>(input.clientOnlySlots);
  const derived = new Set<string>(
    input.derivedRegions.map((row) => `${row.declarationSlot}\u0000${row.siteId}`),
  );
  const recoveries = new Map<string, { promise: Promise<void>; resolve: () => void }>();
  const recovery = (id: string): { promise: Promise<void>; resolve: () => void } => {
    let entry = recoveries.get(id);
    if (entry === undefined) {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      recoveries.set(id, (entry = { promise, resolve }));
    }
    return entry;
  };

  /**
   * The id of the `Loading` boundary the caller is about to create while claiming. Solid's
   * hydrating boundary takes exactly `peekNextChildId` of its creating owner, so this is that
   * boundary's own id - never an ancestor's, so a nested boundary's settle cannot confirm an outer
   * failed boundary.
   */
  function boundaryNext(): string | undefined {
    const owner = getOwner();
    if (owner === null || owner.id == null) return undefined;
    return peekNextChildId(owner);
  }

  /**
   * The boundary's content is rendering. Only a failed fragment's content renders after its record
   * settled rejected, and it renders fresh: no hydration claims, so the probe's own owner cannot
   * shift a key. Confirm once that content has settled. `onSettled` under the content waits for
   * every async read below it; a contained error marks that retry failed even when its fallback
   * settles. (A render effect over the content value is not enough: a component returns
   * its element before its own async reads settle.)
   */
  function probed(boundary: string, read: () => unknown): unknown {
    if (fragmentState(hydrationRecords(), boundary) === 2) {
      return probeHydrationRecovery(read, () => recovery(boundary).resolve());
    }
    return read();
  }

  /**
   * Plan region occurrence (`slot\0siteId`) -> the `<id>_fr` declarations of the streamed
   * boundaries claimed there. A re-created boundary (an ancestor `Show` toggled, a list row
   * re-added) takes a fresh hydration id that no declaration names, so a section held by id alone
   * would render its content in the browser after all. Keyed by region, every later
   * occurrence waits while any claimed declaration of its region is unsettled, and forever once
   * one is held (a held declaration never settles).
   */
  const regionDeclarations = new Map<string, object[]>();
  function claimRegion(region: string, boundary: string | undefined): void {
    if (boundary === undefined) return;
    const record = hydrationRecords()?.[`${boundary}_fr`];
    if (record === null || typeof record !== "object") return;
    let declarations = regionDeclarations.get(region);
    if (declarations === undefined) regionDeclarations.set(region, (declarations = []));
    declarations.push(record);
  }

  /**
   * A later occurrence of a region with an unsettled claimed declaration: its fallback (an
   * authored `Loading`'s own, none for a derived region) until every one settled resolved or
   * rejected. A held one never settles, so the content never renders and none of its browser code
   * runs. Once settled, the content renders as after a cold CSR boot (a rejected one is the browser's
   * fresh recovery render).
   */
  function afterSettle(
    unsettled: readonly object[],
    fallback: () => unknown,
    content: () => unknown,
  ): unknown {
    const [settled, setSettled] = createSignal(false);
    void NativePromise.allSettled(unsettled as readonly PromiseLike<unknown>[]).then(() => {
      if (unsettled.every(recordSettled)) setSettled(true);
    });
    return createComponent(Show, {
      get when() {
        return settled();
      },
      get fallback() {
        return fallback();
      },
      get children() {
        return content();
      },
    } as never);
  }

  function probedLoadingProps(props: unknown, boundary: string): unknown {
    if (props === null || typeof props !== "object") return props;
    const children = Object.getOwnPropertyDescriptor(props, "children");
    if (children === undefined) return props;
    const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(props));
    Object.defineProperty(copy, "children", {
      configurable: true,
      enumerable: children.enumerable ?? true,
      get: () =>
        probed(boundary, () =>
          children.get === undefined ? children.value : Reflect.apply(children.get, props, []),
        ),
    });
    return copy;
  }

  let missed = 0;
  // A boundary whose lazy module failed to preload left its server nodes unclaimed (kernel
  // `refuseBoundaryAssets`); the full outcome refuses rather than reporting a client render.
  let boundaryAssetsRefused = false;
  let resolveOutcome!: (outcome: ClientHydrationOutcomeV1) => void;
  const outcome = new Promise<ClientHydrationOutcomeV1>((resolve) => {
    resolveOutcome = resolve;
  });
  // Client-only content (`client-only.ts`) waits for this full outcome, never the root pass: a
  // streamed boundary may still be claiming after `hydrate` returned.
  const settle = (result: ClientHydrationOutcomeV1): void => {
    endDocumentHydration(result.ok);
    resolveOutcome(result);
  };
  let settleRoot!: (outcome: ClientHydrationRootOutcomeV1) => void;
  let rejectRoot!: (error: unknown) => void;
  const rootOutcome = new Promise<ClientHydrationRootOutcomeV1>((resolve, reject) => {
    settleRoot = resolve;
    rejectRoot = reject;
  });
  // A permanent halt rejects the root claim. Keep it observed even when a terminal host stops
  // consuming the handle; consumers still receive this exact rejected promise.
  void rootOutcome.catch(() => {});
  const mismatch = (unclaimed: readonly string[]) =>
    Object.freeze({
      ok: false as const,
      diagnostic: diagnosticOf(
        refusal(
          `native hydration left ${unclaimed.length} server-rendered node(s) unclaimed and ` +
            `cloned ${missed} node(s) that found no server node`,
          {
            reason: unclaimed.length !== 0 ? "unclaimed-server-nodes" : "missed-server-nodes",
            renderId,
            unclaimed: unclaimed.length,
            missed,
            ...(unclaimed.length === 0 ? {} : { firstKey: unclaimed[0]! }),
          },
        ),
      ),
    });

  /** After native root claiming finishes; a deferred module preload has completed by this point. */
  function mounted(): void {
    const registry = sharedConfig.registry as Map<string, unknown> | undefined;
    const end = sharedConfig.onHydrationEnd;
    if (registry === undefined || end === undefined) {
      observeHydrationMisses(undefined);
      const failure = Object.freeze({
        ok: false as const,
        diagnostic: diagnosticOf(
          refusal("native hydration did not open a claim registry", {
            reason: "no-hydration-document",
            renderId,
          }),
        ),
      });
      settleRoot(failure);
      settle(failure);
      return;
    }
    // The root pass. A streamed boundary's own keys (fragment content swapped in before or after
    // this pass) are claimed when it resumes, so they are judged at hydration end instead.
    const rootUnclaimed = unclaimedOutside(registry, fragmentsOf(renderId));
    settleRoot(
      rootUnclaimed.length !== 0 || missed !== 0
        ? mismatch(rootUnclaimed)
        : Object.freeze({ ok: true as const }),
    );
    // Solid clears the registry on a timer after the end callbacks run, so it is read here.
    end(() => {
      observeHydrationMisses(undefined);
      if (boundaryAssetsRefused) {
        settle(
          failureOf(
            "a Loading boundary's lazy module failed to load; its server nodes were left unclaimed",
            "lazy-module-preload-or-claim-failed",
          ),
        );
        return;
      }
      // A held boundary never claims its keys (a fragment cut between its swap and its
      // declaration's settle); its bootstrap is classified incomplete or refused on its own.
      const unclaimed = unclaimedOutside(registry, fragmentsOf(renderId, 3));
      if (unclaimed.length !== 0 || missed !== 0) {
        settle(mismatch(unclaimed));
        return;
      }
      const failedBoundaries = failedHydrationBoundaries(renderId);
      const failed = new Set(failedBoundaries);
      settle(
        Object.freeze({
          ok: true,
          failedBoundaries,
          recovered(boundary: string): Promise<void> {
            if (!failed.has(boundary)) {
              return Promise.reject(new TypeError(`not a failed hydration boundary: ${boundary}`));
            }
            return recovery(boundary).promise;
          },
        }),
      );
    });
  }

  return Object.freeze({
    lower(client: ClientModuleExecutionContext): ClientModuleExecutionContext {
      const refSlots = new WeakMap<object, SlotId>();
      const _$ref: ClientModuleExecutionContext["_$ref"] = (id, mode) => {
        // A direct call, a load read or a module-scope JSX head (`"use"`) is not an `_$at`
        // placement: it has no region to lower.
        if (mode !== undefined) return client._$ref(id, mode);
        const ref = client._$ref(id);
        refSlots.set(ref, id);
        return ref;
      };
      const _$at = (<P>(
        component: (props: P) => unknown,
        site: SiteRecord,
        kind: "site" | "show" | "for" | "index",
        retention?: ForRetentionDescriptor | false,
      ): ((props: P) => unknown) => {
        const real = client._$at(component, site, kind, retention) as Component<
          Record<string, unknown>
        >;
        const slot = typeof component === "function" ? refSlots.get(component) : undefined;
        const lazyClientOnly =
          slot !== undefined && clientOnlySlots.has(slot)
            ? (clientOnly(() => Promise.resolve({ default: real })) as Component<
                Record<string, unknown>
              >)
            : undefined;
        const authoredLoading = component === (Loading as unknown);
        return (props: P) => {
          // `_$at` may run at module registration, before this declaration's `_$sites`, so the
          // occurrence is resolved when the wrapper renders, not when `_$at` is called.
          const regionOf = (): string | undefined => {
            const owner = slotOfSiteRecord(site);
            return owner === undefined ? undefined : `${owner}\u0000${site.id}`;
          };
          // Decided per render: the server lowered this occurrence only where it rendered it, and
          // only a render that native hydration is claiming corresponds to that server output.
          if (!hydrationClaiming()) {
            const plain = () => createComponent(real, props as Record<string, unknown>);
            const region = regionDeclarations.size === 0 ? undefined : regionOf();
            const unsettled =
              region === undefined
                ? []
                : (regionDeclarations.get(region) ?? []).filter((record) => !recordSettled(record));
            if (unsettled.length === 0) return plain();
            return afterSettle(
              unsettled,
              () =>
                authoredLoading
                  ? (props as { readonly fallback?: unknown } | null | undefined)?.fallback
                  : undefined,
              plain,
            );
          }
          const inner = lazyClientOnly ?? real;
          const region = regionOf();
          if (region === undefined || !derived.has(region)) {
            const boundary = authoredLoading ? boundaryNext() : undefined;
            if (region !== undefined) claimRegion(region, boundary);
            const lowered = boundary === undefined ? props : probedLoadingProps(props, boundary);
            return createComponent(inner, lowered as Record<string, unknown>);
          }
          const boundary = boundaryNext();
          claimRegion(region, boundary);
          const content = () => createComponent(inner, props as Record<string, unknown>);
          return createComponent(Loading, {
            get children() {
              return (boundary === undefined ? content() : probed(boundary, content)) as never;
            },
          });
        };
      }) as ClientModuleExecutionContext["_$at"];
      return Object.freeze({ ...client, _$ref, _$at });
    },
    hydrate<T>(mount: (options: { renderId: string }) => T): T {
      // Server nodes are adopted before any claim; the store installed the page already.
      const evidence = input.observation;
      const page = evidence === undefined ? undefined : installedPageObservation();
      if (evidence !== undefined && page?.tracking === true) {
        page.serverDocument(
          document.body,
          evidence.attempt,
          Object.freeze({
            kind: "project",
            versionId: evidence.versionId,
            serverCursor: Object.freeze({ epoch: evidence.cursor.epoch, seq: evidence.cursor.seq }),
          }),
          (diagnostic) =>
            workMark("browser.observation-evidence-refused", {
              code: diagnostic.code,
              attempt: evidence.attempt,
            }),
        );
      }
      documentHydrationStarted = true;
      beginDocumentHydration();
      // Router adopts the payload's entries with no fetch, also for a read the capture never sees.
      noteRouterHydration();
      // One session per document, so the hook stays installed for the document.
      sharedConfig.refuseBoundaryAssets = () => {
        boundaryAssetsRefused = true;
      };
      observeHydrationMisses(() => {
        missed += 1;
      });
      let mountedRoot: T;
      try {
        mountedRoot = mount({ renderId });
      } catch (error) {
        observeHydrationMisses(undefined);
        endDocumentHydration(false);
        throw error;
      }
      const deferred = (mountedRoot as { readonly hydration?: Promise<boolean> } | null | undefined)
        ?.hydration;
      if (deferred === undefined) mounted();
      else
        void deferred.then(
          (claimed) => {
            if (claimed) mounted();
            else failed("hydration-cancelled");
          },
          (error: unknown) => {
            if (isPermanentReactiveHalt(error)) {
              observeHydrationMisses(undefined);
              rejectRoot(error);
              return;
            }
            failed("lazy-module-preload-or-claim-failed");
          },
        );
      return mountedRoot;
    },
    rootOutcome,
    outcome,
  });

  function failureOf(message: string, reason: string) {
    return Object.freeze({
      ok: false as const,
      diagnostic: diagnosticOf(refusal(message, { reason, renderId })),
    });
  }

  function failed(reason: string): void {
    observeHydrationMisses(undefined);
    const result = failureOf("native hydration did not complete its root claim", reason);
    settleRoot(result);
    settle(result);
  }
}

function diagnosticOf(error: ClientExecutionError) {
  return Object.freeze({
    code: error.code,
    fault: error.fault,
    message: error.message,
    params: error.params,
    repairId: error.repairId,
  });
}
