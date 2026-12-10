import { query } from "@solidjs/router";
import { SINGLE_FLIGHT_HEADER } from "@solidjs/web/server-functions/server";
import { provideRequestEvent } from "@solidjs/web/storage";
import {
  boundNativeSolidDataOperationsOf,
  nativeServerReferenceIdOf,
  type NativePreloadExpression,
  type NativeQueryReadRecord,
  type NativeRouterQueryRecord,
} from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  decodeActiveQueryKeyRequest,
  createQueryResponseMetadataV3,
  type QueryCoverageRequestV1,
  type QueryResponseMetadataV3,
} from "@karst/server-operation/query";
import {
  createTransportQuery,
  encodeValidatedTuple,
  revalidateSelectionMatcher,
  validateTransportTuple,
  type ServerCallableContract,
} from "@karst/server-operation";

import type {
  OperationInvocationFailure,
  OperationInvocationResponse,
} from "./operation-ingress.js";
import { selectedImageIdOf, type PinnedVersion } from "./serving-state.js";

type NativePublicQuery = ((...args: readonly unknown[]) => unknown) &
  Readonly<{
    key: string;
    keyFor: (...args: readonly unknown[]) => string;
  }>;

export const DIRECT_QUERY_KEY_HEADER = "x-karst-query-key";

interface AdmittedQueryExecution {
  readonly record: NativeRouterQueryRecord;
  readonly contract: ServerCallableContract;
  readonly query: NativePublicQuery;
}

interface PreparedQueryRead {
  readonly read: NativeQueryReadRecord;
  readonly execution: AdmittedQueryExecution;
  readonly arguments: readonly unknown[];
  readonly cacheKey: string;
  readonly coverage?: QueryCoverageRequestV1;
}

export type NativeSingleFlightPreparation =
  | {
      readonly ok: false;
      readonly response: OperationInvocationFailure;
    }
  | {
      readonly ok: true;
      /**
       * Collect the prepared reads the committed selection names. `revalidate`
       * is the raw `X-Revalidate` text; absent means the default (every read).
       * It never rejects: every read it started has settled when it resolves.
       */
      readonly collect: (revalidate?: string) => Promise<NativeSingleFlightCollection>;
    };

/**
 * The flight data of one committed action, or why there is none. A failure is never the action's:
 * the caller answers the action's result without flight data, and the client reads again.
 */
export type NativeSingleFlightCollection =
  | {
      readonly ok: true;
      readonly data: Readonly<Record<string, unknown>>;
      readonly metadata: Readonly<Record<string, QueryResponseMetadataV3>>;
    }
  | {
      readonly ok: false;
      /** Names the failed query by id, never by key: a key holds the read's arguments. */
      readonly reason: string;
    };

/** One collected read produced no value; its own failure is reported where it ran. */
class CollectedReadFailure extends Error {
  constructor(readonly queryId: string) {
    super(`query ${queryId} produced no value`);
  }
}

export interface PrepareNativeSingleFlightInput {
  readonly pinned: PinnedVersion;
  readonly serverReferenceId: string;
  readonly request: Request;
  readonly invokeQuery: (
    serverReferenceId: string,
    args: readonly unknown[],
    coverage?: QueryCoverageRequestV1,
    queryKey?: string,
  ) => Promise<OperationInvocationResponse>;
}

function userRefusal(reason: string): OperationInvocationFailure {
  return Object.freeze({
    ok: false as const,
    code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
    fault: "user" as const,
    message: `native single-flight request refused: ${reason}`,
    repair: Object.freeze({
      id: "use-opaque-query-ref",
      params: Object.freeze({ reason }),
    }),
  });
}

/** Refuses before the action runs; once it has committed, nothing here refuses it. */
function systemRefusal(reason: string): OperationInvocationFailure {
  return Object.freeze({
    ok: false as const,
    code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
    fault: "system" as const,
    message: `native single-flight publication unavailable: ${reason}`,
    repair: Object.freeze({
      id: "retry-after",
      params: Object.freeze({ phase: "pre-accept" }),
    }),
  });
}

