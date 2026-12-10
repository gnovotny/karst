import {
  createMemo,
  createRoot,
  createSlotNode,
  getOwner,
  isDisposed,
  latest as solidLatest,
  onCleanup,
  runWithOwner,
  slotAccessor,
  swapSlotBody,
  untrack,
  type SlotNode,
} from "solid-js";
import { createErrorBoundary } from "solid-js/internal";
import {
  bindIdentity,
  isLatestReadActive,
  isPermanentReactiveHalt,
  pullSlotNode,
  siteIdentity,
  unbindIdentity,
} from "solid-js/instrument";

import type { SiteTable, SlotId } from "@karst/atlas";
import {
  componentErrorFallback,
  componentErrorsMustPropagate,
  isClientInterpreterAbort,
  sinkPropagatedComponentError,
} from "../shared-client-adapter";
import {
  isManagedQueryFailure,
  isUnavailableReadFailure,
  serverCodeFaultOf,
} from "../execution-error";
import { unavailableReadFallback } from "../read-availability";
import { reportContainedComponentError } from "./unhandled-error";
import { failHydrationRecovery } from "./hydration-recovery";
import { isRetired } from "./owner-retired";

import {
  clearSlotFailing,
  isLoaderFailure,
  isModuleInitializationError,
  isNotReadyError,
  ClientExecutionError,
  publishClientDiagnostic,
  recordFault,
  wrapBody,
} from "./faults";
import {
  chainRootKey,
  currentChain,
  enterBodyChain,
  exitBodyChain,
  placedAtSite,
  rootMountKey,
  routeMountOf,
  startRootChain,
  withCallRoot,
} from "./chain";
import {
  bodyLevel,
  childRetentionEnabled,
  enterChildOwners,
  enterUnretainedChildOwners,
  exitChildOwners,
  isSolidContext,
  markClientSlotRef,
} from "./child-owner";
import {
  displaced,
  superseded,
  supersede,
  enterHostRender,
  enterUnretainedHostRender,
  exitHostRender,
  lastGoodHostForSlot,
  lastGoodHostsProtected,
  parentOrRetainedClaimant,
  rememberLastGoodHost,
} from "./stable-host";
import type { SiteBook, SiteRegistration } from "./sites";
import { KST_SITE_IDENTITY_CORRESPONDENCE_INVALID } from "./patch-codes";
import {
  isModuleScopeSlot,
  showSlotDefinitionMembers,
  unfinishedModuleScope,
} from "../image-shared/module-scope-slot";
import { compiledObservationOf } from "./compiled-observation";
import { writtenUseOf } from "../page-observation";
import { imageBoundaryKey } from "./solid-boundary";
import { HELM_ROOT_SLOT_NAME } from "../image-shared/module-execution";
import type { KernelBoundary } from "../claimant-boundary";
import {
  authoredErrorBoundaryEncloses,
  kernelBoundaryOf,
  markAutomaticErrorBoundary,
  setStructuralSystemErrorBoundary,
} from "../component-error-handoff";

export type RegistryEntry = {
  /** The exact admitted definition, before Karst adds its execution-fault boundary. */
  definition: unknown;
  body: unknown;
  /** Whether authored object results cross the reactive node through the renderer carrier. */
  retainComponentResult: boolean;
  sites: SiteTable;
  live: Set<SlotNode<unknown>>;
  removed: boolean;
  /**
   * Whether this tombstone's KST_STALE_SLOT_READ has already reached the diagnostic channel. One removal is
   * one fact, but a stale accessor is read once per reader and `latest()` evaluates its accessor
   * twice - the optimistic shadow, then the real read - so an undeduped publish handed the
   * authoring model the same repair several times for one declaration. `write` clears it, so a
   * re-added and re-removed declaration reports again.
   */
  tombstoneReported: boolean;
  /**
   * The agent preview that defined this slot (`definePreviewSlots`, its owner token), or the
   * successor it handed the slot to, while no release has: a patch adds it rather than writing it,
   * and the owner's end withdraws it. `write` clears it, so a release's reservation or landing owns
   * the slot from then on.
   */
  previewOwned?: object;
  /** A module scope owns one root and record at its existing slot identity. */
  scope?: {
    readonly read: () => unknown;
    readonly dispose: () => void;
    record?: object;
  };
};

export type RegistrySiteSnapshot = Readonly<{
  readonly table: SiteTable | undefined;
  readonly registration: SiteRegistration | undefined;
}>;

export type Registry = {
  readonly define: (id: SlotId, body: unknown) => void;
  readonly sites: (id: SlotId, table: SiteTable) => void;
  /** Transactional metadata write that does not schedule the current body. */
  readonly writeSites: (id: SlotId, table: SiteTable) => void;
  /**
   * The slot's component handle; with `"call"`, the function a direct call of the declaration
   * runs; with `"use"`, the handle of a module-scope unit's JSX head, whose calls are written uses
   * with no `_$at` site (`SlotPlacement.mount`). Each is one object per slot. With `"load"`, a
   * module scope's reference, or a reference that runs nothing when the scope does not exist yet.
   */
  readonly ref: (id: SlotId, mode?: "call" | "load" | "use") => (props: unknown) => unknown;
  /** Whether a load read asked to run this module scope before it existed. */
  readonly scopeAwaited: (id: SlotId) => boolean;
  /**
   * Re-run each slot node whose pass ended reading a module scope that threw, when these landed
   * slots replaced that scope. A component body reads its scope untracked, so nothing else does.
   */
  readonly retryScopeFailureReaders: (landed: readonly SlotId[]) => void;
  /**
   * Re-run each slot node whose automatic boundary shows its fallback. Its failure can come from
   * code outside its own declaration (an interpreted module scope its importer loads), so any
   * landing of code retries it; one that throws again reports and shows the fallback again.
   */
  readonly retryContainedFallbacks: () => void;
  /**
   * Set the active reveal's (or its rollback's) write and add module scopes, or `undefined` after
   * it, and return the set it replaces, for the caller to restore. A read of one recomputes its
   * slot node first, so an importer's successor reads its imports' successors, as ESM evaluates
   * imports before importers; a component or scope body reads a scope untracked, which otherwise
   * serves the value it held when the heap had not reached it yet.
   */
  readonly pullScopes: (ids: ReadonlySet<SlotId> | undefined) => ReadonlySet<SlotId> | undefined;
  readonly has: (id: SlotId) => boolean;
  /** Whether the slot is live and a release owns it: `has`, less a preview's own slots. */
  readonly released: (id: SlotId) => boolean;
  /** Whether any live (defined, not removed) slot belongs to the module at `path`. */
  readonly hasModule: (path: string) => boolean;
  /** Whether `node` is a client route level a Router mounted (`mountRouteLevel`). */
  readonly routeLevel: (node: object) => boolean;
  /**
   * The innermost live client route level: the owner of the page's mounted route component, below
   * its layouts. Undefined when the store mounts none. Read when a preview overlay is created
   * (`preview-overlay.ts`), for the Router value that owner's context holds.
   */
  readonly routeOwner: () => object | undefined;
  /**
   * Keep `node` on `body` when its entry's body changes, without scheduling it: a node that has
   * not been swapped runs its entry's current body whenever it next runs.
   */
  readonly pin: (node: object, body: unknown) => void;
  readonly get: (id: SlotId) => RegistryEntry | undefined;
  readonly definition: (id: SlotId) => unknown;
  readonly snapshotSites: (id: SlotId) => RegistrySiteSnapshot;
  readonly restoreSites: (id: SlotId, snapshot: RegistrySiteSnapshot) => void;
  readonly write: (
    id: SlotId,
    body: unknown,
    removed?: boolean,
    retainComponentResult?: boolean,
  ) => RegistryEntry;
  readonly clear: () => void;
};

