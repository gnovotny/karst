import {
  decodeResponsePayload,
  getFlightDataConsumer,
  REVALIDATE_HEADER,
  SINGLE_FLIGHT_HEADER,
  type ServerFunctionsClientConfig,
} from "@solidjs/web/server-functions/client";
import type { NativeServerIdentitiesV1, NativeServerIdentityReadV1 } from "@karst/atlas";
import {
  type InvocationAcceptance,
  type SingleFlightCommittedSnapshot,
  type SettleSingleFlightSubmissionInput,
  type SubmissionId,
  type InvocationTransportPort,
  type SolidServerFunctionClientAdapter,
} from "../index";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES,
  ACTIVE_QUERY_KEYS_REVISION,
  admitChangeCursor,
  encodeActiveQueryKeyRequest,
  type ActiveQueryKeyRequestRow,
  type ActiveQueryRouteMatch,
  type ActiveQuerySnapshotCapture,
  type QueryCoverageRequestV1,
  type QueryResponseMetadataV3,
  queryResponseValueDigest,
} from "@karst/server-operation/query";
import {
  decodeTransportJson,
  revalidateSelectionMatcher,
  structuralCopyAndFreeze,
  TRANSPORT_CODEC_HEADER,
} from "@karst/server-operation";
import { keepRouterCacheFills } from "./managed-query-read";

type QuerySnapshotTarget = SingleFlightCommittedSnapshot["target"];
type InvocationId = SettleSingleFlightSubmissionInput<unknown>["invocationId"];

// Installed only through the Karst transport: `handle` reports delivery with `true`, which
// stock Solid's `responseHandler` would instead treat as the call's result.
type ResponseHandler = NonNullable<SolidServerFunctionClientAdapter["responseHandler"]>;
type PrepareRequest = NonNullable<ServerFunctionsClientConfig["prepareRequest"]>;

export interface SolidSingleFlightActiveViewEntry {
  readonly settlement: "route-preload" | "active-key";
  readonly queryUseSiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  /** The query's source, by key and by the reference the current table maps it to. */
  readonly source?: Readonly<{ callableKey: string; serverReferenceId: string }>;
  readonly publicQuery: ((...args: readonly unknown[]) => unknown) & {
    readonly key: string;
    readonly keyFor: (...args: readonly unknown[]) => string;
  };
  readonly snapshot: ActiveQuerySnapshotCapture;
}

export type SolidSingleFlightActiveViewCapture =
  | {
      readonly ok: true;
      /** The Router match the request names, root to leaf; its last row is the view's leaf. */
      readonly matches: readonly ActiveQueryRouteMatch[];
      readonly entries: readonly SolidSingleFlightActiveViewEntry[];
    }
  | { readonly ok: false; readonly reason: string };

export interface SolidSingleFlightActiveViewSource {
  readonly leafRouteId: string;
  readonly capture: () => SolidSingleFlightActiveViewCapture;
}

export interface SolidSingleFlightActionManifest {
  /** Admitted action identity shared with the matching submission record. */
  readonly actionId: string;
  /** Authenticated server-reference id carried by Solid's request context. */
  readonly transportId: string;
  readonly activeView: SolidSingleFlightActiveViewSource;
}

export interface GeneratedSolidSingleFlightClientSetup {
  readonly adapter: ReturnType<typeof createSolidSingleFlightAdapter>;
  /**
   * Whether the response hook is installed: the identities current at install hold an action.
   * Without it no answer carries flight data.
   */
  readonly hooked: boolean;
  /** Removes the adapter from Karst's injected HTTP transport. */
  readonly dispose: () => void;
  readonly manifestFor: (
    actionProjectionId: string,
    leafRouteId: string,
  ) => SolidSingleFlightActionManifest;
  readonly captureAcceptance: <Result>(input: {
    readonly actionProjectionId: string;
    readonly leafRouteId: string;
    readonly submissionId: SubmissionId;
    readonly accept: () => Promise<InvocationAcceptance<Result>>;
  }) => Promise<InvocationAcceptance<Result>>;
}