function targetUrlOf(request: Request): string | undefined {
  const referrer = request.headers.get("referer");
  if (referrer === null) return undefined;
  try {
    const target = new URL(referrer);
    return target.origin === new URL(request.url).origin ? target.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A preload's arguments as the browser computes them. An absent param is `undefined`, as Router
 * gives an optional segment the URL omits; the read's contract decides whether it may be.
 */
function preloadArguments(
  expressions: readonly NativePreloadExpression[],
  params: Readonly<Record<string, string>>,
): readonly unknown[] {
  return Object.freeze(
    expressions.map((expression) =>
      expression.kind === "literal"
        ? expression.value
        : Object.hasOwn(params, expression.name)
          ? params[expression.name]
          : undefined,
    ),
  );
}

function executionCatalog(
  input: PrepareNativeSingleFlightInput,
  coverageByRead: ReadonlyMap<string, QueryCoverageRequestV1 | undefined>,
  metadataByKey: Map<string, QueryResponseMetadataV3>,
): Map<string, AdmittedQueryExecution> | OperationInvocationFailure {
  const selected = input.pinned.selected;
  const bound = selected?.nativeSolidDataOperations;
  if (
    selected === undefined ||
    bound === undefined ||
    selected.releaseImageId !== selectedImageIdOf(input.pinned)
  )
    return systemRefusal("selected native data artifact is absent");

  let operations;
  try {
    operations = boundNativeSolidDataOperationsOf(bound);
  } catch {
    return systemRefusal("selected native data artifact is not admitted");
  }
  if (operations.releaseImageId !== selectedImageIdOf(input.pinned)) {
    return systemRefusal("selected native data artifact changed image");
  }

  const references = new Map(
    operations.operations.serverReferences.map(
      (reference) => [reference.serverReferenceId, reference] as const,
    ),
  );
  const activationId = input.pinned.artifact.operationPins?.activationId;
  if (activationId === undefined && operations.operations.queries.length > 0) {
    return systemRefusal("selected artifact carries no operation pins");
  }
  const executions = new Map<string, AdmittedQueryExecution>();
  for (const record of operations.operations.queries) {
    const reference = references.get(record.sourceServerReferenceId);
    const row =
      reference === undefined ? undefined : selected.operationCatalog.get(reference.callableId);
    const contract = row?.contract;
    if (
      reference === undefined ||
      reference.transport !== "query" ||
      row === undefined ||
      contract === undefined ||
      row.declarationId !== reference.declarationId ||
      row.operationVersion !== reference.callableVersion ||
      contract.callableId !== reference.callableId ||
      contract.version !== reference.callableVersion ||
      nativeServerReferenceIdOf({
        callableId: reference.callableId,
        callableVersion: reference.callableVersion,
        transport: "query",
        activationId: activationId!,
      }) !== reference.serverReferenceId
    )
      return systemRefusal(`query ${record.queryId} lost executable correspondence`);

    const publicQuery = createTransportQuery(
      query,
      (...args: readonly unknown[]) => {
        const encoded = encodeValidatedTuple(args, contract.args);
        if (!encoded.ok) throw new CollectedReadFailure(record.queryId);
        const cacheKey = publicQuery.keyFor(...args);
        const coverage = coverageByRead.get(JSON.stringify([record.queryId, encoded.encoded]));
        let invoked: Promise<OperationInvocationResponse>;
        try {
          invoked = input.invokeQuery(reference.serverReferenceId, args, coverage, cacheKey);
        } catch {
          throw new CollectedReadFailure(record.queryId);
        }
        return invoked.then(
          (response) => {
            if (!response.ok || response.value.outcome.kind !== "succeeded") {
              throw new CollectedReadFailure(record.queryId);
            }
            const snapshot = response.value.querySnapshot;
            if (snapshot !== undefined) {
              const metadata = createQueryResponseMetadataV3({
                queryKey: cacheKey,
                sourceServerReferenceId: reference.serverReferenceId,
                encodedArguments: snapshot.encodedArguments,
                binding: snapshot.binding,
                head: snapshot.head,
                value: response.value.outcome.result,
                coverage: snapshot.coverage,
                ...(coverage === undefined ? {} : { coverageRequest: coverage }),
                ...(snapshot.coverageCapacity === undefined
                  ? {}
                  : { coverageCapacity: snapshot.coverageCapacity }),
              });
              if (metadata === undefined) throw new CollectedReadFailure(record.queryId);
              metadataByKey.set(cacheKey, metadata);
            }
            return response.value.outcome.result;
          },
          () => {
            throw new CollectedReadFailure(record.queryId);
          },
        );
      },
      record.routerKey,
    ) as NativePublicQuery;
    executions.set(
      record.queryId,
      Object.freeze({
        record,
        contract,
        query: publicQuery,
      }),
    );
  }
  return executions;
}

function failureReason(error: unknown): string {
  return error instanceof CollectedReadFailure ? error.message : "collector failed";
}

/** Waits for every started read, then answers all of them or the first failure. */
async function resolveData(
  record: Readonly<Record<string, unknown>>,
  expectedKeys: ReadonlySet<string>,
  thrown: { readonly error: unknown } | undefined,
): Promise<
  | { readonly ok: true; readonly data: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: string }
> {
  const keys = Object.keys(record);
  const settled = await Promise.allSettled(keys.map((key) => record[key]));
  if (thrown !== undefined) return { ok: false, reason: failureReason(thrown.error) };
  const entries: Array<readonly [string, unknown]> = [];
  for (const [index, entry] of settled.entries()) {
    if (entry.status === "rejected") return { ok: false, reason: failureReason(entry.reason) };
    entries.push([keys[index]!, entry.value]);
  }
  if (keys.length !== expectedKeys.size || keys.some((key) => !expectedKeys.has(key)))
    return { ok: false, reason: "collector omitted an admitted query key" };
  return { ok: true, data: Object.freeze(Object.fromEntries(entries)) };
}

/**
 * Prepare the exact response-local Router refresh before the durable action
 * starts. The request names the route, its params and the active keys, like the `Referer` it
 * accompanies, so all of them are client material. The selected image fixes which route chains,
 * queries, callables, contracts and public cache keys that material can select; every read then
 * runs through the invoke path a direct query takes, under the same session, so a forged route
 * yields only what the caller could already read.
 *
 * `undefined` means this is a direct call (or a query), so its response stays
 * byte-compatible with the ordinary Solid server-function transport.
 */
export async function prepareNativeSingleFlight(
  input: PrepareNativeSingleFlightInput,
): Promise<NativeSingleFlightPreparation | undefined> {
  if (input.request.method !== "POST" || !input.request.headers.has(SINGLE_FLIGHT_HEADER)) {
    return undefined;
  }

  const selected = input.pinned.selected;
  const bound = selected?.nativeSolidDataOperations;
  if (selected === undefined || bound === undefined) {
    return { ok: false, response: systemRefusal("selected native data artifact is absent") };
  }
  let operations;
  try {
    operations = boundNativeSolidDataOperationsOf(bound).operations;
  } catch {
    return { ok: false, response: systemRefusal("selected native data artifact is not admitted") };
  }
  if (!operations.actions.some((action) => action.serverReferenceId === input.serverReferenceId))
    return { ok: false, response: userRefusal("single-flight-action-not-admitted") };

  const targetUrl = targetUrlOf(input.request);
  if (targetUrl === undefined) {
    return { ok: false, response: userRefusal("single-flight-target-invalid") };
  }

  const coverageByRead = new Map<string, QueryCoverageRequestV1 | undefined>();
  const metadataByKey = new Map<string, QueryResponseMetadataV3>();
  const catalog = executionCatalog(input, coverageByRead, metadataByKey);
  if (!(catalog instanceof Map)) return { ok: false, response: catalog };
  const activeHeader = input.request.headers.get(ACTIVE_QUERY_KEYS_HEADER);
  if (activeHeader === null) {
    return { ok: false, response: userRefusal("active-key-request-missing") };
  }
  const decoded = decodeActiveQueryKeyRequest(activeHeader);
  if (!decoded.ok) {
    return { ok: false, response: userRefusal("active-key-request-invalid") };
  }
  const matched = decoded.request.matches;
  // The claimed chain walks the sealed route tree from its root to a leaf.
  let expectedIds = [operations.router.rootRouteId];
  const seen = new Set<string>();
  for (const match of matched) {
    const route = operations.router.routes.find((row) => row.routeId === match.routeId);
    if (route === undefined || seen.has(route.routeId) || !expectedIds.includes(route.routeId)) {
      return { ok: false, response: userRefusal("single-flight-route-unmatched") };
    }
    seen.add(route.routeId);
    expectedIds = [...route.children];
  }
  if (expectedIds.length > 0) {
    return { ok: false, response: userRefusal("single-flight-route-unmatched") };
  }
  const leaf = matched.at(-1)!.routeId;
  if (decoded.request.leafRouteId !== leaf) {
    return { ok: false, response: userRefusal("active-key-route-mismatch") };
  }
  // Router gives every level's preload the whole match's params merged, leaf last
  // (`createRouteContext` with `mergeParams`), so a parent sharing a param name with its child reads
  // the child's value. No prototype: a param name never reaches `Object.prototype`.
  const params: Readonly<Record<string, string>> = Object.freeze(
    Object.assign(Object.create(null) as Record<string, string>, ...matched.map((m) => m.params)),
  );
  const matchedRouteIds = new Set(matched.map((match) => match.routeId));

  const prepared: PreparedQueryRead[] = [];
  const addPrepared = (
    read: NativeQueryReadRecord,
    args: readonly unknown[],
    coverage?: QueryCoverageRequestV1,
  ): OperationInvocationFailure | undefined => {
    const execution = catalog.get(read.queryId);
    if (execution === undefined || execution.record.queryVersion !== read.queryVersion)
      return systemRefusal(`read ${read.queryUseSiteId} lost query correspondence`);
    const validated = validateTransportTuple(args, execution.contract.args);
    if (!validated.ok) return userRefusal("active-key-arguments-invalid");
    const admittedArgs = validated.value as readonly unknown[];
    let cacheKey: unknown;
    try {
      cacheKey = execution.query.keyFor(...admittedArgs);
    } catch {
      return systemRefusal(`query ${read.queryId} cannot derive its public cache key`);
    }
    if (
      typeof cacheKey !== "string" ||
      cacheKey.length === 0 ||
      !cacheKey.startsWith(execution.query.key)
    )
      return systemRefusal(`query ${read.queryId} produced an invalid public cache key`);
    const encoded = encodeValidatedTuple(admittedArgs, execution.contract.args);
    if (!encoded.ok) return systemRefusal(`query ${read.queryId} lost canonical arguments`);
    const prior = prepared.find((entry) => entry.cacheKey === cacheKey);
    const priorArguments =
      prior === undefined
        ? undefined
        : encodeValidatedTuple(prior.arguments, prior.execution.contract.args);
    if (
      prior !== undefined &&
      (prior.execution.record.sourceServerReferenceId !==
        execution.record.sourceServerReferenceId ||
        prior.execution.record.queryVersion !== execution.record.queryVersion ||
        prior.execution.record.routerKey !== execution.record.routerKey ||
        priorArguments?.ok !== true ||
        priorArguments.encoded !== encoded.encoded)
    ) {
      return userRefusal("single-flight-shared-key-ambiguous");
    }
    prepared.push(
      Object.freeze({
        read,
        execution,
        arguments: admittedArgs,
        cacheKey,
        ...(coverage === undefined ? {} : { coverage }),
      }),
    );
    return undefined;
  };

  for (const read of operations.reads) {
    const preloadRouteId = read.ownerRouteIds[0];
    if (
      read.settlement !== "route-preload" ||
      read.ownerRouteIds.length !== 1 ||
      preloadRouteId === undefined ||
      !matchedRouteIds.has(preloadRouteId)
    )
      continue;
    const refusal = addPrepared(read, preloadArguments(read.arguments, params));
    if (refusal !== undefined) return { ok: false, response: refusal };
  }

  const readsBySite = new Map(operations.reads.map((read) => [read.queryUseSiteId, read] as const));
  const activeSites = new Set(
    operations.activeView
      .filter((row) => row.leafRouteId === leaf)
      .map((row) => row.queryUseSiteId),
  );
  for (const row of decoded.request.keys) {
    const read = readsBySite.get(row.queryUseSiteId);
    if (
      read === undefined ||
      (read.settlement === "active-key"
        ? !activeSites.has(read.queryUseSiteId)
        : read.settlement !== "route-preload")
    )
      return { ok: false, response: userRefusal("active-key-read-not-admitted") };
    if (row.queryVersion !== read.queryVersion) {
      return { ok: false, response: userRefusal("active-key-version-mismatch") };
    }
    const execution = catalog.get(read.queryId);
    const validated =
      execution === undefined
        ? undefined
        : validateTransportTuple(row.arguments, execution.contract.args);
    const encoded = validated?.ok
      ? encodeValidatedTuple(validated.value as readonly unknown[], execution!.contract.args)
      : undefined;
    if (
      execution === undefined ||
      validated === undefined ||
      !validated.ok ||
      encoded === undefined ||
      !encoded.ok ||
      encoded.encoded !== row.encodedArguments
    )
      return { ok: false, response: userRefusal("active-key-arguments-invalid") };
    if (read.settlement === "route-preload") {
      const index = prepared.findIndex(
        (entry) => entry.read.queryUseSiteId === read.queryUseSiteId,
      );
      const original = prepared[index];
      const originalEncoded =
        original === undefined
          ? undefined
          : encodeValidatedTuple(original.arguments, original.execution.contract.args);
      if (
        original === undefined ||
        originalEncoded?.ok !== true ||
        originalEncoded.encoded !== row.encodedArguments ||
        original.execution.record.queryId !== read.queryId
      ) {
        return { ok: false, response: userRefusal("active-key-preload-mismatch") };
      }
      if (row.coverage !== undefined) {
        prepared[index] = Object.freeze({ ...original, coverage: row.coverage });
      }
      continue;
    }
    const refusal = addPrepared(read, validated.value as readonly unknown[], row.coverage);
    if (refusal !== undefined) return { ok: false, response: refusal };
  }

  const coverageByKey = new Map<string, QueryCoverageRequestV1>();
  for (const row of prepared) {
    if (row.coverage === undefined) continue;
    const prior = coverageByKey.get(row.cacheKey);
    if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(row.coverage)) {
      return { ok: false, response: userRefusal("single-flight-shared-key-ambiguous") };
    }
    coverageByKey.set(row.cacheKey, row.coverage);
  }
  for (const row of prepared) {
    const encoded = encodeValidatedTuple(row.arguments, row.execution.contract.args);
    if (!encoded.ok)
      return {
        ok: false,
        response: systemRefusal(`query ${row.read.queryId} lost canonical arguments`),
      };
    coverageByRead.set(
      JSON.stringify([row.read.queryId, encoded.encoded]),
      coverageByKey.get(row.cacheKey),
    );
  }

  return Object.freeze({
    ok: true as const,
    collect: async (revalidate?: string): Promise<NativeSingleFlightCollection> => {
      // The committed selection narrows the roster once; the same rows drive
      // collection, the expected keys and their paired metadata. The stock
      // collector never sees the selection (it would collect nothing for `*`).
      const selects = revalidateSelectionMatcher(revalidate);
      const selected = prepared.filter((row) => selects(row.cacheKey));
      const expectedKeys = new Set(selected.map((row) => row.cacheKey));
      // Router's data-only mode stores each query's result on the event under its public key. The
      // reads start synchronously inside the event because browser Node carries no request context
      // across an `await`; Router's `createFlightDataCollector` awaits first and loses it there.
      const data: Record<string, unknown> = {};
      let thrown: { readonly error: unknown } | undefined;
      try {
        const event = {
          request: new Request(targetUrl, { headers: new Headers(input.request.headers) }),
          locals: {},
          router: { dataOnly: true, data },
        };
        provideRequestEvent(event as never, () => {
          for (const row of selected) row.execution.query(...row.arguments);
        });
      } catch (error) {
        // A read that throws synchronously stops the rest; the ones already out still settle.
        thrown = { error };
      }
      const resolved = await resolveData(data, expectedKeys, thrown);
      if (!resolved.ok) return resolved;
      return {
        ok: true,
        data: resolved.data,
        metadata: Object.freeze(
          Object.fromEntries([...metadataByKey].filter(([key]) => expectedKeys.has(key))),
        ),
      };
    },
  });
}

/**
 * A direct read's admitted producer, or why it has none. `query-producer-missing`: no admitted
 * record of the reference derives the read's key from its arguments; with arguments that validate,
 * the client keyed the read by another rule than the host (a Karst defect) or forged the key.
 * Security FILE / COMMENT: a forged key is reported as that host fault; the read is refused either
 * way. `query-producer-ambiguous`: records that differ in key or version all match.
 */
export type DirectQueryAdmission =
  | Readonly<{ ok: true; key: string; record: NativeRouterQueryRecord }>
  | Readonly<{
      ok: false;
      reason:
        | "query-producer-missing"
        | "query-producer-ambiguous"
        | "active-key-arguments-invalid";
    }>;

/** Direct GET can share one producer/key/version across declaration sites. */
export function admittedDirectQueryRecord(
  pinned: PinnedVersion,
  serverReferenceId: string,
  args: readonly unknown[],
  requestedKey?: string,
): DirectQueryAdmission {
  const missing = Object.freeze({ ok: false as const, reason: "query-producer-missing" as const });
  try {
    const bound = pinned.selected?.nativeSolidDataOperations;
    if (bound === undefined) return missing;
    const admitted = boundNativeSolidDataOperationsOf(bound).operations;
    const reference = admitted.serverReferences.find(
      (row) => row.serverReferenceId === serverReferenceId && row.transport === "query",
    );
    const contract =
      reference === undefined
        ? undefined
        : pinned.selected?.operationCatalog.get(reference.callableId)?.contract;
    if (contract === undefined) return missing;
    const validated = validateTransportTuple(args, contract.args);
    if (!validated.ok)
      return Object.freeze({ ok: false as const, reason: "active-key-arguments-invalid" as const });
    const candidates: Array<Readonly<{ key: string; record: NativeRouterQueryRecord }>> = [];
    for (const record of admitted.queries) {
      if (record.sourceServerReferenceId !== serverReferenceId) continue;
      const publicQuery = createTransportQuery(
        query,
        (..._args: readonly unknown[]) => undefined,
        record.routerKey,
      ) as NativePublicQuery;
      const first = publicQuery.keyFor(...(validated.value as readonly unknown[]));
      if (typeof first !== "string" || first.length === 0 || !first.startsWith(publicQuery.key))
        return missing;
      if (requestedKey === undefined || first === requestedKey) {
        candidates.push(Object.freeze({ key: first, record }));
      }
    }
    const first = candidates[0];
    if (first === undefined) return missing;
    return candidates.every(
      (candidate) =>
        candidate.key === first.key &&
        candidate.record.routerKey === first.record.routerKey &&
        candidate.record.queryVersion === first.record.queryVersion,
    )
      ? Object.freeze({ ok: true as const, ...first })
      : Object.freeze({ ok: false as const, reason: "query-producer-ambiguous" as const });
  } catch {
    return missing;
  }
}
