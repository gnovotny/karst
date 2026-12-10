import {
  LIVE_QUERY_BINDING_HEADER,
  LIVE_QUERY_HYDRATION_PREFIX,
} from "../image-shared/live-query-constants";
export {
  LIVE_QUERY_BINDING_HEADER,
  LIVE_QUERY_HYDRATION_PREFIX,
} from "../image-shared/live-query-constants";
import { sharedConfig } from "solid-js/internal";
import type { InvocationTransportPort, QueryRefreshEvent } from "../index";
import {
  ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES,
  ACTIVE_QUERY_KEYS_MAX_ROWS,
  QUERY_COVERAGE_HEADER,
  cursorReaches,
  encodeQueryCoverageRequest,
  queryResponseValueDigest,
  validateQueryResponseMetadataV3,
  type ChangeCursor,
  type QueryCoverageRequestV1,
  type QueryResponseMetadataV3,
} from "@karst/server-operation/query";
import { encodeTransportTuple } from "@karst/server-operation";
import { workCount, workObserved } from "@karst/crypto/work";
import { ClientExecutionError, isServerCodeFault, settledFaultError } from "../execution-error";

/**
 * Work-counter attribution of each live query read the page sends: why the read went on the wire,
 * counted as `client-runtime.query-read.<reason>` when a harness observes work. A synchronous
 * scope names the reason of the reads sent inside it; a weak scope gives way to an enclosing
 * strong one and to a reason the read's session recorded (a Router revalidation it asked for,
 * whose read the Router sends later).
 */
let scopeReason: string | undefined;
let scopeStrong = false;

/**
 * Run `run` with `reason` attributed to the reads it sends. Call it only while `workObserved()`:
 * unobserved, the caller runs its read directly.
 */
export function withQueryReadReason<T>(reason: string, strong: boolean, run: () => T): T {
  if (scopeStrong && !strong) return run();
  const outerReason = scopeReason;
  const outerStrong = scopeStrong;
  scopeReason = reason;
  scopeStrong = strong;
  try {
    return run();
  } finally {
    scopeReason = outerReason;
    scopeStrong = outerStrong;
  }
}

/**
 * In-place updates of this document in flight: a patch from its preparation until it commits or
 * aborts, and a replacement of query subscribers until its successor runs read. A read that a fence
 * or a failed binding asks for waits until none is, so it is sent under the successor's release
 * headers and table, once, whatever arrived meanwhile. A fence waits for the next one to settle:
 * the host fences at a switch before the page hears of the update that follows it.
 */
let updatesInFlight = 0;
/** In-place updates of this document that settled; a binding request notes it at its send. */
let updatesSettled = 0;
const afterUpdates = new Set<() => void>();

/** Hold the reads that wait for in-place updates; the result releases this hold, once. */
export function holdInPlaceUpdate(): () => void {
  updatesInFlight += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    updatesInFlight -= 1;
    updatesSettled += 1;
    if (updatesInFlight === 0) queueMicrotask(runAfterUpdates);
  };
}

function runAfterUpdates(): void {
  if (updatesInFlight > 0) return;
  const runs = [...afterUpdates];
  afterUpdates.clear();
  for (const run of runs) run();
}

/**
 * Run `run` in a microtask once no in-place update is in flight, or with `next`, once the next one
 * settles (one in flight now, else the next to begin); the result cancels it.
 */
function whenNoUpdate(run: () => void, next = false): () => void {
  let cancelled = false;
  const once = (): void => {
    if (!cancelled) run();
  };
  if (updatesInFlight === 0 && !next) queueMicrotask(once);
  else afterUpdates.add(once);
  return () => {
    cancelled = true;
    afterUpdates.delete(once);
  };
}

/**
 * Run `run` once no in-place update is in flight (with `next`, once the next one settles), or after
 * `ms` whatever is; the result cancels it.
 */
export function afterInPlaceUpdates(
  run: () => void,
  next = false,
  ms = UPDATE_WAIT_MAX_MS,
): () => void {
  let done = false;
  const once = (): void => {
    if (done) return;
    cancel();
    run();
  };
  const cancelWait = whenNoUpdate(once, next);
  const deadline = setTimeout(once, ms);
  const cancel = (): void => {
    done = true;
    cancelWait();
    clearTimeout(deadline);
  };
  return cancel;
}

const LIVE_QUERY_KEY_HEADER = "x-karst-query-key";
export const LIVE_QUERY_PROVIDER_SYMBOL = Symbol.for("karst.reactive-data.provider.v1");
export const LIVE_QUERY_SOURCE_SYMBOL = Symbol.for("karst.reactive-data.refresh-source.v1");
/**
 * The real `Promise`, captured at module load. While Solid replays a memo that has a serialized
 * value (`subFetch` in `solid-kernel/solid/src/client/hydration.ts`) it swaps the global `Promise`
 * for an inert mock. A query read inside such a memo reaches this module during the swap: an
 * `instanceof Promise` check then fails on the real hydrated promise (the entry was deleted and
 * the query refetched), and `new Promise` would build a mock whose executor never runs.
 */
const NativePromise = Promise;

/** A KST_QUERY_CAPABILITY_INVALID refusal with its registered `reason`. */
function liveQueryFault(
  reason: "missing-capability" | "duplicate-capability" | "runtime-fault",
  message: string,
): ClientExecutionError {
  return new ClientExecutionError("KST_QUERY_CAPABILITY_INVALID", message, "system", { reason });
}
/**
 * A binding request's answer: whether a binding opened, or the fault its query settled failed on,
 * which a read waiting on that request fails as.
 */
type BindingAnswer = boolean | ClientExecutionError;
const RECOVERY_INITIAL_DELAY_MS = 1_000;
const RECOVERY_MAX_DELAY_MS = 30_000;
/**
 * The longest a read waits for in-place updates. A patch's hold spans fetching its modules, so a
 * slow network can hold it for seconds; past this the read goes under whatever release the page
 * presents, and a refusal (KST_IMAGE_TRANSITION_PENDING) retries on the recovery delay.
 */
const UPDATE_WAIT_MAX_MS = 10_000;
/** How long a reader of a failed hydration value waits for a read that replaces it. */
const HYDRATION_REREAD_DEADLINE_MS = 30_000;
/** How long an in-flight action may hold a refresh; the host's first repeat comes as late. */
const ACTION_REFRESH_HOLD_MS = 5_000;

type PublicQuery = ((...args: never[]) => unknown) & {
  readonly key: string;
  readonly keyFor: (...args: never[]) => string;
};

export interface LiveQueryRefreshPort {
  readonly open: (
    request: { readonly binding: string },
    sink: { readonly publish: (event: QueryRefreshEvent) => void },
  ) => { readonly dispose: () => void };
  /** A live read went on the wire; the returned function says its answer is decoded. */
  readonly beginRead?: () => () => void;
}

/**
 * A native query's live registration, by source keys. Its source reference id is read from the
 * current table (`sourceReference`) when a request is sent, and each response is checked against
 * the reference its request carried.
 */
export interface LiveQueryRegistration {
  readonly sourceCallableKey: string;
  readonly queryId: string;
  readonly querySiteId: string;
  /** Existing native adapter activation; retained successors preserve this object. */
  readonly producerIdentity: object;
  readonly routerKey: string;
  readonly publicQuery: PublicQuery;
  /** Exact inner Router query passed by withLiveRefresh to its provider. */
  readonly providerQuery: PublicQuery;
}

type Session = {
  readonly key: string;
  readonly cacheKey: string;
  readonly encodedArguments: string;
  /** The arguments the session was opened with; every read of it encodes to `encodedArguments`. */
  readonly arguments: readonly unknown[];
  readonly sourceCallableKey: string;
  readonly enrollments: Map<
    PublicQuery,
    { readonly registration: LiveQueryRegistration; readonly epoch: number }
  >;
  readonly callbacks: Set<{ readonly callback: () => void; readonly query: PublicQuery }>;
  readonly checkedCallbacks: Set<{ readonly callback: () => void; readonly query: PublicQuery }>;
  readonly managedViews: Set<ManagedView>;
  readonly viewOwners: Map<ManagedView, PublicQuery>;
  hydrated?: { readonly metadata: QueryResponseMetadataV3; readonly value: unknown };
  hydrationSuperseded: boolean;
  /** Readers of a failed hydration value, each answered by the first replacing read to settle. */
  readonly hydrationRereads: Set<(read: Promise<unknown>) => void>;
  /** The furthest-ahead response metadata paired with a value of this session. */
  paired?: QueryResponseMetadataV3;
  /** The checked read whose request carries `requestSequence`; older responses follow it. */
  newest?: { readonly sequence: number; readonly delivered: Promise<unknown> };
  rosterRevision: number;
  requestedCoverageRevision?: number;
  current?: BindingConnection;
  candidate?: BindingConnection;
  reconnects: number;
  refetches: number;
  requestSequence: number;
  recoveryDelayMs: number;
  recoveryTimer?: ReturnType<typeof setTimeout>;
  /** A refused binding request was reported in this recovery run (reset once a binding attaches). */
  refusalReported?: boolean;
  /** In-flight actions whose answer may carry this session's value and binding. */
  actionHolds: number;
  /** A refresh arrived during a hold: an answer that carries a binding drops it, else it runs. */
  refreshHeld: boolean;
  /** Ends the hold of a read that began under a hold, once that read's binding opens. */
  readHold?: () => void;
  /** Cancels the read a fence or a failed binding asked for, while it waits for in-place updates. */
  awaitingRead?: () => void;
  /**
   * Ends a carried binding's attach while it waits for an update the page has not installed. Only
   * the session's end calls it: that update replaces the page's modules, and the producer change it
   * brings must not end the attach that update lets through.
   */
  awaitingAttach?: () => void;
  /**
   * Ends a binding request's wait to ask again after a KST_IMAGE_TRANSITION_PENDING refusal: with
   * `woken`, to ask now (a binding opened), else because the session ended.
   */
  awaitingBinding?: (woken?: boolean) => void;
  /** When the session's current wait for in-place updates began (`UPDATE_WAIT_MAX_MS`). */
  waitingSince?: number;
  /** A Router revalidation of this session asked for a read that has not gone out yet. */
  readExpected?: boolean;
  /** The binding request in flight for a value the page already shows. */
  bindingRequest?: Promise<BindingAnswer>;
  /** The host fenced the last binding: its value stands until a read shows another. */
  fenced?: boolean;
  /**
   * Work counters only: why this session asked for its next read. Dropped after the task that set
   * it, so a read that never follows labels no later one.
   */
  readReason?: { readonly reason: string };
};