const registriesByRef = new WeakMap<Registry["ref"], Registry>();
// One sequence for the document, including overlapping execution stores. A per-site counter
// retains every retired For row's chain forever (#1016); a scalar needs no site history.
let nextMount = 0;
const slotsByNode = new WeakMap<object, SlotId>();
/** A slot node's component error boundary (the kernel `Boundary` its content's context names). */
const componentErrorBoundaries = new WeakMap<object, unknown>();

/**
 * The generated Helm root's `Errored` (`helm-root-shape.ts`): a system boundary, not authored. It
 * is the error boundary whose nearest enclosing slot is the generated root slot, whose body only
 * Karst writes. Its fault port turns an error into "The application stopped rendering".
 */
function isHelmRootBoundary(boundary: KernelBoundary): boolean {
  const seen = new Set<object>();
  for (
    let owner = (boundary as { readonly _owner?: object })._owner;
    owner != null && !seen.has(owner);
    owner = (owner as { readonly _parent?: object | null })._parent ?? undefined
  ) {
    seen.add(owner);
    const slot = slotsByNode.get(owner);
    if (slot !== undefined) return slot.endsWith(`#${HELM_ROOT_SLOT_NAME}`);
  }
  return false;
}
setStructuralSystemErrorBoundary(isHelmRootBoundary);

/**
 * Errors the automatic component boundary contains itself when no authored `Errored` encloses it,
 * and otherwise hands to that `Errored`. Everything else keeps its own path in the boundary's
 * fallback: halts, module initialization and loader failures, program aborts, system faults, and
 * every error while a patch reveal forces propagation (`withComponentErrorPropagation`) but a
 * managed read's failure, which it handles as after a commit (`isManagedQueryFailure`).
 */
function componentRenderError(thrown: unknown): boolean {
  return !(
    isPermanentReactiveHalt(thrown) ||
    isModuleInitializationError(thrown) ||
    isLoaderFailure(thrown) ||
    (componentErrorsMustPropagate() && !isManagedQueryFailure(thrown)) ||
    isClientInterpreterAbort(thrown) ||
    (thrown instanceof ClientExecutionError && thrown.fault === "system")
  );
}
const propsByNode = new WeakMap<object, unknown>();
const hostOwnersByNode = new WeakMap<object, object>();
type RevealMode = { stream: boolean };
const revealModesByNode = new WeakMap<object, RevealMode>();
const executingRevealModes: RevealMode[] = [];

type RetainedComponentResult = Readonly<{ value: object }>;
const retainedComponentResults = new WeakMap<object, RetainedComponentResult>();
const componentResultCarriers = new WeakSet<object>();

/**
 * A component result belongs to Solid's renderer, even when it is structurally a Promise or an
 * AsyncIterable. Native computed nodes consume those shapes as reactive flights, so retain object
 * results behind an identity-stable carrier while they cross the slot node and reveal the original
 * value only at the renderer-facing accessor.
 */
function retainComponentResult(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value;
  if (typeof (value as { nodeType?: unknown }).nodeType === "number") return value;
  let retained = retainedComponentResults.get(value);
  if (retained === undefined) {
    retained = Object.freeze({ value });
    retainedComponentResults.set(value, retained);
    componentResultCarriers.add(retained);
  }
  return retained;
}

function revealComponentResult(value: unknown): unknown {
  if (typeof value !== "object" || value === null || !componentResultCarriers.has(value)) {
    return value;
  }
  // A direct Solid component call leaves plain objects (including Promises) unrendered. ClientRef
  // necessarily adds an accessor and a keyed insertion region; handing that region the object
  // would instead make it an array member and ask the DOM to insert it as a Node. Preserve direct
  // component semantics at this extra runtime seam: arrays and DOM nodes remain renderable, while
  // other object results render empty.
  return undefined;
}
/**
 * The slot node whose body is evaluating right now, innermost last. A slot node is stable across
 * its own re-runs and a different object for a different mount, which is what lets a cell tell
 * "my declaration is being re-evaluated" from "someone else wants this key".
 */
const executingSlotNodes: Array<object> = [];

export function currentSlotNode(): object | undefined {
  return executingSlotNodes.at(-1);
}

/**
 * The placement of one slot node: the identity a cell that lives outside the slot body
 * (an interpreted view) keys by, so a placing body's re-run, which always mints a new slot node for
 * `_$at(_$ref(X), site)`, finds the cell its predecessor node held.
 *
 * - `key`: for a node placed by an `_$at` site, (root instance, chain within that root, slot) -
 *   the identity runtime signal continuity and the child book use. A route mount keys by its enclosing
 *   root, exact route match and slot. Other bare mounts key by their node and reset by design
 *   (`chain.ts` "Root instances").
 * - `run`: the placing slot node and its body run that created this node. Two nodes of one key
 *   from one run are two calls of one site (an `Array.map`), not a successor and its predecessor.
 * - `onRelease`: the listener hears, once, that the node left its placing body, and how long its
 *   key stays claimable ({@link PlacementRelease}).
 * - `mount`: how the call mounted it (`MountedInstanceV1.mount`): `use` for its own `_$at` site
 *   or a module-scope unit's JSX head (`ref(id, "use")`), `route` for a route level a Router
 *   mounts (`mountRouteLevel`), `other` for any other call. Observation reads `other` with no
 *   placing frame as the entry.
 */
export interface SlotPlacement {
  readonly key: string | object;
  readonly node: object;
  readonly run: readonly [placing: object | undefined, pass: number];
  readonly onRelease: (listener: (release: PlacementRelease) => void) => void;
  readonly mount: "use" | "route" | "other";
}

/**
 * How long a released placement's key stays claimable.
 * - `"hold"`: the placing node is still live and placed the node directly in its body, so its
 *   successor run may place the same key again; unclaimed, the next sweep disposes it.
 * - `"settle"`: an exact route mount. A Router re-created in the same reactive pass (a changed
 *   Router value) mounts the match's successor; unclaimed when that pass settles, it is disposed,
 *   so a navigation away disposes the level as a compiled level does.
 * - `"dispose"`: nothing reclaims it.
 */
type PlacementRelease = "hold" | "settle" | "dispose";

const placementsByNode = new WeakMap<object, SlotPlacement>();
const releaseListeners = new WeakMap<object, Array<(release: PlacementRelease) => void>>();
/** Each slot node's body-run count; see {@link SlotPlacement.run}. */
const passByNode = new WeakMap<object, number>();

/** The placement of the slot node whose body is executing now. */
export function currentSlotPlacement(): SlotPlacement | undefined {
  const node = currentSlotNode();
  return node === undefined ? undefined : placementsByNode.get(node);
}

function releasePlacement(node: object, release: PlacementRelease): void {
  const listeners = releaseListeners.get(node);
  if (listeners === undefined) return;
  releaseListeners.delete(node);
  for (const listener of listeners) listener(release);
}