export interface ConfigureGeneratedSolidSingleFlightClientInput {
  /**
   * The current release's server identities, read at each acceptance: a binding-only successor
   * replaces them without reinstalling this setup.
   */
  readonly identities: () => NativeServerIdentitiesV1;
  /** The same injected transport used by generated admitted references. */
  readonly invocationTransport: Pick<InvocationTransportPort, "installSolidServerFunctionClient">;
  /** Runtime-owned capture of currently live managed query occurrences. */
  readonly captureActiveView: (
    leafRouteId: string,
  ) =>
    | Readonly<{ ok: true; entries: readonly SolidSingleFlightActiveViewEntry[] }>
    | Readonly<{ ok: false; reason: string }>;
  /** The document's Router match, root to leaf; undefined when it names no route. */
  readonly currentRoute: () => readonly ActiveQueryRouteMatch[] | undefined;
  readonly captureCoverage?: (
    query: SolidSingleFlightActiveViewEntry["publicQuery"],
    args: readonly unknown[],
  ) => QueryCoverageRequestV1 | undefined;
  readonly captureProducerEpoch?: (
    query: SolidSingleFlightActiveViewEntry["publicQuery"],
    args: readonly unknown[],
  ) => number | undefined;
  /** The live session's request sequence as the action is sent; its answer's pairing compares it. */
  readonly captureRequestSequence?: (
    query: SolidSingleFlightActiveViewEntry["publicQuery"],
    args: readonly unknown[],
  ) => number | undefined;
  readonly reportCoverageCapacity?: (
    query: SolidSingleFlightActiveViewEntry["publicQuery"],
    args: readonly unknown[],
    input: {
      readonly axis: "request-header-bytes";
      readonly actual: number;
      readonly limit: number;
    },
  ) => void;
  readonly acceptPairedValue?: (input: {
    readonly queryKey: string;
    readonly sourceCallableKey: string;
    readonly sourceServerReferenceId: string;
    readonly encodedArguments: string;
    readonly value: unknown;
    readonly metadata: unknown;
    readonly coverageRequest?: QueryCoverageRequestV1;
    readonly producerEpoch?: number;
    readonly requestSequence?: number;
  }) => boolean;
  /** Holds these queries' live refreshes until the returned release; see the coordinator. */
  readonly holdRefresh?: (
    keys: readonly Readonly<{
      queryKey: string;
      sourceCallableKey: string;
      encodedArguments: string;
    }>[],
  ) => () => void;
  /**
   * Receives the keys a succeeded submission's answer carries data for, as a selection, after its
   * snapshots are captured and before the invocation runtime settles it: the committed
   * `X-Revalidate` selection, or `""` for an answer without flight data.
   */
  readonly onRevalidateSelection?: (submissionId: SubmissionId, selection: string) => void;
  /**
   * A capture of the active view threw: a Karst fault, reported once per setup. The action still
   * goes direct, so its data stays right.
   */
  readonly onCaptureFault?: () => void;
}

interface CapturedManifestQuery {
  readonly cacheKey: string;
  readonly targets: readonly QuerySnapshotTarget[];
  readonly producers: readonly Readonly<{
    sourceCallableKey: string;
    sourceServerReferenceId: string;
    encodedArguments: string;
    coverageRequest?: QueryCoverageRequestV1;
    producerEpoch?: number;
    requestSequence?: number;
  }>[];
}

interface CapturedManifest {
  readonly queries: readonly CapturedManifestQuery[];
  readonly activeKeyHeader: string;
}

interface ResponseFrame {
  readonly payloads: Array<Promise<unknown>>;
  readonly decodedPayloads: unknown[];
  readonly manifest: SolidSingleFlightActionManifest;
  /** Absent when the page could not capture its active view: the request goes as a direct call. */
  captured?: CapturedManifest;
  readonly actionId: string;
  /** The response's raw `X-Revalidate` selection; absent means Router's default. */
  revalidate?: string;
  /** The response carried no `X-Single-Flight` header: a direct answer. */
  direct?: true;
  requestPrepared: boolean;
  requestOpen: boolean;
}

export interface CaptureSolidSingleFlightAcceptanceInput<Result> {
  readonly manifest: SolidSingleFlightActionManifest;
  readonly submissionId: SubmissionId;
  /** Starts the already-authorized Karst transport acceptance. */
  readonly accept: () => Promise<InvocationAcceptance<Result>>;
}

