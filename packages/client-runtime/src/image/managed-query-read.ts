/**
 * Lower a managed Router-query read to a QueryRuntime-backed value.
 *
 * Router cache is not an input. Before the first checked snapshot the read
 * returns a pending thenable, as the authored query's promise would; it never
 * returns `undefined` for unresolved data and never falls back to cache data.
 * Failed QueryRuntime state throws the checked error. A read names its query by `queryId`; the
 * query version and source reference id are read from the execution's server identity cell for
 * each selection and request. This module does not mint a second identity.
 */
import {
  createMemo,
  createRoot,
  createSignal,
  getObserver,
  getOwner,
  onCleanup,
  runWithOwner,
} from "solid-js";
import { isPermanentReactiveHalt } from "solid-js/instrument";
import {
  createQueryOccurrence,
  ManagedResourceRegistry,
  settleSingleFlightSubmission,
  singleFlightSettlementFault,
  type CreateQueryOccurrenceOptions,
  type CreateQueryOccurrenceResult,
  type QueryOccurrence,
  type QuerySelection,
  type SettleSingleFlightSubmissionInput,
  type SingleFlightSubmissionSettlementResult,
  type InvocationTransportPort,
} from "../index";
import {
  createQueryRuntime,
  producerCauseFault,
  producerFault,
  queryVersionId,
  type AuthoritativeSnapshot,
  type ActiveQuerySnapshotCapture,
  type QueryContract,
  type QueryProducerPort,
  type QueryProducerRequest,
  type QueryProducerSink,
  type QueryScopeId,
  type QuerySelectResult,
  type QueryVersionId,
} from "@karst/server-operation/query";
import type { SlotId, NativeServerIdentitiesV1, NativeServerIdentityQueryV1 } from "@karst/atlas";
import { workObserved } from "@karst/crypto/work";
import {
  encodeTransportTuple,
  validateTransportTuple,
  validateTransportValue,
} from "@karst/server-operation";

import type { ClientExecutionContext } from "./install";
import type {
  AdmittedServerOperationBinder,
  ManagedQueryReadBinder,
  NativeRouterQueryBinder,
  NativeRouterQueryBindingTransaction,
} from "../image-shared/module-execution";
import {
  markComponentCause,
  markManagedQueryFailure,
  runtimeFaultCause,
  serverCodeFaultCause,
  serverCodeFaultOf,
} from "../execution-error";
import { setUnavailableReadRefresh } from "../read-availability";
import {
  ClientExecutionError,
  endReadHostFault,
  endServerCodeFault,
  leaveUnavailableOutage,
  endUnavailableOutage,
  publishReadHostFault,
  readClosed,
  readRanClean,
  readThrew,
} from "./faults";
import {
  afterInPlaceUpdates,
  createLiveQueryRefreshCoordinator,
  holdInPlaceUpdate,
  LIVE_QUERY_SOURCE_SYMBOL,
  withQueryReadReason,
  type LiveQueryRefreshPort,
} from "./live-query-refresh";
import {
  admittedServerOperationPreAcceptError,
  callableKeyOf,
  queryIdentityOf,
  type ServerIdentityCell,
} from "./server-identities";

const MANAGED_QUERY_CAPABILITY_CODE = "KST_QUERY_CAPABILITY_INVALID" as const;

export interface ManagedQueryFacetPort {
  readonly open: QueryProducerPort["open"];
}

export interface ManagedQueryCapabilityOptions {
  readonly releaseImageId?: string;
  readonly facet?: ManagedQueryFacetPort;
  readonly refresh?: LiveQueryRefreshPort;
  readonly invocation?: Pick<
    InvocationTransportPort,
    "acceptServerReference" | "installSolidServerFunctionClient"
  >;
  /** The execution's server identity cell (the admitted runtime's `identities`). */
  readonly identities?: ServerIdentityCell;
  /** The opaque server-side value of the release the execution opens; absent: unknown. */
  readonly serverSide?: string;
  readonly onFault?: (fault: unknown) => void;
}

export interface ManagedQueryAdmission {
  readonly queryId: string;
  readonly arguments: QueryContract["arguments"];
  readonly result: QueryContract["result"];
}

type ManagedQueryCapability = {
  active: boolean;
  releaseImageId: string;
  readonly fallbackFacet: ManagedQueryFacetPort | undefined;
  readonly runtime: ReturnType<typeof createQueryRuntime>;
  readonly resources: ManagedResourceRegistry;
  readonly scopes: Map<string, QueryScopeId>;
  /** The `queryId` each scope selects. */
  readonly scopeQueries: WeakMap<QueryScopeId, string>;
  /** Native query adapters by `queryId`. */
  nativeAdapters: Map<string, NativeRouterQueryAdapter>;
  /**
   * The adapters an open agent preview's committed bindings replaced
   * (`beginNativeRouterQueryPreviewBindings`); a release's bindings begin from them.
   */
  previewBase: Map<string, NativeRouterQueryAdapter> | undefined;
  readonly identities: ServerIdentityCell | undefined;
  readonly activeReads: Set<ActiveManagedQueryRead>;
  readonly liveRefresh?: ReturnType<typeof createLiveQueryRefreshCoordinator>;
  readonly ownerInstances: WeakMap<object, Map<string, string>>;
  readonly runtimeOwnersBySlot: Map<string, Set<string>>;
  /** Live interpreted query reads no read row classifies (`registerUnclassifiedManagedQueryRead`). */
  unclassifiedReads: number;
  reactiveQueryResult?: {
    readonly adapter: NativeRouterQueryAdapter;
    readonly encodedArguments: string;
    readonly result: unknown;
    readonly sourceRevision: number;
    readonly publicQueryThrew: boolean;
  };
  nextOwnerInstance: number;
  /**
   * The source revision each query entry consumed, by the adapter's source invocation (shared by
   * its retained image copies), then by query version and encoded arguments, the entry's key
   * within its query's scope. A successor read that takes a parked entry does not refetch a
   * revision the entry already holds.
   */
  readonly consumedSourceRevisions: WeakMap<
    NativeRouterQueryAdapter["sourceInvocation"],
    Map<QueryVersionId, Map<string, number>>
  >;
  /** The open subscriber replacements and the Router tracking roots each holds until it ends. */
  readonly replacementFrames: Set<ManagedReplacementFrame>;
  /** Cancels the reads of queries without a live binding that the last switch asked for. */
  switchReads?: () => void;
  /** Router key prefixes a switch's changed sources revalidated: that read is the switch's read. */
  readonly switchRevalidated: Set<string>;
  /**
   * The table each full Router key was last read under since the switch began or the server-side
   * value last changed. A read under the table current when the switch's read runs is that read of
   * its key; one under another table (an open preview's, before a release's commit) is not.
   */
  readonly switchReadKeys: Map<string, NativeServerIdentitiesV1 | undefined>;
  /**
   * The full Router keys of each query (by its Router key) that Router may still serve from its
   * cache, with their reader count: a key is added when its source is fetched, a managed read
   * reads it or a single-flight answer fills it, and dropped at the switch read that marks it
   * stale once no reader holds it.
   */
  readonly routerKeys: Map<string, Map<string, number>>;
  /** Queries whose unheld keys passed `KEPT_KEYS_PER_QUERY`: the next switch reads all their keys. */
  readonly wholeQueryReads: Set<string>;
  /** A switch read already read every query whole after the document hydrated (`routerHydrated`). */
  hydrationRead: boolean;
  /**
   * A key a read takes from the hydration payload is an answer from before a switch and reads once
   * (`routerAdoptedHydrationEntry`): set by the hydrated whole read, or at attach when the document
   * already hydrated (a capability made after the hydrating one may open under another server side).
   */
  adoptionsRead: boolean;
  /** The opaque server-side value now current (`setManagedQueryServerSide`); undefined: unknown. */
  serverSide: string | undefined;
  /**
   * The server-side value every answer of a query without a live binding was read under: the
   * value of the last switch read, or of the opening. Undefined once another value became current
   * since, so a value that comes back still reads.
   */
  readUnder: string | undefined;
};

/** A replaced read's Router tracking root, disposed once every frame over its owner has ended. */
type DeferredTrackingDisposal = { readonly dispose: () => void; frames: number };

type ManagedReplacementFrame = {
  readonly owners: ReadonlySet<string>;
  readonly deferred: DeferredTrackingDisposal[];
  /** Ends the frame's in-place update hold (`holdInPlaceUpdate`). */
  readonly settled: () => void;
};