type Acceptance = {
  readonly promise: Promise<boolean>;
  readonly resolve: (accepted: boolean) => void;
};

type BindingConnection = {
  readonly binding: string;
  readonly acceptance: Acceptance;
  readonly dispose: () => void;
};

type RequestAttempt = {
  readonly session: Session;
  readonly publicQuery: PublicQuery;
  readonly producerEpoch: number;
  readonly producerEpochs: readonly number[];
  /** The reference id this request is sent with, read from the table when it began. */
  readonly sourceServerReferenceId: string;
  sequence?: number;
  readDecoded?: () => void;
  responseObserved: boolean;
  binding?: string;
  readonly encodedArguments: string;
  readonly coverageRequest?: QueryCoverageRequestV1;
  metadata?: QueryResponseMetadataV3;
  /** Work counters only: a read whose reason is its own (a binding request). */
  readonly reason?: string;
};

export interface ManagedView {
  readonly acceptBase: (
    metadata: QueryResponseMetadataV3,
    value: unknown,
    roster: QueryCoverageRequestV1 | undefined,
  ) => void;
  readonly tokens: Set<string>;
  readonly sequenceOf: (token: string) => number | undefined;
  readonly reportCapacity: (input: {
    readonly axis: "coverage-tokens" | "coverage-bytes" | "request-header-bytes";
    readonly actual: number;
    readonly limit: number;
  }) => void;
  readonly onProducerChange: () => void;
}

function base64urlLength(bytes: number): number {
  return Math.floor(bytes / 3) * 4 + (bytes % 3 === 0 ? 0 : (bytes % 3) + 1);
}

export interface LiveQueryCheckedRequest {
  readonly finish: () => void;
  readonly accept: () => Promise<boolean>;
  readonly metadata: () => QueryResponseMetadataV3 | undefined;
}

type CheckedRequest = LiveQueryCheckedRequest & {
  readonly session: Session;
  /** `accept`, with the fault a cache hit's binding request's query failed on in place of `false`. */
  readonly answer: () => Promise<BindingAnswer>;
  /** Record this read's delivery when its request is the session's newest. */
  readonly delivered: (delivered: Promise<unknown>) => void;
  /** A newer request of this query was sent after this one; session and enrollment are current. */
  readonly superseded: () => boolean;
  /** The newer read that superseded this one's response, if any. */
  readonly successor: () => Promise<unknown> | undefined;
};

type Driver = {
  readonly checkedProducer?: true;
  owns(query: PublicQuery): boolean;
  subscribe(
    query: PublicQuery,
    args: readonly unknown[],
    onRefresh: () => void,
  ): (() => void) | null;
  invoke(query: PublicQuery, args: readonly unknown[], run: () => unknown): unknown;
};

type ProviderHub = {
  readonly revision: 1;
  readonly drivers: Set<Driver>;
  readonly refresh: Readonly<{
    readonly subscribe: Driver["subscribe"];
    readonly invoke: Driver["invoke"];
  }>;
  readonly optimism?: unknown;
};

type HydrationRegistry = {
  readonly r: Record<string, unknown>;
};

function hydrationRegistry(): HydrationRegistry | null {
  const has = sharedConfig.has;
  const load = sharedConfig.load;
  if (has === undefined && load === undefined) return null;
  const registry = (
    globalThis as typeof globalThis & {
      _$HY?: unknown;
    }
  )._$HY;
  if (
    typeof has !== "function" ||
    typeof load !== "function" ||
    registry === null ||
    typeof registry !== "object" ||
    Array.isArray(registry) ||
    (registry as { r?: unknown }).r === null ||
    typeof (registry as { r?: unknown }).r !== "object" ||
    Array.isArray((registry as { r?: unknown }).r)
  ) {
    throw liveQueryFault("runtime-fault", "pinned Solid hydration registry shape drifted");
  }
  return registry as HydrationRegistry;
}

function exactCacheKey(query: PublicQuery, args: readonly unknown[], routerKey: string): string {
  const first = Reflect.apply(query.keyFor, query, args) as unknown;
  const second = Reflect.apply(query.keyFor, query, args) as unknown;
  if (typeof first !== "string" || first !== second || !first.startsWith(routerKey)) {
    throw liveQueryFault("runtime-fault", "native query cache key refused");
  }
  return first;
}

/** A session outlives a release swap: it is keyed by source keys, never by a reference id. */
function managedSessionKey(
  sourceCallableKey: string,
  cacheKey: string,
  encodedArguments: string,
): string {
  return JSON.stringify([sourceCallableKey, cacheKey, encodedArguments]);
}

/**
 * The value digest of the value the Router's document-wide query cache holds, per managed session
 * key and the source reference that produced it (`shownValueKey`), as last paired by any coordinator
 * in this document. The Router cache outlives a discarded root (a failed hydration) and a released
 * session, so a fresh read can be a cache hit that sends no request; its binding request compares
 * against this. Only the digest vouches for what the page shows: another user's answer can share
 * the head, and any write to the table moves the head of a value it did not change. Absent means
 * unknown. An evicted key reads as unknown, which costs at most one refresh. A digest another
 * release's function paired never vouches for this one's.
 */
const shownValues = new Map<string, string>();
/** The promises `ensureSession` left in the registry: pending, but their sibling is consumed. */
const hydrationWrappers = new WeakSet<object>();

function shownValueKey(sessionKey: string, sourceServerReferenceId: string): string {
  return JSON.stringify([sessionKey, sourceServerReferenceId]);
}
const SHOWN_VALUES_MAX = 512;

/** Test-only: the registry is document-scoped; a test process shares it across cases. */
export function resetShownValuesForTest(): void {
  shownValues.clear();
}

function recordShownValue(key: string, metadata: QueryResponseMetadataV3 | undefined): void {
  shownValues.delete(key);
  if (metadata === undefined) return;
  shownValues.set(key, metadata.valueDigest);
  if (shownValues.size > SHOWN_VALUES_MAX) shownValues.delete(shownValues.keys().next().value!);
}

function unpairedHydration(): ClientExecutionError {
  return new ClientExecutionError(
    "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
    "hydrated query value is not paired with metadata",
    "system",
    { reason: "hydrated-value-unpaired" },
  );
}

function encodedQueryArguments(args: readonly unknown[]): string {
  const encoded = encodeTransportTuple(args);
  if (!encoded.ok)
    throw new Error(
      "KST_QUERY_PRODUCER_INVARIANT_BROKEN: managed query arguments cannot be encoded",
    );
  return encoded.encoded;
}

function coverageForSession(session: Session): QueryCoverageRequestV1 | undefined {
  if (session.managedViews.size === 0) return undefined;
  const byToken = new Map<string, number>();
  for (const view of session.managedViews) {
    for (const token of view.tokens) {
      const sequence = view.sequenceOf(token);
      if (sequence === undefined) return undefined;
      byToken.set(token, Math.min(byToken.get(token) ?? sequence, sequence));
    }
  }
  const tokens = [...byToken]
    .sort(
      ([leftToken, leftSequence], [rightToken, rightSequence]) =>
        leftSequence - rightSequence ||
        (leftToken < rightToken ? -1 : leftToken > rightToken ? 1 : 0),
    )
    .map(([token]) => token);
  // The encoder owns the bounded roster. An incomplete roster is never sent.
  const request: QueryCoverageRequestV1 = Object.freeze({
    revision: 1,
    rosterRevision: session.rosterRevision,
    tokens: Object.freeze(tokens),
  });
  if (tokens.length > ACTIVE_QUERY_KEYS_MAX_ROWS) {
    for (const view of session.managedViews)
      view.reportCapacity({
        axis: "coverage-tokens",
        actual: tokens.length,
        limit: ACTIVE_QUERY_KEYS_MAX_ROWS,
      });
    return undefined;
  }
  const encoded = encodeQueryCoverageRequest(request);
  if (encoded === undefined) {
    const actual = base64urlLength(new TextEncoder().encode(JSON.stringify(request)).byteLength);
    if (actual > ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES) {
      for (const view of session.managedViews)
        view.reportCapacity({
          axis: "request-header-bytes",
          actual,
          limit: ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES,
        });
    }
    return undefined;
  }
  return request;
}