/** A response-local settlement: the flight's snapshots, or `"direct"` for an answer without any. */
export type CapturedSingleFlightSnapshots = readonly SingleFlightCommittedSnapshot[] | "direct";

type CapturedSingleFlightSettlement = Readonly<{
  invocationId: InvocationId;
  snapshots: CapturedSingleFlightSnapshots;
}>;

function preAcceptRefusal(): InvocationAcceptance<never> {
  return Object.freeze({
    ok: false as const,
    code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
    fault: "system" as const,
    message: "pre-accept transport/session infrastructure refusal",
    repair: Object.freeze({
      id: "retry-after" as const,
      params: Object.freeze({ phase: "pre-accept" as const }),
    }),
  });
}

/**
 * Materialize the generated action/active-view client setup from the one compiler plan.
 * Runtime capture may select only currently live occurrences, but every entry
 * must belong to the admitted active view with identical query and settlement
 * identity.
 */
export function configureGeneratedSolidSingleFlightClient(
  input: ConfigureGeneratedSolidSingleFlightClientInput,
): GeneratedSolidSingleFlightClientSetup {
  // The response hook serves the actions of the identities current at install; the installer
  // refuses a replacement that would need it otherwise.
  const hooked = input.identities().actions.length > 0;
  if (hooked && input.invocationTransport.installSolidServerFunctionClient === undefined) {
    throw new Error(
      "generated single-flight setup refused: the transport has no Solid response hook",
    );
  }
  // Lookups of the current identities, rebuilt only after a successor replaced them.
  let indexed: NativeServerIdentitiesV1 | undefined;
  let actions = new Map<string, NativeServerIdentitiesV1["actions"][number]>();
  let routes = new Map<string, NativeServerIdentitiesV1["routes"][number]>();
  const index = (): void => {
    const identities = input.identities();
    if (identities === indexed) return;
    indexed = identities;
    actions = new Map(identities.actions.map((action) => [action.actionProjectionId, action]));
    routes = new Map(identities.routes.map((route) => [route.leafRouteId, route]));
  };
  const adapter = createSolidSingleFlightAdapter({
    captureCoverage: input.captureCoverage,
    captureProducerEpoch: input.captureProducerEpoch,
    captureRequestSequence: input.captureRequestSequence,
    reportCoverageCapacity: input.reportCoverageCapacity,
    acceptPairedValue: input.acceptPairedValue,
    holdRefresh: input.holdRefresh,
    onRevalidateSelection: input.onRevalidateSelection,
    onCaptureFault: input.onCaptureFault,
  });
  const dispose = !hooked
    ? () => undefined
    : input.invocationTransport.installSolidServerFunctionClient!({
        prepareRequest: adapter.prepareRequest,
        responseHandler: adapter.responseHandler,
      });

  const manifestFor = (
    actionProjectionId: string,
    leafRouteId: string,
  ): SolidSingleFlightActionManifest => {
    index();
    const action = actions.get(actionProjectionId);
    const route = routes.get(leafRouteId);
    if (action === undefined) {
      throw new Error("generated single-flight setup refused: action is not admitted");
    }
    // A leaf the roster does not list (a client-only preview's new page, which carries no table)
    // has no view to capture: its actions go direct.
    const expected =
      route === undefined
        ? undefined
        : new Map<string, NativeServerIdentityReadV1>(
            route.reads.map((read) => [read.queryUseSiteId, read] as const),
          );
    return Object.freeze({
      actionId: action.actionProjectionId,
      transportId: action.serverReferenceId,
      activeView: Object.freeze({
        leafRouteId,
        capture: (): SolidSingleFlightActiveViewCapture => {
          if (expected === undefined)
            return Object.freeze({ ok: false as const, reason: "route-not-on-roster" });
          const captured = input.captureActiveView(leafRouteId);
          if (!captured.ok) return captured;
          const seen = new Set<string>();
          for (const entry of captured.entries) {
            const admitted = expected.get(entry.queryUseSiteId);
            if (
              admitted === undefined ||
              seen.has(entry.queryUseSiteId) ||
              admitted.queryId !== entry.queryId ||
              admitted.queryVersion !== entry.queryVersion ||
              admitted.settlement !== entry.settlement
            )
              return Object.freeze({ ok: false as const, reason: "active-view-roster-mismatch" });
            seen.add(entry.queryUseSiteId);
          }
          // The route and the reads go out as one view: a navigation that moved the leaf since
          // acceptance leaves reads this request cannot name.
          const matches = input.currentRoute();
          if (matches?.at(-1)?.routeId !== leafRouteId)
            return Object.freeze({ ok: false as const, reason: "active-route-changed" });
          return Object.freeze({ ok: true as const, matches, entries: captured.entries });
        },
      }),
    });
  };
  const captureAcceptance = <Result>(input: {
    readonly actionProjectionId: string;
    readonly leafRouteId: string;
    readonly submissionId: SubmissionId;
    readonly accept: () => Promise<InvocationAcceptance<Result>>;
  }): Promise<InvocationAcceptance<Result>> => {
    let manifest: SolidSingleFlightActionManifest;
    try {
      manifest = manifestFor(input.actionProjectionId, input.leafRouteId);
    } catch {
      return Promise.resolve(preAcceptRefusal());
    }
    return adapter.captureAcceptance({
      manifest,
      submissionId: input.submissionId,
      accept: input.accept,
    });
  };
  return Object.freeze({ adapter, hooked, dispose, manifestFor, captureAcceptance });
}