/** Disposes the frame's held tracking roots that no other open frame holds. */
function releaseFrameTracking(frame: ManagedReplacementFrame): void {
  const failures: unknown[] = [];
  for (const held of frame.deferred.splice(0)) {
    held.frames -= 1;
    if (held.frames > 0) continue;
    try {
      held.dispose();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "managed query tracking disposal failed");
}

const capabilityByClient = new WeakMap<ClientExecutionContext, ManagedQueryCapability>();
/** The attached capabilities: a single-flight answer fills the document's one Router cache. */
const attachedCapabilities = new Set<ManagedQueryCapability>();
/**
 * The keys a query keeps before the next switch reads the whole query instead. A key leaves only
 * once a switch marked it stale, so a page that sees no switch (a search box reads a key per term)
 * would keep every one. No clock bound: a read the capture never sees (an interpreted read with no
 * row, a compiled call of a query passed as a value) holds a Router entry, which Router then
 * serves at any age.
 */
const KEPT_KEYS_PER_QUERY = 256;
/**
 * Whether native hydration of a server-rendered root started in this document
 * (`noteRouterHydration`). Router then holds the entries the hydration payload seeded, and a read
 * the capture never sees takes one with no fetch, so no kept key names it: a stream may deliver an
 * entry after the root claim, and a lazy module registers its query only when it loads.
 */
let routerHydrated = false;
const UNBOUND_RELEASE_IMAGE = "<unbound-release-image>";
/**
 * The real `Promise`, captured at module load. While Solid replays a hydrated memo (`subFetch` in
 * `solid-kernel/solid/src/client/hydration.ts`) it swaps the global `Promise` for an inert mock
 * whose `then` never calls back. A managed read first opened there would otherwise cache a mock
 * pending thenable and never publish the producer's snapshot: the memo stays pending for good, and
 * the transaction a later render joins never commits, so that render's effects never run.
 */
const NativePromise = Promise;

function capabilityFault(
  reason: string,
  target?: Partial<ManagedQueryExactTarget>,
): ClientExecutionError {
  return new ClientExecutionError(
    MANAGED_QUERY_CAPABILITY_CODE,
    `managed Router query capability refused: ${reason}`,
    "system",
    {
      reason,
      ...(target?.queryId === undefined ? {} : { queryId: target.queryId }),
    },
  );
}

// The base runtime cannot import Router: Router itself imports the content-addressed base.
// The link's first initializer supplies the fixed installed Router function before roots run.
let routerRevalidate: ((key?: string | string[]) => unknown) | undefined;

/**
 * Host library wiring, shared by every revision and program mount in this document. `onAdopt`
 * (the patched Router's `_$onHydrationAdopt`) registers the call Router makes with each key a read
 * takes from the hydration payload.
 */
export function installRouterRevalidate(
  revalidate: (key?: string | string[]) => unknown,
  onAdopt?: (adopted: (key: string) => void) => void,
): void {
  if (typeof revalidate !== "function") throw capabilityFault("missing-router-revalidate");
  if (routerRevalidate !== undefined && routerRevalidate !== revalidate) {
    throw capabilityFault("different-router-instance");
  }
  routerRevalidate = revalidate;
  onAdopt?.(routerAdoptedHydrationEntry);
}

/** Whether `adapter`'s query has a live binding: the host fences it, so no switch reads it. */
function liveBound(capability: ManagedQueryCapability, adapter: NativeRouterQueryAdapter): boolean {
  return (
    capability.liveRefresh !== undefined &&
    adapter.correlation.providerQuery !== undefined &&
    adapter.correlation.publicQuery !== undefined
  );
}

/**
 * Keys taken from the hydration payload that read once. Document-wide, as Router's keys are: two
 * capabilities that bind the same query read an adopted key once.
 */
const adoptedKeys = new Set<string>();
let adoptedReadQueued = false;

/**
 * Router took `key`'s entry from the hydration payload with no fetch: the answer the document was
 * rendered under. Router keeps a payload entry until a read takes it, at any age, so a read after
 * the hydration (of a key the server read in a branch the client does not hydrate) may take it
 * after a switch read already marked its query stale. For a capability whose adoptions read, the
 * answer may predate a switch: the key is kept and read once, for a query with no live binding.
 * Before the hydrating capability's whole read, its pending switch read covers the key.
 */
function routerAdoptedHydrationEntry(key: string): void {
  let read = false;
  for (const capability of attachedCapabilities) {
    if (!capability.active || !capability.adoptionsRead) continue;
    for (const adapter of capability.nativeAdapters.values()) {
      const name = adapter.plan.routerKey;
      if (liveBound(capability, adapter)) continue;
      if (!querySelection(name).some((prefix) => key.startsWith(prefix))) continue;
      keepRouterKey(capability, name, key);
      read = true;
    }
  }
  if (!read) return;
  adoptedKeys.add(key);
  queueAdoptedRead();
}

/**
 * Reads the adopted keys in a microtask after the read that took them: inside a hydration trace a
 * fetch never settles. A switch read pending then takes them over (`readQueriesWithoutLiveBinding`).
 */
function queueAdoptedRead(): void {
  if (adoptedReadQueued) return;
  adoptedReadQueued = true;
  queueMicrotask(() => {
    adoptedReadQueued = false;
    for (const capability of attachedCapabilities)
      if (capability.active && capability.switchReads !== undefined) return;
    revalidateAdoptedKeys();
  });
}

function revalidateAdoptedKeys(): void {
  const revalidate = routerRevalidate;
  if (adoptedKeys.size === 0 || revalidate === undefined) return;
  const selection = [...adoptedKeys];
  adoptedKeys.clear();
  if (workObserved()) withQueryReadReason("switch-read", true, () => revalidate(selection));
  else revalidate(selection);
}

/**
 * The hydration session hands the server-rendered document to native `hydrate`, which seeds
 * Router's cache from its payload: the next switch read of each capability reads every query whole.
 */
export function noteRouterHydration(): void {
  routerHydrated = true;
}

/** Test-only: the flag is document-scoped; a test file's cases share it. */
export function resetRouterHydrationForTest(): void {
  routerHydrated = false;
  adoptedKeys.clear();
}

/**
 * Marks every Router query of this document stale and refetches those with a reader. A library with
 * no Router has no query to refetch.
 */
export function revalidateRouterQueries(): void {
  routerRevalidate?.();
}

// A retry of a read the server could not be reached for refetches through Router.
setUnavailableReadRefresh(revalidateRouterQueries);

/**
 * Router's revalidation selection of every key of the query named `name`. Router selects keys by
 * prefix; a key is `name` then its JSON arguments (`[`...) or `name~karst~`... (a typed key), so the
 * selection leaves out a query whose name only starts with `name`.
 */
function querySelection(name: string): string[] {
  return [`${name}[`, `${name}~karst~`];
}

const MANAGED_QUERY_ARGUMENT_CODE = "KST_SERVER_OPERATION_INPUT_REFUSED" as const;

/**
 * A refused selection is either a sanitized runtime fault, which already
 * carries its code, or an argument-validation failure. The latter is the
 * authored call passing values outside the admitted transport contract, so it
 * throws the coded runtime-argument refusal instead of the bare failure record.
 */
function selectionRefusal(
  selection: Exclude<QuerySelectResult, { readonly ok: true }>,
  target: ManagedQueryExactTarget,
): unknown {
  if ("fault" in selection) return selection.fault;
  // A read after disposal is not an argument problem; its failure is unchanged.
  if (selection.failure === DISPOSED_QUERY_SELECTION.failure) return selection.failure;
  return markComponentCause(
    new ClientExecutionError(
      MANAGED_QUERY_ARGUMENT_CODE,
      `managed Router query arguments refused: ${selection.failure.reason}`,
      "user",
      {
        reason: selection.failure.reason,
        path: selection.failure.path ?? [],
        queryId: target.queryId,
      },
      "correct-server-operation-input",
    ),
  );
}

/** The current table's row for `queryId`; KST_SERVER_TRANSPORT_UNAVAILABLE pre-accept without a table or row. */
function currentQueryIdentity(capability: ManagedQueryCapability, queryId: string) {
  const table = capability.identities?.peek();
  const row = table === undefined ? undefined : queryIdentityOf(table, queryId);
  if (row === undefined) throw admittedServerOperationPreAcceptError();
  return row;
}

export function attachManagedQueryCapability(
  client: ClientExecutionContext,
  options: ManagedQueryCapabilityOptions,
): void {
  if (capabilityByClient.has(client)) throw capabilityFault("duplicate-capability");
  if (options.releaseImageId !== undefined && options.releaseImageId.length === 0) {
    throw capabilityFault("malformed-image");
  }
  let capability: ManagedQueryCapability;
  const runtime = createQueryRuntime({
    producer: Object.freeze({
      open: (
        request: Parameters<QueryProducerPort["open"]>[0],
        sink: Parameters<QueryProducerPort["open"]>[1],
      ) => {
        const queryId = capability.scopeQueries.get(request.scope);
        const adapter = queryId === undefined ? undefined : capability.nativeAdapters.get(queryId);
        if (adapter !== undefined)
          return openNativeRouterQueryAdapter(capability, adapter, request, sink);
        if (capability.fallbackFacet !== undefined) {
          return capability.fallbackFacet.open(request, sink);
        }
        throw capabilityFault("missing-native-query-adapter");
      },
    }),
    onFault: options.onFault ?? (() => undefined),
  });
  capability = {
    active: true,
    releaseImageId: options.releaseImageId ?? UNBOUND_RELEASE_IMAGE,
    fallbackFacet: options.facet,
    runtime,
    resources: new ManagedResourceRegistry(),
    scopes: new Map(),
    scopeQueries: new WeakMap(),
    nativeAdapters: new Map(),
    previewBase: undefined,
    identities: options.identities,
    activeReads: new Set(),
    ownerInstances: new WeakMap(),
    runtimeOwnersBySlot: new Map(),
    unclassifiedReads: 0,
    nextOwnerInstance: 0,
    consumedSourceRevisions: new WeakMap(),
    replacementFrames: new Set(),
    switchRevalidated: new Set(),
    switchReadKeys: new Map(),
    routerKeys: new Map(),
    wholeQueryReads: new Set(),
    hydrationRead: false,
    adoptionsRead: routerHydrated,
    serverSide: options.serverSide,
    readUnder: options.serverSide,
    ...(options.refresh === undefined || options.invocation === undefined
      ? {}
      : {
          liveRefresh: createLiveQueryRefreshCoordinator({
            refresh: options.refresh,
            invocation: options.invocation,
            sourceReference: (queryId) =>
              currentQueryIdentity(capability, queryId).sourceServerReferenceId,
            onFault: options.onFault ?? (() => undefined),
          }),
        }),
  };
  capabilityByClient.set(client, capability);
  attachedCapabilities.add(capability);
}

/**
 * Park only an empty QueryEntry across one patch reveal. Solid-owned bindings,
 * listeners, and resource tokens still dispose immediately; a corresponding
 * successor or restored predecessor may attach to the checked entry before the
 * idempotent finish closes any entry that stayed empty. A replaced read's Router
 * tracking root lives until the finish, so Router still counts a reader of its key
 * when the successor reads it: the successor's read is a cache hit at any entry age.
 * Until the finish the replacement is an in-place update in flight (`holdInPlaceUpdate`).
 */
export function beginManagedQuerySubscriberReplacement(
  client: ClientExecutionContext,
  ownerSlots: readonly string[],
  options?: { readonly readAgain?: "unsettled" },
): () => void {
  const capability = capabilityByClient.get(client);
  if (capability === undefined || !capability.active) return () => undefined;
  const runtimeOwners = new Set<string>();
  for (const ownerSlot of ownerSlots) {
    for (const runtimeOwner of capability.runtimeOwnersBySlot.get(ownerSlot) ?? []) {
      runtimeOwners.add(runtimeOwner);
    }
  }
  const finishRuntime = capability.runtime.beginSubscriberReplacement([...runtimeOwners], options);
  const frame: ManagedReplacementFrame = {
    owners: runtimeOwners,
    deferred: [],
    settled: holdInPlaceUpdate(),
  };
  capability.replacementFrames.add(frame);
  const readAgain = options?.readAgain;
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    try {
      if (readAgain === undefined || !workObserved()) finishRuntime();
      else withQueryReadReason(`read-again-${readAgain}`, true, finishRuntime);
    } finally {
      capability.replacementFrames.delete(frame);
      try {
        releaseFrameTracking(frame);
      } finally {
        readQueriesWithoutLiveBinding(capability);
        frame.settled();
      }
    }
  };
}

/**
 * Makes `serverSide` the current server-side value of `client`'s execution: a release's, at its
 * commit, or an open preview's while it runs. Undefined: unknown. Returns the value it replaced.
 */
export function setManagedQueryServerSide(
  client: ClientExecutionContext,
  serverSide: string | undefined,
): string | undefined {
  const capability = capabilityByClient.get(client);
  if (capability === undefined) return undefined;
  const prior = capability.serverSide;
  capability.serverSide = serverSide;
  if (serverSide !== capability.readUnder) capability.readUnder = undefined;
  // A key read, or a changed source revalidated, since the switch began under another server side
  // is not this switch's read of it, under the same table too (a preview of its own server, applied
  // and ended within the switch, or opened after a release's changed-source read).
  if (serverSide !== prior) {
    capability.switchReadKeys.clear();
    capability.switchRevalidated.clear();
  }
  return prior;
}

/**
 * The running release's server side was renewed with no release (an applied environment change): a
 * switch with no update. `serverSide` becomes current and the queries with no live binding read
 * once, deferred and coalesced as any switch's, unless it is known and equal to the value they were
 * read under.
 */
export function followManagedQueryServerSide(
  client: ClientExecutionContext,
  serverSide: string | undefined,
): void {
  const capability = capabilityByClient.get(client);
  if (capability === undefined || !capability.active) return;
  setManagedQueryServerSide(client, serverSide);
  readQueriesWithoutLiveBinding(capability);
}

/**
 * A switch (a preview's apply or end, a release) may change a query's answer by what its reference
 * id does not commit to: a row rule on a table the code does not reach, a package or instance, module
 * state. The host fences a live binding for these; a query without live refresh hears nothing, so
 * the Router reads it again once the in-place updates in flight settled, once for every switch
 * meanwhile. Not when the current server-side value is known and equal to the one its answers
 * were read under: the server side answers as it did, so every kept answer stands.
 */
function readQueriesWithoutLiveBinding(capability: ManagedQueryCapability): void {
  if (capability.switchReads !== undefined || routerRevalidate === undefined) return;
  const revalidate = routerRevalidate;
  let cancelled = false;
  // A changed source's revalidation queued with the commit that ended the wait runs first.
  const cancelWait = afterInPlaceUpdates(() =>
    queueMicrotask(() => {
      if (!cancelled) read();
    }),
  );
  capability.switchReads = () => {
    cancelled = true;
    cancelWait();
  };
  const read = (): void => {
    capability.switchReads = undefined;
    const revalidated = new Set(capability.switchRevalidated);
    const read = new Map(capability.switchReadKeys);
    capability.switchRevalidated.clear();
    capability.switchReadKeys.clear();
    if (!capability.active) return;
    // Keys taken from the hydration payload while this read was pending read here: on their own
    // when the server side stayed, else with this read's selection.
    if (capability.serverSide !== undefined && capability.serverSide === capability.readUnder) {
      revalidateAdoptedKeys();
      return;
    }
    capability.readUnder = capability.serverSide;
    // The first switch read after the document hydrated reads every query whole: Router may serve
    // a hydrated entry no kept key names.
    const hydrated = routerHydrated && !capability.hydrationRead;
    if (hydrated) {
      capability.hydrationRead = true;
      capability.adoptionsRead = true;
    }
    const table = capability.identities?.peek();
    const current = new Set<string>();
    for (const [key, readUnder] of read) if (readUnder === table) current.add(key);
    // One rule: every key Router may still serve that was not read under the current table is
    // marked stale, by its exact key; Router refetches those a reader holds. A key no reader holds
    // stays stale until a fetch notes it again, so this switch's read drops it.
    const reads = new Set<string>();
    for (const adapter of capability.nativeAdapters.values()) {
      if (!liveBound(capability, adapter) && !revalidated.has(adapter.plan.routerKey))
        reads.add(adapter.plan.routerKey);
    }
    const selection: string[] = [];
    if (hydrated)
      for (const name of reads)
        if (!capability.routerKeys.has(name)) selection.push(...querySelection(name));
    for (const [name, keys] of capability.routerKeys) {
      // A query whose keys passed the bound reads every key, those read under this table too.
      const whole = reads.has(name) && (hydrated || capability.wholeQueryReads.has(name));
      if (whole) selection.push(...querySelection(name));
      for (const [key, readers] of keys) {
        if (current.has(key)) continue;
        if (reads.has(name) && !whole) selection.push(key);
        if (readers === 0) keys.delete(key);
      }
    }
    capability.wholeQueryReads.clear();
    for (const key of adoptedKeys)
      if (!selection.some((prefix) => key.startsWith(prefix))) selection.push(key);
    adoptedKeys.clear();
    if (selection.length === 0) return;
    if (workObserved()) withQueryReadReason("switch-read", true, () => revalidate(selection));
    else revalidate(selection);
  };
}