function installDriver(driver: Driver): () => void {
  const target = globalThis as Record<PropertyKey, unknown>;
  const existing = target[LIVE_QUERY_PROVIDER_SYMBOL];
  let hub: ProviderHub;
  if (existing === undefined) {
    const drivers = new Set<Driver>();
    hub = Object.freeze({
      revision: 1 as const,
      drivers,
      refresh: Object.freeze({
        subscribe(query: PublicQuery, args: readonly unknown[], onRefresh: () => void) {
          const owners = [...drivers].filter((candidate) => candidate.owns(query));
          if (owners.length === 0) return null;
          if (owners.length !== 1) {
            throw liveQueryFault(
              "duplicate-capability",
              "live query provider ownership is ambiguous",
            );
          }
          return owners[0]!.subscribe(query, args, onRefresh);
        },
        invoke(query: PublicQuery, args: readonly unknown[], run: () => unknown) {
          const owners = [...drivers].filter((candidate) => candidate.owns(query));
          if (owners.length === 0) return run();
          if (owners.length !== 1) {
            throw liveQueryFault(
              "duplicate-capability",
              "live query provider ownership is ambiguous",
            );
          }
          return owners[0]!.invoke(query, args, run);
        },
      }),
    });
    target[LIVE_QUERY_PROVIDER_SYMBOL] = hub;
  } else {
    if (
      existing === null ||
      typeof existing !== "object" ||
      (existing as { revision?: unknown }).revision !== 1 ||
      !((existing as { drivers?: unknown }).drivers instanceof Set) ||
      typeof (existing as { refresh?: { subscribe?: unknown } }).refresh?.subscribe !==
        "function" ||
      typeof (existing as { refresh?: { invoke?: unknown } }).refresh?.invoke !== "function"
    )
      throw liveQueryFault("runtime-fault", "live query provider shape drifted");
    hub = existing as ProviderHub;
  }
  hub.drivers.add(driver);
  return () => {
    hub.drivers.delete(driver);
    if (hub.drivers.size === 0 && target[LIVE_QUERY_PROVIDER_SYMBOL] === hub) {
      delete target[LIVE_QUERY_PROVIDER_SYMBOL];
    }
  };
}