function captureManifest(
  manifest: SolidSingleFlightActionManifest,
  captureCoverage?: ConfigureGeneratedSolidSingleFlightClientInput["captureCoverage"],
  reportCoverageCapacity?: ConfigureGeneratedSolidSingleFlightClientInput["reportCoverageCapacity"],
  captureProducerEpoch?: ConfigureGeneratedSolidSingleFlightClientInput["captureProducerEpoch"],
  captureRequestSequence?: ConfigureGeneratedSolidSingleFlightClientInput["captureRequestSequence"],
): CapturedManifest | undefined {
  const source = manifest.activeView;
  const view = source.capture();
  if (!view.ok) return undefined;
  const targetsByKey = new Map<string, QuerySnapshotTarget[]>();
  const producersByKey = new Map<
    string,
    Array<{
      sourceCallableKey: string;
      sourceServerReferenceId: string;
      encodedArguments: string;
      coverageRequest?: QueryCoverageRequestV1;
      producerEpoch?: number;
      requestSequence?: number;
    }>
  >();
  const keyByTarget = new Map<QuerySnapshotTarget, string>();
  const addTarget = (cacheKey: string, target: QuerySnapshotTarget): boolean => {
    if (cacheKey.length === 0) return false;
    const priorKey = keyByTarget.get(target);
    if (priorKey !== undefined) return priorKey === cacheKey;
    keyByTarget.set(target, cacheKey);
    const entries = targetsByKey.get(cacheKey) ?? [];
    entries.push(target);
    targetsByKey.set(cacheKey, entries);
    return true;
  };
  const coverageTargets: Array<{
    query: SolidSingleFlightActiveViewEntry["publicQuery"];
    args: readonly unknown[];
  }> = [];
  const requestRows = new Map<string, ActiveQueryKeyRequestRow>();
  for (const entry of view.entries) {
    const { snapshot, publicQuery } = entry;
    const args = snapshot.arguments;
    const cacheKey = publicQuery.keyFor(...args);
    if (!addTarget(cacheKey, snapshot.target)) return undefined;
    const coverage = captureCoverage?.(publicQuery, args);
    const producerEpoch = captureProducerEpoch?.(publicQuery, args);
    const requestSequence = captureRequestSequence?.(publicQuery, args);
    if (coverage !== undefined) coverageTargets.push({ query: publicQuery, args });
    if (entry.source !== undefined) {
      const producers = producersByKey.get(cacheKey) ?? [];
      producers.push(
        Object.freeze({
          sourceCallableKey: entry.source.callableKey,
          sourceServerReferenceId: entry.source.serverReferenceId,
          encodedArguments: snapshot.encodedArguments,
          ...(coverage === undefined ? {} : { coverageRequest: coverage }),
          ...(producerEpoch === undefined ? {} : { producerEpoch }),
          ...(requestSequence === undefined ? {} : { requestSequence }),
        }),
      );
      producersByKey.set(cacheKey, producers);
    }
    if (entry.settlement === "active-key" || coverage !== undefined) {
      const identity = `${entry.queryUseSiteId}\0${snapshot.encodedArguments}`;
      const prior = requestRows.get(identity);
      if (prior !== undefined && prior.queryVersion !== entry.queryVersion) return undefined;
      requestRows.set(
        identity,
        Object.freeze({
          queryUseSiteId: entry.queryUseSiteId,
          queryVersion: entry.queryVersion,
          encodedArguments: snapshot.encodedArguments,
          ...(coverage === undefined ? {} : { coverage }),
        }),
      );
    }
  }
  const activeRequest = {
    revision: ACTIVE_QUERY_KEYS_REVISION,
    leafRouteId: source.leafRouteId,
    matches: view.matches,
    keys: Object.freeze([...requestRows.values()]),
  } as const;
  let activeKeyHeader = encodeActiveQueryKeyRequest(activeRequest);
  if (activeKeyHeader === undefined && coverageTargets.length > 0) {
    const stripped = {
      ...activeRequest,
      keys: Object.freeze(
        activeRequest.keys.map((row) =>
          Object.freeze({
            queryUseSiteId: row.queryUseSiteId,
            queryVersion: row.queryVersion,
            encodedArguments: row.encodedArguments,
          }),
        ),
      ),
    };
    const fallback = encodeActiveQueryKeyRequest(stripped);
    const bytes = new TextEncoder().encode(JSON.stringify(activeRequest)).byteLength;
    const actual = Math.floor(bytes / 3) * 4 + (bytes % 3 === 0 ? 0 : (bytes % 3) + 1);
    if (fallback !== undefined && actual > ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES) {
      activeKeyHeader = fallback;
      for (const target of coverageTargets)
        reportCoverageCapacity?.(target.query, target.args, {
          axis: "request-header-bytes",
          actual,
          limit: ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES,
        });
      for (const producers of producersByKey.values()) {
        for (let index = 0; index < producers.length; index += 1) {
          const producer = producers[index]!;
          producers[index] = Object.freeze({
            sourceCallableKey: producer.sourceCallableKey,
            sourceServerReferenceId: producer.sourceServerReferenceId,
            encodedArguments: producer.encodedArguments,
            ...(producer.producerEpoch === undefined
              ? {}
              : { producerEpoch: producer.producerEpoch }),
            ...(producer.requestSequence === undefined
              ? {}
              : { requestSequence: producer.requestSequence }),
          });
        }
      }
    }
  }
  if (activeKeyHeader === undefined) return undefined;
  const captured = [...targetsByKey].map(([cacheKey, queryTargets]) =>
    Object.freeze({
      cacheKey,
      targets: Object.freeze(queryTargets),
      producers: Object.freeze(producersByKey.get(cacheKey) ?? []),
    }),
  );
  return Object.freeze({
    queries: Object.freeze(captured),
    activeKeyHeader,
  });
}