export function detachManagedQueryCapability(client: ClientExecutionContext): void {
  const capability = capabilityByClient.get(client);
  if (capability === undefined) return;
  capabilityByClient.delete(client);
  attachedCapabilities.delete(capability);
  capability.active = false;
  capability.switchReads?.();
  // Adopted keys this capability's cancelled switch read would have taken.
  if (adoptedKeys.size > 0) queueAdoptedRead();
  capability.liveRefresh?.dispose();
  const failures: unknown[] = [];
  for (const frame of capability.replacementFrames) {
    try {
      releaseFrameTracking(frame);
    } catch (error) {
      failures.push(error);
    } finally {
      frame.settled();
    }
  }
  capability.replacementFrames.clear();
  for (const owner of new Set(capability.resources.live().map((row) => row.owner))) {
    failures.push(...capability.resources.releaseOwner(owner).map((failure) => failure.error));
  }
  for (const scope of capability.scopes.values()) capability.runtime.retireScope(scope);
  capability.runtime.shutdown();
  if (failures.length > 0)
    throw new AggregateError(failures, "managed query capability disposal failed");
}

export function assertManagedQueryCapability(client: ClientExecutionContext): void {
  if (!capabilityByClient.has(client)) throw capabilityFault("missing-capability");
}

/** The exact admitted query/response owner for one client image. */
export function managedLiveQueryCoordinatorFor(
  client: ClientExecutionContext,
): ReturnType<typeof createLiveQueryRefreshCoordinator> | undefined {
  const capability = capabilityByClient.get(client);
  return capability?.active ? capability.liveRefresh : undefined;
}

/**
 * Capture the complete active managed-query view synchronously before a
 * mutation dispatch. A selected read without admitted-Router delivery authority fails the
 * capture, so the write goes as a direct call and Router reads again; it is never silently
 * omitted from refresh. An `ordinary-revalidation` read belongs to no active view: it refreshes
 * through live refresh only, so the capture omits it. A snapshot fetched with a query version other
 * than the current table's (a retained read whose refresh has not landed) fails it too.
 */
export function captureManagedQueryView(
  client: ClientExecutionContext,
  leafRouteId: string,
): CaptureManagedQueryViewResult {
  const capability = capabilityByClient.get(client);
  if (capability === undefined || !capability.active) {
    return Object.freeze({ ok: false, reason: "missing-capability" });
  }
  if (leafRouteId.length === 0) {
    return Object.freeze({ ok: false, reason: "invalid-route" });
  }
  const table = capability.identities?.peek();
  if (table === undefined) return Object.freeze({ ok: false, reason: "missing-capability" });
  const entries: CapturedManagedQueryViewEntry[] = [];
  for (const active of capability.activeReads) {
    const delivery = active.delivery;
    if (delivery?.settlement === "ordinary-revalidation") continue;
    const snapshot = active.occurrence.captureActiveSnapshot();
    if (snapshot === undefined) continue;
    if (delivery === undefined) {
      return Object.freeze({ ok: false, reason: "unclassified-active-read" });
    }
    if (!delivery.activeLeafRouteIds.includes(leafRouteId)) {
      return Object.freeze({ ok: false, reason: "inactive-route-read" });
    }
    const identity = queryIdentityOf(table, active.target.queryId);
    const adapter = capability.nativeAdapters.get(active.target.queryId);
    if (
      identity === undefined ||
      adapter === undefined ||
      adapter.releaseImageId !== capability.releaseImageId ||
      adapter.correlation.publicQuery === undefined
    ) {
      return Object.freeze({ ok: false, reason: "missing-native-query-adapter" });
    }
    if (snapshot.versionId !== queryVersionId(identity.queryVersion)) {
      return Object.freeze({ ok: false, reason: "query-version-mismatch" });
    }
    entries.push(
      Object.freeze({
        settlement: delivery.settlement,
        queryUseSiteId: active.queryUseSiteId,
        queryId: active.target.queryId,
        queryVersion: identity.queryVersion,
        source: Object.freeze({
          callableKey: adapter.plan.sourceCallableKey,
          serverReferenceId: identity.sourceServerReferenceId,
        }),
        publicQuery: adapter.correlation.publicQuery,
        snapshot,
      }),
    );
  }
  entries.sort(
    (left, right) =>
      (left.queryUseSiteId < right.queryUseSiteId
        ? -1
        : left.queryUseSiteId > right.queryUseSiteId
          ? 1
          : 0) ||
      (left.snapshot.encodedArguments < right.snapshot.encodedArguments
        ? -1
        : left.snapshot.encodedArguments > right.snapshot.encodedArguments
          ? 1
          : 0),
  );
  return Object.freeze({
    ok: true,
    leafRouteId,
    entries: Object.freeze(entries),
  });
}

/**
 * Register, under the current Solid owner and until it is cleaned up, a query read an interpreted
 * client runs without a read row (D2 of the interpreted single-flight plan). The read is a plain
 * Router read the capture cannot see, so while one is live an action answers directly
 * (`managedQueryViewAnswersDirectly`) and Router's revalidation refreshes the read; a capture
 * would omit it and leave it stale. A compiled read without delivery still refuses the capture
 * (`unclassified-active-read`). Without the capability there is no single-flight to fall back from.
 */
export function registerUnclassifiedManagedQueryRead(client: ClientExecutionContext): void {
  const capability = capabilityByClient.get(client);
  if (capability === undefined || !capability.active) return;
  if (getOwner() === null) throw capabilityFault("outside-solid-owner");
  capability.unclassifiedReads += 1;
  onCleanup(() => {
    capability.unclassifiedReads -= 1;
  });
}

/** Each public query a native query binder correlated, by value: its query id. */
const correlatedQueryIds = new WeakMap<object, string>();

/**
 * The query id of `value` when it is the public query this client's native query binding of that
 * id correlated (compiled or interpreted declaration alike); undefined for any other value. One
 * WeakMap lookup for a value that is no public query.
 */
export function managedPublicQueryIdOf(
  client: ClientExecutionContext,
  value: unknown,
): string | undefined {
  if (typeof value !== "function") return undefined;
  const queryId = correlatedQueryIds.get(value);
  if (queryId === undefined) return undefined;
  const capability = capabilityByClient.get(client);
  return capability !== undefined &&
    capability.active &&
    capability.nativeAdapters.get(queryId)?.correlation.publicQuery === value
    ? queryId
    : undefined;
}

/** Whether an interpreted query read without a read row is live: an action then answers directly. */
export function managedQueryViewAnswersDirectly(client: ClientExecutionContext): boolean {
  const capability = capabilityByClient.get(client);
  return capability !== undefined && capability.active && capability.unclassifiedReads > 0;
}

/** Settle one managed action against this store's exact QueryRuntime. */
export function settleManagedQuerySingleFlight<Result>(
  client: ClientExecutionContext,
  input: Omit<SettleSingleFlightSubmissionInput<Result>, "queries">,
): SingleFlightSubmissionSettlementResult {
  const capability = capabilityByClient.get(client);
  if (capability === undefined || !capability.active) {
    return Object.freeze({
      status: "refused" as const,
      fault: singleFlightSettlementFault(input.submissionId),
      snapshots: Object.freeze([]),
    });
  }
  return settleSingleFlightSubmission({
    ...input,
    queries: capability.runtime,
  });
}

/**
 * Exact query projection identity, by source key. Its version and source reference are the
 * current table's; the read does not mint a callable, query, or occurrence identity.
 */
export interface ManagedQueryExactTarget {
  readonly queryId: string;
}

export interface CreateManagedQueryReadOptions extends CreateQueryOccurrenceOptions {
  readonly target?: ManagedQueryExactTarget;
}

export interface OpenInstalledManagedQueryReadOptions {
  readonly owner: string;
  readonly occurrence: string;
  readonly target: ManagedQueryExactTarget;
  readonly delivery?: ManagedQueryDelivery;
}

export interface ManagedQueryDelivery {
  readonly settlement: "route-preload" | "active-key" | "ordinary-revalidation";
  readonly activeLeafRouteIds: readonly string[];
}

interface ActiveManagedQueryRead {
  readonly queryUseSiteId: string;
  readonly target: ManagedQueryExactTarget;
  readonly delivery: ManagedQueryDelivery | undefined;
  readonly occurrence: Pick<QueryOccurrence, "captureActiveSnapshot" | "state">;
}

export interface CapturedManagedQueryViewEntry {
  readonly settlement: "route-preload" | "active-key";
  readonly queryUseSiteId: string;
  readonly queryId: string;
  /** The current table's version, which the snapshot was fetched with. */
  readonly queryVersion: string;
  readonly source: Readonly<{ callableKey: string; serverReferenceId: string }>;
  readonly publicQuery: NativeRouterPublicQuery;
  readonly snapshot: ActiveQuerySnapshotCapture;
}

export type CaptureManagedQueryViewResult =
  | {
      readonly ok: true;
      readonly leafRouteId: string;
      readonly entries: readonly CapturedManagedQueryViewEntry[];
    }
  | {
      readonly ok: false;
      readonly reason:
        | "missing-capability"
        | "invalid-route"
        | "unclassified-active-read"
        | "inactive-route-read"
        | "missing-native-query-adapter"
        | "query-version-mismatch";
    };

export interface ManagedQueryRead<Result = unknown> {
  (...args: readonly unknown[]): Result | Promise<Result | undefined> | undefined;
  readonly occurrence: QueryOccurrence<Result>;
  readonly target: ManagedQueryExactTarget | undefined;
  readonly dispose: () => void;
}

export type CreateManagedQueryReadResult<Result = unknown> =
  | {
      readonly ok: true;
      readonly read: ManagedQueryRead<Result>;
    }
  | {
      readonly ok: false;
      readonly fault: Extract<CreateQueryOccurrenceResult<Result>, { ok: false }>["fault"];
    };

type ManagedQueryState<Result> = ReturnType<QueryOccurrence<Result>["state"]>;

type PendingWait<Result> = {
  readonly promise: Promise<Result | undefined>;
  readonly settleDisposed: (state: ManagedQueryState<Result>) => void;
};

/** One in-flight thenable per occurrence so repeated Suspense reads stay identical. */
const pendingByOccurrence = new WeakMap<object, PendingWait<unknown>>();
const disposedManaged = new WeakSet<object>();
const DISPOSED_QUERY_SELECTION = Object.freeze({
  ok: false as const,
  failure: Object.freeze({ reason: "query-occurrence-disposed" }),
});

function managedValue<Result>(state: ManagedQueryState<Result>): Result | undefined {
  return state.status === "ready" || state.status === "stale" ? state.value : undefined;
}