function unbindSlotNode(node: object): void {
  unbindIdentity(node);
}

let executingSlot = 0;

function missingSlot(id: SlotId): never {
  const error = new ClientExecutionError("KST_SLOT_NOT_DEFINED", `missing slot: ${id}`, "system", {
    slot: id,
  });
  recordFault(id, error);
  throw error;
}

/**
 * A stale accessor: it names a declaration that no longer exists, either because the owner that
 * created this instance is gone or because a patch removed the declaration. KST_STALE_SLOT_READ, user fault
 * with `rebind-node` - the authored fix is to stop reading the retired declaration, not to
 * report a host fault (KST_SLOT_NOT_DEFINED).
 *
 * Recorded on the client fault channel either way. The two readers differ in what they can do
 * next: a disposed owner has no value to produce and throws, which is what it always did; a
 * tombstone read is inside the slot's own error boundary, and **throwing there halts the
 * document** - measured, `[REACTIVITY_HALTED]` with no authored boundary above it, against
 * the rule that no case reaches REACTIVITY_HALTED. So it renders empty with the fault
 * recorded rather than resurrecting the old body or dying.
 */
function staleSlotRead(id: SlotId, reason: "owner-disposed" | "removed"): ClientExecutionError {
  const error = new ClientExecutionError(
    "KST_STALE_SLOT_READ",
    reason === "removed"
      ? `slot accessor reads a removed declaration: ${id}`
      : `slot accessor owner disposed: ${id}`,
    "user",
    { slot: id, reason },
    "rebind-node",
  );
  recordFault(id, error);
  return error;
}

/**
 * Nested stream-mode reads to perform once the containing body has produced its output.
 *
 * Chrome measured the whole reason this exists. The emitted JSX returns the container's element
 * BEFORE `@solidjs/web`'s insert effect ever invokes the nested accessor, so the nested node goes
 * NotReady outside the container's optimistic-shadow evaluation, with no lane to register into
 * (`optimistic.ts:277-284` registers only while the shadow evaluates). The container's lane is
 * therefore empty, nothing withholds its paint, and it reveals a new body against a dependency
 * that has not landed. jsdom performs that read during evaluation, which is why ten variants of
 * the unit suite agreed with the target table and the browser did not.
 *
 * Draining HERE rather than at the `_$ref` call is not a style choice: `createComponent` runs the
 * ClientRef inside `untrack(fn, "<ClientRef>")`, whose strictRead label makes a pending read fire the
 * fork's `PENDING_ASYNC_UNTRACKED_READ` guard. A slot node's own recompute clears that label
 * (`core.ts:229`), so the same read is legitimate one frame in.
 */
interface PrimeQueue {
  readonly primes: Array<() => void>;
  /** False once the body run that owns this queue has drained it. */
  open: boolean;
}

const pendingPrimes: Array<PrimeQueue> = [];

/**
 * The prime queue of each slot node's CURRENT body run — #932's other half.
 *
 * `pendingPrimes` is a synchronous stack, so it is empty by the time an owned deferred re-entry
 * happens: a `<Show>` that flips later evaluates its memo with no `callBody` frame anywhere on the
 * stack, and `pendingPrimes.at(-1)?.push(...)` was therefore a SILENT no-op. The child's dependency
 * then never withheld the container's paint. Keyed by node, the queue is reachable from the owner
 * chain exactly like the reveal mode, so a deferred child finds the queue its container owns.
 */
const primesByNode = new WeakMap<object, PrimeQueue>();
const unretainedChildNodes = new WeakSet<object>();

/**
 * The posture each `_$ref` call was minted with, for tests only.
 *
 * Posture has no public surface and no DOM consequence jsdom can see - a patch re-runs the
 * containing body, and on that re-run the control-flow memo evaluates inside the frame again and
 * re-mints a correctly postured child, which masks every DOM sequence. So the property is asserted
 * where it is decided. A typed sink rather than a global: an absent sink records nothing and a test
 * that finds nothing fails loudly instead of passing on `undefined`.
 */
export interface RevealPosture {
  readonly slot: SlotId;
  readonly nested: boolean;
  readonly stream: boolean;
  readonly primed: boolean;
}

let postureSink: ((posture: RevealPosture) => void) | undefined;

export function setRevealPostureSink(sink: ((posture: RevealPosture) => void) | undefined): void {
  postureSink = sink;
}

function callBody(id: SlotId, body: unknown, props: unknown, hostOwner?: object): unknown {
  if (typeof body !== "function") return missingSlot(id);
  executingSlot += 1;
  const queue: PrimeQueue = { primes: [], open: true };
  const primes = queue.primes;
  const owningNode = currentSlotNode();
  if (owningNode !== undefined) {
    primesByNode.set(owningNode, queue);
    passByNode.set(owningNode, (passByNode.get(owningNode) ?? 0) + 1);
  }
  pendingPrimes.push(queue);
  enterBodyChain();
  // The stable intrinsic-host owner needs a body-render boundary, and this is the only place that is
  // exactly one evaluation of exactly one declaration body. Without an open pass `stableClone` is
  // the backend's own clone and every host is replaced on patch, which is the measured defect. The
  // pass epoch is what separates a slot body's own RE-RUN from a fresh evaluation: `swapSlotBody`
  // re-runs the body under the same owner and the same frozen chain array, so array identity alone
  // cannot tell them apart.
  // Runtime tracking: this run is the node's instance (a re-run continues it).
  if (owningNode !== undefined)
    compiledObservationOf(hostOwner)?.run(owningNode, id, placementsByNode.get(owningNode)?.mount);
  if (owningNode !== undefined && unretainedChildNodes.has(owningNode)) {
    enterUnretainedHostRender(owningNode);
  } else {
    enterHostRender(hostOwner, owningNode);
  }
  if (owningNode !== undefined && unretainedChildNodes.has(owningNode)) {
    enterUnretainedChildOwners();
  } else {
    enterChildOwners(hostOwner);
  }
  try {
    return untrack(() => {
      const owner = getOwner();
      const errorBoundary =
        owningNode === undefined ? undefined : componentErrorBoundaries.get(owningNode);
      // Descendants created by the body take the component boundary from the context record they
      // inherit, while the slot node itself keeps its original boundary for dependency/pending
      // propagation and transactional replacement. Only the boundary entry differs: every other
      // context value (providers, the reveal slot) stays the slot node's.
      const key = imageBoundaryKey();
      const swapped = owner !== null && errorBoundary !== undefined ? owner : null;
      const saved = swapped?._context;
      const installed = swapped === null ? undefined : { ...saved, [key]: errorBoundary };
      if (swapped !== null) swapped._context = installed!;
      let rendered: unknown;
      try {
        rendered = (body as (value: unknown) => unknown)(props);
      } finally {
        if (swapped !== null) {
          if (swapped._context === installed) {
            swapped._context = saved!;
          } else {
            // The body wrote another entry on the slot node's own record (`setContext`): keep it,
            // restore only the boundary.
            const restored: Record<PropertyKey, unknown> = { ...swapped._context };
            if (saved !== undefined && key in saved) restored[key] = saved[key];
            else delete restored[key];
            swapped._context = restored;
          }
        }
      }
      if (owningNode !== undefined) rememberLastGoodHost(owningNode, rendered);
      // The priming read LINKS this node to the nested one. `untrack` does not prevent that -
      // `core.ts:909-915` links on the pending path precisely when tracking is false - and the
      // link is what makes this body re-run when the nested slot lands, which is the only way a
      // container that went pending gets its discarded output rebuilt. The enclosing registry
      // transaction keeps the current child/host identity coherent across that re-run.
      for (const prime of primes) prime();
      return rendered;
    });
  } finally {
    // Closed, not discarded. A later deferred re-entry still FINDS this queue through the node and
    // must be able to tell "the body is still running, queue it" from "the body already produced
    // its output, so run it now"; a queue that simply vanished is how #932 stayed silent.
    queue.open = false;
    // Closed innermost-first, and the sweep runs on EXIT: a re-running body's previous owner is
    // zombie-marked while the new run is in flight, so sweeping before the new run reclaimed its
    // records would drop a live host.
    exitChildOwners();
    exitHostRender();
    exitBodyChain();
    pendingPrimes.pop();
    executingSlot -= 1;
  }
}