function extractSnapshots(
  payload: unknown,
  captured: readonly CapturedManifestQuery[],
): readonly SingleFlightCommittedSnapshot[] | undefined {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return undefined;
  }
  // The host also collects matched route-preload reads the client does not
  // capture; Router seeds those, and settlement reads only the captured keys.
  const snapshots: SingleFlightCommittedSnapshot[] = [];
  for (const query of captured) {
    if (!Object.hasOwn(payload, query.cacheKey)) return undefined;
    const value = Reflect.get(payload, query.cacheKey);
    for (const target of query.targets) {
      snapshots.push(Object.freeze({ target, value }));
    }
  }
  return Object.freeze(snapshots);
}

async function snapshotsFromResponseFrame(
  frame: ResponseFrame,
  captured: CapturedManifest,
  acceptPairedValue?: ConfigureGeneratedSolidSingleFlightClientInput["acceptPairedValue"],
): Promise<CapturedSingleFlightSnapshots | undefined> {
  if (captured.queries.length === 0 && frame.payloads.length === 0) {
    return Object.freeze([]);
  }
  if (frame.payloads.length !== 1) return undefined;
  if (frame.direct === true) return "direct";
  // The host collects every captured key the committed selection names.
  const selects = revalidateSelectionMatcher(frame.revalidate);
  const selected = captured.queries.filter((query) => selects(query.cacheKey));
  try {
    const payload = await frame.payloads[0];
    const snapshots = extractSnapshots(payload, selected);
    if (snapshots === undefined) return undefined;
    /** Heads of the values a sidecar pairs and the live coordinator accepts, by cache key. */
    const heads = new Map<string, QueryResponseMetadataV3["head"]>();
    const decoded = frame.decodedPayloads[0];
    if (decoded !== null && typeof decoded === "object" && !Array.isArray(decoded)) {
      const data = Reflect.get(decoded, "data");
      const sidecars = Reflect.get(decoded, "karstQueries");
      if (
        data !== null &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        sidecars !== null &&
        typeof sidecars === "object" &&
        !Array.isArray(sidecars)
      ) {
        for (const query of selected) {
          if (!Object.hasOwn(data, query.cacheKey) || !Object.hasOwn(sidecars, query.cacheKey))
            continue;
          const value = Reflect.get(data, query.cacheKey);
          if (
            queryResponseValueDigest(value) !==
            queryResponseValueDigest((payload as Record<string, unknown>)[query.cacheKey])
          )
            continue;
          const metadata = Reflect.get(sidecars, query.cacheKey);
          if (metadata === null || typeof metadata !== "object") continue;
          const covered = query.producers
            .map((producer) => producer.coverageRequest)
            .filter((request): request is QueryCoverageRequestV1 => request !== undefined);
          const sharedCoverage =
            covered.length > 0 &&
            covered.every((request) => JSON.stringify(request) === JSON.stringify(covered[0]))
              ? covered[0]
              : undefined;
          for (const producer of query.producers) {
            if (
              Reflect.get(metadata, "sourceServerReferenceId") !==
                producer.sourceServerReferenceId ||
              Reflect.get(metadata, "encodedArguments") !== producer.encodedArguments
            )
              continue;
            const coverageRequest = producer.coverageRequest ?? sharedCoverage;
            if (
              acceptPairedValue?.({
                queryKey: query.cacheKey,
                sourceCallableKey: producer.sourceCallableKey,
                sourceServerReferenceId: producer.sourceServerReferenceId,
                encodedArguments: producer.encodedArguments,
                value,
                metadata,
                ...(coverageRequest === undefined ? {} : { coverageRequest }),
                ...(producer.producerEpoch === undefined
                  ? {}
                  : { producerEpoch: producer.producerEpoch }),
                ...(producer.requestSequence === undefined
                  ? {}
                  : { requestSequence: producer.requestSequence }),
              }) === true
            ) {
              // A head that is not a canonical cursor proves nothing; the offer then forces a read.
              const head = admitChangeCursor((metadata as QueryResponseMetadataV3).head);
              if (head !== undefined) heads.set(query.cacheKey, head);
            }
          }
        }
      }
    }
    if (heads.size === 0) return snapshots;
    const keyOf = new Map(
      selected.flatMap((query) => query.targets.map((target) => [target, query.cacheKey] as const)),
    );
    return Object.freeze(
      snapshots.map((snapshot) => {
        const head = heads.get(keyOf.get(snapshot.target)!);
        return head === undefined ? snapshot : Object.freeze({ ...snapshot, head });
      }),
    );
  } catch {
    return undefined;
  }
}