function settlePendingFromState<Result>(
  state: ManagedQueryState<Result>,
  disposing: boolean,
  finish: (complete: () => void) => void,
  resolvePromise: (value: Result | undefined) => void,
  rejectPromise: (reason: unknown) => void,
): void {
  if (state.status === "ready" || state.status === "stale") {
    finish(() => resolvePromise(state.value));
    return;
  }
  if (state.status === "failed") {
    markManagedQueryFailure(state.error);
    finish(() => rejectPromise(state.error));
    return;
  }
  if (disposing) {
    finish(() => resolvePromise(undefined));
  }
}

function settleDisposedPending<Result>(occurrence: object, state: ManagedQueryState<Result>): void {
  const pending = pendingByOccurrence.get(occurrence);
  if (pending === undefined) return;
  pending.settleDisposed(state);
}

function pendingThen<Result>(occurrence: QueryOccurrence<Result>): Promise<Result | undefined> {
  const cached = pendingByOccurrence.get(occurrence);
  if (cached !== undefined) {
    return cached.promise as Promise<Result | undefined>;
  }

  let unsubscribe = (): void => {};
  let settled = false;
  let resolvePromise: (value: Result | undefined) => void;
  let rejectPromise: (reason: unknown) => void;
  const promise = new NativePromise<Result | undefined>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  const finish = (complete: () => void): void => {
    if (settled) return;
    settled = true;
    pendingByOccurrence.delete(occurrence);
    complete();
    // FILE/COMMENT — settlement cleanup chokepoint: an out-of-contract unsubscribe
    // that throws before detach may retain this settled listener until final owned
    // binding disposal. Production QueryBindingImpl unsubscribe is no-throw; state and
    // settlement remain correct. Reassess before a future trust-class transition.
    runCleanup(unsubscribe);
  };
  const settleFrom = (state: ManagedQueryState<Result>, disposing: boolean): void => {
    settlePendingFromState(state, disposing, finish, resolvePromise, rejectPromise);
  };
  pendingByOccurrence.set(occurrence, {
    promise,
    settleDisposed: (state) => settleFrom(state as ManagedQueryState<Result>, true),
  });
  try {
    unsubscribe = occurrence.onStateChange((state) => settleFrom(state, false));
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    finish(() => resolvePromise(undefined));
    runCleanup(() => occurrence.dispose());
    throw error;
  }
  if (settled) runCleanup(unsubscribe);
  else settleFrom(occurrence.state(), false);
  return promise;
}

function runCleanup(cleanup: () => void): void {
  try {
    cleanup();
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    // Preserve the original subscribe/register error.
  }
}

/**
 * The failure a read of `state` throws, marked as a managed read's: a failed entry's, or the server
 * code fault (`serverCodeFaultOf`) of a refresh whose entry kept its earlier value, which fails the
 * reader as a first load does. Any other failed refresh keeps the value.
 */
function thrownFailure<Result>(state: ManagedQueryState<Result>): object | undefined {
  if (state.status !== "failed" && state.status !== "stale") return undefined;
  const failure = state.error;
  if (failure === undefined) return undefined;
  markManagedQueryFailure(failure);
  return state.status === "failed" || serverCodeFaultOf(failure) !== undefined
    ? failure
    : undefined;
}

/**
 * Read the current QueryRuntime value. Ready and stale return the snapshot, except a stale entry
 * whose refresh failed on a server code fault. Failed, and that stale entry, throw the checked
 * QueryRuntime error — never undefined, never cache.
 * Unresolved returns one stable thenable per occurrence, so a direct read and
 * every Solid computation (`createMemo`, `createProjection`, `createOptimistic`,
 * `createOptimisticStore`) adopts it as a pending source, as it would the
 * authored query's promise. Only a disposed occurrence reads as undefined.
 */
export function readManagedQuery<Result>(
  occurrence: QueryOccurrence<Result>,
): Result | Promise<Result | undefined> | undefined {
  const state = occurrence.state();
  if (state.status === "ready") return state.value;
  const failure = thrownFailure(state);
  if (failure !== undefined) throw failure;
  if (state.status === "stale") return state.value;
  if (disposedManaged.has(occurrence)) return undefined;
  return pendingThen(occurrence);
}

export function createManagedQueryRead<Result = unknown>(
  options: CreateManagedQueryReadOptions,
): CreateManagedQueryReadResult<Result> {
  const opened = createQueryOccurrence<Result>({
    owner: options.owner,
    occurrence: options.occurrence,
    runtime: options.runtime,
    resources: options.resources,
  });
  if (!opened.ok) return opened;

  const target =
    options.target === undefined ? undefined : Object.freeze({ queryId: options.target.queryId });
  // select/snapshot may notify while a memo is already reading this signal.
  const [revision, bump] = createSignal(0, { ownedWrite: true });
  let closed = false;
  let unsubscribeBump = (): void => {};
  let bumpToken: number | undefined;
  /** True while `refetch` runs: the reader calls it inside its own computation. */
  let refetching = false;
  let lastState: ManagedQueryState<Result> = opened.occurrence.state();
  let occurrence!: QueryOccurrence<Result>;
  const close = (): void => {
    if (closed) return;
    closed = true;
    disposedManaged.add(occurrence);
    let stateFailure: unknown;
    let settlementFailure: unknown;
    let cleanupFailure: unknown;
    let disposalFailure: unknown;
    try {
      const current = opened.occurrence.state();
      if (current.status !== "unresolved") lastState = current;
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      stateFailure = error;
    }
    try {
      settleDisposedPending(occurrence, lastState);
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      settlementFailure = error;
    }
    try {
      unsubscribeBump();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      cleanupFailure = error;
    }
    try {
      opened.occurrence.dispose();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      disposalFailure = error;
    }
    const failure = settlementFailure ?? disposalFailure ?? stateFailure ?? cleanupFailure;
    if (failure !== undefined) throw failure;
  };
  const dispose = (): void => {
    if (closed) return;
    let cleanupFailure: unknown;
    if (bumpToken !== undefined) {
      try {
        options.resources.consume(options.owner, bumpToken);
      } catch (error) {
        if (isPermanentReactiveHalt(error)) throw error;
        cleanupFailure = error;
      }
    }
    let closeFailure: unknown;
    try {
      close();
    } catch (error) {
      if (isPermanentReactiveHalt(error)) throw error;
      closeFailure = error;
    }
    const failure = closeFailure ?? cleanupFailure;
    if (failure !== undefined) throw failure;
  };
  const select = <Args extends readonly unknown[]>(
    selection: QuerySelection<Args, Result> | undefined,
  ): ReturnType<QueryOccurrence<Result>["select"]> =>
    closed ? DISPOSED_QUERY_SELECTION : opened.occurrence.select(selection);
  occurrence = Object.freeze(
    Object.assign((): Result | undefined => managedValue(lastState), {
      identity: opened.occurrence.identity,
      select,
      state: (): ManagedQueryState<Result> => lastState,
      latest: (): Result | undefined => lastState.latest,
      error: (): ManagedQueryState<Result>["error"] => lastState.error,
      onStateChange: (
        listener: Parameters<QueryOccurrence<Result>["onStateChange"]>[0],
      ): (() => void) => {
        if (closed) return (): void => {};
        return opened.occurrence.onStateChange(listener);
      },
      refetch: (): boolean => {
        if (closed) return false;
        refetching = true;
        try {
          return opened.occurrence.refetch();
        } finally {
          refetching = false;
        }
      },
      captureSnapshotTarget: () => (closed ? undefined : opened.occurrence.captureSnapshotTarget()),
      captureActiveSnapshot: () => (closed ? undefined : opened.occurrence.captureActiveSnapshot()),
      dispose,
    }),
  );

  try {
    let acceptingBumps = false;
    unsubscribeBump = opened.occurrence.onStateChange((state) => {
      if (closed) return;
      lastState = state;
      if (!acceptingBumps) return;
      // The state a refetch publishes as it opens reaches the reader that asked for it through
      // `lastState`, in that same run. Bumped inside that run, inside a release's held render,
      // the reader missed every later bump: the answer the refetch brought never repainted.
      if (refetching)
        queueMicrotask(() => {
          if (!closed) bump((n) => n + 1);
        });
      else bump((n) => n + 1);
    });
    acceptingBumps = true;
    bumpToken = options.resources.register(options.owner, "cleanup", close);
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    runCleanup(close);
    throw error;
  }

  const read = Object.assign(
    (..._args: readonly unknown[]): Result | Promise<Result | undefined> | undefined => {
      revision();
      return readManagedQuery(occurrence);
    },
    { occurrence, target, dispose },
  );
  return Object.freeze({
    ok: true as const,
    read: Object.freeze(read),
  });
}

/** Emit path: open or throw the checked occurrence fault. */
export function openManagedQueryRead<Result = unknown>(
  options: CreateManagedQueryReadOptions,
): ManagedQueryRead<Result> {
  const opened = createManagedQueryRead<Result>(options);
  if (!opened.ok) throw opened.fault;
  return opened.read;
}