export function bodyForSlotNode(
  node: SlotNode<unknown>,
  id: SlotId,
  body: unknown,
  hostOwner: object | undefined = hostOwnersByNode.get(node),
  retainResult = true,
): (prev?: unknown) => unknown {
  const mode = revealModesByNode.get(node);
  const run = (_prev?: unknown) => callBody(id, body, propsByNode.get(node), hostOwner);
  return (prev?: unknown) => {
    // A displaced instance a live one replaced keeps its output (`superseded`).
    if (superseded(node)) return prev;
    if (mode) executingRevealModes.push(mode);
    executingSlotNodes.push(node);
    try {
      const result = run(prev);
      return retainResult ? retainComponentResult(result) : result;
    } finally {
      executingSlotNodes.pop();
      if (mode) executingRevealModes.pop();
    }
  };
}

/**
 * The nearest slot node enclosing this owner, crossing retained detached roots at their claimant.
 *
 * #932 — THIS IS THE ONLY SUBTREE-SCOPED CARRIER IN THE FILE, and it is why the defect existed.
 * `registry.ts` carried three things across the parent/child boundary: `nested` on this walk, the
 * reveal POSTURE on `executingRevealModes` and PRIMING on `pendingPrimes`. The last two are
 * synchronous stacks, so they are frame-scoped rather than subtree-scoped. `Show` returns a lazy
 * memo; when its condition flips later, the child's `_$ref` runs with no frame on the stack at all,
 * and the child was minted bare and unprimed while `nested` stayed correct. Measured: a nested
 * `_$ref` under a container mounted in `latest()` recorded `{nested: true, stream: true,
 * primed: true}` in-frame and `{nested: true, stream: false, primed: false}` on a later recompute.
 *
 * The reveal policy is per subtree. The rule was right and the code was
 * wrong, so posture and priming move onto this carrier rather than the rule moving. It is not a
 * `Show` defect either: `For` and a plain `{cond() ? <Slot/> : null}` lose the frame identically,
 * because ANY deferred re-entry does.
 */
function nearestSlotOwner(owner: unknown): object | undefined {
  let cursor = owner as object | null;
  while (cursor) {
    if (slotsByNode.has(cursor)) return cursor;
    cursor = parentOrRetainedClaimant(cursor);
  }
  return undefined;
}

/**
 * The parent of every module-scope root. A module scope lives until its store clears it, whoever
 * reads it first, so its root must not belong to that reader. A program mount binds its
 * application imports inside an effect callback, where rc.15 refuses an ownerless root
 * (`PRIMITIVE_IN_EFFECT_CALLBACK`). This root is created at import, outside every effect, and is
 * never disposed; each scope root still ends through its own `dispose`.
 */
const moduleScopeParent = runWithOwner(null, () => createRoot(() => getOwner()!));

/** A scope record's bindings: a `const`'s value, or a `let`'s or `var`'s through its accessor. */
function bindingsOf(record: object): Map<string, unknown> {
  const bindings = new Map<string, unknown>();
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(record))) {
    bindings.set(key, "value" in descriptor ? descriptor.value : descriptor.get?.call(record));
  }
  return bindings;
}

/**
 * Gives each context a re-run module scope created the id of the context its previous record held
 * under the same binding. A provider reads its context's id when it renders, so the providers the
 * previous run's contexts mounted keep serving consumers that re-run against the new record, and
 * the rollback's record, in the same way. A new context keeps its own id when the context it
 * replaces is held under another binding too (an alias, or kept by the new record), when the
 * previous record already held the new context (an import), or when its bindings replace two
 * contexts: a copy would give two contexts one id.
 */
function keepContextIdentities(previous: unknown, next: object): void {
  if (previous === null || typeof previous !== "object" || previous === next) return;
  const before = bindingsOf(previous);
  const after = bindingsOf(next);
  const holders = new Map<unknown, number>();
  for (const bindings of [before, after]) {
    for (const value of bindings.values()) holders.set(value, (holders.get(value) ?? 0) + 1);
  }
  const held = new Set(before.values());
  // Each new context -> the one sole previous context its bindings replace, or null for several.
  const replaces = new Map<{ id: symbol }, { id: symbol } | null>();
  for (const [key, value] of after) {
    const prior = before.get(key);
    if (!isSolidContext(prior) || !isSolidContext(value) || held.has(value)) continue;
    if (holders.get(prior) !== 1) continue;
    const seen = replaces.get(value);
    replaces.set(value, seen === undefined || seen === prior ? prior : null);
  }
  for (const [value, prior] of replaces) if (prior !== null) value.id = prior.id;
}