/** Restore the host's typed transport before handing flight data to native Solid. */
async function decodeFlightData(response: Response): Promise<unknown> {
  const codec = response.headers.get(TRANSPORT_CODEC_HEADER);
  if (codec === null) return (await decodeResponsePayload(response)).flightData;
  const decoded = decodeTransportJson(await response.text(), codec);
  if (
    response.headers.get("x-server-function-format") !== "8" ||
    !decoded.ok ||
    decoded.value === null ||
    typeof decoded.value !== "object" ||
    Array.isArray(decoded.value) ||
    !Object.hasOwn(decoded.value, "data")
  ) {
    throw new Error("managed single-flight response refused");
  }
  return Reflect.get(decoded.value, "data");
}

/**
 * Exact Solid 2 response adapter.
 *
 * Generated client setup installs `responseHandler` through the Karst
 * invocation transport. `captureAcceptance` captures one response-local
 * flight payload while the managed action is accepted. The Router remains the
 * cache owner; Karst reads the cloned payload rather than treating a later
 * `query.get` hit as proof that this response carried the value.
 */
export function createSolidSingleFlightAdapter(
  options: {
    readonly captureCoverage?: ConfigureGeneratedSolidSingleFlightClientInput["captureCoverage"];
    readonly captureProducerEpoch?: ConfigureGeneratedSolidSingleFlightClientInput["captureProducerEpoch"];
    readonly captureRequestSequence?: ConfigureGeneratedSolidSingleFlightClientInput["captureRequestSequence"];
    readonly reportCoverageCapacity?: ConfigureGeneratedSolidSingleFlightClientInput["reportCoverageCapacity"];
    readonly acceptPairedValue?: ConfigureGeneratedSolidSingleFlightClientInput["acceptPairedValue"];
    readonly holdRefresh?: ConfigureGeneratedSolidSingleFlightClientInput["holdRefresh"];
    readonly onRevalidateSelection?: ConfigureGeneratedSolidSingleFlightClientInput["onRevalidateSelection"];
    readonly onCaptureFault?: ConfigureGeneratedSolidSingleFlightClientInput["onCaptureFault"];
  } = {},
): {
  readonly prepareRequest: PrepareRequest;
  readonly responseHandler: ResponseHandler;
  readonly captureAcceptance: <Result>(
    input: CaptureSolidSingleFlightAcceptanceInput<Result>,
  ) => Promise<InvocationAcceptance<Result>>;
  readonly takeCapturedSettlement: (
    submissionId: SubmissionId,
    invocationId: InvocationId,
  ) => CapturedSingleFlightSnapshots | undefined;
} {
  let active: ResponseFrame | undefined;
  const settlements = new Map<SubmissionId, CapturedSingleFlightSettlement>();
  let captureFaulted = false;
  /** The active view, or `undefined` when the page cannot capture it: the call then goes direct. */
  const capture = (manifest: SolidSingleFlightActionManifest): CapturedManifest | undefined => {
    try {
      return captureManifest(
        manifest,
        options.captureCoverage,
        options.reportCoverageCapacity,
        options.captureProducerEpoch,
        options.captureRequestSequence,
      );
    } catch {
      if (!captureFaulted) {
        captureFaulted = true;
        // The report never stops the direct call.
        try {
          options.onCaptureFault?.();
        } catch {
          // Nothing more to do: the call still goes direct.
        }
      }
      return undefined;
    }
  };
  const prepareRequest: PrepareRequest = (init, context) => {
    const capturedFrame = Object.hasOwn(context, "captured")
      ? (context as { readonly captured?: unknown }).captured
      : active;
    if (capturedFrame === undefined) return init;
    // The transport hands this hook only the frame its own `capture` returned.
    const frame = capturedFrame as ResponseFrame;
    if (!frame.requestOpen) throw new Error("managed single-flight request frame is stale");
    if (context.id !== frame.actionId || frame.requestPrepared) {
      throw new Error("managed active-key request refused before dispatch");
    }
    frame.requestPrepared = true;
    const captured = frame.captured === undefined ? undefined : capture(frame.manifest);
    frame.captured = captured;
    if (captured === undefined) return init;
    const headers = new Headers(init.headers);
    headers.set(SINGLE_FLIGHT_HEADER, "true");
    headers.set(ACTIVE_QUERY_KEYS_HEADER, captured.activeKeyHeader);
    return { ...init, headers };
  };
  const responseHandler: ResponseHandler = Object.freeze({
    capture: () => active,
    handle: (response, context) => {
      const captured = context.context as ResponseFrame | undefined;
      if (captured === undefined) return undefined;
      try {
        captured.revalidate = response.headers.get(REVALIDATE_HEADER) ?? undefined;
        const flight = response.headers.get(SINGLE_FLIGHT_HEADER);
        if (flight !== "true") {
          // No flight data: the transport applies any selection to Router before acceptance. The
          // host answers a committed action this way when collecting its flight data failed.
          if (flight === null) captured.direct = true;
          captured.payloads.push(Promise.resolve(undefined));
          return false;
        }
        const consumer = getFlightDataConsumer();
        const delivered = response.clone();
        captured.payloads.push(
          decodeFlightData(delivered).then(async (flightData) => {
            // Match Solid's server-function transport: the response-local
            // consumer finishes before the action observes its result.
            // Date internal values remain mutable even in frozen shapes. Native
            // consumers receive their own copy, not the captured response snapshot.
            const consumerData = delivered.headers.has(TRANSPORT_CODEC_HEADER)
              ? structuralCopyAndFreeze(flightData)
              : flightData;
            // Router fills its cache with these keys, no fetch and no reader: a switch marks them.
            if (typeof flightData === "object" && flightData !== null)
              keepRouterCacheFills(Object.keys(flightData));
            await consumer?.(consumerData, { response: delivered });
            return flightData;
          }),
        );
      } catch {
        // A response-like object with hostile accessors is still a captured
        // response. Preserve the one-response count and refuse settlement.
        captured.payloads.push(Promise.resolve(undefined));
      }
      return true;
    },
    decoded: (_response, context) => {
      (context.context as ResponseFrame | undefined)?.decodedPayloads.push(context.payload);
    },
  });

  const captureAcceptance = async <Result>(
    input: CaptureSolidSingleFlightAcceptanceInput<Result>,
  ): Promise<InvocationAcceptance<Result>> => {
    const captured = capture(input.manifest);
    // A view the page cannot capture (a navigation, or reads a source preview changed) sends the
    // action as a direct call, here or at the request: no flight data, and Router reads again.
    // The write's own wake reaches the page before a flight answer does; the answer covers it.
    const releaseRefresh =
      (captured === undefined
        ? undefined
        : options.holdRefresh?.(
            captured.queries.flatMap((query) =>
              query.producers.map((producer) => ({
                queryKey: query.cacheKey,
                sourceCallableKey: producer.sourceCallableKey,
                encodedArguments: producer.encodedArguments,
              })),
            ),
          )) ?? (() => undefined);

    const frame: ResponseFrame = {
      payloads: [],
      decodedPayloads: [],
      manifest: input.manifest,
      actionId: input.manifest.transportId,
      captured,
      requestPrepared: false,
      requestOpen: true,
    };
    const previous = active;
    active = frame;
    let acceptance: Promise<InvocationAcceptance<Result>>;
    try {
      acceptance = input.accept();
    } catch {
      frame.requestOpen = false;
      releaseRefresh();
      return preAcceptRefusal();
    } finally {
      active = previous;
    }
    let accepted: InvocationAcceptance<Result>;
    try {
      accepted = await acceptance;
    } catch (error) {
      releaseRefresh();
      throw error;
    } finally {
      frame.requestOpen = false;
    }
    if (!accepted.ok) {
      releaseRefresh();
      return accepted;
    }
    return Object.freeze({
      ...accepted,
      settlement: Promise.resolve(accepted.settlement)
        .then(async (settlement) => {
          if (settlement.status !== "succeeded") return settlement;
          const snapshots =
            frame.captured === undefined
              ? "direct"
              : await snapshotsFromResponseFrame(frame, frame.captured, options.acceptPairedValue);
          if (snapshots === undefined || settlements.has(input.submissionId)) {
            throw new Error("managed single-flight response refused");
          }
          settlements.set(
            input.submissionId,
            Object.freeze({
              invocationId: accepted.invocationId,
              snapshots,
            }),
          );
          // A direct answer carries no view's data: to optimism that is the empty selection, so
          // each predicted view reads its coverage once. Router got the header's selection, if any.
          if (snapshots === "direct") options.onRevalidateSelection?.(input.submissionId, "");
          else if (frame.revalidate !== undefined) {
            options.onRevalidateSelection?.(input.submissionId, frame.revalidate);
          }
          return settlement;
        })
        .finally(releaseRefresh),
    });
  };

  const takeCapturedSettlement = (
    submissionId: SubmissionId,
    invocationId: InvocationId,
  ): CapturedSingleFlightSnapshots | undefined => {
    const captured = settlements.get(submissionId);
    if (captured === undefined || captured.invocationId !== invocationId) return undefined;
    settlements.delete(submissionId);
    return captured.snapshots;
  };

  return Object.freeze({
    prepareRequest,
    responseHandler,
    captureAcceptance,
    takeCapturedSettlement,
  });
}