function openAdmittedManagedQueryRead<Result>(
  capability: ManagedQueryCapability,
  solidOwner: NonNullable<ReturnType<typeof getOwner>>,
  options: OpenInstalledManagedQueryReadOptions,
  admission: ManagedQueryAdmission,
): ManagedQueryRead<Result> {
  let scope = capability.scopes.get(admission.queryId);
  if (scope === undefined) {
    scope = Object.freeze(Object.create(null) as object) as QueryScopeId;
    capability.scopes.set(admission.queryId, scope);
    capability.scopeQueries.set(scope, admission.queryId);
  }
  let instances = capability.ownerInstances.get(solidOwner);
  if (instances === undefined) {
    instances = new Map();
    capability.ownerInstances.set(solidOwner, instances);
  }
  let runtimeOwner = instances.get(options.owner);
  if (runtimeOwner === undefined) {
    capability.nextOwnerInstance += 1;
    runtimeOwner = `managed-query-owner:${capability.nextOwnerInstance}`;
    instances.set(options.owner, runtimeOwner);
  }
  const read = openManagedQueryRead<Result>({
    // Private mounted-instance identity. `options.owner` remains the admitted
    // static semantic slot and `options.occurrence` remains its use-site id.
    owner: runtimeOwner,
    occurrence: options.occurrence,
    runtime: capability.runtime,
    resources: capability.resources,
    target: options.target,
  });
  let stopHostFaults = (): void => undefined;
  const owners = capability.runtimeOwnersBySlot.get(options.owner) ?? new Set<string>();
  owners.add(runtimeOwner);
  capability.runtimeOwnersBySlot.set(options.owner, owners);
  const activeRead: ActiveManagedQueryRead = Object.freeze({
    queryUseSiteId: options.occurrence,
    target: options.target,
    delivery: options.delivery,
    occurrence: read.occurrence,
  });
  capability.activeReads.add(activeRead);
  let disposeNativeTracking = (): void => undefined;
  /** Disposes the tracking root now, or once every open replacement of this read's owner ends. */
  const releaseNativeTracking = (): void => {
    const release = disposeNativeTracking;
    disposeNativeTracking = () => undefined;
    let held: DeferredTrackingDisposal | undefined;
    for (const frame of capability.replacementFrames) {
      if (!frame.owners.has(runtimeOwner)) continue;
      held ??= { dispose: release, frames: 0 };
      held.frames += 1;
      frame.deferred.push(held);
    }
    if (held === undefined) release();
  };
  const dispose = (): void => {
    try {
      stopHostFaults();
      endReadHostFault(activeRead);
      readClosed(activeRead);
      leaveUnavailableOutage(activeRead);
      releaseNativeTracking();
    } finally {
      try {
        read.dispose();
      } finally {
        capability.activeReads.delete(activeRead);
        if (capability.resources.ownerTokens(runtimeOwner).length === 0) {
          owners.delete(runtimeOwner);
          if (owners.size === 0) capability.runtimeOwnersBySlot.delete(options.owner);
        }
      }
    }
  };
  try {
    onCleanup(dispose);
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    runCleanup(dispose);
    throw error;
  }
  // A failure on a deterministic host fault or an unreachable server (`managedReadSystemFault`) is published for the reading component as the read
  // fails, whoever catches it: an authored `Errored` that shows its own fallback hides nothing.
  // Each time this read's state becomes such a failure: a re-run reader's new read reports a
  // failure it reattaches to. The read counts as failing while its state is that failure, whatever
  // another instance of its component runs.
  let published: object | undefined;
  const routerName = (): string | undefined =>
    capability.nativeAdapters.get(admission.queryId)?.plan.routerKey;
  // Whether another open read of this query still fails on a server code fault, on a first load or
  // a refresh: then this read's answer, of another argument list, ends nothing.
  const faultHeld = (): boolean => {
    for (const other of capability.activeReads) {
      if (other === activeRead || other.target.queryId !== options.target.queryId) continue;
      const held = thrownFailure(other.occurrence.state());
      if (held !== undefined && serverCodeFaultOf(held) !== undefined) return true;
    }
    return false;
  };
  const hostFaultOf = (state: ManagedQueryState<Result>): void => {
    if (state.status === "failed" && state.error === published) return;
    published = undefined;
    endReadHostFault(activeRead);
    // An answer ends the read's and the slot's outage, and the query's server code fault episode
    // once no open read of the query holds the fault: a later failure of either kind is reported
    // again.
    if (state.status === "ready") {
      leaveUnavailableOutage(activeRead);
      endUnavailableOutage(options.owner as SlotId);
      endServerCodeFault(routerName, faultHeld);
    }
    if (state.status !== "failed") return;
    if (typeof state.error !== "object" || state.error === null) {
      leaveUnavailableOutage(activeRead);
      return;
    }
    markManagedQueryFailure(state.error);
    if (publishReadHostFault(state.error, options.owner as SlotId, activeRead))
      published = state.error;
    else leaveUnavailableOutage(activeRead);
  };
  stopHostFaults = read.occurrence.onStateChange(hostFaultOf);
  hostFaultOf(read.occurrence.state());
  type NativeQueryInvocation = {
    readonly adapter: NativeRouterQueryAdapter;
    readonly encodedArguments: string;
    readonly arguments: readonly unknown[];
  };
  /** Work counters only: a Router read of this reader's first run can only be a cache miss. */
  let trackedRuns = 0;
  const trackNativeQuery = (invocation: NativeQueryInvocation) => {
    let result: unknown;
    let publicQueryThrew = false;
    try {
      const publicQuery = invocation.adapter.correlation.publicQuery;
      if (publicQuery === undefined)
        throw capabilityFault("missing-native-query-adapter", options.target);
      // A read with no fetch (a hydration value, a preloaded or single-flight entry) is kept too.
      const key = routerKeyOf(invocation.adapter, invocation.arguments);
      if (key !== undefined) keepRouterKey(capability, invocation.adapter.plan.routerKey, key);
      if (workObserved()) {
        trackedRuns += 1;
        result = withQueryReadReason(
          trackedRuns === 1 ? "router-miss" : "reader-rerun",
          false,
          () => publicQuery(...invocation.arguments),
        );
      } else {
        result = publicQuery(...invocation.arguments);
      }
    } catch (error) {
      publicQueryThrew = true;
      result = NativePromise.reject(error);
    }
    void NativePromise.resolve(result).catch(() => undefined);
    const sourceRevision =
      invocation.adapter.sourceInvocation.revisions.get(invocation.encodedArguments) ?? 0;
    return Object.freeze({
      adapter: invocation.adapter,
      encodedArguments: invocation.encodedArguments,
      result,
      sourceRevision,
      publicQueryThrew,
    });
  };
  let trackedNativeQuery:
    | {
        readonly adapter: NativeRouterQueryAdapter;
        readonly encodedArguments: string;
        readonly read: () => NonNullable<ManagedQueryCapability["reactiveQueryResult"]>;
        readonly dispose: () => void;
      }
    | undefined;
  /**
   * The state a run of this reader last threw for (`thrownFailure`). Router marks a rejected entry stale
   * (stamp -1), so its next read fetches: a later run that finds the same failure reads Router
   * again, as an `Errored`'s reset does in an export.
   */
  let deliveredFailure: ManagedQueryState<Result> | undefined;
  /**
   * Notes the outcome of this run of the reader, which reads `state`: a thrown failure marks the
   * slots that catch it until a later run returns a value (`readThrew`, `readRanClean`). True when
   * the run throws.
   */
  const noteRun = (state: ManagedQueryState<Result>): boolean => {
    const failure = thrownFailure(state);
    if (failure !== undefined) readThrew(activeRead, failure);
    else if (state.status === "ready" || state.status === "stale") readRanClean(activeRead);
    return failure !== undefined;
  };
  return Object.freeze(
    Object.assign(
      (...args: readonly unknown[]): Result | Promise<Result | undefined> | undefined => {
        // The version this selection is fetched with: the current table's.
        const versionId = queryVersionId(
          currentQueryIdentity(capability, admission.queryId).queryVersion,
        );
        const select = (): ReturnType<typeof read.occurrence.select> =>
          read.occurrence.select({
            contract: Object.freeze({
              versionId,
              arguments: admission.arguments,
              result: admission.result,
            }),
            arguments: args,
            scope,
          });
        const adapter = capability.nativeAdapters.get(options.target.queryId);
        if (adapter === undefined) {
          const selection = select();
          if (!selection.ok) throw selectionRefusal(selection, options.target);
          noteRun(read.occurrence.state());
          return read(...args);
        }
        if (adapter.correlation.publicQuery === undefined) {
          throw capabilityFault("missing-native-query-adapter", options.target);
        }
        const validatedArguments = validateTransportTuple(args, admission.arguments);
        const encodedArguments = validatedArguments.ok
          ? encodeTransportTuple(validatedArguments.value as readonly unknown[])
          : undefined;
        if (!validatedArguments.ok || encodedArguments === undefined || !encodedArguments.ok) {
          const selection = select();
          if (!selection.ok) throw selectionRefusal(selection, options.target);
          throw capabilityFault("malformed-admission", options.target);
        }
        const encodedKey = encodedArguments.encoded;
        const priorState = read.occurrence.state();
        const invocation = Object.freeze({
          adapter,
          encodedArguments: encodedKey,
          arguments: args,
        });
        let reactiveQueryResult: ReturnType<typeof trackNativeQuery>;
        const rereadFailure = priorState === deliveredFailure;
        if (getObserver() === null) {
          reactiveQueryResult = trackNativeQuery(invocation);
        } else {
          if (
            rereadFailure ||
            trackedNativeQuery?.adapter !== adapter ||
            trackedNativeQuery.encodedArguments !== encodedKey
          ) {
            trackedNativeQuery?.dispose();
            // These bookkeeping nodes have no server-rendered counterpart. Keep
            // them transparent so they cannot consume an authored hydration id
            // or adopt an unrelated serialized memo value. The root sits outside
            // the reader's owner, with that owner's context (its Router), so a
            // replacement can keep it past the reader's run (`releaseNativeTracking`);
            // the read's cleanup disposes it.
            const context = (solidOwner as { _context?: unknown })._context;
            trackedNativeQuery = runWithOwner(null, () =>
              createRoot(
                (disposeRoot) => {
                  const root = getOwner() as { _context?: unknown } | null;
                  if (root !== null && context !== undefined) root._context = context;
                  const trackedInvocation = invocation;
                  // A switch reads again the keys a reader holds, and marks stale those it released.
                  onCleanup(holdReaderKey(capability, adapter, invocation.arguments));
                  return Object.freeze({
                    adapter,
                    encodedArguments: encodedKey,
                    // Router returns a new derived Promise even for a cache hit. Keep
                    // its query-version dependency separate from managed revision
                    // publication, then consume each source revision exactly once.
                    read: createMemo(() => trackNativeQuery(trackedInvocation), {
                      transparent: true,
                    }),
                    dispose: disposeRoot,
                  });
                },
                { transparent: true },
              ),
            );
            disposeNativeTracking = trackedNativeQuery.dispose;
          }
          reactiveQueryResult = trackedNativeQuery.read();
        }
        if (
          reactiveQueryResult === undefined ||
          reactiveQueryResult.adapter !== adapter ||
          reactiveQueryResult.encodedArguments !== encodedKey
        )
          throw capabilityFault("native-query-refresh-collision", options.target);
        let versionRevisions = capability.consumedSourceRevisions.get(adapter.sourceInvocation);
        if (versionRevisions === undefined) {
          versionRevisions = new Map();
          capability.consumedSourceRevisions.set(adapter.sourceInvocation, versionRevisions);
        }
        let entryRevisions = versionRevisions.get(versionId);
        if (entryRevisions === undefined) {
          entryRevisions = new Map();
          versionRevisions.set(versionId, entryRevisions);
        }
        const sourceOpened =
          reactiveQueryResult.sourceRevision > (entryRevisions.get(encodedKey) ?? 0);
        const sourceAdoptedDuringTracking = read.occurrence.state() !== priorState;
        capability.reactiveQueryResult = reactiveQueryResult;
        let selection: ReturnType<typeof read.occurrence.select>;
        let refreshCollision = false;
        let refreshDeferred = false;
        try {
          selection = select();
          if (
            selection.ok &&
            capability.reactiveQueryResult === reactiveQueryResult &&
            !sourceAdoptedDuringTracking &&
            (sourceOpened ||
              (reactiveQueryResult.publicQueryThrew && priorState.status !== "failed"))
          ) {
            const refetched = workObserved()
              ? withQueryReadReason("source-opened", true, () => read.occurrence.refetch())
              : read.occurrence.refetch();
            refreshDeferred = !refetched;
            refreshCollision = refetched && capability.reactiveQueryResult === reactiveQueryResult;
          }
        } finally {
          if (capability.reactiveQueryResult === reactiveQueryResult) {
            capability.reactiveQueryResult = undefined;
          }
        }
        if (!selection.ok) throw selectionRefusal(selection, options.target);
        if (refreshCollision)
          throw capabilityFault("native-query-refresh-collision", options.target);
        if (!refreshDeferred) entryRevisions.set(encodedKey, reactiveQueryResult.sourceRevision);
        const delivered = read.occurrence.state();
        deliveredFailure = noteRun(delivered) ? delivered : undefined;
        return read(...args);
      },
      {
        occurrence: read.occurrence,
        target: read.target,
        dispose,
      },
    ),
  ) as ManagedQueryRead<Result>;
}

type ManagedQueryClosedPlan = Readonly<{
  admission: ManagedQueryAdmission;
  options: OpenInstalledManagedQueryReadOptions;
}>;

function checkedDelivery(value: unknown): ManagedQueryDelivery | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") throw capabilityFault("malformed-admission");
  const delivery = value as Partial<ManagedQueryDelivery>;
  if (
    (delivery.settlement !== "route-preload" &&
      delivery.settlement !== "active-key" &&
      delivery.settlement !== "ordinary-revalidation") ||
    !Array.isArray(delivery.activeLeafRouteIds) ||
    delivery.activeLeafRouteIds.some((route) => typeof route !== "string" || route.length === 0) ||
    new Set(delivery.activeLeafRouteIds).size !== delivery.activeLeafRouteIds.length ||
    Object.keys(delivery).length !== 2
  )
    throw capabilityFault("malformed-admission");
  return Object.freeze({
    settlement: delivery.settlement,
    activeLeafRouteIds: Object.freeze([...delivery.activeLeafRouteIds]),
  });
}

function closedPlan(value: unknown): ManagedQueryClosedPlan {
  if (value === null || typeof value !== "object") throw capabilityFault("malformed-admission");
  const plan = value as Partial<ManagedQueryClosedPlan>;
  const admission = plan.admission;
  const options = plan.options;
  const delivery = checkedDelivery(options?.delivery);
  if (
    admission === undefined ||
    options === undefined ||
    typeof admission.queryId !== "string" ||
    admission.queryId.length === 0 ||
    admission.arguments === undefined ||
    admission.result === undefined ||
    Object.keys(admission).length !== 3 ||
    typeof options.owner !== "string" ||
    options.owner.length === 0 ||
    typeof options.occurrence !== "string" ||
    options.occurrence.length === 0 ||
    options.target === undefined ||
    options.target === null ||
    options.target.queryId !== admission.queryId ||
    Object.keys(options.target).length !== 1
  )
    throw capabilityFault("malformed-admission", admission);
  return Object.freeze({
    admission: Object.freeze({ ...admission }),
    options: Object.freeze({
      ...options,
      ...(delivery === undefined ? {} : { delivery }),
      target: Object.freeze({ ...options.target }),
    }),
  });
}