export function createLiveQueryRefreshCoordinator(input: {
  readonly refresh: LiveQueryRefreshPort;
  readonly invocation: Pick<
    InvocationTransportPort,
    | "acceptServerReference"
    | "installSolidServerFunctionClient"
    | "countInFlight"
    | "operationsEnded"
  >;
  /** The current table's source reference id of `queryId`; throws KST_SERVER_TRANSPORT_UNAVAILABLE when it has none. */
  readonly sourceReference: (queryId: string) => string;
  readonly onFault: (fault: unknown) => void;
}): {
  readonly register: (registration: LiveQueryRegistration) => void;
  readonly replace: (registrations: readonly LiveQueryRegistration[]) => void;
  /** After a retained image binding commits, retire A reads and request B's checked value. */
  readonly refreshRetainedBindings: () => void;
  /**
   * The caller is about to request a Router revalidation of `selection` (Router's rule: every key
   * that starts with one of its entries): a fence's waiting read of a session it reaches takes that
   * read as its own, and the work counters attribute it to `reason`.
   */
  readonly noteRevalidation: (selection: readonly string[], reason: string) => void;
  readonly beginRequest: (
    query: PublicQuery,
    args: readonly unknown[],
  ) => LiveQueryCheckedRequest | undefined;
  readonly watchRequest: (
    query: PublicQuery,
    args: readonly unknown[],
    onRefresh: () => void,
  ) => () => void;
  readonly registerManagedView: (
    query: PublicQuery,
    args: readonly unknown[],
    view: ManagedView,
  ) => () => void;
  readonly captureCoverage: (
    query: PublicQuery,
    args: readonly unknown[],
  ) => QueryCoverageRequestV1 | undefined;
  readonly captureProducerEpoch: (
    query: PublicQuery,
    args: readonly unknown[],
  ) => number | undefined;
  /** The session's request sequence as an action is sent; `acceptPairedValue` compares it. */
  readonly captureRequestSequence: (
    query: PublicQuery,
    args: readonly unknown[],
  ) => number | undefined;
  readonly managedQueryIdentity: (
    query: PublicQuery,
    args: readonly unknown[],
  ) =>
    | {
        readonly queryId: string;
        readonly encodedArguments: string;
        readonly queryKey: string;
        readonly querySiteId: string;
      }
    | undefined;
  readonly managedRosterChanged: (query: PublicQuery, args: readonly unknown[]) => void;
  /**
   * The stream head of a value this session's responses paired: the furthest-ahead paired
   * metadata, when `value` has its digest. Undefined when no response pairs this value.
   */
  readonly pairedHead: (
    query: PublicQuery,
    args: readonly unknown[],
    value: unknown,
  ) => ChangeCursor | undefined;
  readonly requestManagedRefresh: (query: PublicQuery, args: readonly unknown[]) => void;
  readonly reportCoverageCapacity: (
    query: PublicQuery,
    args: readonly unknown[],
    input: {
      readonly axis: "request-header-bytes";
      readonly actual: number;
      readonly limit: number;
    },
  ) => void;
  readonly acceptPairedValue: (input: {
    readonly queryKey: string;
    readonly sourceCallableKey: string;
    readonly sourceServerReferenceId: string;
    readonly encodedArguments: string;
    readonly value: unknown;
    readonly metadata: unknown;
    readonly coverageRequest?: QueryCoverageRequestV1;
    readonly producerEpoch?: number;
    readonly producerEpochs?: readonly number[];
    /** The session's request sequence when the action was sent (`captureRequestSequence`). */
    readonly requestSequence?: number;
  }) => boolean;
  /**
   * Hold these sessions' refreshes while an action that may answer for them is in flight. The
   * returned release runs a refresh its answer did not cover.
   */
  readonly holdRefresh: (
    keys: readonly Readonly<{
      queryKey: string;
      sourceCallableKey: string;
      encodedArguments: string;
    }>[],
  ) => () => void;
  readonly dispose: () => void;
} {
  if (
    typeof input.refresh?.open !== "function" ||
    typeof input.invocation?.acceptServerReference !== "function" ||
    typeof input.invocation?.installSolidServerFunctionClient !== "function"
  ) {
    throw liveQueryFault("missing-capability", "live query transport is unavailable");
  }
  const acceptServerReference = input.invocation.acceptServerReference;
  const registrations = new Map<PublicQuery, LiveQueryRegistration>();
  const providerRegistrations = new Map<PublicQuery, LiveQueryRegistration>();
  const sessions = new Map<string, Session>();
  let producerEpoch = 1;
  let reconcileScheduled = false;
  let requesting: RequestAttempt | undefined;
  let active = true;

  const enrollmentCurrent = (session: Session, query: PublicQuery, epoch?: number): boolean => {
    const enrolled = session.enrollments.get(query);
    const current = registrations.get(query);
    return (
      enrolled !== undefined &&
      current !== undefined &&
      (epoch === undefined || epoch === enrolled.epoch) &&
      current.producerIdentity === enrolled.registration.producerIdentity &&
      current.querySiteId === enrolled.registration.querySiteId &&
      current.queryId === enrolled.registration.queryId &&
      current.sourceCallableKey === enrolled.registration.sourceCallableKey &&
      current.routerKey === enrolled.registration.routerKey &&
      current.providerQuery === enrolled.registration.providerQuery
    );
  };

  /** Holds `refresh` on these sessions until the release, or until the hold expires. */
  const holdSessions = (held: readonly Session[], ended?: () => void): (() => void) => {
    for (const session of held) session.actionHolds += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      clearTimeout(expiry);
      ended?.();
      for (const session of held) {
        session.actionHolds -= 1;
        if (session.actionHolds > 0 || !session.refreshHeld) continue;
        session.refreshHeld = false;
        if (active && sessions.get(session.key) === session)
          publishRefresh(session, "held-refresh");
      }
    };
    const expiry = setTimeout(release, ACTION_REFRESH_HOLD_MS);
    return release;
  };
  /**
   * Work counters only: `reason` labels the session's next read sent before the next task, which
   * is when the Router sends the read a revalidation asks for. A read of the session from a task
   * queued before the timer still carries the label.
   */
  const noteReadReason = (session: Session, reason: string): void => {
    const pending = { reason };
    session.readReason = pending;
    setTimeout(() => {
      if (session.readReason === pending) session.readReason = undefined;
    }, 0);
  };
  /** A revalidation asked the Router to read `session`; the expectation lasts until the next task. */
  const expectRead = (session: Session): void => {
    session.readExpected = true;
    setTimeout(() => {
      session.readExpected = false;
    }, 0);
  };
  /** `reason` names the read this asks for in the work counters. */
  const publishRefresh = (session: Session, reason: string): void => {
    const observed = workObserved();
    if (observed) noteReadReason(session, reason);
    for (const owner of [...session.callbacks]) {
      if (enrollmentCurrent(session, owner.query)) owner.callback();
    }
    queueMicrotask(() => {
      if (!active || sessions.get(session.key) !== session) return;
      for (const owner of [...session.checkedCallbacks]) {
        if (!enrollmentCurrent(session, owner.query)) continue;
        if (observed) withQueryReadReason(reason, true, owner.callback);
        else owner.callback();
      }
    });
  };
  /** Count one read this coordinator claimed as it went on the wire (`capture`). */
  const countRead = (claim: RequestAttempt): void => {
    const session = claim.session;
    const reason =
      claim.reason ??
      (scopeStrong ? scopeReason : (session.readReason?.reason ?? scopeReason)) ??
      "unattributed";
    session.readReason = undefined;
    workCount(`client-runtime.query-read.${reason}`);
  };
  const acceptPairedValue = (paired: {
    readonly queryKey: string;
    readonly sourceCallableKey: string;
    /** The reference id the request that returned this value was sent with. */
    readonly sourceServerReferenceId: string;
    readonly encodedArguments: string;
    readonly value: unknown;
    readonly metadata: unknown;
    readonly coverageRequest?: QueryCoverageRequestV1;
    readonly producerEpoch?: number;
    readonly producerEpochs?: readonly number[];
  }): QueryResponseMetadataV3 | undefined => {
    const session = sessions.get(
      managedSessionKey(paired.sourceCallableKey, paired.queryKey, paired.encodedArguments),
    );
    if (!active || session === undefined) return undefined;
    const allowed =
      paired.producerEpochs === undefined
        ? paired.producerEpoch === undefined
          ? undefined
          : new Set([paired.producerEpoch])
        : new Set(paired.producerEpochs);
    const eligible = [...session.enrollments].filter(
      ([query, enrollment]) =>
        enrollmentCurrent(session, query, enrollment.epoch) &&
        (allowed === undefined || allowed.has(enrollment.epoch)),
    );
    if (eligible.length === 0) return undefined;
    const metadata = validateQueryResponseMetadataV3(paired.metadata, {
      queryKey: paired.queryKey,
      sourceServerReferenceId: paired.sourceServerReferenceId,
      encodedArguments: paired.encodedArguments,
      payload: paired.value,
      ...(paired.coverageRequest === undefined ? {} : { coverageRequest: paired.coverageRequest }),
    });
    if (metadata === undefined) {
      input.onFault(
        new Error(
          "KST_QUERY_PRODUCER_INVARIANT_BROKEN: query response metadata is not paired with this value",
        ),
      );
      return undefined;
    }
    session.hydrated = undefined;
    session.hydrationSuperseded = true;
    if (
      session.paired === undefined ||
      session.paired.head.streamId !== metadata.head.streamId ||
      cursorReaches(metadata.head, session.paired.head)
    )
      session.paired = metadata;
    const eligibleQueries = new Set(eligible.map(([query]) => query));
    for (const view of [...session.managedViews]) {
      if (eligibleQueries.has(session.viewOwners.get(view)!)) {
        view.acceptBase(metadata, paired.value, paired.coverageRequest);
      }
    }
    return metadata;
  };
  const cancelRecovery = (session: Session): void => {
    if (session.recoveryTimer !== undefined) clearTimeout(session.recoveryTimer);
    session.recoveryTimer = undefined;
  };
  // The immediate reconnect and refetch are bounded. A longer outage must not leave a
  // subscribed query silently stale, so it keeps requesting a replacement binding. Only a Router
  // or checked-producer callback can refetch; without one a timer would be a no-op.
  const scheduleRecovery = (session: Session): void => {
    if (
      !active ||
      sessions.get(session.key) !== session ||
      session.recoveryTimer !== undefined ||
      session.current !== undefined ||
      session.candidate !== undefined ||
      (session.callbacks.size === 0 && session.checkedCallbacks.size === 0)
    )
      return;
    const delay = session.recoveryDelayMs;
    session.recoveryDelayMs = Math.min(delay * 2, RECOVERY_MAX_DELAY_MS);
    session.recoveryTimer = setTimeout(() => {
      session.recoveryTimer = undefined;
      readAfterUpdates(session, "recovery");
    }, delay);
  };
  /**
   * Read the session again once no in-place update is in flight, so the read presents the
   * successor's release and table: a fence (`fence-read`) asks the host for a binding and refreshes
   * the shown value only when the answer differs (`requestBinding`); any other `reason` reads
   * through the Router. A fence waits for the next update to settle, since the host fences before
   * the page hears of it; the recovery delay reads one no update follows. One read waits per
   * session; a binding opened meanwhile (a re-run's read, a changed source's) answers for it.
   */
  const readAfterUpdates = (session: Session, reason: string): void => {
    // A wait is bounded from its first start: a hold that never ends must not stop every read.
    const since = session.waitingSince ?? Date.now();
    if (session.awaitingRead !== undefined) {
      if (reason !== "recovery") {
        // The waiting read answers for this one; recovery backs it up.
        scheduleRecovery(session);
        return;
      }
      session.awaitingRead();
    }
    const fence = reason === "fence-read";
    session.waitingSince = since;
    const sequence = session.requestSequence;
    let done = false;
    const read = (): void => {
      if (done) return;
      session.awaitingRead?.();
      if (
        !active ||
        sessions.get(session.key) !== session ||
        session.current !== undefined ||
        session.candidate !== undefined
      )
        return;
      // A Router read of the session sent, or asked for, while this one waited is its read (a
      // changed source's revalidation); recovery backs it up.
      const expected = session.readExpected === true || session.requestSequence !== sequence;
      session.readExpected = false;
      if (expected && reason !== "recovery") {
        scheduleRecovery(session);
        return;
      }
      if (reason !== "fence-read" && (reason !== "recovery" || session.fenced !== true))
        publishRefresh(session, reason);
      else
        for (const [query, enrollment] of session.enrollments) {
          if (!enrollmentCurrent(session, query, enrollment.epoch)) continue;
          void requestBinding(
            session,
            registrations.get(query)!,
            enrollment.epoch,
            session.arguments,
            reason,
          );
          break;
        }
      scheduleRecovery(session);
    };
    const cancelWait = whenNoUpdate(read, fence);
    // Only a Router or checked-producer callback can read, as for recovery.
    const deadline =
      session.callbacks.size === 0 && session.checkedCallbacks.size === 0
        ? undefined
        : setTimeout(read, Math.max(0, since + UPDATE_WAIT_MAX_MS - Date.now()));
    session.awaitingRead = () => {
      done = true;
      cancelWait();
      clearTimeout(deadline);
      session.awaitingRead = undefined;
      session.waitingSince = undefined;
    };
    if (fence) scheduleRecovery(session);
  };
  const deferredAcceptance = (): Acceptance => {
    let settled = false;
    let settle!: (accepted: boolean) => void;
    const promise = new NativePromise<boolean>((resolve) => {
      settle = resolve;
    });
    return Object.freeze({
      promise,
      resolve(accepted) {
        if (settled) return;
        settled = true;
        settle(accepted);
      },
    });
  };
  /**
   * Attach `binding`. `reattach` marks an attach a `disconnect` asked for; `until` is when its
   * attempts under a release the page has not installed end, set by the first such refusal.
   */
  const openBinding = (
    session: Session,
    binding: string,
    acceptance: Acceptance = deferredAcceptance(),
    reattach?: { readonly until?: number },
  ): Promise<boolean> => {
    if (!active) {
      acceptance.resolve(false);
      return acceptance.promise;
    }
    if (session.candidate?.binding === binding) return session.candidate.acceptance.promise;
    if (session.current?.binding === binding) return NativePromise.resolve(true);
    // The new binding reports every fact after the value it pairs, including a held refresh's.
    session.refreshHeld = false;
    session.readHold?.();
    session.candidate?.dispose();
    // The new binding reports every fact after the value it pairs, so the old one adds nothing, and
    // dropping it in this turn lets the transport's one replacement stream present only the new one.
    session.current?.dispose();
    session.current = undefined;
    let first = true;
    let opened: { readonly dispose: () => void } | undefined;
    const connection = {
      binding,
      acceptance,
      dispose: () => {
        opened?.dispose();
        acceptance.resolve(false);
      },
    };
    session.candidate = connection;
    opened = input.refresh.open(
      { binding },
      {
        publish(event) {
          if (!active || sessions.get(session.key) !== session) return;
          if (event.type === "ready" || event.type === "refresh") {
            if (first) {
              if (session.candidate !== connection) return;
              first = false;
              session.current = connection;
              session.candidate = undefined;
              session.reconnects = 0;
              session.refetches = 0;
              session.fenced = false;
              session.recoveryDelayMs = RECOVERY_INITIAL_DELAY_MS;
              session.refusalReported = false;
              // This binding answers any read still waiting: a later fence waits afresh.
              session.awaitingRead?.();
              session.awaitingBinding?.(true);
              cancelRecovery(session);
              acceptance.resolve(true);
            }
            if (event.type === "refresh" && session.current === connection) {
              if (session.actionHolds > 0) session.refreshHeld = true;
              else queueMicrotask(() => publishRefresh(session, "live-refresh"));
            }
            return;
          }
          if (session.current !== connection && session.candidate !== connection) return;
          if (workObserved()) workCount(`client-runtime.query-binding.${event.type}`);
          if (event.type === "disconnect" && session.reconnects < 1) {
            session.reconnects += 1;
            opened?.dispose();
            if (session.current === connection) session.current = undefined;
            if (session.candidate === connection) session.candidate = undefined;
            queueMicrotask(() => {
              void openBinding(session, binding, acceptance, {});
            });
            return;
          }
          // A release's flip carries the binding before the page installs that release, so the
          // reattach may present a release the deployment no longer serves, which refuses it
          // (`query-release-pending`). It attaches again after each update settles, until
          // `UPDATE_WAIT_MAX_MS` after the first refusal; then it fails as any refused binding.
          const until = reattach?.until ?? Date.now() + UPDATE_WAIT_MAX_MS;
          if (
            reattach !== undefined &&
            event.type === "failure" &&
            event.failure.repair?.params?.["reason"] === "query-release-pending" &&
            Date.now() < until
          ) {
            opened?.dispose();
            if (session.current === connection) session.current = undefined;
            if (session.candidate === connection) session.candidate = undefined;
            let waiting = true;
            const stop = (): boolean => {
              if (!waiting) return false;
              waiting = false;
              cancelWait();
              if (session.awaitingAttach === end) session.awaitingAttach = undefined;
              return true;
            };
            const end = (): void => {
              if (stop()) acceptance.resolve(false);
            };
            session.awaitingAttach?.();
            session.awaitingAttach = end;
            const again = (): void => {
              if (!stop()) return;
              // A binding opened meanwhile answers for this one.
              if (
                !active ||
                sessions.get(session.key) !== session ||
                session.current !== undefined ||
                session.candidate !== undefined
              )
                acceptance.resolve(false);
              else void openBinding(session, binding, acceptance, { until });
            };
            const cancelWait = afterInPlaceUpdates(again, true, Math.max(0, until - Date.now()));
            return;
          }
          // A failed binding may have refused this very user: its value is no base for a later view.
          if (event.type !== "close") session.hydrated = undefined;
          session.fenced = event.type === "close";
          connection.dispose();
          if (session.current === connection) session.current = undefined;
          if (session.candidate === connection) session.candidate = undefined;
          // A `close` is a host fence and a `failure` a binding the host lost or refused: the value
          // shown may be stale and nothing would wake it, so the session reads again, once the
          // in-place updates in flight settled. A further one before a binding attaches backs off.
          if (session.refetches < 1) {
            session.refetches += 1;
            readAfterUpdates(
              session,
              event.type === "close"
                ? "fence-read"
                : event.type === "failure"
                  ? "failure-refetch"
                  : "disconnect-refetch",
            );
            return;
          }
          scheduleRecovery(session);
        },
      },
    );
    return acceptance.promise;
  };

  const reconcileSession = (session: Session): void => {
    let retained = 0;
    const changedOwners = new Set<PublicQuery>();
    for (const [query, enrolled] of [...session.enrollments]) {
      if (enrollmentCurrent(session, query, enrolled.epoch)) {
        retained += 1;
        continue;
      }
      changedOwners.add(query);
      session.enrollments.delete(query);
      session.hydrated = undefined;
      session.hydrationSuperseded = true;
      for (const view of [...session.managedViews]) {
        if (session.viewOwners.get(view) === query) view.onProducerChange();
      }
    }
    if (changedOwners.size > 0 && retained === 0) {
      cancelRecovery(session);
      session.candidate?.dispose();
      session.current?.dispose();
      session.candidate = undefined;
      session.current = undefined;
    }
    if (
      [...session.managedViews].some((view) => {
        const owner = session.viewOwners.get(view);
        return owner !== undefined && changedOwners.has(owner) && enrollmentCurrent(session, owner);
      })
    ) {
      publishRefresh(session, "producer-changed");
      scheduleRecovery(session);
    }
  };

  const ensureSession = (
    query: PublicQuery,
    args: readonly unknown[],
    registration: LiveQueryRegistration,
  ): Session => {
    const cacheKey = exactCacheKey(query, args, registration.routerKey);
    const encodedArguments = encodedQueryArguments(args);
    const key = managedSessionKey(registration.sourceCallableKey, cacheKey, encodedArguments);
    let existing = sessions.get(key);
    if (existing !== undefined) {
      reconcileSession(existing);
      existing = sessions.get(key);
      if (existing !== undefined) {
        const enrolled = existing.enrollments.get(registration.publicQuery);
        if (enrolled === undefined) {
          existing.enrollments.set(
            registration.publicQuery,
            Object.freeze({ registration, epoch: ++producerEpoch }),
          );
        }
        return existing;
      }
    }
    const session: Session = {
      key,
      cacheKey,
      encodedArguments,
      arguments: Object.freeze([...args]),
      sourceCallableKey: registration.sourceCallableKey,
      enrollments: new Map([
        [registration.publicQuery, Object.freeze({ registration, epoch: ++producerEpoch })],
      ]),
      callbacks: new Set(),
      checkedCallbacks: new Set(),
      managedViews: new Set(),
      viewOwners: new Map(),
      hydrationSuperseded: false,
      hydrationRereads: new Set(),
      rosterRevision: 1,
      reconnects: 0,
      refetches: 0,
      requestSequence: 0,
      recoveryDelayMs: RECOVERY_INITIAL_DELAY_MS,
      actionHolds: 0,
      refreshHeld: false,
    };
    sessions.set(key, session);
    try {
      const hydration = hydrationRegistry();
      if (hydration !== null) {
        const siblingKey = LIVE_QUERY_HYDRATION_PREFIX + cacheKey;
        const queryPresent = sharedConfig.has!(cacheKey);
        const siblingPresent = sharedConfig.has!(siblingKey);
        const metadata = siblingPresent ? sharedConfig.load!(siblingKey) : undefined;
        delete hydration.r[siblingKey];
        const hydrated = queryPresent ? sharedConfig.load!(cacheKey) : undefined;
        // A streamed document can hydrate mid-delivery. The server writes the sibling just before
        // it resolves the value, so an unsettled value's sibling may still be on its way.
        const unsettled =
          hydrated instanceof NativePromise &&
          Reflect.get(hydrated, "s") === undefined &&
          !hydrationWrappers.has(hydrated);
        if (!queryPresent || (!siblingPresent && !unsettled)) {
          delete hydration.r[cacheKey];
        } else {
          // The server rendered with the release this document installs: its table is current.
          const expected = {
            queryKey: cacheKey,
            sourceServerReferenceId: input.sourceReference(registration.queryId),
            encodedArguments: encodedQueryArguments(args),
          };
          const rememberHydration = (checked: QueryResponseMetadataV3, value: unknown): void => {
            // The Router adopts this checked entry whether or not this session keeps it.
            recordShownValue(shownValueKey(key, expected.sourceServerReferenceId), checked);
            if (
              !active ||
              sessions.get(key) !== session ||
              session.hydrationSuperseded ||
              session.requestSequence !== 0
            )
              return;
            session.hydrated = Object.freeze({ metadata: checked, value });
            for (const view of [...session.managedViews])
              view.acceptBase(checked, value, undefined);
          };
          // A settled serialized value (Solid stamps `s: 1`, payload `v`) pairs synchronously, so a
          // managed view binding during this hydrated render shows exactly the server value. The
          // Router keeps adopting the unchanged entry. An unpaired one takes the checked path below.
          const settled =
            hydrated instanceof NativePromise && Reflect.get(hydrated, "s") === 1
              ? validateQueryResponseMetadataV3(metadata, {
                  ...expected,
                  payload: Reflect.get(hydrated, "v"),
                })
              : undefined;
          if (settled !== undefined) {
            rememberHydration(settled, Reflect.get(hydrated as object, "v"));
            void openBinding(session, settled.binding);
          } else if (hydrated instanceof NativePromise) {
            // The Router may already hold this promise. A value it cannot show is read again as an
            // already failed one is, and the promise stays pending so its reader sees only the
            // new read. Only a Router subscriber reads again: a managed read alone is this promise's
            // reader, so it gets the failure, and so does a reader no read replaces in time.
            const readAgain = (failure: unknown): Promise<unknown> => {
              delete hydration.r[cacheKey];
              if (session.callbacks.size === 0) throw failure;
              let answer!: (read: Promise<unknown>) => void;
              let expiry!: ReturnType<typeof setTimeout>;
              const answered = new NativePromise<unknown>((resolve, reject) => {
                answer = (read) => void read.then(resolve, reject);
                expiry = setTimeout(() => reject(failure), HYDRATION_REREAD_DEADLINE_MS);
              });
              const finish = (): void => {
                clearTimeout(expiry);
                session.hydrationRereads.delete(answer);
              };
              void answered.then(finish, finish);
              session.hydrationRereads.add(answer);
              publishRefresh(session, "hydration");
              return answered;
            };
            const wrapper = hydrated.then(
              (value) => {
                if (!active || sessions.get(key) !== session) {
                  delete hydration.r[siblingKey];
                  return value;
                }
                const delivered = siblingPresent ? metadata : hydration.r[siblingKey];
                delete hydration.r[siblingKey];
                const checked = validateQueryResponseMetadataV3(delivered, {
                  ...expected,
                  payload: value,
                });
                if (checked === undefined) return readAgain(unpairedHydration());
                rememberHydration(checked, value);
                if (!session.hydrationSuperseded && session.requestSequence === 0) {
                  void openBinding(session, checked.binding);
                }
                return value;
              },
              (failure: unknown) => {
                if (!active || sessions.get(key) !== session) throw failure;
                return readAgain(failure);
              },
            );
            // A rejection no read took is a failed server section, not an unhandled fault.
            void wrapper.catch(() => undefined);
            hydrationWrappers.add(wrapper);
            hydration.r[cacheKey] = wrapper;
          } else {
            const checked = validateQueryResponseMetadataV3(metadata, {
              ...expected,
              payload: hydrated,
            });
            if (checked === undefined) delete hydration.r[cacheKey];
            else {
              rememberHydration(checked, hydrated);
              void openBinding(session, checked.binding);
            }
          }
        }
      }
    } catch (fault) {
      sessions.delete(key);
      input.onFault(fault);
      throw fault;
    }
    return session;
  };

  const driver: Driver = {
    checkedProducer: true,
    owns(query) {
      return providerRegistrations.has(query);
    },
    subscribe(query, args, onRefresh) {
      const registration = providerRegistrations.get(query);
      if (!active || registration === undefined) return null;
      const session = ensureSession(query, args, registration);
      const cacheKey = session.cacheKey;
      const owner = Object.freeze({ callback: onRefresh, query: registration.publicQuery });
      session.callbacks.add(owner);
      return () => {
        session!.callbacks.delete(owner);
        if (
          session!.callbacks.size !== 0 ||
          session!.checkedCallbacks.size !== 0 ||
          session!.managedViews.size !== 0
        )
          return;
        cancelRecovery(session!);
        session!.awaitingAttach?.();
        session!.awaitingBinding?.();
        session!.candidate?.dispose();
        session!.current?.dispose();
        try {
          const hydration = hydrationRegistry();
          if (hydration !== null) delete hydration.r[LIVE_QUERY_HYDRATION_PREFIX + cacheKey];
        } catch (fault) {
          input.onFault(fault);
        }
        if (sessions.get(session!.key) === session) sessions.delete(session!.key);
      };
    },
    invoke(query, args, run) {
      const registration = providerRegistrations.get(query);
      if (!active || registration === undefined) return run();
      const checkedRequest = beginCheckedRequest(registration, args);
      if (checkedRequest === undefined) {
        throw liveQueryFault("runtime-fault", "overlapping live query invocation refused");
      }
      let result: unknown;
      try {
        result = run();
      } finally {
        checkedRequest.finish();
      }
      const delivered = NativePromise.resolve(result).then(async (value) => {
        const answer = await checkedRequest.answer().catch(() => false);
        if (answer === true) return value;
        // A newer request of this query superseded this response: only the newest opens the
        // binding. This response is still an authoritative read, so an overlapping read answers
        // with the newest read's value, or its own when that read fails or has no delivery.
        if (checkedRequest.superseded()) {
          const successor = checkedRequest.successor();
          return successor === undefined ? value : successor.catch(() => value);
        }
        // A cache hit's binding request whose query failed: the read fails as that query did.
        throw answer === false
          ? liveQueryFault("runtime-fault", "live query binding acceptance refused")
          : answer;
      });
      checkedRequest.delivered(delivered);
      // The answer is decoded before its binding opens; the page is still loading until then.
      input.invocation.countInFlight?.(delivered);
      // A read that took the cached promise settles only with that promise, so it answers no reader
      // of it; the read after the revalidation lands does.
      for (const answer of checkedRequest.session.hydrationRereads) answer(delivered);
      return delivered;
    },
  };
  const uninstallDriver = installDriver(driver);
  const uninstallResponse = input.invocation.installSolidServerFunctionClient({
    prepareRequest(init, context) {
      if (context.meta?.method !== "GET") return init;
      const claim = context.captured as RequestAttempt | undefined;
      if (claim?.sourceServerReferenceId !== context.id) return init;
      const headers = new Headers(init.headers);
      if (headers.has(LIVE_QUERY_KEY_HEADER))
        throw new Error("KST_QUERY_PRODUCER_INVARIANT_BROKEN: duplicate query key header");
      headers.set(LIVE_QUERY_KEY_HEADER, claim.session.cacheKey);
      if (claim.coverageRequest !== undefined) {
        const header = encodeQueryCoverageRequest(claim.coverageRequest);
        if (header === undefined)
          throw new Error(
            "KST_OPTIMISTIC_PREDICTION_TOO_LARGE: managed coverage roster exceeds request capacity",
          );
        if (headers.has(QUERY_COVERAGE_HEADER))
          throw new Error("KST_QUERY_PRODUCER_INVARIANT_BROKEN: duplicate query coverage header");
        headers.set(QUERY_COVERAGE_HEADER, header);
      }
      return { ...init, headers };
    },
    responseHandler: {
      capture(context) {
        // An operation may answer with no data while its commit's wake is on the way, and Router may
        // revalidate after it. Whether it will is known only once the call returns.
        if (context.meta?.method !== "GET") return holdSessions([...sessions.values()]);
        const claim = requesting?.sourceServerReferenceId === context.id ? requesting : undefined;
        if (claim !== undefined && claim.sequence === undefined) {
          claim.session.requestSequence += 1;
          claim.sequence = claim.session.requestSequence;
          claim.readDecoded = input.refresh.beginRead?.();
          if (workObserved()) countRead(claim);
        } else if (claim === undefined && workObserved())
          workCount(`client-runtime.query-read.not-live.${scopeReason ?? "unattributed"}`);
        return claim;
      },
      handle(response, context) {
        if (context.meta?.method !== "GET") return;
        const captured = context.context as RequestAttempt | undefined;
        if (
          captured === undefined ||
          captured.sourceServerReferenceId !== context.id ||
          sessions.get(captured.session.key) !== captured.session ||
          !enrollmentCurrent(captured.session, captured.publicQuery, captured.producerEpoch)
        )
          return;
        const binding = response.headers.get(LIVE_QUERY_BINDING_HEADER);
        captured.responseObserved = true;
        captured.binding =
          binding !== null && /^[A-Za-z0-9_-]{1,128}$/.test(binding) ? binding : undefined;
      },
      decoded(response, context) {
        if (context.meta?.method !== "GET") {
          // Router starts its revalidation in the microtasks after this answer, and that read takes
          // its own hold. A key nothing reads publishes its held refresh here.
          setTimeout(context.context as () => void, 0);
          return;
        }
        const captured = context.context as RequestAttempt | undefined;
        captured?.readDecoded?.();
        if (
          captured === undefined ||
          captured.sourceServerReferenceId !== context.id ||
          sessions.get(captured.session.key) !== captured.session ||
          !enrollmentCurrent(captured.session, captured.publicQuery, captured.producerEpoch)
        )
          return;
        if (response.headers.get("x-karst-query-envelope") !== "3") return;
        const payload = context.payload;
        if (
          payload === null ||
          typeof payload !== "object" ||
          Array.isArray(payload) ||
          !Object.hasOwn(payload, "karstQuery")
        ) {
          if (captured.session.managedViews.size > 0) {
            const session = captured.session;
            if (session.requestedCoverageRevision !== session.rosterRevision) {
              session.requestedCoverageRevision = session.rosterRevision;
              queueMicrotask(() => {
                if (active && sessions.get(session.key) === session)
                  publishRefresh(session, "coverage");
              });
            }
          }
          return;
        }
        const rawMetadata = (payload as { karstQuery: unknown }).karstQuery;
        if (
          rawMetadata === null ||
          typeof rawMetadata !== "object" ||
          Reflect.get(rawMetadata, "binding") !== response.headers.get(LIVE_QUERY_BINDING_HEADER)
        ) {
          input.onFault(
            new Error(
              "KST_QUERY_PRODUCER_INVARIANT_BROKEN: query binding header disagrees with paired metadata",
            ),
          );
          return;
        }
        if (
          acceptPairedValue({
            queryKey: captured.session.cacheKey,
            sourceCallableKey: captured.session.sourceCallableKey,
            sourceServerReferenceId: captured.sourceServerReferenceId,
            encodedArguments: captured.encodedArguments,
            value: context.result,
            metadata: rawMetadata,
            ...(captured.coverageRequest === undefined
              ? {}
              : { coverageRequest: captured.coverageRequest }),
            producerEpochs: captured.producerEpochs,
          })
        ) {
          captured.metadata = rawMetadata as QueryResponseMetadataV3;
        } else if (captured.session.managedViews.size > 0) {
          const session = captured.session;
          if (session.requestedCoverageRevision !== session.rosterRevision) {
            session.requestedCoverageRevision = session.rosterRevision;
            queueMicrotask(() => {
              if (active && sessions.get(session.key) === session)
                publishRefresh(session, "coverage");
            });
          }
        }
      },
    },
  });

  const acceptObservedBinding = (claim: RequestAttempt): Promise<boolean> | boolean => {
    const session = claim.session;
    if (
      !active ||
      sessions.get(session.key) !== session ||
      !enrollmentCurrent(session, claim.publicQuery, claim.producerEpoch) ||
      !claim.responseObserved ||
      claim.sequence === undefined ||
      claim.sequence !== session.requestSequence
    )
      return false;
    if (claim.binding === undefined) {
      if (session.refetches < 1) {
        session.refetches += 1;
        publishRefresh(session, "no-binding");
      }
      scheduleRecovery(session);
      return false;
    }
    return openBinding(session, claim.binding);
  };

  /**
   * Resolves true once the next in-place update settles, a binding of the session opens, or 1 s
   * on; false when the session ends first.
   */
  const updateSettles = (session: Session): Promise<boolean> =>
    new NativePromise<boolean>((resolve) => {
      const finish = (woken = false): void => {
        cancelWait();
        if (session.awaitingBinding === finish) session.awaitingBinding = undefined;
        resolve(woken);
      };
      const cancelWait = afterInPlaceUpdates(() => finish(true), true, RECOVERY_INITIAL_DELAY_MS);
      session.awaitingBinding = finish;
    });
  /**
   * Ask again for the binding of a value the page shows, after a transition refusal, under the
   * session's current enrollment (an island commit re-epochs it, a changed producer replaces it).
   * A binding opened meanwhile, or a Router read of the session sent since `sentSequence`, answers
   * for it, as for a cache hit; with no current enrollment recovery reads again.
   */
  const askAgain = (
    session: Session,
    sentSequence: number,
    reason: string,
    until: number,
  ): Promise<BindingAnswer> | BindingAnswer => {
    if (!active || sessions.get(session.key) !== session) return false;
    if (session.current !== undefined) return true;
    if (session.candidate !== undefined) return session.candidate.acceptance.promise;
    if (session.readExpected === true || session.requestSequence !== sentSequence) {
      scheduleRecovery(session);
      return true;
    }
    for (const [query, enrollment] of session.enrollments) {
      if (!enrollmentCurrent(session, query, enrollment.epoch)) continue;
      return sendBindingRequest(
        session,
        registrations.get(query)!,
        enrollment.epoch,
        session.arguments,
        reason,
        until,
      );
    }
    scheduleRecovery(session);
    return false;
  };
  /**
   * Ask the host for a binding of a value the page already shows: the Router's cached answer, or
   * a fenced binding's. The answer opens the binding; a value whose digest differs from the shown
   * one (or is unknown) is delivered as a live refresh, and the Router reads it through the
   * ordinary claim path. One request per session is in flight; a refusal keeps requesting through
   * recovery. `reason` names the read in the work counters.
   */
  const requestBinding = (
    session: Session,
    registration: LiveQueryRegistration,
    epoch: number,
    args: readonly unknown[],
    reason: string,
  ): Promise<BindingAnswer> => {
    if (session.bindingRequest !== undefined) return session.bindingRequest;
    const request = sendBindingRequest(session, registration, epoch, args, reason).finally(() => {
      if (session.bindingRequest === request) session.bindingRequest = undefined;
    });
    session.bindingRequest = request;
    return request;
  };
  const sendBindingRequest = async (
    session: Session,
    registration: LiveQueryRegistration,
    epoch: number,
    args: readonly unknown[],
    reason: string,
    until?: number,
  ): Promise<BindingAnswer> => {
    // A refused binding request leaves this subscribed query without refresh authority. The
    // refusal reaches only the read's promise, which a view may never observe, so keep requesting
    // a replacement binding as after an outage instead of going quiet. The first refusal of a
    // recovery run is reported; its retries are not. KST_IMAGE_TRANSITION_PENDING is not reported: the page has not
    // installed the release the host serves, and its recovery reads under the successor's.
    const refused = (detail: string): false => {
      if (
        detail !== "KST_IMAGE_TRANSITION_PENDING" &&
        !session.refusalReported &&
        active &&
        sessions.get(session.key) === session
      ) {
        session.refusalReported = true;
        input.onFault(
          liveQueryFault(
            "runtime-fault",
            `live query binding request refused (${detail}); retrying`,
          ),
        );
      }
      scheduleRecovery(session);
      return false;
    };
    const coverageRequest = coverageForSession(session);
    let sourceServerReferenceId: string;
    try {
      sourceServerReferenceId = input.sourceReference(registration.queryId);
    } catch {
      return refused("no source reference");
    }
    const bindingClaim: RequestAttempt = {
      session,
      publicQuery: registration.publicQuery,
      producerEpoch: epoch,
      producerEpochs: Object.freeze(
        [...session.enrollments.values()].map((enrollment) => enrollment.epoch),
      ),
      sourceServerReferenceId,
      responseObserved: false,
      encodedArguments: encodedQueryArguments(args),
      ...(coverageRequest === undefined ? {} : { coverageRequest }),
      reason,
    };
    // The transport captures this claim as it sends. Another key's read may start during the wait
    // for the answer, so the claim must not outlast the send.
    requesting = bindingClaim;
    const settledAtSend = updatesSettled;
    let accepted;
    try {
      const sending = acceptServerReference({
        serverReferenceId: bindingClaim.sourceServerReferenceId,
        transport: "query",
        args,
        signal: new AbortController().signal,
      });
      requesting = undefined;
      accepted = await sending;
    } catch {
      requesting = undefined;
      return refused("transport threw");
    }
    if (!accepted.ok) {
      // The page presents a release it is about to leave: the gateway serves a promoted successor
      // the page has not installed yet, or the page's transport holds its operations through a UI
      // release switch. Nothing ran and the shown value stands, so ask again under the successor
      // once its update settles (at once if one settled since the send), or 1 s on if none begins,
      // until `UPDATE_WAIT_MAX_MS` after the first refusal, as an attach refused
      // `query-release-pending` does; the read's value waits for that binding. A document whose
      // operations closed for good (navigation, a failed delivery) refuses at once.
      const deadline = until ?? Date.now() + UPDATE_WAIT_MAX_MS;
      if (
        accepted.code !== "KST_IMAGE_TRANSITION_PENDING" ||
        Date.now() >= deadline ||
        input.invocation.operationsEnded?.() === true
      )
        return refused(accepted.code);
      // A Router read of the key sent after this request answers for it.
      const sentSequence = bindingClaim.sequence ?? session.requestSequence;
      const settled =
        updatesInFlight === 0 &&
        (updatesSettled !== settledAtSend ||
          !enrollmentCurrent(session, registration.publicQuery, epoch));
      if (!settled && !(await updateSettles(session))) return false;
      return askAgain(session, sentSequence, reason, deadline);
    }
    try {
      const settled = await accepted.settlement;
      if (settled.status === "failed") {
        // The query ran and failed: the waiting read fails as it, as a read sent itself would. A
        // user fault or a server code fault (the query's own code, such as a preview's draft) is
        // no Karst fault and is not reported. Recovery keeps asking either way: the next answer
        // (a fixed source) may succeed. An answer for a producer replaced meanwhile is not this
        // session's to fail on.
        const fault = settledFaultError(settled.fault);
        if (!enrollmentCurrent(session, registration.publicQuery, epoch)) {
          scheduleRecovery(session);
          return false;
        }
        if (fault.fault === "user" || isServerCodeFault(fault)) scheduleRecovery(session);
        else refused("settlement failed");
        return fault;
      }
    } catch {
      return refused("settlement threw");
    }
    // A Router read of the session that went out, or was asked for, while this request was on the
    // wire answers for it, as for a cache hit (`askAgain`): its binding pairs the value the Router
    // then shows, and this answer, no longer the newest read, opens nothing.
    if (
      active &&
      sessions.get(session.key) === session &&
      enrollmentCurrent(session, registration.publicQuery, epoch) &&
      bindingClaim.sequence !== undefined &&
      (session.readExpected === true || bindingClaim.sequence !== session.requestSequence)
    ) {
      if (session.current !== undefined) return true;
      if (session.candidate !== undefined) return session.candidate.acceptance.promise;
      scheduleRecovery(session);
      return true;
    }
    // The Router shows its cached value, not this response's. The new binding reports only what
    // follows this response, so a different value (or an unknown one) would never reach the page:
    // deliver it as a live refresh, and the Router refetches through the ordinary claim path.
    const returned = bindingClaim.metadata?.valueDigest;
    const stale =
      returned === undefined ||
      shownValues.get(shownValueKey(session.key, sourceServerReferenceId)) !== returned;
    const attached = await acceptObservedBinding(bindingClaim);
    // An answer this session no longer takes (an in-place update replaced its producer while the
    // answer was on the wire, and a read of the new producer joined this request) opens nothing:
    // read again, or nothing refreshes the query.
    if (!attached) scheduleRecovery(session);
    if (attached && stale) {
      queueMicrotask(() => {
        if (active && sessions.get(session.key) === session)
          publishRefresh(session, "binding-stale-value");
      });
    }
    return attached;
  };

  const beginCheckedRequest = (
    registration: LiveQueryRegistration,
    args: readonly unknown[],
  ): CheckedRequest | undefined => {
    if (!active || requesting !== undefined) return undefined;
    const session = ensureSession(registration.publicQuery, args, registration);
    if (session.actionHolds > 0) {
      // This read starts after any held refresh's commit, so its value covers that refresh. Until its
      // binding opens, the binding it replaces can only report what that binding will.
      session.refreshHeld = false;
      session.readHold ??= holdSessions([session], () => {
        session.readHold = undefined;
      });
    }
    const epoch = session.enrollments.get(registration.publicQuery)!.epoch;
    const startSequence = session.requestSequence;
    const coverageRequest = coverageForSession(session);
    const claim: RequestAttempt = {
      session,
      publicQuery: registration.publicQuery,
      producerEpoch: epoch,
      producerEpochs: Object.freeze(
        [...session.enrollments.values()].map((enrollment) => enrollment.epoch),
      ),
      sourceServerReferenceId: input.sourceReference(registration.queryId),
      responseObserved: false,
      encodedArguments: encodedQueryArguments(args),
      ...(coverageRequest === undefined ? {} : { coverageRequest }),
    };
    requesting = claim;
    const answer = async (): Promise<BindingAnswer> => {
      if (
        !active ||
        sessions.get(session.key) !== session ||
        !enrollmentCurrent(session, claim.publicQuery, claim.producerEpoch)
      )
        return false;
      if (!claim.responseObserved) {
        // The server's checked value is already the page's: its binding opens behind it, and a
        // failure there takes the recovery path. Holding the read would leave a memo with no
        // value when a streamed boundary resumes, and that boundary would show its fallback. A
        // successor binding vouches for a newer value, so a read still waits for that one.
        if (session.candidate !== undefined)
          return (
            session.hydrated?.metadata.binding === session.candidate.binding ||
            session.candidate.acceptance.promise
          );
        if (session.current !== undefined) return true;
        // Another cache hit's binding request (a memo that read the key twice in this turn)
        // answers for this one too: its send raised the request sequence, and that is no Router
        // read that would pair the value shown.
        if (session.bindingRequest !== undefined) return session.bindingRequest;
        // A Router read of this session sent since this cache hit began, or one a changed
        // source asked for, answers with a binding and pairs the value the Router then shows.
        // A binding request would read again, and overtaking that read leave its value unpaired
        // under its reference, so the digest check would refresh a third time. Recovery backs
        // up a read that opens none.
        if (session.readExpected === true || session.requestSequence !== startSequence) {
          scheduleRecovery(session);
          return true;
        }
        return requestBinding(session, registration, epoch, args, "binding-request");
      }
      // The caller (Router) adopts this response's value; only the latest request's counts.
      if (claim.responseObserved && claim.sequence === session.requestSequence) {
        recordShownValue(shownValueKey(session.key, claim.sourceServerReferenceId), claim.metadata);
      }
      return acceptObservedBinding(claim);
    };
    return Object.freeze({
      session,
      finish() {
        if (requesting === claim) requesting = undefined;
      },
      answer,
      accept: () => answer().then((answered) => answered === true),
      metadata: () => claim.metadata,
      delivered(delivered: Promise<unknown>) {
        if (claim.sequence !== undefined && claim.sequence === session.requestSequence) {
          session.newest = Object.freeze({ sequence: claim.sequence, delivered });
        }
      },
      superseded() {
        return (
          active &&
          sessions.get(session.key) === session &&
          claim.responseObserved &&
          claim.sequence !== undefined &&
          session.requestSequence > claim.sequence &&
          enrollmentCurrent(session, claim.publicQuery, claim.producerEpoch)
        );
      },
      successor() {
        const newest = session.newest;
        return claim.sequence !== undefined &&
          newest !== undefined &&
          newest.sequence > claim.sequence
          ? newest.delivered
          : undefined;
      },
    });
  };

  return Object.freeze({
    register(registration) {
      if (
        !active ||
        registrations.has(registration.publicQuery) ||
        providerRegistrations.has(registration.providerQuery)
      ) {
        throw liveQueryFault("duplicate-capability", "duplicate live query registration");
      }
      registrations.set(registration.publicQuery, Object.freeze({ ...registration }));
      providerRegistrations.set(registration.providerQuery, Object.freeze({ ...registration }));
    },
    replace(next) {
      if (!active) return;
      const nextQueries = new Map<PublicQuery, LiveQueryRegistration>();
      const nextProviderQueries = new Map<PublicQuery, LiveQueryRegistration>();
      for (const registration of next) {
        if (
          nextQueries.has(registration.publicQuery) ||
          nextProviderQueries.has(registration.providerQuery)
        ) {
          throw liveQueryFault("duplicate-capability", "duplicate live query registration");
        }
        const frozen = Object.freeze({ ...registration });
        nextQueries.set(registration.publicQuery, frozen);
        nextProviderQueries.set(registration.providerQuery, frozen);
      }
      registrations.clear();
      for (const [query, registration] of nextQueries) registrations.set(query, registration);
      providerRegistrations.clear();
      for (const [query, registration] of nextProviderQueries)
        providerRegistrations.set(query, registration);
      if (!reconcileScheduled) {
        reconcileScheduled = true;
        queueMicrotask(() => {
          reconcileScheduled = false;
          if (!active) return;
          for (const session of [...sessions.values()]) {
            reconcileSession(session);
          }
        });
      }
    },
    refreshRetainedBindings() {
      if (!active) return;
      // The caller advances the image and release while the operation gate is still closed.
      // Dispatch after that synchronous commit has reopened the gate.
      queueMicrotask(() => {
        if (!active) return;
        for (const session of [...sessions.values()]) {
          if (sessions.get(session.key) !== session) continue;
          let retained = false;
          for (const [query, enrollment] of session.enrollments) {
            if (!enrollmentCurrent(session, query, enrollment.epoch)) continue;
            session.enrollments.set(
              query,
              Object.freeze({
                registration: enrollment.registration,
                epoch: ++producerEpoch,
              }),
            );
            retained = true;
          }
          if (!retained) continue;
          session.hydrated = undefined;
          session.hydrationSuperseded = true;
          cancelRecovery(session);
          const current = session.current;
          const candidate = session.candidate;
          session.current = undefined;
          session.candidate = undefined;
          candidate?.dispose();
          current?.dispose();
          publishRefresh(session, "retained-bindings");
          scheduleRecovery(session);
        }
      });
    },
    noteRevalidation(selection, reason) {
      if (!active) return;
      const observed = workObserved();
      for (const session of sessions.values()) {
        if (!selection.some((key) => session.cacheKey.startsWith(key))) continue;
        expectRead(session);
        if (observed) noteReadReason(session, reason);
      }
    },
    beginRequest(query, args) {
      const registration = registrations.get(query);
      return registration === undefined ? undefined : beginCheckedRequest(registration, args);
    },
    watchRequest(query, args, onRefresh) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return () => undefined;
      const session = ensureSession(query, args, registration);
      const cacheKey = session.cacheKey;
      const owner = Object.freeze({ callback: onRefresh, query: registration.publicQuery });
      session.checkedCallbacks.add(owner);
      return () => {
        session.checkedCallbacks.delete(owner);
        if (
          session.callbacks.size !== 0 ||
          session.checkedCallbacks.size !== 0 ||
          session.managedViews.size !== 0
        )
          return;
        cancelRecovery(session);
        session.awaitingAttach?.();
        session.awaitingBinding?.();
        session.candidate?.dispose();
        session.current?.dispose();
        try {
          const hydration = hydrationRegistry();
          if (hydration !== null) delete hydration.r[LIVE_QUERY_HYDRATION_PREFIX + cacheKey];
        } catch (fault) {
          input.onFault(fault);
        }
        if (sessions.get(session.key) === session) sessions.delete(session.key);
      };
    },
    registerManagedView(query, args, view) {
      const registration = registrations.get(query);
      if (!active || registration === undefined)
        throw new Error("KST_QUERY_PRODUCER_INVARIANT_BROKEN: unmanaged query vehicle");
      const session = ensureSession(query, args, registration);
      if (session.managedViews.has(view))
        throw new Error("KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN: duplicate managed view");
      session.managedViews.add(view);
      session.viewOwners.set(view, registration.publicQuery);
      session.rosterRevision += 1;
      if (session.hydrated !== undefined) {
        view.acceptBase(session.hydrated.metadata, session.hydrated.value, undefined);
      } else if (session.current !== undefined || session.candidate !== undefined) {
        // The session already paired a value this view never received, and the Router serves it
        // from cache without a response. Read once more so the new view gets a paired base.
        queueMicrotask(() => {
          if (active && sessions.get(session.key) === session && session.managedViews.has(view)) {
            publishRefresh(session, "managed-view");
          }
        });
      }
      return () => {
        if (!session.managedViews.delete(view)) return;
        session.viewOwners.delete(view);
        session.rosterRevision += 1;
        if (
          session.callbacks.size !== 0 ||
          session.checkedCallbacks.size !== 0 ||
          session.managedViews.size !== 0
        )
          return;
        cancelRecovery(session);
        session.awaitingAttach?.();
        session.awaitingBinding?.();
        session.candidate?.dispose();
        session.current?.dispose();
        if (sessions.get(session.key) === session) sessions.delete(session.key);
      };
    },
    captureCoverage(query, args) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return undefined;
      return coverageForSession(ensureSession(query, args, registration));
    },
    captureProducerEpoch(query, args) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return undefined;
      return ensureSession(query, args, registration).enrollments.get(query)?.epoch;
    },
    captureRequestSequence(query, args) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return undefined;
      return ensureSession(query, args, registration).requestSequence;
    },
    managedQueryIdentity(query, args) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return undefined;
      return Object.freeze({
        queryId: registration.queryId,
        querySiteId: registration.querySiteId,
        encodedArguments: encodedQueryArguments(args),
        queryKey: exactCacheKey(query, args, registration.routerKey),
      });
    },
    managedRosterChanged(query, args) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return;
      const session = ensureSession(query, args, registration);
      session.rosterRevision += 1;
      session.requestedCoverageRevision = undefined;
    },
    pairedHead(query, args, value) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return undefined;
      let key: string;
      try {
        key = managedSessionKey(
          registration.sourceCallableKey,
          exactCacheKey(query, args, registration.routerKey),
          encodedQueryArguments(args),
        );
      } catch {
        return undefined;
      }
      const paired = sessions.get(key)?.paired;
      return paired !== undefined && queryResponseValueDigest(value) === paired.valueDigest
        ? paired.head
        : undefined;
    },
    requestManagedRefresh(query, args) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return;
      const session = ensureSession(query, args, registration);
      if (session.requestedCoverageRevision === session.rosterRevision) return;
      session.requestedCoverageRevision = session.rosterRevision;
      queueMicrotask(() => {
        if (active && sessions.get(session.key) === session) publishRefresh(session, "coverage");
      });
    },
    reportCoverageCapacity(query, args, capacity) {
      const registration = registrations.get(query);
      if (!active || registration === undefined) return;
      const session = ensureSession(query, args, registration);
      for (const view of session.managedViews) view.reportCapacity(capacity);
    },
    // Outside a claim (a single-flight payload). The Router seeded its cache with this value
    // (`query.set`) before this runs, so it is the value shown, unless a request of the session
    // (a Router read or a binding request) went out after the action was sent: the page then shows that read's value or this one,
    // depending on whether the read began before the seed, and neither digest vouches (unknown).
    acceptPairedValue(paired) {
      const sessionKey = managedSessionKey(
        paired.sourceCallableKey,
        paired.queryKey,
        paired.encodedArguments,
      );
      const shownKey = shownValueKey(sessionKey, paired.sourceServerReferenceId);
      const metadata = acceptPairedValue(paired);
      const session = sessions.get(sessionKey);
      if (metadata === undefined || session === undefined) {
        shownValues.delete(shownKey);
        return false;
      }
      if (paired.requestSequence === session.requestSequence) recordShownValue(shownKey, metadata);
      else shownValues.delete(shownKey);
      // This value is at or past every fact a held refresh announced, and its binding reports any
      // later one, so the refresh and the old binding have nothing left to say. A candidate is the
      // answer to a newer read, whose own binding reports the same.
      session.refreshHeld = false;
      if (session.candidate === undefined) void openBinding(session, metadata.binding);
      return true;
    },
    holdRefresh(keys) {
      return holdSessions(
        keys.flatMap((key) => {
          const session = sessions.get(
            managedSessionKey(key.sourceCallableKey, key.queryKey, key.encodedArguments),
          );
          return session === undefined ? [] : [session];
        }),
      );
    },
    dispose() {
      if (!active) return;
      active = false;
      uninstallResponse();
      uninstallDriver();
      for (const session of sessions.values()) {
        cancelRecovery(session);
        session.awaitingRead?.();
        session.awaitingAttach?.();
        session.awaitingBinding?.();
        session.candidate?.dispose();
        session.current?.dispose();
      }
      sessions.clear();
      registrations.clear();
      providerRegistrations.clear();
      requesting = undefined;
    },
  });
}