export function createRegistry(
  siteBook: SiteBook,
  onRemoved: (id: SlotId) => void = () => undefined,
  hostOwner: () => object | undefined = () => undefined,
): Registry {
  const slots = new Map<SlotId, RegistryEntry>();
  const defined = new Set<SlotId>();
  const pendingNodes = new Map<SlotId, Set<() => void>>();
  const identityByNode = new WeakMap<object, ReturnType<typeof siteIdentity>>();

  /**
   * The live mount of each client route level root key (`chain.ts` "Root instances"). A route key
   * transfers nested state to the level's successor only because it names one exact match; a
   * second live mount claiming it is not a successor and fails closed.
   */
  const liveRouteMounts = new Map<string, object>();
  /** Every slot node mounted as a client route level. */
  const routeLevels = new WeakSet<object>();
  /** Bodies `pin` keeps nodes on; a swap replaces the run that reads it. */
  const pinnedBodies = new WeakMap<object, unknown>();

  function claimRouteMount(key: string, node: object): () => void {
    const holder = liveRouteMounts.get(key);
    if (holder !== undefined && holder !== node) {
      if (displaced(holder)) supersede(holder, () => liveRouteMounts.get(key));
      else
        throw new ClientExecutionError(
          KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
          "two live mounts claimed one client route level identity",
          "system",
          { reason: "host-slot-collision", count: String(1) },
        );
    }
    liveRouteMounts.set(key, node);
    return () => {
      if (liveRouteMounts.get(key) === node) liveRouteMounts.delete(key);
    };
  }

  function identityForSlotNode(
    node: object,
    id: SlotId,
    chain: readonly string[],
  ): ReturnType<typeof siteIdentity> {
    let identity = identityByNode.get(node);
    if (identity === undefined) {
      const base = `${id}@${chain.join("/")}`;
      // Always suffix, including a site's first mount: remembering which bases have appeared
      // would recreate the leak. The sequence never rewinds on disposal or registry clear.
      // A body swap keeps the same slot node and therefore the same identity.
      identity = siteIdentity(`${base}~mount#${++nextMount}`);
      identityByNode.set(node, identity);
    }
    return identity;
  }

  function restoreSlotNode(node: object): void {
    const identity = identityByNode.get(node);
    if (identity === undefined) throw new Error("slot node has no durable identity");
    bindIdentity(node, identity);
  }

  function ensure(id: SlotId): RegistryEntry {
    let entry = slots.get(id);
    if (!entry) {
      entry = {
        definition: undefined,
        body: undefined,
        retainComponentResult: true,
        sites: {} as SiteTable,
        live: new Set<SlotNode<unknown>>(),
        removed: false,
        tombstoneReported: false,
      };
      slots.set(id, entry);
    }
    return entry;
  }

  function write(
    id: SlotId,
    body: unknown,
    removed = false,
    retainResult = !isModuleScopeSlot(id),
  ): RegistryEntry {
    const entry = ensure(id);
    entry.retainComponentResult = retainResult;
    const pending = pendingNodes.get(id);
    if (pending) {
      pendingNodes.delete(id);
      for (const createNode of pending) createNode();
    }
    entry.definition = body;
    entry.body = wrapBody(id, body);
    const handle = componentRefs.get(id);
    if (handle !== undefined) showSlotDefinitionMembers(handle, () => entry.definition);
    entry.removed = removed;
    entry.tombstoneReported = false;
    entry.previewOwned = undefined;
    defined.add(id);
    // A removed declaration will not run again, so nothing it owns is waiting for a re-run.
    if (removed) {
      onRemoved(id);
      for (const node of entry.live) unbindSlotNode(node);
    } else {
      for (const node of entry.live) restoreSlotNode(node);
    }
    return entry;
  }

  function define(id: SlotId, body: unknown): void {
    if (defined.has(id)) {
      throw new ClientExecutionError(
        "KST_DUPLICATE_SLOT_DEFINITION",
        `duplicate slot definition: ${id}`,
        "system",
        {
          slot: id,
        },
      );
    }
    write(id, body);
  }

  function sites(id: SlotId, table: SiteTable): void {
    writeSites(id, table);
    const entry = ensure(id);
    // Preserve 2a's observable re-registration invalidation without retaining
    // its per-entry signal. A delta immediately follows _$sites with _$define,
    // so both swaps coalesce before the scheduler drains.
    for (const node of entry.live) {
      swapSlotBody(
        node,
        bodyForSlotNode(node, id, entry.body, hostOwner(), entry.retainComponentResult),
      );
    }
  }

  function writeSites(id: SlotId, table: SiteTable): void {
    siteBook.register(id, table);
    ensure(id).sites = table;
  }

  /** `unprovenUse`: the `"use"` handle of a module-scope unit's JSX head ({@link Registry.ref}). */
  function ordinaryRef(id: SlotId, unprovenUse = false): (props: unknown) => unknown {
    const entry = ensure(id);
    const clientRef = function ClientRef(props: unknown) {
      const owner = getOwner();
      // A callable component prop can invoke a compiled local declaration and return its lazy
      // accessor after the callable's stack frame closes. Carry the caller's unretained boundary
      // on that slot node so its later body evaluation cannot reattach the store child book.
      const retainChildren = childRetentionEnabled();
      const instanceChain = currentChain();
      // Placed by `_$at(_$ref(X), site)`: continues that site's chain. Any other mount starts a
      // root instance (`chain.ts` "Root instances").
      const placed = placedAtSite(instanceChain, clientRef);
      // A client route level Router is mounting: its root is keyed by the exact route match.
      const route = placed ? undefined : routeMountOf(clientRef);
      // An interpreted written use calling this handle (`mountWrittenUse`).
      const used = placed || route !== undefined ? false : writtenUseOf(clientRef);
      // #932: the enclosing SUBTREE, not the enclosing frame. `executingRevealModes.at(-1)` is
      // consulted only when the owner chain reaches no slot node at all - the outermost `_$ref`,
      // where `nested` is false and the posture comes from Solid's `latestReadActive` probe.
      const enclosing = nearestSlotOwner(owner);
      const parentMode =
        enclosing === undefined ? executingRevealModes.at(-1) : revealModesByNode.get(enclosing);
      const nested = executingSlot > 0 || enclosing !== undefined;
      const placingRun = [
        enclosing,
        enclosing === undefined ? 0 : (passByNode.get(enclosing) ?? 0),
      ] as const;
      const createdUnderLatest = isLatestReadActive() || parentMode?.stream === true;
      const mode: RevealMode = { stream: createdUnderLatest };
      // Runtime tracking: the use this call places, read now because the node is created lazily.
      const observation = compiledObservationOf(hostOwner());
      const placedAt = observation?.placing(unprovenUse);
      let node: SlotNode<unknown> | undefined;
      let releaseRoute: (() => void) | undefined;
      const withOwner = <T>(fn: () => T): T => (owner ? runWithOwner(owner, fn) : fn());
      const createNode = () => {
        if (!node) {
          pendingNodes.get(id)?.delete(createNode);
          node = withOwner(() =>
            createSlotNode(
              (_prev?: unknown) => {
                // A displaced instance a live one replaced keeps its output (`superseded`).
                if (node !== undefined && superseded(node)) return _prev;
                executingRevealModes.push(mode);
                // `lazy: true`, so this closure never runs before `createSlotNode` returns.
                if (node) executingSlotNodes.push(node);
                try {
                  const body =
                    node !== undefined && pinnedBodies.has(node)
                      ? pinnedBodies.get(node)
                      : entry.body;
                  const result = callBody(id, body, props, hostOwner());
                  return entry.retainComponentResult ? retainComponentResult(result) : result;
                } finally {
                  if (node) executingSlotNodes.pop();
                  executingRevealModes.pop();
                }
              },
              { lazy: true, transparent: true },
            ),
          );
          const mountKey = placed ? undefined : rootMountKey(instanceChain, route);
          if (mountKey !== undefined) {
            if (route !== undefined) {
              releaseRoute = claimRouteMount(mountKey, node);
              routeLevels.add(node);
            }
            startRootChain(node, id, mountKey);
          }
          entry.live.add(node);
          slotsByNode.set(node, id);
          if (!retainChildren) unretainedChildNodes.add(node);
          const identity = identityForSlotNode(node, id, instanceChain);
          if (!entry.removed) bindIdentity(node, identity);
          const created = node;
          placementsByNode.set(
            created,
            Object.freeze({
              key: placed
                ? `${chainRootKey(instanceChain)}${instanceChain.join("/")}#${id}`
                : route === undefined
                  ? created
                  : `\0${mountKey}\0#${id}`,
              node: created,
              run: placingRun,
              mount:
                placed || used || unprovenUse ? "use" : route === undefined ? "other" : "route",
              onRelease: (listener: (release: PlacementRelease) => void) => {
                let listeners = releaseListeners.get(created);
                if (listeners === undefined) releaseListeners.set(created, (listeners = []));
                listeners.push(listener);
              },
            }),
          );
          const store = hostOwner();
          if (store !== undefined) hostOwnersByNode.set(node, store);
          if (observation !== undefined) observation.place(node, placedAt!);
          propsByNode.set(node, props);
          revealModesByNode.set(node, mode);
        }
        return node;
      };
      let pending = pendingNodes.get(id);
      if (!pending) pendingNodes.set(id, (pending = new Set()));
      pending.add(createNode);
      if (owner) {
        runWithOwner(owner, () => {
          onCleanup(() => {
            pendingNodes.get(id)?.delete(createNode);
            if (node) {
              observation?.gone(node);
              entry.live.delete(node);
              scopeFailureReaders.delete(node);
              containedFallbacks.delete(node);
              unbindSlotNode(node);
              releasePlacement(
                node,
                route !== undefined
                  ? "settle"
                  : placed &&
                      bodyLevel(instanceChain) &&
                      enclosing !== undefined &&
                      !isRetired(enclosing)
                    ? "hold"
                    : "dispose",
              );
            }
            releaseRoute?.();
          });
        });
      }
      // The slot node outlives the boundary's failed render tree. Its ownership and raw
      // dependency reads stay intact; only rendered reads and descendant effects are contained.
      let rawAccessor: (() => unknown) | undefined;
      let boundary: (() => unknown) | undefined;
      let boundaryRecord: KernelBoundary | undefined;
      let boundaryContent: ReturnType<typeof getOwner> = null;
      // An app `Errored` collected a component render error this boundary would have contained: what
      // its fallback would do. A reveal records it and rolls back; otherwise the same report. A
      // managed read's failure fails no reveal, and is reported here only when the server function's
      // own code failed (`serverCodeFaultOf`): the read reports a host or transport fault itself,
      // and an answer its author wrote is not reported.
      const reportAppCaught = (thrown: unknown): boolean => {
        if (isManagedQueryFailure(thrown)) {
          if (serverCodeFaultOf(thrown) === undefined) return false;
          runWithOwner(boundaryContent, () => reportContainedComponentError(id, thrown));
          return true;
        }
        if (
          isPermanentReactiveHalt(thrown) ||
          isModuleInitializationError(thrown) ||
          isLoaderFailure(thrown) ||
          isClientInterpreterAbort(thrown)
        )
          return false;
        if (sinkPropagatedComponentError(thrown)) return true;
        if (!componentRenderError(thrown)) return false;
        runWithOwner(boundaryContent, () => reportContainedComponentError(id, thrown));
        return true;
      };
      const deferred = () => {
        rawAccessor ??= slotAccessor(createNode());
        if (isModuleScopeSlot(id) || getOwner() === null) return rawAccessor;
        // Install descendant error routing before even a raw priming read can run the body.
        // Effects keep the queue they inherit at creation; a later boundary cannot adopt them.
        boundary ??= withOwner(() =>
          createErrorBoundary(
            () => {
              const boundaryOwner = getOwner();
              boundaryContent ??= boundaryOwner;
              boundaryRecord ??= markAutomaticErrorBoundary(
                kernelBoundaryOf(imageBoundaryKey(), boundaryOwner),
                reportAppCaught,
              );
              if (node !== undefined && boundaryOwner !== null) {
                componentErrorBoundaries.set(node, boundaryOwner._context[imageBoundaryKey()]);
              }
              // The content renders again: its fallback is no longer current, and a landing that
              // already re-ran it needs no retry. A failure records it again.
              if (node !== undefined) containedFallbacks.delete(node);
              return rawAccessor!();
            },
            (error, reset) => {
              const thrown = error();
              if (isPermanentReactiveHalt(thrown) || isModuleInitializationError(thrown))
                throw thrown;
              // A delivery failure renders empty on purpose - the slot's module did not arrive
              // and the diagnostic is reported through the loader. A TOMBSTONE is not that: the
              // declaration was removed by a patch and this accessor is stale, so it fails
              // closed with a code rather than quietly rendering nothing.
              if (isLoaderFailure(thrown)) {
                if (nested) throw thrown;
                // `thrown.slot` is the slot that was REMOVED; `id` is the boundary that caught
                // it, and they differ whenever a container outlives a declaration it references.
                // Naming the boundary sent `rebind-node` at a node that is perfectly fine.
                if (thrown.kind === "removed") {
                  const child = slots.get(thrown.slot);
                  if (!child?.tombstoneReported) {
                    if (child) child.tombstoneReported = true;
                    publishClientDiagnostic(staleSlotRead(thrown.slot, "removed"));
                  }
                }
                // A rejected unlanded sibling still throws LoaderFailure on the
                // raw accessor. Returning undefined here is what detaches
                // last-good from a stock insert the wrapper never sees.
                if (node !== undefined && lastGoodHostsProtected(hostOwnersByNode.get(node))) {
                  const kept = lastGoodHostForSlot(node);
                  if (kept !== undefined) return kept;
                }
                return undefined;
              }
              // A reveal records the failure, system faults included, and rolls back; its commit
              // throws the coded fault itself (`withComponentErrorPropagation`). A program abort is
              // not recorded: its instance already stopped and reported it, which no rollback undoes.
              // A managed read's failure is its entry's: contained, it fails no reveal.
              const aborted = isClientInterpreterAbort(thrown);
              const readFailure = isManagedQueryFailure(thrown);
              if (!aborted && !readFailure && sinkPropagatedComponentError(thrown))
                return undefined;
              if (
                (componentErrorsMustPropagate() && !readFailure) ||
                aborted ||
                (thrown instanceof ClientExecutionError && thrown.fault === "system")
              )
                throw thrown;
              reportContainedComponentError(id, thrown);
              if (node !== undefined) containedFallbacks.set(node, id);
              // The server could not be reached: the code did not fail, and a retry can recover.
              // A retry re-runs the failed render, not the body, so it clears the slot's mark; a
              // read that fails again marks it again.
              if (isUnavailableReadFailure(thrown)) {
                const shown = unavailableReadFallback(id, () => {
                  clearSlotFailing(id);
                  reset();
                });
                onCleanup(shown.dispose);
                return shown.element;
              }
              return componentErrorFallback(id);
            },
            // This Karst-only boundary has no native SSR counterpart. Keep
            // its ownership and fault behavior without consuming a hydration id.
            // An authored `Errored` above takes a component render error, as in
            // stock Solid (`component-error-handoff.ts`).
            {
              transparent: true,
              passThrough: (thrown) => {
                if (
                  boundaryRecord === undefined ||
                  !componentRenderError(thrown) ||
                  !authoredErrorBoundaryEncloses(boundaryRecord)
                )
                  return false;
                // The authored fallback replaces the component, so a fresh render of a failed
                // server fragment around it did not recover (as for a contained error).
                runWithOwner(boundaryContent, failHydrationRecovery);
                return true;
              },
            },
          ),
        );
        // Direct dependency reads must still observe the slot's own pending/error state.
        // Creating its boundary above is a bookkeeping read and does not link the parent.
        return getOwner() === currentSlotNode() ? rawAccessor : boundary;
      };
      // `typeof entry.body === "function"` because `_$ref(id)` may run before `_$define(id)`:
      // priming an undefined body turns a not-yet-satisfiable read into a hard KST_SLOT_NOT_DEFINED.
      const wantsPrime = nested && mode.stream && typeof entry.body === "function";
      const primeQueue = wantsPrime
        ? ((enclosing === undefined ? undefined : primesByNode.get(enclosing)) ??
          pendingPrimes.at(-1))
        : undefined;
      postureSink?.({ slot: id, nested, stream: mode.stream, primed: primeQueue !== undefined });
      if (wantsPrime) {
        if (primeQueue === undefined) {
          // #932: the `?.` that used to be here made this a silent no-op, and a silently unprimed
          // child is exactly a container that reveals against a dependency that has not landed. A
          // nested streaming read with no reachable queue is a client invariant break, not a
          // condition to swallow.
          throw new ClientExecutionError(
            "KST_SLOT_NOT_DEFINED",
            `nested streaming slot read has no reveal queue: ${id}`,
            "system",
            { slot: id, reason: "prime-queue-missing" },
          );
        }
        const prime = () => {
          // A tombstone body IS a function - it throws the LoaderFailure. Priming it publishes
          // KST_STALE_SLOT_READ here and the real read publishes it again, so the authoring model sees one
          // removal as two identical rows. Leave a removed declaration to the real read, where
          // the boundary attribution already names the removed child. Read `removed` here, not
          // at creation: a patch can install the tombstone in between.
          if (entry.removed) return;
          try {
            void solidLatest(deferred());
          } catch (error) {
            if (isPermanentReactiveHalt(error)) throw error;
            // NotReady is the point of the prime and must propagate: it is what puts THIS
            // container in the optimistic lane so its paint is withheld. Absorbing it too was
            // measured in Chrome and gives `torn: 7` - worse than doing nothing.
            if (isNotReadyError(error)) throw error;
            // Every other error is the real read's business, and must not surface here. A nested
            // `deferred()` is the RAW accessor during a body's dependency read, so
            // an ordinary authored error thrown during the prime lands in the container's body
            // instead of at the DOM-owned read inside the authored `<Errored>` written to catch
            // it. That attributes a child's error to its parent and stops landing the child from
            // healing it, a recorded regression. The real read
            // still runs and still throws, where the author put the boundary.
          }
        };
        // Queue it while the container's body is still running - that is what "prime once the
        // containing body has produced its output" means. A DEFERRED re-entry finds the queue
        // closed: the body already produced its output and nothing will drain this, so the prime
        // runs now. Running it late still does the one thing it is for, which is to LINK this
        // container to the nested node so the container re-runs when the nested slot lands.
        if (primeQueue.open) primeQueue.primes.push(prime);
        else prime();
      }
      return () => {
        if (owner && isDisposed(owner)) throw staleSlotRead(id, "owner-disposed");
        // Monotonic on purpose: an instance created under latest() streams for every reader of
        // it, including a bare one. ClientRef returns an accessor rather than a value, so by the
        // time the JSX insert effect reads it Solid's `latest()` has already returned and
        // `latestReadActive` is false. The creation-time posture is the only carrier that
        // survives that hop. A later read that is itself inside `latest()` still streams.
        // `parentMode` is read at CREATION only, never here. It is one mutable object shared by
        // every reader of the containing slot, so dereferencing it per read made this instance's
        // posture follow whoever read the parent most recently: a bare child read after a
        // latest() parent read streamed "new-child" where it had to hold "old-child".
        const stream = createdUnderLatest || isLatestReadActive();
        mode.stream = stream;
        const accessor = deferred();
        if (isModuleScopeSlot(id)) return accessor();
        return revealComponentResult(stream ? solidLatest(accessor) : accessor());
      };
    };
    // The child owner hoists an admitted ecosystem child out of the authored body so a patch does
    // not rebuild it. An authored LOCAL declaration must NOT be hoisted: its slot node is already
    // swapped in place, and taking its instance out of `entry.live` would take it out of the
    // registry's own bookkeeping and reveal posture. The registry is the only thing that knows
    // which callables are slot refs, so it says so here rather than letting the child owner read a
    // function name.
    markClientSlotRef(clientRef);
    return clientRef;
  }

  /**
   * One handle per declaration slot for the life of this registry. Authored code holds it as the
   * component's value (`{ icon: Dot }`, `props.as === Link`, `Tabs.List = TabsList`), so every
   * read of one component is the same object, a patch of the component keeps it, and what authored
   * code assigned onto it stays reachable. All instance state is made per call.
   */
  const componentRefs = new Map<SlotId, (props: unknown) => unknown>();
  /** A module-scope unit's JSX-head handles (`ref(id, "use")`): generated locals, never authored values. */
  const useRefs = new Map<SlotId, (props: unknown) => unknown>();

  /**
   * A direct call of a component (`Row({ label })`) is a plain function call: no instance, no
   * slot node, the result returned as is. It runs the slot's current definition, so a caller that
   * runs after a patch of the component calls the successor. Each call is its own root instance
   * (`withCallRoot`): the callee's body ran in the caller's frame, where two calls would otherwise
   * claim the callee's sites under one chain.
   */
  const plainCalls = new Map<SlotId, (...args: unknown[]) => unknown>();

  function plainCall(id: SlotId): (...args: unknown[]) => unknown {
    let call = plainCalls.get(id);
    if (call === undefined) {
      const entry = ensure(id);
      call = function ClientCall(this: unknown, ...args: unknown[]): unknown {
        const definition = entry.definition;
        if (typeof definition !== "function") return missingSlot(id);
        // The caller chooses the prototype, including a replacement on the handle or a subclass.
        if (new.target !== undefined) return Reflect.construct(definition, args, new.target);
        return withCallRoot(id, () => definition.apply(this, args));
      };
      // Arity follows the definition. Native instanceof reads the handle's current prototype.
      Object.defineProperties(call, {
        length: {
          get: () => (typeof entry.definition === "function" ? entry.definition.length : 0),
          configurable: true,
        },
      });
      // Start with the definition's prototype; authored code may mutate or replace it.
      // Every definition write (a patch, a rollback) goes through this accessor.
      const handle = call;
      let definition = entry.definition;
      const syncPrototype = () => {
        const prototype =
          typeof definition === "function"
            ? (definition as { prototype?: unknown }).prototype
            : undefined;
        handle.prototype = prototype;
      };
      syncPrototype();
      Object.defineProperty(entry, "definition", {
        get: () => definition,
        set: (value: unknown) => {
          definition = value;
          syncPrototype();
        },
        enumerable: true,
        configurable: true,
      });
      plainCalls.set(id, call);
    }
    return call;
  }

  /** Module scopes whose first evaluation is on the stack. */
  const openingScopes = new Set<SlotId>();

  /** Scopes a load read asked for before they existed: the land that defines one runs it. */
  const awaitedScopes = new Set<SlotId>();

  /** `pullScopes`: the active reveal's write and add module scopes. */
  let revealScopes: ReadonlySet<SlotId> | undefined;

  function scopeAwaited(id: SlotId): boolean {
    return awaitedScopes.has(id);
  }

  /** Each slot node whose last pass ended reading a module scope that threw, with that scope. */
  const scopeFailureReaders = new Map<SlotNode<unknown>, SlotId>();

  /** Each slot node whose automatic boundary shows its fallback, with its slot. */
  const containedFallbacks = new Map<SlotNode<unknown>, SlotId>();

  function retryContainedFallbacks(): void {
    for (const [node, id] of [...containedFallbacks]) {
      containedFallbacks.delete(node);
      const entry = ensure(id);
      swapSlotBody(
        node,
        bodyForSlotNode(
          node,
          id,
          entry.body,
          hostOwnersByNode.get(node),
          entry.retainComponentResult,
        ),
      );
    }
  }

  function retryScopeFailureReaders(landed: readonly SlotId[]): void {
    const healed = new Set(landed);
    // A scope that failed on a scope it imports has readers of its own: it heals them too.
    for (let size = -1; size !== healed.size;) {
      size = healed.size;
      for (const [reader, scope] of scopeFailureReaders) {
        if (healed.has(scope)) healed.add(slotsByNode.get(reader)!);
      }
    }
    for (const [reader, scope] of [...scopeFailureReaders]) {
      if (!healed.has(scope)) continue;
      scopeFailureReaders.delete(reader);
      const id = slotsByNode.get(reader)!;
      const entry = ensure(id);
      swapSlotBody(
        reader,
        bodyForSlotNode(
          reader,
          id,
          entry.body,
          hostOwnersByNode.get(reader),
          entry.retainComponentResult,
        ),
      );
    }
  }

  function ref(id: SlotId, mode?: "call" | "load" | "use"): (props: unknown) => unknown {
    if (mode === "call") return plainCall(id);
    if (mode === "use") {
      let handle = useRefs.get(id);
      if (handle === undefined) useRefs.set(id, (handle = ordinaryRef(id, true)));
      return handle;
    }
    if (mode === "load" && !has(id)) {
      awaitedScopes.add(id);
      return () => () => undefined;
    }
    if (!isModuleScopeSlot(id)) {
      let handle = componentRefs.get(id);
      if (handle === undefined) {
        componentRefs.set(id, (handle = ordinaryRef(id)));
        const entry = ensure(id);
        showSlotDefinitionMembers(handle, () => entry.definition);
      }
      return handle;
    }
    const scopeRef = (_props: unknown): unknown => {
      const entry = ensure(id);
      let root = entry.scope;
      if (root === undefined) {
        // Reached again from its own first evaluation: two scopes that read each other.
        if (openingScopes.has(id)) {
          const unfinished = unfinishedModuleScope(id, openingScopes);
          return () => unfinished;
        }
        openingScopes.add(id);
        try {
          root = runWithOwner(moduleScopeParent, () =>
            createRoot((dispose) => {
              const read = ordinaryRef(id)({}) as () => unknown;
              // A lazy slot can go dormant when its last observer leaves. Keep a
              // root-owned observer, but return the slot's own accessor: another
              // cached record would hide its staged successor during patch reveal.
              createMemo(
                () => {
                  read();
                },
                { transparent: true },
              );
              return { read, dispose };
            }),
          );
        } finally {
          openingScopes.delete(id);
        }
        if (root === undefined) throw new Error(`module scope root ${id} did not open`);
        entry.scope = root;
      }
      return () => {
        let value: unknown;
        try {
          if (revealScopes?.has(id))
            for (const node of slots.get(id)?.live ?? []) pullSlotNode(node);
          value = root.read();
        } catch (error) {
          const reader = currentSlotNode() as SlotNode<unknown> | undefined;
          if (reader !== undefined && !isNotReadyError(error)) scopeFailureReaders.set(reader, id);
          throw error;
        }
        // Phase one exposes a pending placeholder while the transaction holds
        // last-good. Its consumer still needs the predecessor's scope record;
        // the successor record replaces it on the final slot body read.
        if (
          value !== null &&
          typeof value === "object" &&
          typeof (value as { then?: unknown }).then !== "function"
        ) {
          keepContextIdentities(root!.record, value);
          root!.record = value;
        }
        return root!.record ?? value;
      };
    };
    markClientSlotRef(scopeRef);
    return scopeRef;
  }

  function has(id: SlotId): boolean {
    return defined.has(id) && slots.get(id)?.removed !== true;
  }

  function released(id: SlotId): boolean {
    return has(id) && slots.get(id)?.previewOwned === undefined;
  }

  function hasModule(path: string): boolean {
    const prefix = `${path}#`;
    for (const id of defined) {
      if (id.startsWith(prefix) && slots.get(id)?.removed !== true) return true;
    }
    return false;
  }

  function get(id: SlotId): RegistryEntry | undefined {
    return slots.get(id);
  }

  function definition(id: SlotId): unknown {
    return has(id) ? slots.get(id)?.definition : undefined;
  }

  function snapshotSites(id: SlotId): RegistrySiteSnapshot {
    return Object.freeze({
      table: slots.get(id)?.sites,
      registration: siteBook.snapshot(id),
    });
  }

  function restoreSites(id: SlotId, snapshot: RegistrySiteSnapshot): void {
    siteBook.restore(id, snapshot.registration);
    const entry = slots.get(id);
    if (entry !== undefined) entry.sites = snapshot.table ?? ({} as SiteTable);
  }

  let registry!: Registry;
  function clear(): void {
    for (const entry of slots.values()) {
      entry.scope?.dispose();
      entry.scope = undefined;
      for (const node of entry.live) {
        unbindSlotNode(node);
        slotsByNode.delete(node);
        hostOwnersByNode.delete(node);
      }
      entry.live.clear();
    }
    slots.clear();
    defined.clear();
    awaitedScopes.clear();
    pendingNodes.clear();
    // A handle closes over its slot entry, which is gone.
    componentRefs.clear();
    useRefs.clear();
    plainCalls.clear();
  }

  registry = {
    define,
    sites,
    writeSites,
    ref,
    scopeAwaited,
    retryScopeFailureReaders,
    retryContainedFallbacks,
    pullScopes: (ids: ReadonlySet<SlotId> | undefined) => {
      const outer = revealScopes;
      revealScopes = ids;
      return outer;
    },
    has,
    released,
    hasModule,
    routeLevel: (node: object) => routeLevels.has(node),
    routeOwner: () => {
      let innermost: { readonly node: object; readonly depth: number } | undefined;
      for (const node of liveRouteMounts.values()) {
        if (isRetired(node)) continue;
        let depth = 0;
        for (
          let owner = (node as { readonly _parent?: object | null })._parent;
          owner != null;
          owner = (owner as { readonly _parent?: object | null })._parent
        )
          depth += 1;
        if (innermost === undefined || depth > innermost.depth) innermost = { node, depth };
      }
      return innermost?.node;
    },
    pin: (node: object, body: unknown) => {
      pinnedBodies.set(node, body);
    },
    get,
    definition,
    snapshotSites,
    restoreSites,
    write,
    clear,
  };
  registriesByRef.set(ref, registry);
  return registry;
}

export function registryForStore(store: { readonly _$ref: Registry["ref"] }): Registry {
  const registry = registriesByRef.get(store._$ref);
  if (!registry) throw new Error("registryForStore: ClientExecutionContext has no bound registry");
  return registry;
}

export function slotOfNode(node: object): SlotId | undefined {
  return slotsByNode.get(node);
}

/**
 * The component error boundary of the slot node `node`. The node's own context keeps its parent's
 * boundary (`callBody`), so a throw of the body itself names it only through this.
 */
export function componentErrorBoundaryOf(node: object): KernelBoundary | undefined {
  return componentErrorBoundaries.get(node) as KernelBoundary | undefined;
}