/** Runtime-only binder installed on the private module execution context. */
export function managedQueryReadBinderFor(client: ClientExecutionContext): ManagedQueryReadBinder {
  return (input): readonly (() => unknown)[] => {
    const capability = capabilityByClient.get(client);
    if (capability === undefined || !capability.active) throw capabilityFault("missing-capability");
    if (!Array.isArray(input)) throw capabilityFault("malformed-admission");
    for (let index = 0; index < input.length; index += 1) {
      if (!Object.hasOwn(input, index)) throw capabilityFault("malformed-admission");
    }
    const plans = input.map(closedPlan);
    const pending = new Map<string, ManagedQueryAdmission>();
    const occurrences = new Set<string>();
    // Validate the whole batch before returning any reachable opener. Binding
    // is pure: the hash-admitted module holds the exact closures, and aborted
    // evaluation leaves no capability admission behind.
    for (const plan of plans) {
      const row = plan.admission;
      if (occurrences.has(plan.options.occurrence)) {
        throw capabilityFault("malformed-admission", row);
      }
      occurrences.add(plan.options.occurrence);
      const prior = pending.get(row.queryId);
      if (
        prior !== undefined &&
        (JSON.stringify(prior.arguments) !== JSON.stringify(row.arguments) ||
          JSON.stringify(prior.result) !== JSON.stringify(row.result))
      )
        throw capabilityFault("malformed-admission", row);
      pending.set(row.queryId, row);
    }
    return Object.freeze(
      plans.map((plan) => () => {
        const solidOwner = getOwner();
        if (solidOwner === null) throw capabilityFault("outside-solid-owner", plan.options.target);
        const current = capabilityByClient.get(client);
        if (current !== capability || !capability.active) {
          throw capabilityFault("missing-capability", plan.options.target);
        }
        return openAdmittedManagedQueryRead(capability, solidOwner, plan.options, plan.admission);
      }),
    );
  };
}

/** Source keys only: the version and source reference are read from the table per request. */
type NativeRouterQueryClosedPlan = Readonly<{
  ownerSlot: SlotId;
  querySiteId: string;
  queryId: string;
  sourceCallableKey: string;
  routerKey: string;
  arguments: QueryContract["arguments"];
  result: QueryContract["result"];
}>;

type NativeRouterPublicQuery = ((...args: readonly unknown[]) => unknown) &
  Readonly<{
    key: string;
    keyFor: (...args: readonly unknown[]) => string;
  }>;

type NativeRouterQueryCorrelation = {
  publicQuery?: NativeRouterPublicQuery;
  providerQuery?: NativeRouterPublicQuery;
};

type NativeRouterQueryAdapter = Readonly<{
  releaseImageId: string;
  plan: NativeRouterQueryClosedPlan;
  /** Shared by retained image copies; a lazy scope can supply Router's value later. */
  correlation: NativeRouterQueryCorrelation;
  activation: { active: boolean };
  sourceInvocation: { readonly revisions: Map<string, number> };
}>;

function nativeRouterQueryPlan(value: unknown): NativeRouterQueryClosedPlan {
  if (value === null || typeof value !== "object") throw capabilityFault("malformed-admission");
  const plan = value as Partial<NativeRouterQueryClosedPlan>;
  if (
    typeof plan.ownerSlot !== "string" ||
    plan.ownerSlot.length === 0 ||
    typeof plan.querySiteId !== "string" ||
    plan.querySiteId.length === 0 ||
    typeof plan.queryId !== "string" ||
    plan.queryId.length === 0 ||
    typeof plan.sourceCallableKey !== "string" ||
    plan.sourceCallableKey.length === 0 ||
    typeof plan.routerKey !== "string" ||
    plan.routerKey.length === 0 ||
    plan.arguments === undefined ||
    plan.result === undefined ||
    Object.keys(plan).length !== 7
  )
    throw capabilityFault("malformed-admission", plan);
  return Object.freeze({
    ownerSlot: plan.ownerSlot as SlotId,
    querySiteId: plan.querySiteId,
    queryId: plan.queryId,
    sourceCallableKey: plan.sourceCallableKey,
    routerKey: plan.routerKey,
    arguments: plan.arguments,
    result: plan.result,
  });
}

function checkedPublicQuery(
  value: unknown,
  plan: NativeRouterQueryClosedPlan,
): NativeRouterPublicQuery {
  const candidate = value as Partial<NativeRouterPublicQuery>;
  if (
    typeof value !== "function" ||
    candidate.key !== plan.routerKey ||
    typeof candidate.keyFor !== "function"
  )
    throw capabilityFault("malformed-native-query", plan);
  return value as NativeRouterPublicQuery;
}

function checkedLiveProviderQuery(
  publicQuery: NativeRouterPublicQuery,
  plan: NativeRouterQueryClosedPlan,
): NativeRouterPublicQuery | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(publicQuery, LIVE_QUERY_SOURCE_SYMBOL);
  if (descriptor === undefined) return undefined;
  const source: unknown = descriptor.value;
  const candidate = source as NativeRouterPublicQuery;
  if (
    descriptor.enumerable !== false ||
    descriptor.configurable !== false ||
    descriptor.writable !== false ||
    typeof source !== "function" ||
    source === publicQuery ||
    candidate.key !== plan.routerKey ||
    candidate.key !== publicQuery.key ||
    typeof candidate.keyFor !== "function" ||
    candidate.keyFor !== publicQuery.keyFor
  )
    throw capabilityFault("malformed-live-query-source", plan);
  return candidate;
}

function sameNativeAdapterPlan(
  left: Pick<NativeRouterQueryAdapter, "plan">,
  right: Pick<NativeRouterQueryAdapter, "plan">,
): boolean {
  return JSON.stringify(left.plan) === JSON.stringify(right.plan);
}

function replaceLiveRefreshRegistrations(capability: ManagedQueryCapability): void {
  capability.liveRefresh?.replace(
    [...capability.nativeAdapters.values()].flatMap((adapter) =>
      adapter.correlation.providerQuery === undefined ||
      adapter.correlation.publicQuery === undefined
        ? []
        : [
            Object.freeze({
              sourceCallableKey: adapter.plan.sourceCallableKey,
              queryId: adapter.plan.queryId,
              querySiteId: adapter.plan.querySiteId,
              producerIdentity: adapter.activation,
              routerKey: adapter.plan.routerKey,
              publicQuery: adapter.correlation.publicQuery,
              providerQuery: adapter.correlation.providerQuery,
            }),
          ],
    ),
  );
}

/**
 * Router keys whose staged query calls another server function than a predecessor query under the
 * same key (its source callable key differs): the Router's cached value came from the other one.
 * A body edit of the same function keeps the plan; `revalidateChangedNativeQuerySources` covers it.
 */
function changedSourceRouterKeys(
  predecessor: ReadonlyMap<string, NativeRouterQueryAdapter>,
  staged: ReadonlyMap<string, NativeRouterQueryAdapter>,
): ReadonlySet<string> {
  const sources = new Map<string, Set<string>>();
  for (const { plan } of predecessor.values()) {
    const known = sources.get(plan.routerKey) ?? new Set<string>();
    known.add(plan.sourceCallableKey);
    sources.set(plan.routerKey, known);
  }
  const changed = new Set<string>();
  for (const { plan } of staged.values()) {
    const known = sources.get(plan.routerKey);
    if (known !== undefined && !known.has(plan.sourceCallableKey)) changed.add(plan.routerKey);
  }
  return changed;
}

/** Revalidate retained native queries only after an island image and release commit. */
export function refreshRetainedNativeRouterQueries(client: ClientExecutionContext): void {
  const capability = capabilityByClient.get(client);
  if (capability === undefined || !capability.active) throw capabilityFault("missing-capability");
  capability.liveRefresh?.refreshRetainedBindings();
}

/**
 * After a table became current (a successor's, whole root or island, or a preview's or its restore):
 * revalidate the Router key of each installed native query whose source reference differs between
 * `prior` and the table current when the dispatch runs (a body edit of its
 * server function, which changes no compiled byte), so the Router stops showing a value the prior
 * function computed. Dispatched after the synchronous reveal, as `changedSourceRouterKeys` is.
 * Without the Router's revalidate there is no Router cache to correct. The commit is a switch even
 * when it re-runs no reader and moves no reference, so a query with no live binding reads once.
 */
export function revalidateChangedNativeQuerySources(
  client: ClientExecutionContext,
  prior: NativeServerIdentitiesV1 | undefined,
  next: NativeServerIdentitiesV1 | undefined,
): void {
  const capability = capabilityByClient.get(client);
  if (capability === undefined || !capability.active) return;
  readQueriesWithoutLiveBinding(capability);
  if (prior === undefined || next === undefined || prior === next || routerRevalidate === undefined)
    return;
  const revalidate = routerRevalidate;
  const changedKeys = (current: NativeServerIdentitiesV1): Set<string> => {
    const changed = new Set<string>();
    for (const { plan } of capability.nativeAdapters.values()) {
      const before = queryIdentityOf(prior, plan.queryId);
      const after = queryIdentityOf(current, plan.queryId);
      if (before !== undefined && before.sourceServerReferenceId !== after?.sourceServerReferenceId)
        changed.add(plan.routerKey);
    }
    return changed;
  };
  // Now, before the revealed readers' cache hits ask for a binding: the read below answers with
  // one, so a live list whose reference moved reads once.
  const noted = changedKeys(next);
  for (const key of noted) {
    capability.liveRefresh?.noteRevalidation(querySelection(key), "changed-source");
    // The server function, or a declaration it reaches, changed: its next crash is another code's.
    endServerCodeFault(() => key);
  }
  // Against the table current when it runs: a later change in the same task (a preview restored
  // and the next one installed) revalidates from `next` itself, and the keys `prior` read count.
  queueMicrotask(() => {
    const current = capability.identities?.peek();
    if (!capability.active || current === undefined || current === prior) return;
    const switching = capability.switchReads !== undefined || capability.replacementFrames.size > 0;
    for (const key of changedKeys(current)) {
      if (switching) capability.switchRevalidated.add(key);
      if (!noted.has(key))
        capability.liveRefresh?.noteRevalidation(querySelection(key), "changed-source");
      revalidate(querySelection(key));
    }
  });
}

function nativeSourceClosure(
  client: ClientExecutionContext,
  capability: ManagedQueryCapability,
  adapter: NativeRouterQueryAdapter,
  directSource: (...args: readonly unknown[]) => Promise<unknown>,
): (...args: readonly unknown[]) => Promise<unknown> {
  return (...args: readonly unknown[]): Promise<unknown> => {
    const installed = capability.nativeAdapters.get(adapter.plan.queryId);
    if (
      capabilityByClient.get(client) !== capability ||
      !capability.active ||
      !adapter.activation.active ||
      capability.releaseImageId !== installed?.releaseImageId ||
      installed.activation !== adapter.activation ||
      installed.correlation !== adapter.correlation ||
      !sameNativeAdapterPlan(installed, adapter)
    ) {
      return NativePromise.reject(capabilityFault("missing-capability", adapter.plan));
    }
    const validatedArguments = validateTransportTuple(args, adapter.plan.arguments);
    const encodedArguments = validatedArguments.ok
      ? encodeTransportTuple(validatedArguments.value as readonly unknown[])
      : undefined;
    if (encodedArguments?.ok) {
      const revision = adapter.sourceInvocation.revisions.get(encodedArguments.encoded) ?? 0;
      adapter.sourceInvocation.revisions.set(encodedArguments.encoded, revision + 1);
      noteReadKey(capability, adapter, args);
    }
    try {
      return NativePromise.resolve(directSource(...args));
    } catch (error) {
      return NativePromise.reject(error);
    }
  };
}

/**
 * The full Router key `args` read: Router reads only through its public query. None when Router
 * cannot key them either, so it caches nothing for them.
 */
function routerKeyOf(
  adapter: NativeRouterQueryAdapter,
  args: readonly unknown[],
): string | undefined {
  try {
    return adapter.correlation.publicQuery?.keyFor(...args);
  } catch {
    return undefined;
  }
}

/**
 * Keeps `key` among the keys of the query named `name` that Router may still serve; returns them.
 * Past the bound, the unheld ones go and the next switch reads the whole query.
 */
function keepRouterKey(
  capability: ManagedQueryCapability,
  name: string,
  key: string,
): Map<string, number> {
  let keys = capability.routerKeys.get(name);
  if (keys === undefined) capability.routerKeys.set(name, (keys = new Map()));
  if (!keys.has(key)) {
    if (keys.size >= KEPT_KEYS_PER_QUERY) {
      for (const [kept, readers] of keys) if (readers === 0) keys.delete(kept);
      capability.wholeQueryReads.add(name);
    }
    keys.set(key, 0);
  }
  return keys;
}

/**
 * Keeps each key a single-flight answer filled in Router's cache (`query.set`, no fetch, no reader)
 * that belongs to a managed query: the next switch marks it stale.
 */
export function keepRouterCacheFills(keys: readonly string[]): void {
  for (const capability of attachedCapabilities) {
    if (!capability.active) continue;
    for (const { plan } of capability.nativeAdapters.values()) {
      const selection = querySelection(plan.routerKey);
      for (const key of keys)
        if (selection.some((prefix) => key.startsWith(prefix)))
          keepRouterKey(capability, plan.routerKey, key);
    }
  }
}

/** Notes the Router key a source fetch fills and, while a switch is pending, its table. */
function noteReadKey(
  capability: ManagedQueryCapability,
  adapter: NativeRouterQueryAdapter,
  args: readonly unknown[],
): void {
  const key = routerKeyOf(adapter, args);
  if (key === undefined) return;
  keepRouterKey(capability, adapter.plan.routerKey, key);
  if (capability.switchReads !== undefined || capability.replacementFrames.size > 0)
    capability.switchReadKeys.set(key, capability.identities?.peek());
}

/** Counts a reader of `args`' Router key until the returned release runs. */
function holdReaderKey(
  capability: ManagedQueryCapability,
  adapter: NativeRouterQueryAdapter,
  args: readonly unknown[],
): () => void {
  const key = routerKeyOf(adapter, args);
  if (key === undefined) return () => undefined;
  const keys = keepRouterKey(capability, adapter.plan.routerKey, key);
  keys.set(key, (keys.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    // A released key stays: Router may serve its entry until a switch read marks it stale.
    const count = keys.get(key);
    if (count !== undefined && count > 0) keys.set(key, count - 1);
  };
}

/**
 * Publishes the read's failure. `cause` is what the query's call threw or rejected with; `query`,
 * its Router name, which a server code fault's cause message leads with (`serverCodeFaultCause`).
 * A user-fault cause (the server function's answer, such as a filter the database layer refused)
 * fails the read as that fault (`producerCauseFault`); a system cause, or none, as the system
 * KST_QUERY_PRODUCER_INVARIANT_BROKEN naming the cause, which the component did not cause.
 */
function refuseNativeAdapter(
  request: QueryProducerRequest,
  sink: QueryProducerSink,
  cause?: unknown,
  query?: string,
): { readonly dispose: () => void } {
  const named = runtimeFaultCause(cause);
  // `runtimeFaultCause` names only a `ClientExecutionError`; its own data properties, so no
  // authored getter runs.
  const own = (key: string): unknown =>
    named === undefined ? undefined : Object.getOwnPropertyDescriptor(cause, key)?.value;
  sink.publish(
    Object.freeze({
      type: "failure",
      generation: request.generation,
      failure:
        named !== undefined && own("fault") === "user"
          ? producerCauseFault({
              generation: request.generation,
              ...named,
              ...serverCodeFaultCause(cause, query),
              repairId: own("repairId") as string,
            })
          : producerFault({
              phase: "adapter",
              generation: request.generation,
              ...named,
              ...(named === undefined
                ? {}
                : { causeFault: "system" as const, ...serverCodeFaultCause(cause, query) }),
            }),
    }),
  );
  return Object.freeze({ dispose: () => undefined });
}

/**
 * Whether the current table still serves the query `opened` (its row when the read opened) from the
 * same source reference. A read answered after its table was replaced by one with another source
 * (a preview's table installed or restored, a release's or an island binding's, or their restores)
 * is dropped, not published, and its key is read again.
 */
function servesOpenedSource(
  capability: ManagedQueryCapability,
  opened: NativeServerIdentityQueryV1,
): boolean {
  const table = capability.identities?.peek();
  return (
    table !== undefined &&
    queryIdentityOf(table, opened.queryId)?.sourceServerReferenceId ===
      opened.sourceServerReferenceId
  );
}

function openNativeRouterQueryAdapter(
  capability: ManagedQueryCapability,
  adapter: NativeRouterQueryAdapter,
  request: QueryProducerRequest,
  sink: QueryProducerSink,
): { readonly dispose: () => void } {
  const { plan } = adapter;
  const publicQuery = adapter.correlation.publicQuery;
  if (publicQuery === undefined) return refuseNativeAdapter(request, sink);
  const table = capability.identities?.peek();
  // A request for a version the table no longer serves (an entry selected before a successor's
  // table became current) is never answered by the successor's function.
  const identity = table === undefined ? undefined : queryIdentityOf(table, plan.queryId);
  const scope = capability.scopes.get(plan.queryId);
  const validatedArguments = validateTransportTuple(request.arguments, plan.arguments);
  const encodedArguments = validatedArguments.ok
    ? encodeTransportTuple(validatedArguments.value as readonly unknown[])
    : undefined;
  let publicQueryKey: string | undefined;
  try {
    if (validatedArguments.ok) {
      const checkedArgs = validatedArguments.value as readonly unknown[];
      const first = publicQuery.keyFor(...checkedArgs);
      const second = publicQuery.keyFor(...checkedArgs);
      if (first === second && first.startsWith(plan.routerKey)) publicQueryKey = first;
    }
  } catch {
    // The common refusal below owns malformed public-query behavior.
  }
  if (
    !capability.active ||
    capability.releaseImageId !== adapter.releaseImageId ||
    identity === undefined ||
    request.versionId !== queryVersionId(identity.queryVersion) ||
    scope === undefined ||
    request.scope !== scope ||
    !Number.isSafeInteger(request.generation) ||
    request.generation <= 0 ||
    !validatedArguments.ok ||
    encodedArguments === undefined ||
    !encodedArguments.ok ||
    encodedArguments.encoded !== request.encodedArguments ||
    publicQueryKey === undefined
  )
    return refuseNativeAdapter(request, sink);

  const reactiveQueryResult = capability.reactiveQueryResult;
  let suppliedResult =
    reactiveQueryResult?.adapter === adapter &&
    reactiveQueryResult.encodedArguments === request.encodedArguments
      ? reactiveQueryResult
      : undefined;
  if (suppliedResult !== undefined) {
    capability.reactiveQueryResult = undefined;
  }
  // A post-commit recovery must issue a fresh native request. Its cached or
  // already tracked Promise may have started before the mutation committed.
  let forceFresh = request.afterCommit === true;
  if (forceFresh) suppliedResult = undefined;

  const checkedArguments = validatedArguments.value as readonly unknown[];
  const routerKeyOfRequest = publicQueryKey;
  let disposed = false;
  let running = false;
  let rerun = false;
  let stopWatching = (): void => undefined;
  const finishRun = (): void => {
    running = false;
    if (!rerun || disposed) return;
    rerun = false;
    runQuery();
  };
  const runQuery = (): void => {
    if (disposed) return;
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    let result: unknown;
    try {
      const fresh = forceFresh;
      if (forceFresh) {
        forceFresh = false;
        if (routerRevalidate === undefined) throw capabilityFault("missing-router-revalidate");
        routerRevalidate(publicQueryKey);
      }
      result =
        suppliedResult !== undefined
          ? suppliedResult.result
          : workObserved()
            ? withQueryReadReason(fresh ? "after-commit" : "producer-open", false, () =>
                publicQuery(...checkedArguments),
              )
            : publicQuery(...checkedArguments);
      suppliedResult = undefined;
    } catch (error) {
      refuseNativeAdapter(request, sink, error, plan.routerKey);
      finishRun();
      return;
    }
    void NativePromise.resolve(result)
      .then(
        (value) => {
          // A release that left this query's slot alone carries its adapter (same activation) to
          // the successor image, and this producer with it: its answer still lands.
          if (
            disposed ||
            !capability.active ||
            !adapter.activation.active ||
            capability.nativeAdapters.get(plan.queryId)?.activation !== adapter.activation
          )
            return;
          if (!servesOpenedSource(capability, identity)) {
            // Never shown, always read again: the key re-reads under the current table, whether or
            // not the table change revalidated it (an island binding's abort restores silently).
            const revalidate = routerRevalidate;
            if (revalidate === undefined) refuseNativeAdapter(request, sink);
            else
              queueMicrotask(() => {
                if (!disposed && capability.active) {
                  capability.liveRefresh?.noteRevalidation([routerKeyOfRequest], "source-moved");
                  revalidate(routerKeyOfRequest);
                }
              });
            return;
          }
          const validated = validateTransportValue(value, plan.result);
          if (!validated.ok) {
            refuseNativeAdapter(request, sink);
            return;
          }
          // The head a live response paired with this value; it proves what the value shows.
          const head = capability.liveRefresh?.pairedHead(publicQuery, checkedArguments, value);
          const snapshot: AuthoritativeSnapshot = Object.freeze({
            type: "snapshot",
            generation: request.generation,
            authority: "server-committed",
            completeness: "complete",
            value: validated.value,
            ...(head === undefined ? {} : { head }),
          });
          sink.publish(snapshot);
        },
        (error: unknown) => {
          if (!disposed) refuseNativeAdapter(request, sink, error, plan.routerKey);
        },
      )
      .finally(finishRun);
  };
  stopWatching =
    capability.liveRefresh?.watchRequest(publicQuery, checkedArguments, runQuery) ?? stopWatching;
  runQuery();
  return Object.freeze({
    dispose(): void {
      if (disposed) return;
      disposed = true;
      stopWatching();
    },
  });
}

/**
 * Stage the admitted producer without evaluating its authored module scope.
 * The returned correlator receives Router's public `query(...)` value when
 * that scope first executes, possibly after installation or a retained patch.
 * Router still owns preload, SSR, hydration and its native cache.
 */
export function nativeRouterQueryBinderFor(
  client: ClientExecutionContext,
  sourceBinder: AdmittedServerOperationBinder,
): NativeRouterQueryBinder {
  return (input) => {
    const plan = nativeRouterQueryPlan(input);
    const capability = capabilityByClient.get(client);
    if (capability === undefined || !capability.active)
      throw capabilityFault("missing-capability", plan);
    if (capability.releaseImageId === UNBOUND_RELEASE_IMAGE) {
      throw capabilityFault("missing-image", plan);
    }
    const directSource = sourceBinder(Object.freeze({ callableKey: plan.sourceCallableKey }));
    if (typeof directSource !== "function") throw capabilityFault("malformed-native-query", plan);
    const prior = capability.nativeAdapters.get(plan.queryId);
    if (prior !== undefined && !sameNativeAdapterPlan(prior, { plan })) {
      throw capabilityFault("native-query-correlation-mismatch", plan);
    }
    const adapter: NativeRouterQueryAdapter =
      prior ??
      Object.freeze({
        releaseImageId: capability.releaseImageId,
        plan,
        correlation: {},
        activation: { active: true },
        sourceInvocation: { revisions: new Map() },
      });
    if (prior === undefined) capability.nativeAdapters.set(plan.queryId, adapter);
    return (queryValue) => {
      const publicQuery = checkedPublicQuery(queryValue, plan);
      const providerQuery = checkedLiveProviderQuery(publicQuery, plan);
      const installed = capability.nativeAdapters.get(plan.queryId);
      if (
        capabilityByClient.get(client) !== capability ||
        !capability.active ||
        !adapter.activation.active ||
        installed?.activation !== adapter.activation ||
        installed.correlation !== adapter.correlation ||
        installed.releaseImageId !== capability.releaseImageId
      )
        throw capabilityFault("missing-capability", plan);
      if (adapter.correlation.publicQuery !== undefined) {
        if (
          adapter.correlation.publicQuery !== publicQuery ||
          adapter.correlation.providerQuery !== providerQuery
        ) {
          throw capabilityFault("native-query-correlation-mismatch", plan);
        }
      } else {
        adapter.correlation.publicQuery = publicQuery;
        adapter.correlation.providerQuery = providerQuery;
        correlatedQueryIds.set(publicQuery, plan.queryId);
        try {
          if (providerQuery !== undefined) replaceLiveRefreshRegistrations(capability);
        } catch (error) {
          delete adapter.correlation.publicQuery;
          delete adapter.correlation.providerQuery;
          throw error;
        }
      }
      return nativeSourceClosure(client, capability, adapter, directSource);
    };
  };
}

/**
 * Stage all native-query correlations for one successor and change their
 * ReleaseImage identity only when the structural patch commits. Abort restores
 * the exact predecessor map, including after a later structural commit throws.
 * A commit that stays installed revalidates the Router keys whose source server
 * function changed (`changedSourceRouterKeys`), compiled and interpreted alike.
 */
export function beginNativeRouterQueryBindings(
  client: ClientExecutionContext,
  sourceBinder: AdmittedServerOperationBinder,
  predecessorImageId: string,
  successorImageId: string,
  affectedSlots: ReadonlySet<SlotId>,
): NativeRouterQueryBindingTransaction {
  return beginNativeQueryTransaction(
    client,
    sourceBinder,
    predecessorImageId,
    successorImageId,
    affectedSlots,
    false,
  );
}

/**
 * An agent preview's native-query correlations, as a successor's (`beginNativeRouterQueryBindings`)
 * within the installed ReleaseImage: its commit replaces the adapters of `affectedSlots` and
 * records the replaced map as the capability's `previewBase`, from which any release's bindings
 * begin; its abort restores that map. A release's commit refuses while the overlay is installed,
 * so the preview's transport ends before a release commits (`previewTransportBinder`).
 */
export function beginNativeRouterQueryPreviewBindings(
  client: ClientExecutionContext,
  sourceBinder: AdmittedServerOperationBinder,
  affectedSlots: ReadonlySet<SlotId>,
): NativeRouterQueryBindingTransaction {
  const capability = capabilityByClient.get(client);
  const imageId = capability?.releaseImageId ?? UNBOUND_RELEASE_IMAGE;
  if (capability?.previewBase !== undefined) throw capabilityFault("native-query-image-mismatch");
  return beginNativeQueryTransaction(client, sourceBinder, imageId, imageId, affectedSlots, true);
}

function beginNativeQueryTransaction(
  client: ClientExecutionContext,
  sourceBinder: AdmittedServerOperationBinder,
  predecessorImageId: string,
  successorImageId: string,
  affectedSlots: ReadonlySet<SlotId>,
  preview: boolean,
): NativeRouterQueryBindingTransaction {
  if (
    predecessorImageId.length === 0 ||
    successorImageId.length === 0 ||
    [...affectedSlots].some((slot) => typeof slot !== "string" || slot.length === 0)
  ) {
    throw capabilityFault("malformed-image");
  }
  const touchedSlots = new Set<SlotId>();
  const capability = capabilityByClient.get(client);
  if (
    capability === undefined ||
    !capability.active ||
    capability.releaseImageId === UNBOUND_RELEASE_IMAGE
  ) {
    const bind = nativeRouterQueryBinderFor(client, sourceBinder);
    return Object.freeze({
      binderFor(slot: SlotId): NativeRouterQueryBinder {
        return (plan) => {
          touchedSlots.add(slot);
          return bind(plan);
        };
      },
      get touchedSlots(): ReadonlySet<SlotId> {
        return new Set(touchedSlots);
      },
      commit() {
        /* no ReleaseImage-bound native-query capability is installed */
      },
      abort() {
        /* no staged state */
      },
    });
  }
  if (capability.releaseImageId !== predecessorImageId) {
    throw capabilityFault("native-query-image-mismatch");
  }

  // Under an open preview's overlay a release begins from the saved adapters it replaced.
  const predecessorAdapters = capability.previewBase ?? capability.nativeAdapters;
  const staged = new Map<string, NativeRouterQueryAdapter>();
  let installedAdapters: Map<string, NativeRouterQueryAdapter> | undefined;
  let state: "open" | "committed" | "aborted" = "open";

  const bind = (slot: SlotId, input: unknown) => {
    const plan = nativeRouterQueryPlan(input);
    if (state !== "open") throw capabilityFault("closed-native-query-transaction", plan);
    if (
      !affectedSlots.has(slot) ||
      plan.ownerSlot !== slot ||
      capabilityByClient.get(client) !== capability ||
      !capability.active
    ) {
      throw capabilityFault("missing-capability", plan);
    }
    touchedSlots.add(slot);
    const directSource = sourceBinder(Object.freeze({ callableKey: plan.sourceCallableKey }));
    if (typeof directSource !== "function") throw capabilityFault("malformed-native-query", plan);
    const prior = staged.get(plan.queryId);
    if (prior !== undefined && JSON.stringify(prior.plan) !== JSON.stringify(plan)) {
      throw capabilityFault("native-query-correlation-mismatch", plan);
    }
    const adapter: NativeRouterQueryAdapter =
      prior ??
      Object.freeze({
        releaseImageId: successorImageId,
        plan,
        correlation: {},
        activation: { active: false },
        sourceInvocation: { revisions: new Map() },
      });
    const incumbent = predecessorAdapters.get(plan.queryId);
    // A declaration moved to another module (a page moved into its folder as `index`) keeps its
    // query id under a new owner slot; the commit drops the incumbent with its affected slot.
    if (
      incumbent !== undefined &&
      !sameNativeAdapterPlan(
        affectedSlots.has(incumbent.plan.ownerSlot)
          ? { plan: { ...incumbent.plan, ownerSlot: plan.ownerSlot } }
          : incumbent,
        adapter,
      )
    ) {
      throw capabilityFault("native-query-correlation-mismatch", plan);
    }
    if (prior === undefined) staged.set(plan.queryId, adapter);
    return (queryValue: unknown) => {
      if (state === "aborted") throw capabilityFault("closed-native-query-transaction", plan);
      const publicQuery = checkedPublicQuery(queryValue, plan);
      const providerQuery = checkedLiveProviderQuery(publicQuery, plan);
      if (state === "open") {
        if (
          capabilityByClient.get(client) !== capability ||
          !capability.active ||
          capability.releaseImageId !== predecessorImageId ||
          (capability.previewBase ?? capability.nativeAdapters) !== predecessorAdapters
        ) {
          throw capabilityFault("missing-capability", plan);
        }
      } else {
        const installed = capability.nativeAdapters.get(plan.queryId);
        if (
          capabilityByClient.get(client) !== capability ||
          !capability.active ||
          !adapter.activation.active ||
          installed?.activation !== adapter.activation ||
          installed.correlation !== adapter.correlation ||
          installed.releaseImageId !== capability.releaseImageId
        ) {
          throw capabilityFault("missing-capability", plan);
        }
      }
      if (adapter.correlation.publicQuery !== undefined) {
        if (
          adapter.correlation.publicQuery !== publicQuery ||
          adapter.correlation.providerQuery !== providerQuery
        ) {
          throw capabilityFault("native-query-correlation-mismatch", plan);
        }
      } else {
        adapter.correlation.publicQuery = publicQuery;
        adapter.correlation.providerQuery = providerQuery;
        correlatedQueryIds.set(publicQuery, plan.queryId);
        try {
          if (state === "committed" && providerQuery !== undefined) {
            replaceLiveRefreshRegistrations(capability);
          }
        } catch (error) {
          delete adapter.correlation.publicQuery;
          delete adapter.correlation.providerQuery;
          throw error;
        }
      }
      return nativeSourceClosure(client, capability, adapter, directSource);
    };
  };

  return Object.freeze({
    binderFor(slot: SlotId): NativeRouterQueryBinder {
      return (plan) => bind(slot, plan);
    },
    get touchedSlots(): ReadonlySet<SlotId> {
      return new Set(touchedSlots);
    },
    commit(): void {
      if (state !== "open") return;
      if (
        capabilityByClient.get(client) !== capability ||
        !capability.active ||
        capability.releaseImageId !== predecessorImageId ||
        capability.nativeAdapters !== predecessorAdapters
      )
        throw capabilityFault("native-query-image-mismatch");
      const changedKeys = changedSourceRouterKeys(predecessorAdapters, staged);
      if (changedKeys.size > 0 && routerRevalidate === undefined) {
        throw capabilityFault("missing-router-revalidate");
      }
      const successorAdapters = new Map<string, NativeRouterQueryAdapter>();
      for (const [queryId, adapter] of predecessorAdapters) {
        if (affectedSlots.has(adapter.plan.ownerSlot)) continue;
        successorAdapters.set(
          queryId,
          Object.freeze({
            ...adapter,
            releaseImageId: successorImageId,
          }),
        );
      }
      for (const [queryId, adapter] of staged) successorAdapters.set(queryId, adapter);
      capability.nativeAdapters = successorAdapters;
      capability.releaseImageId = successorImageId;
      try {
        replaceLiveRefreshRegistrations(capability);
      } catch (error) {
        capability.nativeAdapters = predecessorAdapters;
        capability.releaseImageId = predecessorImageId;
        try {
          replaceLiveRefreshRegistrations(capability);
        } catch {
          /* retain the original refusal */
        }
        throw error;
      }
      const successorActivations = new Set(
        [...successorAdapters.values()].map((adapter) => adapter.activation),
      );
      for (const adapter of predecessorAdapters.values()) {
        if (!successorActivations.has(adapter.activation)) adapter.activation.active = false;
      }
      for (const adapter of staged.values()) adapter.activation.active = true;
      installedAdapters = successorAdapters;
      if (preview) capability.previewBase = predecessorAdapters;
      state = "committed";
      if (changedKeys.size === 0) return;
      // After the synchronous reveal this commit joins: a reveal that failed aborted this
      // transaction, and its predecessor's cached values are still the right ones.
      queueMicrotask(() => {
        if (
          state !== "committed" ||
          !capability.active ||
          capability.nativeAdapters !== installedAdapters
        )
          return;
        for (const key of changedKeys) {
          capability.liveRefresh?.noteRevalidation(querySelection(key), "changed-callable");
          routerRevalidate!(querySelection(key));
        }
      });
    },
    abort(): void {
      if (state === "aborted") return;
      if (
        state === "committed" &&
        capabilityByClient.get(client) === capability &&
        capability.active &&
        capability.releaseImageId === successorImageId &&
        capability.nativeAdapters === installedAdapters
      ) {
        capability.nativeAdapters = predecessorAdapters;
        capability.releaseImageId = predecessorImageId;
        for (const adapter of staged.values()) adapter.activation.active = false;
        for (const adapter of predecessorAdapters.values()) adapter.activation.active = true;
        replaceLiveRefreshRegistrations(capability);
      }
      if (preview && state === "committed" && capability.previewBase === predecessorAdapters)
        capability.previewBase = undefined;
      for (const adapter of staged.values()) adapter.activation.active = false;
      staged.clear();
      state = "aborted";
    },
  });
}

/**
 * Binding-only successors retain the executed query body and its closed source keys: every bound
 * query exists in B's table (`identities`) with the same query site, Router key and source callable.
 * Its version and source reference may differ; they are read per request.
 */
export function assertRetainedNativeRouterQueryBindings(
  client: ClientExecutionContext,
  identities: NativeServerIdentitiesV1,
): void {
  const capability = capabilityByClient.get(client);
  if (capability === undefined || !capability.active) throw capabilityFault("missing-capability");
  for (const adapter of capability.nativeAdapters.values()) {
    const next = queryIdentityOf(identities, adapter.plan.queryId);
    if (
      next === undefined ||
      next.declarationId !== adapter.plan.querySiteId ||
      next.routerKey !== adapter.plan.routerKey ||
      callableKeyOf(identities, next.sourceServerReferenceId) !== adapter.plan.sourceCallableKey
    ) {
      throw capabilityFault("native-query-correlation-mismatch", adapter.plan);
    }
  }
}
