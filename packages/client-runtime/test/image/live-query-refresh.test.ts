import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharedConfig } from "solid-js/internal";
import type {
  InvocationAcceptance,
  InvocationSettlement,
  QueryRefreshEvent,
  SolidServerFunctionClientAdapter,
} from "@karst/client-runtime";
import { createQueryResponseMetadataV3 } from "@karst/server-operation/query";
import { encodeTransportTuple, encodeTransportValue } from "@karst/server-operation";

import {
  createLiveQueryRefreshCoordinator,
  holdInPlaceUpdate,
  LIVE_QUERY_HYDRATION_PREFIX,
  LIVE_QUERY_PROVIDER_SYMBOL,
  resetShownValuesForTest,
} from "../../src/image/live-query-refresh";
import { createHttpQueryRefreshTransport } from "../../src/query-transport";
import { isClientExecutionError, isServerCodeFault } from "../../src/execution-error";

type Query = ((value: string) => Promise<string>) & {
  readonly key: string;
  readonly keyFor: (value: string) => string;
};

function query(key = "tasks"): Query {
  return Object.assign((value: string) => Promise.resolve(value), {
    key,
    keyFor: (value: string) => `${key}:${value}`,
  });
}

function hydrationMetadata(
  value: unknown,
  key: string,
  sourceServerReferenceId: string,
  binding: string,
  position = "1",
) {
  const encodedArguments = encodeTransportTuple(["a"]);
  if (!encodedArguments.ok) throw new Error("fixture arguments cannot encode");
  const metadata = createQueryResponseMetadataV3({
    queryKey: key,
    sourceServerReferenceId,
    encodedArguments: encodedArguments.encoded,
    binding,
    head: { streamId: "stream:test", position },
    value,
    coverage: null,
  });
  if (metadata === undefined) throw new Error("fixture metadata cannot encode");
  return metadata;
}

/** Lets queued promise work run. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The user fault a draft's query settles on when it selects a field the collection lacks. */
const USER_FAULT = {
  code: "KST_COLLECTION_OPERATION_INVALID" as const,
  fault: "user" as const,
  message: "KST_COLLECTION_OPERATION_INVALID: unknown-field",
  repair: {
    id: "correct-collection-operation",
    params: { reason: "unknown-field", operation: "find", path: "options.select.orders" },
  },
};

/** `direct`: the host's answer to a binding-only GET for `tasks:a`, paired at `position`. */
function fixture(
  direct?: {
    readonly value: string;
    readonly binding: string;
    readonly position: string;
    /** Holds the answer on the wire, as the network does: capture runs before this settles. */
    readonly onTheWire?: Promise<void>;
    /**
     * How many binding GETs the gateway refuses first as KST_IMAGE_TRANSITION_PENDING: it serves a
     * release the page has not installed yet. Each refusal counts down.
     */
    transitionRefusals?: number;
    /** The page's operations closed for good (`operationsEnded`): a refusal will not lift. */
    readonly operationsEnded?: boolean;
  },
  /** A binding GET's query ran and failed on this fault. */
  failed?: Extract<InvocationSettlement<unknown>, { readonly status: "failed" }>["fault"],
) {
  const connections: Array<{
    binding: string;
    publish: (event: QueryRefreshEvent) => void;
    dispose: ReturnType<typeof vi.fn>;
  }> = [];
  let adapter: SolidServerFunctionClientAdapter | undefined;
  /** What the coordinator counted as server calls in flight (`countInFlight`). */
  const inFlight: Promise<unknown>[] = [];
  const directEnvelope = async <Result>(
    id: string,
    args: readonly unknown[],
    answer: NonNullable<typeof direct>,
  ): Promise<InvocationAcceptance<Result>> => {
    const context = adapter!.responseHandler!.capture!({ id, meta: { method: "GET" } });
    await answer.onTheWire;
    if ((answer.transitionRefusals ?? 0) > 0) {
      answer.transitionRefusals! -= 1;
      // The gateway's 409: nothing ran, and the answer carries no binding.
      adapter!.responseHandler!.handle(new Response("", { status: 409 }), {
        id,
        meta: { method: "GET" },
        args: [...args],
        context,
      });
      return {
        ok: false as const,
        code: "KST_IMAGE_TRANSITION_PENDING" as const,
        fault: "system" as const,
        message: "server operations are closed: the page has not installed the served release",
        repair: { id: "retry-after" as const, params: { reason: "transition-pending" as const } },
      };
    }
    const karstQuery = hydrationMetadata(
      answer.value,
      "tasks:a",
      id,
      answer.binding,
      answer.position,
    );
    const response = new Response("", {
      headers: {
        "x-karst-query-binding": answer.binding,
        "x-karst-query-envelope": "3",
      },
    });
    adapter!.responseHandler!.handle(response, {
      id,
      meta: { method: "GET" },
      args: [...args],
      context,
    });
    adapter!.responseHandler!.decoded!(response, {
      id,
      meta: { method: "GET" },
      args: [...args],
      context,
      payload: { value: answer.value, karstQuery },
      result: answer.value,
    });
    return {
      ok: true as const,
      invocationId: "invocation:direct" as never,
      settlement: Promise.resolve({
        status: "succeeded" as const,
        invocationId: "invocation:direct" as never,
        result: answer.value as Result,
      }),
    };
  };
  const onFault = vi.fn();
  const coordinator = createLiveQueryRefreshCoordinator({
    sourceReference: (queryId: string) => queryId.replace(/^query:/, "server:"),
    refresh: {
      open(request, sink) {
        const dispose = vi.fn();
        const connection = {
          binding: request.binding,
          publish: sink.publish,
          dispose,
        };
        connections.push(connection);
        return connection;
      },
    },
    invocation: {
      acceptServerReference: async <Args extends readonly unknown[], Result>(input: {
        readonly serverReferenceId: string;
        readonly args: Args;
      }): Promise<InvocationAcceptance<Result>> =>
        failed !== undefined
          ? {
              ok: true as const,
              invocationId: "invocation:failed" as never,
              settlement: Promise.resolve({
                status: "failed" as const,
                invocationId: "invocation:failed" as never,
                fault: failed,
              }),
            }
          : direct !== undefined
            ? directEnvelope<Result>(input.serverReferenceId, input.args, direct)
            : {
                ok: false as const,
                code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
                fault: "system" as const,
                message: "test transport did not expect a direct binding request",
                repair: {
                  id: "retry-after" as const,
                  params: { phase: "pre-accept" as const },
                },
              },
      installSolidServerFunctionClient(installed) {
        adapter = installed;
        return () => {
          adapter = undefined;
        };
      },
      countInFlight: (work) => inFlight.push(work),
      operationsEnded: () => direct?.operationsEnded === true,
    },
    onFault,
  });
  const publicQuery = query();
  const providerQuery = query();
  coordinator.register({
    sourceCallableKey: "key:tasks",
    queryId: "query:tasks",
    querySiteId: "site:tasks",
    producerIdentity: publicQuery,
    routerKey: "tasks",
    publicQuery,
    providerQuery,
  });
  return {
    coordinator,
    connections,
    inFlight,
    onFault,
    publicQuery,
    providerQuery,
    adapter: () => adapter!,
    provider: () =>
      (
        (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] as {
          refresh: {
            subscribe: (query: Query, args: readonly unknown[], refresh: () => void) => () => void;
            invoke: (query: Query, args: readonly unknown[], run: () => unknown) => unknown;
          };
        }
      ).refresh,
  };
}

/** A KST_QUERY_CAPABILITY_INVALID refusal with its registered reason. */
function coded(reason: string) {
  return {
    code: "KST_QUERY_CAPABILITY_INVALID",
    fault: "system",
    params: { reason },
    repairId: "report-system-fault",
  };
}

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

function installHydration(entries: Record<string, unknown>): void {
  (globalThis as typeof globalThis & { _$HY?: unknown })._$HY = { r: entries };
  sharedConfig.has = (key) => key in entries;
  sharedConfig.load = (key) => entries[key];
}

describe("pin-owned live query binding lifecycle", () => {
  beforeEach(() => {
    resetShownValuesForTest();
    sharedConfig.has = undefined;
    sharedConfig.load = undefined;
    delete (globalThis as typeof globalThis & { _$HY?: unknown })._$HY;
    delete (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL];
  });

  afterEach(() => {
    sharedConfig.has = undefined;
    sharedConfig.load = undefined;
    delete (globalThis as typeof globalThis & { _$HY?: unknown })._$HY;
    delete (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL];
  });

  it("claims one metadata sibling while leaving the native query value for Router", () => {
    const key = "tasks:a";
    const sibling = LIVE_QUERY_HYDRATION_PREFIX + key;
    const entries = {
      [key]: "A",
      [sibling]: hydrationMetadata("A", key, "server:tasks", "binding_A"),
    };
    installHydration(entries);
    const f = fixture();
    const stop = f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_A"]);
    expect(key in entries).toBe(true);
    expect(sibling in entries).toBe(false);
    stop();
    f.coordinator.dispose();
  });

  it("offers a checked hydration base to every managed owner after registration", () => {
    const key = "tasks:a";
    const metadata = hydrationMetadata("A", key, "server:tasks", "binding_A");
    installHydration({ [key]: "A", [LIVE_QUERY_HYDRATION_PREFIX + key]: metadata });
    const f = fixture();
    const first = vi.fn();
    const second = vi.fn();
    const view = (acceptBase: typeof first) => ({
      tokens: new Set<string>(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });
    const stopFirst = f.coordinator.registerManagedView(f.publicQuery, ["a"], view(first));
    const stopSecond = f.coordinator.registerManagedView(f.publicQuery, ["a"], view(second));
    expect(first).toHaveBeenCalledWith(metadata, "A", undefined);
    expect(second).toHaveBeenCalledWith(metadata, "A", undefined);
    stopSecond();
    stopFirst();
    f.coordinator.dispose();
  });

  it("delivers only a response-local value paired with the exact managed roster", () => {
    const f = fixture();
    const token = "a".repeat(32);
    const acceptBase = vi.fn();
    const stop = f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set([token]),
      sequenceOf: () => 1,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });
    const coverageRequest = f.coordinator.captureCoverage(f.publicQuery, ["a"])!;
    const encodedArgs = encodeTransportTuple(["a"]);
    const encodedResult = encodeTransportValue({ id: "item" });
    if (!encodedArgs.ok || !encodedResult.ok) throw new Error("fixture cannot encode");
    const value = [{ id: "item" }];
    const metadata = createQueryResponseMetadataV3({
      queryKey: "tasks:a",
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArgs.encoded,
      binding: "binding_A",
      head: { streamId: "stream:test", position: "1" },
      value,
      coverageRequest,
      coverage: {
        revision: 1,
        rosterRevision: coverageRequest.rosterRevision,
        rows: [
          { token, status: "covered", committedFence: 1, encodedResult: encodedResult.encoded },
        ],
      },
    })!;
    expect(
      f.coordinator.acceptPairedValue({
        queryKey: "tasks:a",
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encodedArgs.encoded,
        value: [{ id: "other" }],
        metadata,
        coverageRequest,
      }),
    ).toBe(false);
    expect(acceptBase).not.toHaveBeenCalled();
    expect(
      f.coordinator.acceptPairedValue({
        queryKey: "tasks:a",
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encodedArgs.encoded,
        value,
        metadata,
        coverageRequest,
      }),
    ).toBe(true);
    expect(acceptBase).toHaveBeenCalledWith(metadata, value, coverageRequest);
    stop();
    f.coordinator.dispose();
  });

  it("suppresses an oversized roster with a typed capacity report", () => {
    const f = fixture();
    const tokens = new Set(
      Array.from({ length: 257 }, (_, index) => index.toString(16).padStart(32, "0")),
    );
    const reportCapacity = vi.fn();
    const stop = f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens,
      sequenceOf: () => 1,
      acceptBase: vi.fn(),
      reportCapacity,
      onProducerChange: vi.fn(),
    });
    expect(f.coordinator.captureCoverage(f.publicQuery, ["a"])).toBeUndefined();
    expect(reportCapacity).toHaveBeenCalledWith({
      axis: "coverage-tokens",
      actual: 257,
      limit: 256,
    });
    stop();
    f.coordinator.dispose();
  });

  it("waits for a checked asynchronous hydration value before opening its binding", async () => {
    const key = "tasks:a";
    const metadata = hydrationMetadata("A", key, "server:tasks", "binding_A");
    const entries = {
      [key]: Promise.resolve("A"),
      [LIVE_QUERY_HYDRATION_PREFIX + key]: metadata,
    };
    installHydration(entries);
    const f = fixture();
    const acceptBase = vi.fn();
    f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    expect(f.connections).toEqual([]);
    await expect(entries[key]).resolves.toBe("A");
    await Promise.resolve();
    expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_A"]);
    expect(acceptBase).toHaveBeenCalledWith(metadata, "A", undefined);
    f.coordinator.dispose();
  });

  it("keeps a pending hydration value whose sibling arrives later in the stream", async () => {
    const key = "tasks:a";
    const sibling = LIVE_QUERY_HYDRATION_PREFIX + key;
    let resolveValue!: (value: string) => void;
    const entries: Record<string, unknown> = {
      [key]: new Promise<string>((resolve) => {
        resolveValue = resolve;
      }),
    };
    installHydration(entries);
    const f = fixture();
    const metadata = hydrationMetadata("A", key, "server:tasks", "binding_A");
    const acceptBase = vi.fn();
    f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });

    // The Router still adopts the server's value; dropping it here would refetch mid-hydration.
    expect(key in entries).toBe(true);
    expect(f.connections).toEqual([]);

    entries[sibling] = metadata;
    resolveValue("A");
    await expect(entries[key]).resolves.toBe("A");
    expect(sibling in entries).toBe(false);
    expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_A"]);
    expect(acceptBase).toHaveBeenCalledWith(metadata, "A", undefined);
    f.coordinator.dispose();
  });

  /** A pending `tasks:a` the test settles, under one session; `sibling` arrives on request. */
  function pendingHydration() {
    const key = "tasks:a";
    const siblingKey = LIVE_QUERY_HYDRATION_PREFIX + key;
    let resolve!: (value: string) => void;
    let reject!: (reason: unknown) => void;
    const entries: Record<string, unknown> = {
      [key]: new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
      }),
    };
    installHydration(entries);
    return {
      key,
      siblingKey,
      entries,
      resolve,
      reject,
      deliverSibling() {
        entries[siblingKey] = hydrationMetadata("A", key, "server:tasks", "binding_A");
      },
    };
  }
  const settlesWithin = async (promise: unknown): Promise<boolean> => {
    let settled = false;
    const mark = () => {
      settled = true;
    };
    void Promise.resolve(promise).then(mark, mark);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return settled;
  };

  it("reads again a pending hydration value that rejects, leaving its reader pending", async () => {
    const h = pendingHydration();
    const f = fixture();
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    const adopted = h.entries[h.key];

    h.reject(new Error("the server read failed"));

    expect(await settlesWithin(adopted)).toBe(false);
    expect(refresh).toHaveBeenCalledOnce();
    expect(h.key in h.entries).toBe(false);
    expect(f.connections).toEqual([]);
    f.coordinator.dispose();
  });

  it("settles a held reader of a failed hydration value with the read that replaces it", async () => {
    const h = pendingHydration();
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const held = h.entries[h.key];

    h.reject(new Error("the server read failed"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const reread = f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("fresh"));

    const [heldAnswer, rereadAnswer] = await Promise.allSettled([held, reread]);
    expect(heldAnswer).toEqual(rereadAnswer);
    f.coordinator.dispose();
  });

  it("answers a held reader from the read that settles, not one still on the failed value", async () => {
    const h = pendingHydration();
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const held = h.entries[h.key];

    h.reject(new Error("the server read failed"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // A read before the revalidation lands gets the cached promise, which is `held` itself.
    void f.provider().invoke(f.providerQuery, ["a"], () => held);
    const reread = f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("fresh"));

    const [heldAnswer, rereadAnswer] = await Promise.allSettled([held, reread]);
    expect(heldAnswer).toEqual(rereadAnswer);
    f.coordinator.dispose();
  });

  it("fails a held reader when nothing reads again before the deadline", async () => {
    const h = pendingHydration();
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const held = h.entries[h.key];
    const failure = new Error("the server read failed");
    vi.useFakeTimers();
    try {
      h.reject(failure);
      await vi.advanceTimersByTimeAsync(29_999);
      let settled = false;
      void Promise.resolve(held).catch(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(held).rejects.toBe(failure);
    } finally {
      vi.useRealTimers();
    }
    f.coordinator.dispose();
  });

  it("hands the failure to a managed read that nothing in the Router would read again", async () => {
    const h = pendingHydration();
    const f = fixture();
    const refresh = vi.fn();
    f.coordinator.watchRequest(f.publicQuery, ["a"], refresh);
    const failure = new Error("the server read failed");

    h.reject(failure);

    await expect(h.entries[h.key]).rejects.toBe(failure);
    f.coordinator.dispose();
  });

  it("hands a pending hydration value's rejection to its reader when nothing can read again", async () => {
    const h = pendingHydration();
    const f = fixture();
    f.coordinator.captureCoverage(f.publicQuery, ["a"]);
    const failure = new Error("the server read failed");

    h.reject(failure);

    await expect(h.entries[h.key]).rejects.toBe(failure);
    f.coordinator.dispose();
  });

  it("reads again a pending hydration value that resolves with no sibling", async () => {
    const h = pendingHydration();
    const f = fixture();
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    const adopted = h.entries[h.key];

    h.resolve("A");

    expect(await settlesWithin(adopted)).toBe(false);
    expect(refresh).toHaveBeenCalledOnce();
    expect(h.key in h.entries).toBe(false);
    expect(f.connections).toEqual([]);
    f.coordinator.dispose();
  });

  it("fails an unpaired pending hydration value with a runtime fault when nothing can read again", async () => {
    const h = pendingHydration();
    const f = fixture();
    f.coordinator.captureCoverage(f.publicQuery, ["a"]);
    const adopted = h.entries[h.key];

    h.resolve("A");

    const failure = await Promise.resolve(adopted).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN", fault: "system" });
    expect(isClientExecutionError(failure)).toBe(true);
    expect(h.key in h.entries).toBe(false);
    f.coordinator.dispose();
  });

  it("opens no binding for a pending hydration value that resolves after its session stopped", async () => {
    const h = pendingHydration();
    const f = fixture();
    const stop = f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const adopted = h.entries[h.key];
    h.deliverSibling();
    stop();

    h.resolve("A");

    await expect(adopted).resolves.toBe("A");
    expect(f.connections).toEqual([]);
    expect(h.siblingKey in h.entries).toBe(false);
    f.coordinator.dispose();
  });

  it("drops another session's pending hydration wrapper for a fresh read", async () => {
    const h = pendingHydration();
    const f = fixture();
    const stop = f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const adopted = h.entries[h.key];
    stop();

    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    // The new session cannot pair the wrapper, whose sibling belongs to the stopped one.
    expect(h.key in h.entries).toBe(false);

    h.resolve("A");
    await expect(adopted).resolves.toBe("A");
    expect(refresh).not.toHaveBeenCalled();
    expect(f.onFault).not.toHaveBeenCalled();
    f.coordinator.dispose();
  });

  it("gives a producer that shares a Router key a fresh read over the first one's pending value", async () => {
    const h = pendingHydration();
    const f = fixture();
    const firstRefresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], firstRefresh);
    const adopted = h.entries[h.key];
    const secondPublic = query();
    const secondProvider = query();
    f.coordinator.register({
      sourceCallableKey: "key:second",
      queryId: "query:second",
      querySiteId: "site:second",
      producerIdentity: secondPublic,
      routerKey: "tasks",
      publicQuery: secondPublic,
      providerQuery: secondProvider,
    });
    f.provider().subscribe(secondProvider, ["a"], vi.fn());
    expect(h.key in h.entries).toBe(false);

    h.deliverSibling();
    h.resolve("A");

    await expect(adopted).resolves.toBe("A");
    expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_A"]);
    expect(firstRefresh).not.toHaveBeenCalled();
    f.coordinator.dispose();
  });

  it("offers a later view no base once the hydrated value's binding fails", () => {
    const key = "tasks:a";
    installHydration({
      [key]: "A",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata("A", key, "server:tasks", "binding_A"),
    });
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    f.connections[0]!.publish({
      type: "failure",
      generation: 1,
      failure: {
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system",
        message: "refused",
        retryable: true,
      },
    });

    const acceptBase = vi.fn();
    f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });

    expect(acceptBase).not.toHaveBeenCalled();
    f.coordinator.dispose();
  });

  it("delivers a read of a hydrated value before its binding attaches", async () => {
    const key = "tasks:a";
    const entries: Record<string, unknown> = {
      [key]: Promise.resolve("A"),
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata("A", key, "server:tasks", "binding_A"),
    };
    installHydration(entries);
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const adopted = entries[key];

    await expect(f.provider().invoke(f.providerQuery, ["a"], () => adopted)).resolves.toBe("A");

    // No `ready` frame was published: the binding is still a candidate.
    expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_A"]);
    f.coordinator.dispose();
  });

  it("holds a cached read while a successor binding is unconfirmed", async () => {
    const key = "tasks:a";
    const entries: Record<string, unknown> = {
      [key]: Promise.resolve("A"),
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata("A", key, "server:tasks", "binding_A"),
    };
    installHydration(entries);
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const adopted = entries[key];
    await expect(f.provider().invoke(f.providerQuery, ["a"], () => adopted)).resolves.toBe("A");
    f.connections[0]!.publish({ type: "ready", generation: 1 });

    // A response names a successor binding, and its value is not yet paired.
    const refetch = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const call = { id: "server:tasks", meta: { method: "GET" as const } };
    const context = f.adapter().responseHandler!.capture!(call);
    refetch.finish();
    f.adapter().responseHandler!.handle(
      new Response("", {
        headers: { "x-karst-query-envelope": "3", "x-karst-query-binding": "binding_B" },
      }),
      { ...call, args: ["a"], context },
    );
    void refetch.accept();
    expect(f.connections.map((connection) => connection.binding)).toEqual([
      "binding_A",
      "binding_B",
    ]);

    const cached = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    cached.finish();
    let answer: boolean | undefined;
    const accepted = Promise.resolve(cached.accept()).then((value) => {
      answer = value;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answer).toBeUndefined();

    f.connections[1]!.publish({ type: "ready", generation: 2 });
    await accepted;
    expect(answer).toBe(true);
    f.coordinator.dispose();
  });

  it("does not replay late hydration over a newer checked response", async () => {
    const key = "tasks:a";
    let resolveHydration!: (value: string) => void;
    const hydrated = new Promise<string>((resolve) => {
      resolveHydration = resolve;
    });
    installHydration({
      [key]: hydrated,
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
        "old",
        key,
        "server:tasks",
        "binding_old",
      ),
    });
    const f = fixture();
    const acceptBase = vi.fn();
    f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });
    const encoded = encodeTransportTuple(["a"]);
    if (!encoded.ok) throw new Error("fixture cannot encode");
    const newer = createQueryResponseMetadataV3({
      queryKey: key,
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encoded.encoded,
      binding: "binding_new",
      head: { streamId: "stream:test", position: "2" },
      value: "new",
      coverage: null,
    })!;
    expect(
      f.coordinator.acceptPairedValue({
        queryKey: key,
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encoded.encoded,
        value: "new",
        metadata: newer,
      }),
    ).toBe(true);
    resolveHydration("old");
    await hydrated;
    await Promise.resolve();
    expect(acceptBase).toHaveBeenCalledTimes(1);
    expect(acceptBase).toHaveBeenCalledWith(newer, "new", undefined);
    expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_new"]);
    f.coordinator.dispose();
  });

  it("preserves a staged abort and rejects response callbacks from a replaced producer", async () => {
    const f = fixture();
    const oldProducer = f.publicQuery;
    const successorProducer = {};
    const registration = (producerIdentity: object) => ({
      sourceCallableKey: "key:tasks",
      queryId: "query:tasks",
      querySiteId: "site:tasks",
      producerIdentity,
      routerKey: "tasks",
      publicQuery: f.publicQuery,
      providerQuery: f.providerQuery,
    });
    const acceptBase = vi.fn();
    const onProducerChange = vi.fn();
    const stop = f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange,
    });
    const predecessorEpoch = f.coordinator.captureProducerEpoch(f.publicQuery, ["a"]);
    f.coordinator.replace([registration(successorProducer)]);
    f.coordinator.replace([registration(oldProducer)]);
    await Promise.resolve();
    expect(onProducerChange).not.toHaveBeenCalled();
    expect(f.coordinator.captureProducerEpoch(f.publicQuery, ["a"])).toBe(predecessorEpoch);

    f.coordinator.replace([registration(successorProducer)]);
    await Promise.resolve();
    expect(onProducerChange).toHaveBeenCalledOnce();
    const successorEpoch = f.coordinator.captureProducerEpoch(f.publicQuery, ["a"]);
    expect(successorEpoch).not.toBe(predecessorEpoch);
    const encodedArguments = encodeTransportTuple(["a"]);
    if (!encodedArguments.ok) throw new Error("fixture arguments cannot encode");
    const metadata = createQueryResponseMetadataV3({
      queryKey: "tasks:a",
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArguments.encoded,
      binding: "binding_new",
      head: { streamId: "stream:new", position: "1" },
      value: "new",
      coverage: null,
    })!;
    const paired = {
      queryKey: "tasks:a",
      sourceCallableKey: "key:tasks",
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArguments.encoded,
      value: "new",
      metadata,
    };
    expect(f.coordinator.acceptPairedValue({ ...paired, producerEpoch: predecessorEpoch })).toBe(
      false,
    );
    expect(acceptBase).not.toHaveBeenCalled();
    expect(f.coordinator.acceptPairedValue({ ...paired, producerEpoch: successorEpoch })).toBe(
      true,
    );
    expect(acceptBase).toHaveBeenCalledOnce();
    stop();
    f.coordinator.dispose();
  });

  it("requests a successor binding after a live view's producer is replaced", async () => {
    const key = "tasks:a";
    installHydration({
      [key]: "old",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
        "old",
        key,
        "server:tasks",
        "binding_old",
      ),
    });
    const f = fixture();
    const encoded = encodeTransportTuple(["a"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    const successorMetadata = createQueryResponseMetadataV3({
      queryKey: key,
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encoded.encoded,
      binding: "binding_new",
      head: { streamId: "stream:new", position: "1" },
      value: "new",
      coverage: null,
    })!;
    const acceptBase = vi.fn();
    let stopView!: () => void;
    let accepted: Promise<boolean> | undefined;
    const refresh = vi.fn(() => {
      const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
      const context = f.adapter().responseHandler!.capture!({
        id: "server:tasks",
        meta: { method: "GET" },
      });
      request.finish();
      const response = new Response("", {
        headers: {
          "x-karst-query-envelope": "3",
          "x-karst-query-binding": "binding_new",
        },
      });
      f.adapter().responseHandler!.handle(response, {
        id: "server:tasks",
        meta: { method: "GET" },
        args: ["a"],
        context,
      });
      f.adapter().responseHandler!.decoded!(response, {
        id: "server:tasks",
        meta: { method: "GET" },
        args: ["a"],
        context,
        payload: { value: "new", karstQuery: successorMetadata },
        result: "new",
      });
      accepted = request.accept();
    });
    const view = {
      tokens: new Set<string>(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: () => {
        stopView();
        stopView = f.coordinator.registerManagedView(f.publicQuery, ["a"], view);
      },
    };
    stopView = f.coordinator.registerManagedView(f.publicQuery, ["a"], view);
    const stopRefresh = f.provider().subscribe(f.providerQuery, ["a"], refresh);
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    const registration = (producerIdentity: object) => ({
      sourceCallableKey: "key:tasks",
      queryId: "query:tasks",
      querySiteId: "site:tasks",
      producerIdentity,
      routerKey: "tasks",
      publicQuery: f.publicQuery,
      providerQuery: f.providerQuery,
    });
    f.coordinator.replace([registration({})]);
    f.coordinator.replace([registration(f.publicQuery)]);
    await Promise.resolve();
    expect(refresh).not.toHaveBeenCalled();
    expect(f.connections[0]!.dispose).not.toHaveBeenCalled();

    f.coordinator.replace([registration({})]);
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();
    expect(f.connections[0]!.dispose).toHaveBeenCalledOnce();
    expect(f.connections.map((connection) => connection.binding)).toEqual([
      "binding_old",
      "binding_new",
    ]);
    expect(acceptBase).toHaveBeenLastCalledWith(successorMetadata, "new", {
      revision: 1,
      rosterRevision: 4,
      tokens: [],
    });
    f.connections[1]!.publish({ type: "ready", generation: 2 });
    await expect(accepted).resolves.toBe(true);
    stopRefresh();
    stopView();
    f.coordinator.dispose();
  });

  it("revalidates a retained image binding without discarding pending view state", async () => {
    const key = "tasks:a";
    installHydration({
      [key]: "old",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
        "old",
        key,
        "server:tasks",
        "binding_old",
      ),
    });
    const f = fixture();
    const encoded = encodeTransportTuple(["a"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    const successorMetadata = createQueryResponseMetadataV3({
      queryKey: key,
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encoded.encoded,
      binding: "binding_new",
      head: { streamId: "stream:new", position: "1" },
      value: "new",
      coverage: null,
    })!;
    const acceptBase = vi.fn();
    const onProducerChange = vi.fn();
    const view = {
      tokens: new Set(["pending-A"]),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange,
    };
    const stopView = f.coordinator.registerManagedView(f.publicQuery, ["a"], view);
    let accepted: Promise<boolean> | undefined;
    const refresh = vi.fn(() => {
      const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
      const context = f.adapter().responseHandler!.capture!({
        id: "server:tasks",
        meta: { method: "GET" },
      });
      request.finish();
      const response = new Response("", {
        headers: {
          "x-karst-query-envelope": "3",
          "x-karst-query-binding": "binding_new",
        },
      });
      f.adapter().responseHandler!.handle(response, {
        id: "server:tasks",
        meta: { method: "GET" },
        args: ["a"],
        context,
      });
      f.adapter().responseHandler!.decoded!(response, {
        id: "server:tasks",
        meta: { method: "GET" },
        args: ["a"],
        context,
        payload: { value: "new", karstQuery: successorMetadata },
        result: "new",
      });
      accepted = request.accept();
    });
    const stopRefresh = f.provider().subscribe(f.providerQuery, ["a"], refresh);
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    const predecessorEpoch = f.coordinator.captureProducerEpoch(f.publicQuery, ["a"]);
    f.coordinator.refreshRetainedBindings();
    expect(refresh).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();
    expect(onProducerChange).not.toHaveBeenCalled();
    expect(view.tokens).toEqual(new Set(["pending-A"]));
    expect(f.coordinator.captureProducerEpoch(f.publicQuery, ["a"])).not.toBe(predecessorEpoch);
    expect(f.connections[0]!.dispose).toHaveBeenCalledOnce();
    expect(f.connections.map((connection) => connection.binding)).toEqual([
      "binding_old",
      "binding_new",
    ]);
    expect(acceptBase).toHaveBeenLastCalledWith(successorMetadata, "new", undefined);
    f.connections[1]!.publish({ type: "ready", generation: 2 });
    await expect(accepted).resolves.toBe(true);
    stopRefresh();
    stopView();
    f.coordinator.dispose();
  });

  it("never offers predecessor hydration or response to a same-tick successor view", async () => {
    const key = "tasks:a";
    installHydration({
      [key]: "old",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
        "old",
        key,
        "server:tasks",
        "binding_old",
      ),
    });
    const f = fixture();
    const previousBase = vi.fn();
    const changed = vi.fn();
    const oldView = {
      tokens: new Set<string>(),
      sequenceOf: () => undefined,
      acceptBase: previousBase,
      reportCapacity: vi.fn(),
      onProducerChange: changed,
    };
    const stopOld = f.coordinator.registerManagedView(f.publicQuery, ["a"], oldView);
    expect(previousBase).toHaveBeenCalledOnce();
    const oldEpoch = f.coordinator.captureProducerEpoch(f.publicQuery, ["a"]);
    const encodedArguments = encodeTransportTuple(["a"]);
    if (!encodedArguments.ok) throw new Error("fixture arguments cannot encode");
    const oldMetadata = hydrationMetadata("old", key, "server:tasks", "binding_old");
    const oldPaired = {
      queryKey: key,
      sourceCallableKey: "key:tasks",
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArguments.encoded,
      value: "old",
      metadata: oldMetadata,
      producerEpoch: oldEpoch,
    };
    f.coordinator.replace([
      {
        sourceCallableKey: "key:tasks",
        queryId: "query:tasks",
        querySiteId: "site:tasks",
        producerIdentity: {},
        routerKey: "tasks",
        publicQuery: f.publicQuery,
        providerQuery: f.providerQuery,
      },
    ]);
    expect(f.coordinator.acceptPairedValue(oldPaired)).toBe(false);
    const successorBase = vi.fn();
    const stopSuccessor = f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set(),
      sequenceOf: () => undefined,
      acceptBase: successorBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });
    expect(changed).toHaveBeenCalledOnce();
    expect(successorBase).not.toHaveBeenCalled();
    const successorEpoch = f.coordinator.captureProducerEpoch(f.publicQuery, ["a"]);
    expect(successorEpoch).not.toBe(oldEpoch);
    const successorMetadata = createQueryResponseMetadataV3({
      queryKey: key,
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArguments.encoded,
      binding: "binding_new",
      head: { streamId: "stream:new", position: "1" },
      value: "new",
      coverage: null,
    })!;
    expect(
      f.coordinator.acceptPairedValue({
        queryKey: key,
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encodedArguments.encoded,
        value: "new",
        metadata: successorMetadata,
        producerEpoch: successorEpoch,
      }),
    ).toBe(true);
    expect(successorBase).toHaveBeenCalledWith(successorMetadata, "new", undefined);
    await Promise.resolve();
    expect(changed).toHaveBeenCalledOnce();
    stopSuccessor();
    stopOld();
    f.coordinator.dispose();
  });

  it("keeps a new query wrapper alive after the predecessor owner disposes", async () => {
    const f = fixture();
    const stopOld = f.coordinator.watchRequest(f.publicQuery, ["a"], vi.fn());
    const predecessorEpoch = f.coordinator.captureProducerEpoch(f.publicQuery, ["a"]);
    const successorPublic = query();
    const successorProvider = query();
    f.coordinator.replace([
      {
        sourceCallableKey: "key:tasks",
        queryId: "query:tasks",
        querySiteId: "site:tasks",
        producerIdentity: {},
        routerKey: "tasks",
        publicQuery: successorPublic,
        providerQuery: successorProvider,
      },
    ]);
    const acceptBase = vi.fn();
    const stopSuccessor = f.coordinator.registerManagedView(successorPublic, ["a"], {
      tokens: new Set(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });
    const successorEpoch = f.coordinator.captureProducerEpoch(successorPublic, ["a"]);
    expect(successorEpoch).not.toBe(predecessorEpoch);
    stopOld();
    const encodedArguments = encodeTransportTuple(["a"]);
    if (!encodedArguments.ok) throw new Error("fixture arguments cannot encode");
    const metadata = createQueryResponseMetadataV3({
      queryKey: "tasks:a",
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArguments.encoded,
      binding: "binding_new",
      head: { streamId: "stream:new", position: "1" },
      value: "new",
      coverage: null,
    })!;
    expect(
      f.coordinator.acceptPairedValue({
        queryKey: "tasks:a",
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encodedArguments.encoded,
        value: "new",
        metadata,
        producerEpoch: successorEpoch,
      }),
    ).toBe(true);
    expect(acceptBase).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(acceptBase).toHaveBeenCalledOnce();
    stopSuccessor();
    f.coordinator.dispose();
  });

  it("keeps distinct argument tuples separate when Router cache keys alias", () => {
    const f = fixture();
    const aliasingQuery = Object.assign((value: string) => Promise.resolve(value), {
      key: "alias",
      keyFor: (_value: string) => "alias:key",
    });
    const aliasingProvider = Object.assign((value: string) => Promise.resolve(value), {
      key: "alias",
      keyFor: (_value: string) => "alias:key",
    });
    f.coordinator.register({
      sourceCallableKey: "key:alias",
      queryId: "query:alias",
      querySiteId: "site:alias",
      producerIdentity: aliasingQuery,
      routerKey: "alias",
      publicQuery: aliasingQuery,
      providerQuery: aliasingProvider,
    });
    const stopFirst = f.coordinator.watchRequest(aliasingQuery, ["first"], vi.fn());
    const stopSecond = f.coordinator.watchRequest(aliasingQuery, ["second"], vi.fn());
    const firstEpoch = f.coordinator.captureProducerEpoch(aliasingQuery, ["first"]);
    const secondEpoch = f.coordinator.captureProducerEpoch(aliasingQuery, ["second"]);
    expect(firstEpoch).not.toBe(secondEpoch);
    const encodedFirst = encodeTransportTuple(["first"]);
    const encodedSecond = encodeTransportTuple(["second"]);
    if (!encodedFirst.ok || !encodedSecond.ok) throw new Error("fixture cannot encode");
    const paired = (
      encodedArguments: string,
      value: string,
      producerEpoch: number | undefined,
    ) => ({
      queryKey: "alias:key",
      sourceCallableKey: "key:alias",
      sourceServerReferenceId: "server:alias",
      encodedArguments,
      value,
      producerEpoch,
      metadata: createQueryResponseMetadataV3({
        queryKey: "alias:key",
        sourceServerReferenceId: "server:alias",
        encodedArguments,
        binding: `binding_${value}`,
        head: { streamId: `stream:${value}`, position: "1" },
        value,
        coverage: null,
      })!,
    });
    expect(f.coordinator.acceptPairedValue(paired(encodedFirst.encoded, "first", firstEpoch))).toBe(
      true,
    );
    expect(
      f.coordinator.acceptPairedValue(paired(encodedSecond.encoded, "second", secondEpoch)),
    ).toBe(true);
    stopSecond();
    stopFirst();
    f.coordinator.dispose();
  });

  it("shares one physical roster across two query sites and detaches only one view", () => {
    installHydration({
      "tasks:a": [{ id: 0 }],
      [LIVE_QUERY_HYDRATION_PREFIX + "tasks:a"]: hydrationMetadata(
        [{ id: 0 }],
        "tasks:a",
        "server:tasks",
        "binding_initial",
      ),
    });
    const f = fixture();
    const siblingPublic = query();
    const siblingProvider = query();
    f.coordinator.register({
      sourceCallableKey: "key:tasks",
      queryId: "query:tasks",
      querySiteId: "site:sibling",
      producerIdentity: siblingPublic,
      routerKey: "tasks",
      publicQuery: siblingPublic,
      providerQuery: siblingProvider,
    });
    const firstToken = "a".repeat(32);
    const secondToken = "b".repeat(32);
    const firstBase = vi.fn();
    const secondBase = vi.fn();
    const firstChange = vi.fn();
    const secondChange = vi.fn();
    const stopFirst = f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set([firstToken]),
      sequenceOf: () => 1,
      acceptBase: firstBase,
      reportCapacity: vi.fn(),
      onProducerChange: firstChange,
    });
    const stopSecond = f.coordinator.registerManagedView(siblingPublic, ["a"], {
      tokens: new Set([secondToken]),
      sequenceOf: () => 2,
      acceptBase: secondBase,
      reportCapacity: vi.fn(),
      onProducerChange: secondChange,
    });
    expect(firstBase).toHaveBeenCalledOnce();
    expect(secondBase).toHaveBeenCalledOnce();
    const roster = f.coordinator.captureCoverage(f.publicQuery, ["a"])!;
    expect(roster.tokens).toEqual([firstToken, secondToken]);
    expect(f.coordinator.captureCoverage(siblingPublic, ["a"])!.tokens).toEqual([
      firstToken,
      secondToken,
    ]);
    const firstEpoch = f.coordinator.captureProducerEpoch(f.publicQuery, ["a"]);
    const secondEpoch = f.coordinator.captureProducerEpoch(siblingPublic, ["a"]);
    expect(firstEpoch).not.toBe(secondEpoch);
    const encodedArguments = encodeTransportTuple(["a"]);
    if (!encodedArguments.ok) throw new Error("fixture cannot encode");
    const value = [{ id: 1 }];
    const metadata = createQueryResponseMetadataV3({
      queryKey: "tasks:a",
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArguments.encoded,
      binding: "binding_shared",
      head: { streamId: "stream:shared", position: "1" },
      value,
      coverageRequest: roster,
      coverage: {
        revision: 1,
        rosterRevision: roster.rosterRevision,
        rows: [
          { token: firstToken, status: "uncovered" },
          { token: secondToken, status: "uncovered" },
        ],
      },
    })!;
    const checkedRequest = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const context = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    checkedRequest.finish();
    const response = new Response(JSON.stringify({ value, karstQuery: metadata }), {
      headers: { "x-karst-query-envelope": "3", "x-karst-query-binding": "binding_shared" },
    });
    f.adapter().responseHandler!.handle(response, {
      id: "server:tasks",
      meta: { method: "GET" },
      args: ["a"],
      context,
    });
    f.adapter().responseHandler!.decoded!(response, {
      id: "server:tasks",
      meta: { method: "GET" },
      args: ["a"],
      context,
      payload: { value, karstQuery: metadata },
      result: value,
    });
    expect(firstBase).toHaveBeenCalledTimes(2);
    expect(secondBase).toHaveBeenCalledTimes(2);
    stopFirst();
    expect(f.coordinator.captureCoverage(siblingPublic, ["a"])!.tokens).toEqual([secondToken]);
    expect(f.connections[0]!.dispose).not.toHaveBeenCalled();
    expect(f.coordinator.captureProducerEpoch(siblingPublic, ["a"])).toBe(secondEpoch);
    expect(firstChange).not.toHaveBeenCalled();
    expect(secondChange).not.toHaveBeenCalled();
    stopSecond();
    expect(f.connections[0]!.dispose).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  it("keeps a sibling enrolled while an old query site's in-flight response is refused", async () => {
    const f = fixture();
    const siblingPublic = query();
    const siblingProvider = query();
    const siblingRegistration = {
      sourceCallableKey: "key:tasks",
      queryId: "query:tasks",
      querySiteId: "site:sibling",
      producerIdentity: siblingPublic,
      routerKey: "tasks",
      publicQuery: siblingPublic,
      providerQuery: siblingProvider,
    };
    f.coordinator.register(siblingRegistration);
    const firstToken = "a".repeat(32);
    const secondToken = "b".repeat(32);
    let stopFirst!: () => void;
    const firstChange = vi.fn(() => stopFirst());
    stopFirst = f.coordinator.registerManagedView(f.publicQuery, ["a"], {
      tokens: new Set([firstToken]),
      sequenceOf: () => 1,
      acceptBase: vi.fn(),
      reportCapacity: vi.fn(),
      onProducerChange: firstChange,
    });
    const secondBase = vi.fn();
    const secondChange = vi.fn();
    const stopSecond = f.coordinator.registerManagedView(siblingPublic, ["a"], {
      tokens: new Set([secondToken]),
      sequenceOf: () => 2,
      acceptBase: secondBase,
      reportCapacity: vi.fn(),
      onProducerChange: secondChange,
    });
    const siblingRefresh = vi.fn();
    const stopSiblingRefresh = f.provider().subscribe(siblingProvider, ["a"], siblingRefresh);
    const oldRoster = f.coordinator.captureCoverage(f.publicQuery, ["a"])!;
    const siblingEpoch = f.coordinator.captureProducerEpoch(siblingPublic, ["a"]);
    const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const context = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    request.finish();
    f.coordinator.replace([
      {
        sourceCallableKey: "key:tasks",
        queryId: "query:tasks",
        querySiteId: "site:tasks",
        producerIdentity: {},
        routerKey: "tasks",
        publicQuery: f.publicQuery,
        providerQuery: f.providerQuery,
      },
      siblingRegistration,
    ]);
    await Promise.resolve();
    expect(firstChange).toHaveBeenCalledOnce();
    expect(secondChange).not.toHaveBeenCalled();
    expect(siblingRefresh).not.toHaveBeenCalled();
    expect(f.coordinator.captureProducerEpoch(siblingPublic, ["a"])).toBe(siblingEpoch);
    const encodedArguments = encodeTransportTuple(["a"]);
    if (!encodedArguments.ok) throw new Error("fixture cannot encode");
    const oldValue = [{ id: 1 }];
    const oldMetadata = createQueryResponseMetadataV3({
      queryKey: "tasks:a",
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArguments.encoded,
      binding: "binding_old",
      head: { streamId: "stream:old", position: "1" },
      value: oldValue,
      coverageRequest: oldRoster,
      coverage: {
        revision: 1,
        rosterRevision: oldRoster.rosterRevision,
        rows: [
          { token: firstToken, status: "uncovered" },
          { token: secondToken, status: "uncovered" },
        ],
      },
    })!;
    const oldResponse = new Response(JSON.stringify({ value: oldValue, karstQuery: oldMetadata }), {
      headers: { "x-karst-query-envelope": "3", "x-karst-query-binding": "binding_old" },
    });
    f.adapter().responseHandler!.handle(oldResponse, {
      id: "server:tasks",
      meta: { method: "GET" },
      args: ["a"],
      context,
    });
    f.adapter().responseHandler!.decoded!(oldResponse, {
      id: "server:tasks",
      meta: { method: "GET" },
      args: ["a"],
      context,
      payload: { value: oldValue, karstQuery: oldMetadata },
      result: oldValue,
    });
    expect(secondBase).not.toHaveBeenCalled();
    const siblingRoster = f.coordinator.captureCoverage(siblingPublic, ["a"])!;
    expect(siblingRoster.tokens).toEqual([secondToken]);
    const value = [{ id: 2 }];
    const metadata = createQueryResponseMetadataV3({
      queryKey: "tasks:a",
      sourceServerReferenceId: "server:tasks",
      encodedArguments: encodedArguments.encoded,
      binding: "binding_new",
      head: { streamId: "stream:new", position: "1" },
      value,
      coverageRequest: siblingRoster,
      coverage: {
        revision: 1,
        rosterRevision: siblingRoster.rosterRevision,
        rows: [{ token: secondToken, status: "uncovered" }],
      },
    })!;
    expect(
      f.coordinator.acceptPairedValue({
        queryKey: "tasks:a",
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encodedArguments.encoded,
        value,
        metadata,
        coverageRequest: siblingRoster,
        producerEpoch: siblingEpoch,
      }),
    ).toBe(true);
    expect(secondBase).toHaveBeenCalledOnce();
    stopSiblingRefresh();
    stopSecond();
    f.coordinator.dispose();
  });

  it("drops an unpaired native value so the ordinary query performs one replacement GET", () => {
    const entries = { "tasks:a": "A" };
    installHydration(entries);
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    expect("tasks:a" in entries).toBe(false);
    expect(f.connections).toEqual([]);
    f.coordinator.dispose();
  });

  it("drops both entries when sibling metadata names a different query key", () => {
    const sibling = LIVE_QUERY_HYDRATION_PREFIX + "tasks:a";
    const entries = {
      "tasks:a": "A",
      [sibling]: hydrationMetadata("A", "tasks:b", "server:tasks", "binding_A"),
    };
    installHydration(entries);
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    expect(entries).toEqual({});
    expect(f.connections).toEqual([]);
    f.coordinator.dispose();
  });

  it("drops hydration authority issued for another admitted producer", () => {
    const key = "tasks:a";
    const sibling = LIVE_QUERY_HYDRATION_PREFIX + key;
    const entries = {
      [key]: "A",
      [sibling]: hydrationMetadata("A", key, "server:other", "binding_A"),
    };
    installHydration(entries);
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    expect(entries).toEqual({});
    expect(f.connections).toEqual([]);
    f.coordinator.dispose();
  });

  it("reuses one binding owner for repeated reads of the same cache key", () => {
    const key = "tasks:a";
    installHydration({
      [key]: "A",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata("A", key, "server:tasks", "binding_A"),
    });
    const f = fixture();
    const first = f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const second = f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    expect(f.connections).toHaveLength(1);
    first();
    expect(f.connections[0]!.dispose).not.toHaveBeenCalled();
    second();
    expect(f.connections[0]!.dispose).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  it("acquires producer-specific refresh authority on a shared native cache hit", async () => {
    const connections: Array<{
      binding: string;
      publish: (event: QueryRefreshEvent) => void;
      dispose: ReturnType<typeof vi.fn>;
    }> = [];
    let adapter: SolidServerFunctionClientAdapter | undefined;
    const directRequests: Array<{ source: string; args: readonly unknown[] }> = [];
    const coordinator = createLiveQueryRefreshCoordinator({
      sourceReference: (queryId: string) => queryId.replace(/^query:/, "server:"),
      refresh: {
        open(request, sink) {
          const connection = {
            binding: request.binding,
            publish: sink.publish,
            dispose: vi.fn(),
          };
          connections.push(connection);
          return connection;
        },
      },
      invocation: {
        installSolidServerFunctionClient(installed) {
          adapter = installed;
          return () => {
            adapter = undefined;
          };
        },
        async acceptServerReference<Args extends readonly unknown[], Result>(input: {
          readonly serverReferenceId: string;
          readonly transport?: "operation" | "query";
          readonly args: Args;
          readonly signal: AbortSignal;
        }): Promise<InvocationAcceptance<Result>> {
          directRequests.push({ source: input.serverReferenceId, args: input.args });
          const context = adapter!.responseHandler!.capture!({
            id: input.serverReferenceId,
            meta: { method: "GET" },
          });
          adapter!.responseHandler!.handle(
            new Response("", {
              headers: {
                "x-karst-query-binding": `${input.serverReferenceId.replace("server:", "binding_")}_${String(input.args[0])}`,
              },
            }),
            {
              id: input.serverReferenceId,
              meta: { method: "GET" },
              args: [...input.args],
              context,
            },
          );
          return {
            ok: true as const,
            invocationId: `invocation:${directRequests.length}` as never,
            settlement: Promise.resolve({
              status: "succeeded" as const,
              invocationId: `invocation:${directRequests.length}` as never,
              result: "producer-specific value that Router must not adopt" as Result,
            }),
          };
        },
      },
      onFault: vi.fn(),
    });
    const firstPublic = query();
    const firstProvider = query();
    const secondPublic = query();
    const secondProvider = query();
    coordinator.register({
      sourceCallableKey: "key:first",
      queryId: "query:first",
      querySiteId: "site:first",
      producerIdentity: firstPublic,
      routerKey: "tasks",
      publicQuery: firstPublic,
      providerQuery: firstProvider,
    });
    coordinator.register({
      sourceCallableKey: "key:second",
      queryId: "query:second",
      querySiteId: "site:second",
      producerIdentity: secondPublic,
      routerKey: "tasks",
      publicQuery: secondPublic,
      providerQuery: secondProvider,
    });
    const provider = (
      (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] as {
        refresh: {
          subscribe: (query: Query, args: readonly unknown[], refresh: () => void) => () => void;
          invoke: (query: Query, args: readonly unknown[], run: () => unknown) => unknown;
        };
      }
    ).refresh;
    const firstRefresh = vi.fn();
    const secondRefresh = vi.fn();
    const firstOtherKeyRefresh = vi.fn();
    provider.subscribe(firstProvider, ["a"], firstRefresh);
    provider.subscribe(secondProvider, ["a"], secondRefresh);
    provider.subscribe(firstProvider, ["b"], firstOtherKeyRefresh);

    const respondDuringRun = (
      source: string,
      args: readonly unknown[],
      binding: string,
      value: string,
    ): Promise<string> => {
      const context = adapter!.responseHandler!.capture!({ id: source, meta: { method: "GET" } });
      adapter!.responseHandler!.handle(
        new Response("", {
          headers: { "x-karst-query-binding": binding },
        }),
        { id: source, meta: { method: "GET" }, args: [...args], context },
      );
      return Promise.resolve(value);
    };

    const firstMiss = Promise.resolve(
      provider.invoke(firstProvider, ["a"], () =>
        respondDuringRun("server:first", ["a"], "binding_first_a", "cached A"),
      ),
    );
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0]!.publish({ type: "ready", generation: 1 });
    await expect(firstMiss).resolves.toBe("cached A");

    const sharedCachedValue = Promise.resolve("cached A");
    const secondCacheHit = Promise.resolve(
      provider.invoke(secondProvider, ["a"], () => sharedCachedValue),
    );
    await vi.waitFor(() => expect(connections).toHaveLength(2));
    connections[1]!.publish({ type: "ready", generation: 1 });
    await expect(secondCacheHit).resolves.toBe("cached A");
    expect(directRequests).toEqual([{ source: "server:second", args: ["a"] }]);
    // Neither the cached value's head nor the binding answer's is known for this producer, so
    // the cache hit is refreshed once instead of trusting "cached A".
    await vi.waitFor(() => expect(secondRefresh).toHaveBeenCalledOnce());
    expect(firstRefresh).not.toHaveBeenCalled();

    const firstOtherKey = Promise.resolve(
      provider.invoke(firstProvider, ["b"], () =>
        respondDuringRun("server:first", ["b"], "binding_first_b", "cached B"),
      ),
    );
    await vi.waitFor(() => expect(connections).toHaveLength(3));
    connections[2]!.publish({ type: "ready", generation: 1 });
    await expect(firstOtherKey).resolves.toBe("cached B");
    expect(connections.map((connection) => connection.binding)).toEqual([
      "binding_first_a",
      "binding_second_a",
      "binding_first_b",
    ]);
    expect(connections[0]!.dispose).not.toHaveBeenCalled();

    connections[0]!.publish({ type: "refresh", generation: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(firstRefresh).toHaveBeenCalledOnce();
    expect(secondRefresh).toHaveBeenCalledOnce();

    connections[1]!.publish({ type: "refresh", generation: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(secondRefresh).toHaveBeenCalledTimes(2);
    expect(firstOtherKeyRefresh).not.toHaveBeenCalled();

    connections[2]!.publish({ type: "refresh", generation: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(firstOtherKeyRefresh).toHaveBeenCalledOnce();
    coordinator.dispose();
  });

  it("accepts a checked response only after its successor reports ready", async () => {
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const capture = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    const firstRequest = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const firstContext = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    firstRequest.finish();
    f.adapter().responseHandler!.handle(
      new Response("", {
        headers: { "x-karst-query-binding": "binding_A" },
      }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context: firstContext },
    );
    const firstAccepted = firstRequest.accept();
    let firstSettled = false;
    void firstAccepted.then(() => {
      firstSettled = true;
    });
    await Promise.resolve();
    expect(firstSettled).toBe(false);
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    await expect(firstAccepted).resolves.toBe(true);

    const secondRequest = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const secondContext = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    secondRequest.finish();
    f.adapter().responseHandler!.handle(
      new Response("", {
        headers: { "x-karst-query-binding": "binding_B" },
      }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context: secondContext },
    );
    const secondAccepted = secondRequest.accept();
    expect(capture).toBeUndefined();
    // Dropped as the successor opens, so one replacement stream presents only the successor.
    expect(f.connections[0]!.dispose).toHaveBeenCalledOnce();
    f.connections[1]!.publish({ type: "ready", generation: 2 });
    await expect(secondAccepted).resolves.toBe(true);
    f.coordinator.dispose();
  });

  it("counts a read as in flight until its binding is ready, after its answer is decoded", async () => {
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const read = f.provider().invoke(f.providerQuery, ["a"], () => {
      const context = f.adapter().responseHandler!.capture!({
        id: "server:tasks",
        meta: { method: "GET" },
      });
      f.adapter().responseHandler!.handle(
        new Response("", { headers: { "x-karst-query-binding": "binding_A" } }),
        { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context },
      );
      return Promise.resolve("A");
    }) as Promise<unknown>;
    expect(f.inFlight).toEqual([read]);
    let settled = false;
    void read.then(() => {
      settled = true;
    });
    // The answer is decoded and its binding asked for: the page still shows no value.
    await vi.waitFor(() => expect(f.connections).toHaveLength(1));
    await tick();
    expect(settled).toBe(false);
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    await expect(read).resolves.toBe("A");
    f.coordinator.dispose();
  });

  it.each([
    ["missing", undefined],
    ["malformed", "not a binding!"],
  ])("refuses a checked replacement value whose binding is %s", async (_label, binding) => {
    const f = fixture();
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const context = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    request.finish();
    f.adapter().responseHandler!.handle(
      new Response("", {
        ...(binding === undefined ? {} : { headers: { "x-karst-query-binding": binding } }),
      }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context },
    );
    await expect(request.accept()).resolves.toBe(false);
    expect(refresh).toHaveBeenCalledOnce();
    expect(f.connections).toEqual([]);
    f.coordinator.dispose();
  });

  it("rejects Q and reads again when a checked successor fails before ready", async () => {
    const f = fixture();
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    const first = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const firstContext = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    first.finish();
    f.adapter().responseHandler!.handle(
      new Response("", {
        headers: { "x-karst-query-binding": "binding_A" },
      }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context: firstContext },
    );
    const firstAccepted = first.accept();
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    await expect(firstAccepted).resolves.toBe(true);

    const second = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const secondContext = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    second.finish();
    f.adapter().responseHandler!.handle(
      new Response("", {
        headers: { "x-karst-query-binding": "binding_B" },
      }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context: secondContext },
    );
    const secondAccepted = second.accept();
    f.connections[1]!.publish({
      type: "failure",
      generation: 2,
      failure: {
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system",
        message: "candidate failed",
        retryable: true,
      },
    });
    await expect(secondAccepted).resolves.toBe(false);
    expect(refresh).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  it("keeps overlapping response bindings invocation-local when they settle in reverse", async () => {
    const f = fixture();
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const older = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const olderContext = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    older.finish();
    const newer = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const newerContext = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    newer.finish();

    f.adapter().responseHandler!.handle(
      new Response("", {
        headers: { "x-karst-query-binding": "binding_newer" },
      }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context: newerContext },
    );
    const newerAccepted = newer.accept();
    f.adapter().responseHandler!.handle(
      new Response("", {
        headers: { "x-karst-query-binding": "binding_older" },
      }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context: olderContext },
    );
    await expect(older.accept()).resolves.toBe(false);
    expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_newer"]);
    f.connections[0]!.publish({ type: "ready", generation: 2 });
    await expect(newerAccepted).resolves.toBe(true);
    f.coordinator.dispose();
  });

  it("performs one reconnect and one replacement refetch per checked binding generation", async () => {
    const key = "tasks:a";
    installHydration({
      [key]: "A",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata("A", key, "server:tasks", "binding_A"),
    });
    const f = fixture();
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    f.connections[0]!.publish({ type: "disconnect", generation: 1 });
    await Promise.resolve();
    expect(f.connections).toHaveLength(2);
    f.connections[1]!.publish({
      type: "failure",
      generation: 1,
      failure: {
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system",
        message: "system fault",
        retryable: true,
      },
    });
    // The read waits for no in-place update in flight: a microtask here.
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();

    const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const context = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    request.finish();
    f.adapter().responseHandler!.handle(
      new Response("", {
        headers: { "x-karst-query-binding": "binding_B" },
      }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context },
    );
    const accepted = request.accept();
    f.connections[2]!.publish({ type: "ready", generation: 2 });
    await expect(accepted).resolves.toBe(true);
    f.connections[2]!.publish({
      type: "failure",
      generation: 2,
      failure: {
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system",
        message: "later system fault",
        retryable: true,
      },
    });
    // The read waits for no in-place update in flight: a microtask here.
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(2);
    f.coordinator.dispose();
  });

  it("counts each read under the trigger that sent it, and a stale reason labels no later read", async () => {
    const counts: Record<string, number> = {};
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name.startsWith("client-runtime.query-read."))
          counts[name.slice("client-runtime.query-read.".length)] =
            (counts[name.slice("client-runtime.query-read.".length)] ?? 0) + amount;
      },
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      // A Router cache hit with no binding asks for one.
      const f = fixture({ value: "A1", binding: "binding_A", position: "1" });
      const refresh = vi.fn();
      f.provider().subscribe(f.providerQuery, ["a"], refresh);
      const hit = Promise.resolve(
        f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
      );
      await vi.waitFor(() => expect(f.connections).toHaveLength(1));
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      await expect(hit).resolves.toBe("A1");
      expect(counts).toEqual({ "binding-request": 1 });

      const send = () => {
        const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
        f.adapter().responseHandler!.capture!({ id: "server:tasks", meta: { method: "GET" } });
        request.finish();
      };
      // A failed binding asks the Router for one read; it goes out before the next task.
      await tick();
      const refreshes = refresh.mock.calls.length;
      f.connections[0]!.publish({
        type: "failure",
        generation: 1,
        failure: {
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          fault: "system",
          message: "fault",
          retryable: true,
        },
      });
      // The read waits for no in-place update in flight: a microtask here.
      await Promise.resolve();
      expect(refresh).toHaveBeenCalledTimes(refreshes + 1);
      send();
      expect(counts["failure-refetch"]).toBe(1);

      // A GET no live session claims.
      f.adapter().responseHandler!.capture!({ id: "server:other", meta: { method: "GET" } });
      expect(counts["not-live.unattributed"]).toBe(1);

      // A revalidation whose read never follows labels no read of a later task.
      f.coordinator.noteRevalidation(["tasks:"], "changed-source");
      await tick();
      send();
      expect(counts["changed-source"]).toBeUndefined();
      expect(counts.unattributed).toBe(1);
      f.coordinator.dispose();
    } finally {
      delete global.__karstWorkSinkV1;
    }
  });

  it("keeps asking for a replacement binding while an outage outlasts the first recovery", async () => {
    vi.useFakeTimers();
    try {
      const key = "tasks:a";
      installHydration({
        [key]: "A",
        [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
          "A",
          key,
          "server:tasks",
          "binding_A",
        ),
      });
      const f = fixture();
      const refresh = vi.fn();
      f.provider().subscribe(f.providerQuery, ["a"], refresh);
      const failure = (generation: number): QueryRefreshEvent => ({
        type: "failure",
        generation,
        failure: {
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          fault: "system",
          message: "refresh unavailable",
          retryable: true,
        },
      });
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      f.connections[0]!.publish({ type: "disconnect", generation: 1 });
      await Promise.resolve();
      f.connections[1]!.publish(failure(1));
      // The read waits for no in-place update in flight: a microtask here.
      await Promise.resolve();
      expect(refresh).toHaveBeenCalledOnce();

      // The replacement GET succeeds, but its refresh stream is still unavailable.
      const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
      const context = f.adapter().responseHandler!.capture!({
        id: "server:tasks",
        meta: { method: "GET" },
      });
      request.finish();
      f.adapter().responseHandler!.handle(
        new Response("", {
          headers: { "x-karst-query-binding": "binding_B" },
        }),
        { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context },
      );
      const accepted = request.accept();
      f.connections[2]!.publish(failure(2));
      await expect(accepted).resolves.toBe(false);

      // No application action follows. The subscribed query must still recover.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(refresh.mock.calls.length).toBeGreaterThan(1);
      f.coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps asking for a binding after a Router cache hit's binding request is refused", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      // A Router cache hit (e.g. a fresh root after a discarded hydration) sends no request of its
      // own, so the coordinator asks for a binding directly. The fixture transport refuses it.
      // Each recovery refresh reads the cache again, which is refused again.
      const reads: Promise<unknown>[] = [];
      const read = () => {
        const pending = Promise.resolve(
          f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("cached")),
        );
        pending.catch(() => undefined);
        reads.push(pending);
      };
      const refresh = vi.fn(read);
      f.provider().subscribe(f.providerQuery, ["a"], refresh);
      read();
      await expect(reads[0]).rejects.toMatchObject(coded("runtime-fault"));
      expect(f.connections).toEqual([]);
      // The refusal is coded once for this recovery run.
      expect(f.onFault).toHaveBeenCalledOnce();
      expect(f.onFault.mock.calls[0]![0]).toMatchObject(coded("runtime-fault"));
      expect(String(f.onFault.mock.calls[0]![0])).toContain(
        "KST_QUERY_CAPABILITY_INVALID: live query binding request refused (KST_SERVER_TRANSPORT_UNAVAILABLE)",
      );
      // Without a binding the query is not live: it keeps requesting one instead of going quiet.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(refresh).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(refresh).toHaveBeenCalledTimes(2);
      await expect(reads[2]).rejects.toThrow("KST_QUERY_CAPABILITY_INVALID");
      expect(f.onFault).toHaveBeenCalledOnce();
      f.coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  // luna customers-orders (sweep12, BUGS #6541): a streamed preview served a draft whose query
  // selected a field the collection lacks. The Router showed its cached value and asked for a
  // binding; the query refused KST_COLLECTION_OPERATION_INVALID, a user fault of the draft, which
  // was reported as the system "binding request refused (settlement failed)" and failed the read
  // as KST_QUERY_CAPABILITY_INVALID: the page logged only "authoritative query producer invariant".
  // A settled failure fails the read as itself; only a Karst fault is reported.
  it.each([
    {
      kind: "user fault",
      fault: USER_FAULT,
      serverCode: false,
      reported: false,
    },
    {
      kind: "server code fault (an uncoded throw in the query's handler)",
      fault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        message: "server function handler threw",
        repair: { id: "report-system-fault" as const, params: { phase: "handler" as const } },
      },
      serverCode: true,
      reported: false,
    },
    {
      kind: "Karst fault",
      fault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        message: "commit failed",
        repair: { id: "report-system-fault" as const, params: { phase: "commit" as const } },
      },
      serverCode: false,
      reported: true,
    },
  ])(
    "fails a cache hit's read as the $kind its binding request's query settled on",
    async ({ fault, serverCode, reported }) => {
      vi.useFakeTimers();
      try {
        const f = fixture(undefined, fault);
        const reads: Promise<unknown>[] = [];
        const read = () => {
          const pending = Promise.resolve(
            f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("cached")),
          );
          pending.catch(() => undefined);
          reads.push(pending);
        };
        const refresh = vi.fn(read);
        f.provider().subscribe(f.providerQuery, ["a"], refresh);
        read();
        const failure = await reads[0]!.then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(isClientExecutionError(failure)).toBe(true);
        expect(failure).toMatchObject({
          code: fault.code,
          fault: fault.fault,
          repairId: fault.repair.id,
          params: fault.repair.params,
        });
        expect(isServerCodeFault(failure)).toBe(serverCode);
        expect(f.onFault).toHaveBeenCalledTimes(reported ? 1 : 0);
        if (reported)
          expect(String(f.onFault.mock.calls[0]![0])).toContain(
            "live query binding request refused (settlement failed)",
          );
        // The query still has no binding, so it keeps asking: a later answer may succeed.
        await vi.advanceTimersByTimeAsync(1_000);
        expect(refresh).toHaveBeenCalledOnce();
        await expect(reads[1]).rejects.toMatchObject({ code: fault.code });
        expect(f.onFault).toHaveBeenCalledTimes(reported ? 1 : 0);
        f.coordinator.dispose();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("fails no later read as a binding request's user fault", async () => {
    const f = fixture(undefined, USER_FAULT);
    f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const first = Promise.resolve(
      f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("cached")),
    );
    await expect(first).rejects.toMatchObject({ code: USER_FAULT.code });
    // A later read is answered by the fixed draft, whose update replaces the producer meanwhile.
    let answer!: (value: string) => void;
    const second = Promise.resolve(
      f
        .provider()
        .invoke(f.providerQuery, ["a"], () => new Promise<string>((resolve) => (answer = resolve))),
    ).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    f.coordinator.replace([
      {
        sourceCallableKey: "key:tasks",
        queryId: "query:tasks",
        querySiteId: "site:tasks",
        producerIdentity: {},
        routerKey: "tasks",
        publicQuery: f.publicQuery,
        providerQuery: f.providerQuery,
      },
    ]);
    answer("fixed");
    const settled = await second;
    expect("error" in settled ? settled.error : undefined).not.toMatchObject({
      code: USER_FAULT.code,
    });
    f.coordinator.dispose();
  });

  it("reads again when a binding request's answer arrives after its producer was replaced", async () => {
    let release!: () => void;
    const onTheWire = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = fixture({ value: "A1", binding: "binding_A", position: "1", onTheWire });
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    // A Router cache hit with no binding asks for one; the answer is on the wire.
    const first = Promise.resolve(
      f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
    ).catch(() => undefined);
    await tick();
    // An in-place update replaces the producer: the session enrolls it under a new epoch, and a
    // cache hit of the new producer joins the request already in flight.
    f.coordinator.replace([
      {
        sourceCallableKey: "key:tasks",
        queryId: "query:tasks",
        querySiteId: "site:tasks",
        producerIdentity: {},
        routerKey: "tasks",
        publicQuery: f.publicQuery,
        providerQuery: f.providerQuery,
      },
    ]);
    await tick();
    const second = Promise.resolve(
      f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
    ).catch(() => undefined);
    release();
    await first;
    await second;
    // The answer names the old producer's epoch and opens no binding: nothing would refresh this
    // query, so it reads again once the recovery delay passes.
    expect(f.connections).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce(), { timeout: 3_000 });
    f.coordinator.dispose();
  });

  it("codes each live query refusal as KST_QUERY_CAPABILITY_INVALID with a registered reason", () => {
    expect(
      thrown(() =>
        createLiveQueryRefreshCoordinator({
          sourceReference: (queryId: string) => queryId.replace(/^query:/, "server:"),
          refresh: {} as never,
          invocation: {} as never,
          onFault: () => undefined,
        }),
      ),
    ).toMatchObject(coded("missing-capability"));

    const f = fixture();
    const registration = {
      sourceCallableKey: "key:tasks",
      queryId: "query:tasks",
      querySiteId: "site:tasks",
      producerIdentity: f.publicQuery,
      routerKey: "tasks",
      publicQuery: f.publicQuery,
      providerQuery: f.providerQuery,
    };
    expect(thrown(() => f.coordinator.register(registration))).toMatchObject(
      coded("duplicate-capability"),
    );
    expect(thrown(() => f.coordinator.replace([registration, registration]))).toMatchObject(
      coded("duplicate-capability"),
    );

    // A cache key outside the registration's Router key.
    const foreign = query("other"),
      foreignProvider = query("other");
    f.coordinator.register({
      ...registration,
      querySiteId: "site:other",
      producerIdentity: foreign,
      publicQuery: foreign,
      providerQuery: foreignProvider,
    });
    expect(
      thrown(() => f.provider().subscribe(foreignProvider, ["a"], () => undefined)),
    ).toMatchObject(coded("runtime-fault"));

    // Two coordinators owning one provider query.
    const second = fixture();
    second.coordinator.register({
      ...registration,
      querySiteId: "site:shared",
      producerIdentity: query(),
      publicQuery: query(),
    });
    expect(
      thrown(() => f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("a"))),
    ).toMatchObject(coded("duplicate-capability"));
    second.coordinator.dispose();

    // Hydration hooks present without Solid's registry.
    sharedConfig.has = () => false;
    sharedConfig.load = () => undefined;
    expect(
      thrown(() => f.provider().subscribe(f.providerQuery, ["a"], () => undefined)),
    ).toMatchObject(coded("runtime-fault"));
    expect(f.onFault).toHaveBeenCalledWith(expect.objectContaining(coded("runtime-fault")));
    f.coordinator.dispose();

    (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] = { revision: 2 };
    expect(thrown(() => fixture())).toMatchObject(coded("runtime-fault"));
  });

  /**
   * A discarded root (a failed hydration) adopted `tasks:a` at head 1 into the Router cache. The
   * fresh root's read is a cache hit showing that value; its binding GET answers at `position`.
   */
  async function freshRootAfterDiscardedHydration(
    position: string,
    beforeRead?: (f: ReturnType<typeof fixture>) => void,
    value = `A${position}`,
  ) {
    const key = "tasks:a";
    installHydration({
      [key]: "A1",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
        "A1",
        key,
        "server:tasks",
        "binding_ssr",
      ),
    });
    const discarded = fixture();
    discarded.provider().subscribe(discarded.providerQuery, ["a"], vi.fn())();
    discarded.coordinator.dispose();
    sharedConfig.has = undefined;
    sharedConfig.load = undefined;
    delete (globalThis as typeof globalThis & { _$HY?: unknown })._$HY;

    // The host's answer to each later binding request too; a case may change it.
    const direct = { value, binding: "binding_fresh", position };
    const f = fixture(direct);
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    beforeRead?.(f);
    const read = Promise.resolve(
      f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
    );
    await vi.waitFor(() => expect(f.connections).toHaveLength(1));
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    await expect(read).resolves.toBe("A1");
    expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_fresh"]);
    return { f, refresh, direct };
  }

  /**
   * A fresh root's Router cache hit of `tasks:a` (head 1) whose binding GET the gateway refuses
   * `refusals` times as KST_IMAGE_TRANSITION_PENDING: a save promoted its successor while the GET
   * was on the wire, before the page heard of that release.
   */
  function cacheHitRefusedInTransition(
    refusals: number,
    wire: { readonly onTheWire?: Promise<void>; readonly operationsEnded?: boolean } = {},
  ) {
    const key = "tasks:a";
    installHydration({
      [key]: "A1",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
        "A1",
        key,
        "server:tasks",
        "binding_ssr",
      ),
    });
    const discarded = fixture();
    discarded.provider().subscribe(discarded.providerQuery, ["a"], vi.fn())();
    discarded.coordinator.dispose();
    sharedConfig.has = undefined;
    sharedConfig.load = undefined;
    delete (globalThis as typeof globalThis & { _$HY?: unknown })._$HY;
    const f = fixture({
      value: "A1",
      binding: "binding_fresh",
      position: "1",
      transitionRefusals: refusals,
      ...wire,
    });
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    let settled: { value?: unknown; error?: unknown } | undefined;
    const read = Promise.resolve(
      f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
    ).then(
      (value) => (settled = { value }),
      (error: unknown) => (settled = { error }),
    );
    const rerun = () =>
      Promise.resolve(f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")));
    return { f, refresh, read, rerun, settled: () => settled };
  }

  // The gateway refuses a server call presenting a release it no longer serves the page, as from a
  // page that has not installed a promoted successor yet. A preview step's re-run read sends its
  // binding GET just before the save's promotion; the page hears of the release a few
  // milliseconds later. Nothing ran, and the value the Router shows stands: the read asks again
  // under the successor once its update settles, and its value reaches the reader with that binding.
  it("asks again for a Router cache hit's binding refused as KST_IMAGE_TRANSITION_PENDING once the update settles, and answers the read", async () => {
    vi.useFakeTimers();
    const counted = countReads();
    try {
      const { f, refresh, read, settled } = cacheHitRefusedInTransition(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(settled()).toBeUndefined();
      expect(f.connections).toHaveLength(0);
      // The page hears of the release and installs it.
      const update = holdInPlaceUpdate();
      await vi.advanceTimersByTimeAsync(0);
      expect(counted.reads).toEqual(["binding-request"]);
      update();
      await vi.advanceTimersByTimeAsync(0);
      expect(counted.reads).toEqual(["binding-request", "binding-request"]);
      expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_fresh"]);
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      await read;
      expect(settled()).toEqual({ value: "A1" });
      // The value the second answer pairs is the one shown: nothing refreshes.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(refresh).not.toHaveBeenCalled();
      expect(counted.reads).toEqual(["binding-request", "binding-request"]);
      expect(f.onFault).not.toHaveBeenCalled();
      f.coordinator.dispose();
    } finally {
      counted.stop();
      vi.useRealTimers();
    }
  });

  it("asks again for a binding refused as KST_IMAGE_TRANSITION_PENDING after the recovery delay when no update follows, and fails the read 10 s after the first refusal", async () => {
    vi.useFakeTimers();
    const counted = countReads();
    try {
      // The update settled before the refusal arrived, as an island document takes no hold.
      const once = cacheHitRefusedInTransition(1);
      await vi.advanceTimersByTimeAsync(999);
      expect(counted.reads).toEqual(["binding-request"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(counted.reads).toEqual(["binding-request", "binding-request"]);
      once.f.connections[0]!.publish({ type: "ready", generation: 1 });
      await once.read;
      expect(once.settled()).toEqual({ value: "A1" });
      once.f.coordinator.dispose();
      counted.reads.length = 0;

      // A gateway that keeps refusing: the read fails as any refused binding, and is not reported.
      const always = cacheHitRefusedInTransition(Number.POSITIVE_INFINITY);
      await vi.advanceTimersByTimeAsync(10_000);
      await always.read;
      expect(isClientExecutionError(always.settled()?.error)).toBe(true);
      expect(counted.reads).toHaveLength(11);
      expect(always.f.connections).toHaveLength(0);
      expect(always.f.onFault).not.toHaveBeenCalled();
      always.f.coordinator.dispose();
    } finally {
      counted.stop();
      vi.useRealTimers();
    }
  });

  it("asks again at once when an update settled while the refused binding GET was on the wire", async () => {
    vi.useFakeTimers();
    const counted = countReads();
    let answer!: () => void;
    try {
      const { f, read, settled } = cacheHitRefusedInTransition(1, {
        onTheWire: new Promise<void>((resolve) => (answer = resolve)),
      });
      await vi.advanceTimersByTimeAsync(0);
      holdInPlaceUpdate()();
      await vi.advanceTimersByTimeAsync(0);
      answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(counted.reads).toEqual(["binding-request", "binding-request"]);
      expect(f.connections).toHaveLength(1);
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      await read;
      expect(settled()).toEqual({ value: "A1" });
      f.coordinator.dispose();
    } finally {
      counted.stop();
      vi.useRealTimers();
    }
  });

  it("refuses a binding GET refused as KST_IMAGE_TRANSITION_PENDING at once once the document's operations ended", async () => {
    vi.useFakeTimers();
    const counted = countReads();
    try {
      const { f, read, settled } = cacheHitRefusedInTransition(Number.POSITIVE_INFINITY, {
        operationsEnded: true,
      });
      await vi.advanceTimersByTimeAsync(0);
      await read;
      expect(isClientExecutionError(settled()?.error)).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(counted.reads).toEqual(["binding-request"]);
      expect(f.onFault).not.toHaveBeenCalled();
      f.coordinator.dispose();
    } finally {
      counted.stop();
      vi.useRealTimers();
    }
  });

  // An island document's commit takes no in-place update hold: it re-epochs every retained
  // enrollment (`refreshRetainedBindings`), and the wait ends at its 1 s bound.
  it("asks again under the re-epoched enrollment when an island commit retains the binding during the wait", async () => {
    vi.useFakeTimers();
    try {
      const { f, read, settled } = cacheHitRefusedInTransition(1);
      await vi.advanceTimersByTimeAsync(0);
      const before = f.coordinator.captureProducerEpoch(f.publicQuery, ["a"]);
      f.coordinator.refreshRetainedBindings();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.coordinator.captureProducerEpoch(f.publicQuery, ["a"])).not.toBe(before);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_fresh"]);
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      await read;
      expect(settled()).toEqual({ value: "A1" });
      expect(f.onFault).not.toHaveBeenCalled();
      f.coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers both reads when a changed producer's cache hit joins the waiting binding request", async () => {
    vi.useFakeTimers();
    try {
      const { f, read, rerun, settled } = cacheHitRefusedInTransition(1);
      await vi.advanceTimersByTimeAsync(0);
      // The update replaces the producer; its re-run read is a cache hit that joins the request.
      const update = holdInPlaceUpdate();
      f.coordinator.replace([
        {
          sourceCallableKey: "key:tasks",
          queryId: "query:tasks",
          querySiteId: "site:tasks",
          producerIdentity: {},
          routerKey: "tasks",
          publicQuery: f.publicQuery,
          providerQuery: f.providerQuery,
        },
      ]);
      await vi.advanceTimersByTimeAsync(0);
      const joined = rerun();
      update();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_fresh"]);
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      await expect(joined).resolves.toBe("A1");
      await read;
      expect(settled()).toEqual({ value: "A1" });
      expect(f.onFault).not.toHaveBeenCalled();
      f.coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  // A Router read's binding answers a waiting binding request: its `ready` ends the wait (`current`),
  // and one still opening when the wait ends at its bound answers through its acceptance
  // (`candidate`). Neither needs an in-place update.
  for (const opened of ["candidate", "current"] as const)
    it(`answers a refused binding request with the binding a Router read opened during the wait (${opened})`, async () => {
      vi.useFakeTimers();
      try {
        const { f, read, settled } = cacheHitRefusedInTransition(1);
        await vi.advanceTimersByTimeAsync(0);
        const accepted = routerRead(f, "binding_router");
        await vi.advanceTimersByTimeAsync(0);
        expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_router"]);
        if (opened === "current") {
          f.connections[0]!.publish({ type: "ready", generation: 1 });
          await expect(accepted).resolves.toBe(true);
          await vi.advanceTimersByTimeAsync(0);
          expect(settled()).toEqual({ value: "A1" });
        } else {
          await vi.advanceTimersByTimeAsync(1_000);
          expect(settled()).toBeUndefined();
          f.connections[0]!.publish({ type: "ready", generation: 1 });
          await read;
          expect(settled()).toEqual({ value: "A1" });
        }
        // No second binding request: the Router read's binding answers for it.
        expect(f.connections).toHaveLength(1);
        f.coordinator.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

  it("takes a Router read sent while the refused binding GET was on the wire as its read", async () => {
    vi.useFakeTimers();
    const counted = countReads();
    let answer!: () => void;
    try {
      const { f, read, settled } = cacheHitRefusedInTransition(1, {
        onTheWire: new Promise<void>((resolve) => (answer = resolve)),
      });
      await vi.advanceTimersByTimeAsync(0);
      // A Router read of the key goes out; its answer is still on the wire.
      const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
      f.adapter().responseHandler!.capture!({ id: "server:tasks", meta: { method: "GET" } });
      request.finish();
      answer();
      await vi.advanceTimersByTimeAsync(0);
      holdInPlaceUpdate()();
      await vi.advanceTimersByTimeAsync(0);
      await read;
      expect(settled()).toEqual({ value: "A1" });
      expect(counted.reads.filter((reason) => reason === "binding-request")).toHaveLength(1);
      expect(f.connections).toHaveLength(0);
      f.coordinator.dispose();
    } finally {
      counted.stop();
      vi.useRealTimers();
    }
  });

  it("waits for the update in flight when an island commit moved the epoch while the refused GET was on the wire", async () => {
    vi.useFakeTimers();
    const counted = countReads();
    let answer!: () => void;
    try {
      const { f, read, settled } = cacheHitRefusedInTransition(1, {
        onTheWire: new Promise<void>((resolve) => (answer = resolve)),
      });
      await vi.advanceTimersByTimeAsync(0);
      const update = holdInPlaceUpdate();
      f.coordinator.refreshRetainedBindings();
      await vi.advanceTimersByTimeAsync(0);
      answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(counted.reads).toEqual(["binding-request"]);
      update();
      await vi.advanceTimersByTimeAsync(0);
      expect(counted.reads).toEqual(["binding-request", "binding-request"]);
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      await read;
      expect(settled()).toEqual({ value: "A1" });
      f.coordinator.dispose();
    } finally {
      counted.stop();
      vi.useRealTimers();
    }
  });

  it("ends a refused binding request's wait when the coordinator is disposed", async () => {
    vi.useFakeTimers();
    const counted = countReads();
    try {
      const { f, read, settled } = cacheHitRefusedInTransition(1);
      await vi.advanceTimersByTimeAsync(0);
      f.coordinator.dispose();
      await read;
      expect(isClientExecutionError(settled()?.error)).toBe(true);
      holdInPlaceUpdate()();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(counted.reads).toEqual(["binding-request"]);
      expect(f.connections).toHaveLength(0);
    } finally {
      counted.stop();
      vi.useRealTimers();
    }
  });

  it("refreshes a Router cache hit whose binding GET answers at a newer head", async () => {
    const { f, refresh } = await freshRootAfterDiscardedHydration("2");
    // The page shows head 1; a change up to head 2 must reach it: the Router refetches.
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    f.coordinator.dispose();
  });

  it("keeps a Router cache hit whose binding GET answers at the head it shows", async () => {
    const { f, refresh } = await freshRootAfterDiscardedHydration("1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refresh).not.toHaveBeenCalled();
    f.coordinator.dispose();
  });

  it("keeps a Router cache hit whose binding GET answers the value it shows at a newer head", async () => {
    // Any write to the table moves the head. The new binding reports what follows this same value.
    const { f, refresh } = await freshRootAfterDiscardedHydration("2", undefined, "A1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refresh).not.toHaveBeenCalled();
    f.coordinator.dispose();
  });

  it("refreshes a Router cache hit whose binding GET answers another value at the head it shows", async () => {
    // Another user's answer shares the head, so only the digest tells the page shows the old one.
    const { f, refresh } = await freshRootAfterDiscardedHydration("1", undefined, "B1");
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    f.coordinator.dispose();
  });

  // A memo that reads one key twice in a turn (a remount after a client navigation) makes two cache
  // hits. The first asks for a binding; its GET raises the session's request sequence, which the
  // second must not take for a Router read that answers for it: both values wait for the binding.
  it("holds both of two cache hits of one key in one turn until the binding request's binding is ready", async () => {
    const key = "tasks:a";
    installHydration({
      [key]: "A1",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
        "A1",
        key,
        "server:tasks",
        "binding_ssr",
      ),
    });
    const discarded = fixture();
    discarded.provider().subscribe(discarded.providerQuery, ["a"], vi.fn())();
    discarded.coordinator.dispose();
    sharedConfig.has = undefined;
    sharedConfig.load = undefined;
    delete (globalThis as typeof globalThis & { _$HY?: unknown })._$HY;
    const counted = countReads();
    try {
      const f = fixture({ value: "A1", binding: "binding_fresh", position: "1" });
      const refresh = vi.fn();
      f.provider().subscribe(f.providerQuery, ["a"], refresh);
      const settled: unknown[] = [];
      const reads = [0, 1].map((index) =>
        Promise.resolve(
          f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
        ).then((value) => (settled[index] = value)),
      );
      await vi.waitFor(() => expect(f.connections).toHaveLength(1));
      await tick();
      expect(settled).toEqual([]);
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      await Promise.all(reads);
      expect(settled).toEqual(["A1", "A1"]);
      expect(counted.reads).toEqual(["binding-request"]);
      expect(f.connections.map((connection) => connection.binding)).toEqual(["binding_fresh"]);
      await tick();
      expect(refresh).not.toHaveBeenCalled();
      f.coordinator.dispose();
    } finally {
      counted.stop();
    }
  });

  // A Router read of the key that goes out while a cache hit's binding GET is on the wire answers
  // for that request: it opens a binding and pairs the value the Router then shows. The binding
  // GET's own answer, no longer the newest read, opens nothing and fails no reader.
  it("answers two cache hits joined on a binding request a Router read overtook, with their value", async () => {
    vi.useFakeTimers();
    const counted = countReads();
    let answer!: () => void;
    try {
      const f = fixture({
        value: "A1",
        binding: "binding_fresh",
        position: "1",
        onTheWire: new Promise<void>((resolve) => (answer = resolve)),
      });
      const refresh = vi.fn();
      f.provider().subscribe(f.providerQuery, ["a"], refresh);
      const settled: Array<{ value?: unknown; error?: unknown }> = [];
      const reads = [0, 1].map((index) =>
        Promise.resolve(
          f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
        ).then(
          (value) => (settled[index] = { value }),
          (error: unknown) => (settled[index] = { error }),
        ),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(counted.reads).toEqual(["binding-request"]);
      // The Router read of the key goes out; its answer is still on the wire.
      const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
      f.adapter().responseHandler!.capture!({ id: "server:tasks", meta: { method: "GET" } });
      request.finish();
      answer();
      await Promise.all(reads);
      expect(settled).toEqual([{ value: "A1" }, { value: "A1" }]);
      expect(f.connections).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(0);
      expect(refresh).not.toHaveBeenCalled();
      expect(f.onFault).not.toHaveBeenCalled();
      f.coordinator.dispose();
    } finally {
      counted.stop();
      vi.useRealTimers();
    }
  });

  /** One session on `binding_A`, attached, with `refresh` subscribed until `unsubscribe`. */
  async function attachedSession() {
    const f = fixture();
    const refresh = vi.fn();
    const unsubscribe = f.provider().subscribe(f.providerQuery, ["a"], refresh)!;
    const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const context = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    request.finish();
    f.adapter().responseHandler!.handle(
      new Response("", { headers: { "x-karst-query-binding": "binding_A" } }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context },
    );
    const accepted = request.accept();
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    await expect(accepted).resolves.toBe(true);
    const encoded = encodeTransportTuple(["a"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    const keys = [
      { queryKey: "tasks:a", sourceCallableKey: "key:tasks", encodedArguments: encoded.encoded },
    ];
    const answer = (value: string, binding: string) =>
      f.coordinator.acceptPairedValue({
        queryKey: "tasks:a",
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encoded.encoded,
        value,
        metadata: hydrationMetadata(value, "tasks:a", "server:tasks", binding, "5"),
      });
    /** Let a queued refresh run. */
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
    return { f, refresh, unsubscribe, keys, answer, settled };
  }

  /** Each live read the page sends, by the trigger the work counters name. */
  function countReads() {
    const reads: string[] = [];
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string) => {
        if (name.startsWith("client-runtime.query-read."))
          reads.push(name.slice("client-runtime.query-read.".length));
      },
      span: () => undefined,
      mark: () => undefined,
    };
    return { reads, stop: () => delete global.__karstWorkSinkV1 };
  }

  // `close` is a host fence (a release's session, a changed query, entity or execution, a view,
  // a shape fact): the value shown may be stale and nothing would wake it. The page asks for a
  // binding once, and refreshes the value only when the host's answer differs. The host fences at
  // a switch before the page hears of the update that follows, so the read waits for that update:
  // sent earlier, it would present the predecessor's release, which the gateway refuses (KST_IMAGE_TRANSITION_PENDING).
  it("reads again once when the host fences a live binding, after the update that follows, and keeps a value the answer repeats", async () => {
    const { f, refresh } = await freshRootAfterDiscardedHydration("1");
    const counted = countReads();
    try {
      f.connections[0]!.publish({ type: "close", generation: 1 });
      expect(f.connections[0]!.dispose).toHaveBeenCalledOnce();
      await tick();
      expect(counted.reads).toEqual([]);
      // The page applies the update the switch was for.
      holdInPlaceUpdate()();
      await vi.waitFor(() => expect(f.connections).toHaveLength(2));
      f.connections[1]!.publish({ type: "ready", generation: 1 });
      await tick();
      expect(counted.reads).toEqual(["fence-read"]);
      expect(refresh).not.toHaveBeenCalled();
      expect(f.onFault).not.toHaveBeenCalled();
    } finally {
      counted.stop();
      f.coordinator.dispose();
    }
  });

  it("refreshes a fenced binding's value once when the host's answer differs", async () => {
    const { f, refresh, direct } = await freshRootAfterDiscardedHydration("1");
    direct.value = "B1";
    f.connections[0]!.publish({ type: "close", generation: 1 });
    holdInPlaceUpdate()();
    await vi.waitFor(() => expect(f.connections).toHaveLength(2));
    f.connections[1]!.publish({ type: "ready", generation: 1 });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    await tick();
    expect(refresh).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  /** The Router's read of `tasks:a`, answered with `binding`; resolves to its acceptance. */
  function routerRead(f: ReturnType<typeof fixture>, binding: string): Promise<boolean> {
    const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const context = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    request.finish();
    f.adapter().responseHandler!.handle(
      new Response("", { headers: { "x-karst-query-binding": binding } }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context },
    );
    return request.accept();
  }

  it("reads again for a second fence while the first fence's read still waited, after a binding attached between them", async () => {
    const { f, refresh, direct } = await freshRootAfterDiscardedHydration("1");
    vi.useFakeTimers();
    const counted = countReads();
    try {
      // A fence no page update follows (an execution change): its read waits for the next update.
      f.connections[0]!.publish({ type: "close", generation: 1 });
      await vi.advanceTimersByTimeAsync(100);
      // Within the recovery delay a reader re-runs outside any update: its Router cache hit asks
      // for a binding, which attaches.
      direct.binding = "binding_B";
      const rerun = Promise.resolve(
        f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(f.connections).toHaveLength(2);
      f.connections[1]!.publish({ type: "ready", generation: 1 });
      await expect(rerun).resolves.toBe("A1");
      // A second fence on the new binding; the host's answer now differs.
      direct.value = "B2";
      direct.binding = "binding_C";
      f.connections[1]!.publish({ type: "close", generation: 1 });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(f.connections).toHaveLength(3);
      f.connections[2]!.publish({ type: "ready", generation: 1 });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(counted.reads).toEqual(["binding-request", "recovery"]);
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      counted.stop();
      vi.useRealTimers();
      f.coordinator.dispose();
    }
  });

  // An island document takes no in-place update hold; its commit asks every retained binding's
  // query for one read (`refreshRetainedBindings`).
  it("reads a binding the release fenced once on an island document, and reads again for a later fence", async () => {
    const { f, refresh, direct } = await freshRootAfterDiscardedHydration("1");
    vi.useFakeTimers();
    const counted = countReads();
    try {
      // The release fences the binding before the island commits.
      f.connections[0]!.publish({ type: "close", generation: 1 });
      await vi.advanceTimersByTimeAsync(100);
      f.coordinator.refreshRetainedBindings();
      await Promise.resolve();
      expect(refresh).toHaveBeenCalledOnce();
      const accepted = routerRead(f, "binding_island");
      await vi.advanceTimersByTimeAsync(0);
      expect(f.connections.map((connection) => connection.binding)).toEqual([
        "binding_fresh",
        "binding_island",
      ]);
      f.connections[1]!.publish({ type: "ready", generation: 1 });
      await expect(accepted).resolves.toBe(true);
      // Within the wait's 10 s bound, so the first fence's wait has not timed out.
      await vi.advanceTimersByTimeAsync(2_000);
      expect(counted.reads).toHaveLength(1);
      // Live: a write reaches the page.
      f.connections[1]!.publish({ type: "refresh", generation: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(refresh).toHaveBeenCalledTimes(2);
      // A later fence no update follows still reads.
      direct.binding = "binding_next";
      f.connections[1]!.publish({ type: "close", generation: 1 });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(counted.reads).toHaveLength(2);
      expect(f.connections).toHaveLength(3);
    } finally {
      counted.stop();
      vi.useRealTimers();
      f.coordinator.dispose();
    }
  });

  for (const frame of ["close", "failure"] as const)
    it(`reads after a ${frame} at the wait's deadline when an in-place update never settles`, async () => {
      const { f, refresh } = await freshRootAfterDiscardedHydration("1");
      vi.useFakeTimers();
      const counted = countReads();
      // A patch whose preparation never ends (a module fetch that hangs).
      const stuck = holdInPlaceUpdate();
      try {
        f.connections[0]!.publish(
          frame === "close"
            ? { type: "close", generation: 1 }
            : {
                type: "failure",
                generation: 1,
                failure: {
                  code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
                  fault: "system",
                  message: "lost",
                  retryable: true,
                },
              },
        );
        await vi.advanceTimersByTimeAsync(9_999);
        expect(counted.reads).toEqual([]);
        expect(refresh).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        if (frame === "close") {
          expect(counted.reads).toEqual(["recovery"]);
          expect(f.connections).toHaveLength(2);
        } else expect(refresh).toHaveBeenCalledOnce();
      } finally {
        stuck();
        counted.stop();
        vi.useRealTimers();
        f.coordinator.dispose();
      }
    });

  it("takes a changed source's Router read for a fence's waiting read, sending one read for the switch", async () => {
    const { f, refresh } = await freshRootAfterDiscardedHydration("1");
    vi.useFakeTimers();
    const counted = countReads();
    try {
      f.connections[0]!.publish({ type: "close", generation: 1 });
      const patch = holdInPlaceUpdate();
      // The release moves the query's reference id: its table commit revalidates the key before
      // the patch's hold ends.
      f.coordinator.noteRevalidation(["tasks:"], "changed-source");
      patch();
      await Promise.resolve();
      await Promise.resolve();
      // The Router's read, answered with the successor's binding.
      const accepted = routerRead(f, "binding_moved");
      f.connections.at(-1)!.publish({ type: "ready", generation: 1 });
      await expect(accepted).resolves.toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(counted.reads).toEqual(["changed-source"]);
      expect(f.connections.map((connection) => connection.binding)).toEqual([
        "binding_fresh",
        "binding_moved",
      ]);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      counted.stop();
      vi.useRealTimers();
      f.coordinator.dispose();
    }
  });

  // A session with no binding and no fence (a fresh root): its Router cache hit stands aside for a
  // read a changed source sent meanwhile. When that read's fetch fails before any answer, nothing
  // but the cache hit's recovery reads again.
  it("reads again at the recovery delay when the read a cache hit stood aside for fails", async () => {
    vi.useFakeTimers();
    const f = fixture();
    try {
      const refresh = vi.fn();
      f.provider().subscribe(f.providerQuery, ["a"], refresh);
      const hit = Promise.resolve(
        f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("cached")),
      );
      f.coordinator.noteRevalidation(["tasks:"], "changed-source");
      const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
      f.adapter().responseHandler!.capture!({ id: "server:tasks", meta: { method: "GET" } });
      request.finish();
      await expect(hit).resolves.toBe("cached");
      expect(f.connections).toEqual([]);
      expect(f.onFault).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(999);
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      f.coordinator.dispose();
    }
  });

  it("reads a fence no in-place update follows at the recovery delay", async () => {
    const { f, refresh } = await freshRootAfterDiscardedHydration("1");
    vi.useFakeTimers();
    const counted = countReads();
    try {
      // An environment change replaces the execution: the host fences, and no page update follows.
      f.connections[0]!.publish({ type: "close", generation: 1 });
      await vi.advanceTimersByTimeAsync(999);
      expect(counted.reads).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(counted.reads).toEqual(["recovery"]);
      await vi.waitFor(() => expect(f.connections).toHaveLength(2));
      f.connections[1]!.publish({ type: "ready", generation: 1 });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(counted.reads).toEqual(["recovery"]);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      counted.stop();
      vi.useRealTimers();
      f.coordinator.dispose();
    }
  });

  it("sends a fenced binding's read once the in-place updates in flight settled, once for every fence meanwhile", async () => {
    const { f, refresh, direct } = await freshRootAfterDiscardedHydration("1");
    const counted = countReads();
    try {
      // A patch is being prepared: its release headers are not the page's yet.
      const patch = holdInPlaceUpdate();
      f.connections[0]!.publish({ type: "close", generation: 1 });
      // A second switch within the same update: a reader's replacement opens and finishes.
      const replacement = holdInPlaceUpdate();
      await tick();
      replacement();
      await tick();
      expect(counted.reads).toEqual([]);
      expect(f.connections).toHaveLength(1);
      direct.binding = "binding_next";
      patch();
      await vi.waitFor(() => expect(f.connections).toHaveLength(2));
      f.connections[1]!.publish({ type: "ready", generation: 1 });
      // A later update finds nothing waiting.
      holdInPlaceUpdate()();
      await tick();
      expect(counted.reads).toEqual(["fence-read"]);
      expect(f.connections.map((connection) => connection.binding)).toEqual([
        "binding_fresh",
        "binding_next",
      ]);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      counted.stop();
      f.coordinator.dispose();
    }
  });

  it("sends no read of its own for a fence a re-run reader's read already answered", async () => {
    const { f, refresh } = await freshRootAfterDiscardedHydration("1");
    const counted = countReads();
    try {
      const patch = holdInPlaceUpdate();
      f.connections[0]!.publish({ type: "close", generation: 1 });
      // The reveal re-runs the reader: its Router cache hit finds no binding and asks for one.
      const rerun = Promise.resolve(
        f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A1")),
      );
      await vi.waitFor(() => expect(f.connections).toHaveLength(2));
      f.connections[1]!.publish({ type: "ready", generation: 1 });
      await expect(rerun).resolves.toBe("A1");
      patch();
      await tick();
      expect(counted.reads).toEqual(["binding-request"]);
      expect(f.connections).toHaveLength(2);
      expect(refresh).not.toHaveBeenCalled();
    } finally {
      counted.stop();
      f.coordinator.dispose();
    }
  });

  // The host carried the binding across an image switch: `disconnect` on the old image's stream.
  it("reattaches a carried binding with no read, and reads once for a write the reattach reports", async () => {
    const { f, refresh } = await attachedSession();
    const counted = countReads();
    try {
      f.connections[0]!.publish({ type: "disconnect", generation: 1 });
      await Promise.resolve();
      expect(f.connections.map((connection) => connection.binding)).toEqual([
        "binding_A",
        "binding_A",
      ]);
      f.connections[1]!.publish({ type: "ready", generation: 1 });
      await tick();
      expect(counted.reads).toEqual([]);
      expect(refresh).not.toHaveBeenCalled();
      // The next switch carries it again; a write landed during it, so the reattach answers `refresh`.
      f.connections[1]!.publish({ type: "disconnect", generation: 1 });
      await Promise.resolve();
      f.connections[2]!.publish({ type: "refresh", generation: 1 });
      await tick();
      expect(refresh).toHaveBeenCalledOnce();
      expect(f.connections).toHaveLength(3);
    } finally {
      counted.stop();
      f.coordinator.dispose();
    }
  });

  /** The transport's answer to the gateway's refusal of a release the page has not installed. */
  const releasePending = {
    type: "failure",
    generation: 1,
    failure: {
      code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      fault: "system",
      message: "this deployment refused the query read",
      retryable: true,
      repair: {
        id: "report-system-fault",
        params: { reason: "query-release-pending", generation: 1 },
      },
    },
  } as const;

  // A release's flip carried the binding; the page reattaches before it installs that release, and
  // the deployment, which serves only the new one, refuses the stream.
  it("attaches a carried binding once more, with no read, after the release whose flip refused its reattach installs", async () => {
    const { f, refresh } = await attachedSession();
    const counted = countReads();
    try {
      f.connections[0]!.publish({ type: "disconnect", generation: 1 });
      await Promise.resolve();
      f.connections[1]!.publish(releasePending);
      await tick();
      expect(f.connections).toHaveLength(2);
      const install = holdInPlaceUpdate();
      await tick();
      expect(f.connections).toHaveLength(2);
      install();
      await vi.waitFor(() => expect(f.connections).toHaveLength(3));
      expect(f.connections[2]!.binding).toBe("binding_A");
      f.connections[2]!.publish({ type: "ready", generation: 1 });
      await tick();
      expect(counted.reads).toEqual([]);
      expect(refresh).not.toHaveBeenCalled();
      expect(f.onFault).not.toHaveBeenCalled();
      // A later write reaches it.
      f.connections[2]!.publish({ type: "refresh", generation: 1 });
      await tick();
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      counted.stop();
      f.coordinator.dispose();
    }
  });

  // The update that settled first was not the release the gateway serves (a second release, or
  // another update): the attach is refused again and waits for the next one.
  it("attaches a carried binding again after each update while the deployment still refuses its release", async () => {
    const { f, refresh } = await attachedSession();
    const counted = countReads();
    try {
      f.connections[0]!.publish({ type: "disconnect", generation: 1 });
      await Promise.resolve();
      f.connections[1]!.publish(releasePending);
      await tick();
      holdInPlaceUpdate()();
      await vi.waitFor(() => expect(f.connections).toHaveLength(3));
      f.connections[2]!.publish(releasePending);
      await tick();
      expect(f.connections).toHaveLength(3);
      // The update replaces the module that declares the query: the producer change does not end
      // the attach that update lets through.
      const install = holdInPlaceUpdate();
      f.coordinator.replace([
        {
          sourceCallableKey: "key:tasks",
          queryId: "query:tasks",
          querySiteId: "site:tasks",
          producerIdentity: {},
          routerKey: "tasks",
          publicQuery: f.publicQuery,
          providerQuery: f.providerQuery,
        },
      ]);
      await tick();
      expect(f.connections).toHaveLength(3);
      install();
      await vi.waitFor(() => expect(f.connections).toHaveLength(4));
      expect(f.connections[3]!.binding).toBe("binding_A");
      f.connections[3]!.publish({ type: "ready", generation: 1 });
      await tick();
      expect(counted.reads).toEqual([]);
      expect(refresh).not.toHaveBeenCalled();
      expect(f.onFault).not.toHaveBeenCalled();
    } finally {
      counted.stop();
      f.coordinator.dispose();
    }
  });

  // No update installs the release in time: past `UPDATE_WAIT_MAX_MS` after the first refusal the
  // attach goes anyway, and a refusal then fails the binding, which reads once.
  it("stops attaching a carried binding 10 s after the deployment first refused its release, and reads once", async () => {
    const { f, refresh } = await attachedSession();
    vi.useFakeTimers();
    try {
      f.connections[0]!.publish({ type: "disconnect", generation: 1 });
      await vi.advanceTimersByTimeAsync(0);
      f.connections[1]!.publish(releasePending);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(f.connections).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.connections).toHaveLength(3);
      expect(refresh).not.toHaveBeenCalled();
      f.connections[2]!.publish(releasePending);
      await vi.advanceTimersByTimeAsync(0);
      // The session's one read after a failed binding.
      expect(refresh).toHaveBeenCalledOnce();
      expect(f.connections).toHaveLength(3);
    } finally {
      vi.useRealTimers();
      f.coordinator.dispose();
    }
  });

  it("drops a carried binding's waiting attach when its last subscriber leaves", async () => {
    const { f, refresh, unsubscribe } = await attachedSession();
    vi.useFakeTimers();
    try {
      f.connections[0]!.publish({ type: "disconnect", generation: 1 });
      await vi.advanceTimersByTimeAsync(0);
      const timers = vi.getTimerCount();
      f.connections[1]!.publish(releasePending);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(timers + 1);
      unsubscribe();
      // Its deadline is cleared with the wait, not left to fire.
      expect(vi.getTimerCount()).toBe(timers);
      holdInPlaceUpdate()();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(f.connections).toHaveLength(2);
      expect(refresh).not.toHaveBeenCalled();
      expect(f.onFault).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      f.coordinator.dispose();
    }
  });

  // A release that changes only an unrelated server function: the list's component does not
  // re-run, and the host fences its binding (a release fences every binding, as `session`).
  it("keeps a list live across a release that fences it without re-running it: one read, a new binding, and a later write refreshes it", async () => {
    const { f, refresh, direct } = await freshRootAfterDiscardedHydration("1");
    const counted = countReads();
    try {
      // The fence arrives before the page hears of the release, then the release's patch applies.
      f.connections[0]!.publish({ type: "close", generation: 1 });
      await tick();
      const patch = holdInPlaceUpdate();
      await tick();
      expect(counted.reads).toEqual([]);
      direct.binding = "binding_release";
      patch();
      await vi.waitFor(() => expect(f.connections).toHaveLength(2));
      f.connections[1]!.publish({ type: "ready", generation: 1 });
      await tick();
      expect(counted.reads).toEqual(["fence-read"]);
      expect(f.connections[1]!.binding).toBe("binding_release");
      expect(f.connections[1]!.dispose).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
      // Another session writes the list's table: the new binding reports it.
      f.connections[1]!.publish({ type: "refresh", generation: 1 });
      await tick();
      expect(refresh).toHaveBeenCalledOnce();
      expect(f.onFault).not.toHaveBeenCalled();
    } finally {
      counted.stop();
      f.coordinator.dispose();
    }
  });

  // The host ends a carried binding on its old responses after `disconnect`; the old stream ends
  // once all its bindings have ended, in the frame's chunk or a turn later.
  for (const ending of ["with the frame", "a turn later"] as const)
    it(`reattaches a carried binding whose old stream ends ${ending} after its \`disconnect\`, once, with no read and no change shown`, async () => {
      const posts: string[][] = [];
      let live: ReadableStreamDefaultController<Uint8Array> | undefined;
      const transport = createHttpQueryRefreshTransport({
        fetch: async (body) => {
          const { bindings } = JSON.parse(body) as { bindings: string[] };
          posts.push(bindings);
          const lines =
            posts.length === 1
              ? [
                  { index: 0, event: { type: "ready", generation: 1 } },
                  { index: 0, event: { type: "disconnect", generation: 1 } },
                ]
              : [{ index: 0, event: { type: "ready", generation: 1 } }];
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
                  ),
                );
                // The first stream ends; the reattach's stays open.
                if (posts.length !== 1) live = controller;
                else if (ending === "with the frame") controller.close();
                else setTimeout(() => controller.close(), 0);
              },
            }),
            { status: 200 },
          );
        },
      });
      const key = "tasks:a";
      installHydration({
        [key]: "A",
        [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
          "A",
          key,
          "server:tasks",
          "binding_A",
        ),
      });
      const counted = countReads();
      const refresh = vi.fn();
      const onFault = vi.fn();
      const coordinator = createLiveQueryRefreshCoordinator({
        sourceReference: (queryId: string) => queryId.replace(/^query:/, "server:"),
        refresh: transport,
        invocation: {
          acceptServerReference: () => {
            throw new Error("a carried binding asks for no new one");
          },
          installSolidServerFunctionClient: () => () => undefined,
        } as never,
        onFault,
      });
      try {
        const publicQuery = query();
        const providerQuery = query();
        coordinator.register({
          sourceCallableKey: "key:tasks",
          queryId: "query:tasks",
          querySiteId: "site:tasks",
          producerIdentity: publicQuery,
          routerKey: "tasks",
          publicQuery,
          providerQuery,
        });
        (
          (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] as {
            refresh: {
              subscribe: (
                query: Query,
                args: readonly unknown[],
                refresh: () => void,
              ) => () => void;
            };
          }
        ).refresh.subscribe(providerQuery, ["a"], refresh);
        await vi.waitFor(() => expect(posts).toHaveLength(2));
        // Past the transport's wait for reads on the wire: no second reattach follows the end.
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(posts).toEqual([["binding_A"], ["binding_A"]]);
        expect(counted.reads).toEqual([]);
        expect(refresh).not.toHaveBeenCalled();
        expect(onFault).not.toHaveBeenCalled();
        // The reattached binding is the session's live one: a write reaches the page once.
        live!.enqueue(
          new TextEncoder().encode(
            `${JSON.stringify({ index: 0, event: { type: "refresh", generation: 1 } })}\n`,
          ),
        );
        await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
        expect(posts).toHaveLength(2);
      } finally {
        counted.stop();
        coordinator.dispose();
      }
    });

  it("reads a failed binding again once the in-place updates in flight settled", async () => {
    const { f, refresh } = await attachedSession();
    const patch = holdInPlaceUpdate();
    f.connections[0]!.publish({
      type: "failure",
      generation: 1,
      failure: {
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system",
        message: "refused",
        retryable: true,
      },
    });
    await tick();
    expect(refresh).not.toHaveBeenCalled();
    patch();
    await Promise.resolve();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  it("reads again after a host restart, whose stopping host sends no frame", async () => {
    // The stream ends with no frame; the new host knows no binding of the old one.
    let streams = 0;
    const transport = createHttpQueryRefreshTransport({
      fetch: async () => {
        streams += 1;
        if (streams > 1) return new Response("unknown binding", { status: 404 });
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `${JSON.stringify({ index: 0, event: { type: "ready", generation: 1 } })}\n`,
                ),
              );
              controller.close();
            },
          }),
          { status: 200 },
        );
      },
    });
    const key = "tasks:a";
    installHydration({
      [key]: "A",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata("A", key, "server:tasks", "binding_A"),
    });
    const refresh = vi.fn();
    const coordinator = createLiveQueryRefreshCoordinator({
      sourceReference: (queryId: string) => queryId.replace(/^query:/, "server:"),
      refresh: transport,
      invocation: {
        acceptServerReference: () => {
          throw new Error("the restart reads through the Router");
        },
        installSolidServerFunctionClient: () => () => undefined,
      } as never,
      onFault: vi.fn(),
    });
    const publicQuery = query();
    const providerQuery = query();
    coordinator.register({
      sourceCallableKey: "key:tasks",
      queryId: "query:tasks",
      querySiteId: "site:tasks",
      producerIdentity: publicQuery,
      routerKey: "tasks",
      publicQuery,
      providerQuery,
    });
    (
      (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] as {
        refresh: {
          subscribe: (query: Query, args: readonly unknown[], refresh: () => void) => () => void;
        };
      }
    ).refresh.subscribe(providerQuery, ["a"], refresh);
    // The hydrated binding attaches, the stream ends (a disconnect), the reattach is refused.
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(streams).toBe(2);
    coordinator.dispose();
  });

  it("sends nothing for a re-run reader's Router cache hit while its session's binding is live", async () => {
    const { f, unsubscribe } = await attachedSession();
    // An in-place re-run: the successor reader subscribes and reads Router's cached entry before
    // the replaced reader's tracking ends. The fixture refuses any binding request.
    const successor = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], successor);
    await expect(
      Promise.resolve(f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("A"))),
    ).resolves.toBe("A");
    unsubscribe();
    await tick();
    expect(f.onFault).not.toHaveBeenCalled();
    expect(f.connections).toHaveLength(1);
    expect(f.connections[0]!.dispose).not.toHaveBeenCalled();
    expect(successor).not.toHaveBeenCalled();
    f.coordinator.dispose();
  });

  it("moves to a single-flight answer's binding, in place of the refresh its write caused", async () => {
    const { f, refresh, keys, answer, settled } = await attachedSession();
    const release = f.coordinator.holdRefresh(keys);
    f.connections[0]!.publish({ type: "refresh", generation: 1 });
    expect(answer("A5", "binding_flight")).toBe(true);
    release();
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    expect(f.connections.map((connection) => connection.binding)).toEqual([
      "binding_A",
      "binding_flight",
    ]);
    expect(f.connections[0]!.dispose).toHaveBeenCalledOnce();
    // The answer's binding is the session's refresh authority from here on.
    f.connections[1]!.publish({ type: "ready", generation: 1 });
    f.connections[1]!.publish({ type: "refresh", generation: 1 });
    await settled();
    expect(refresh).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  /**
   * An action's flight data seeds `tasks:a` with `B`, captured at request sequence `sent`; the
   * reader then unmounts and mounts again, so its read is a Router cache hit of the seeded value
   * whose binding GET answers `B` at a later head.
   */
  async function remountAfterSeed(beforeSeed?: (f: ReturnType<typeof fixture>) => Promise<void>) {
    const f = fixture({ value: "B", binding: "binding_remount", position: "6" });
    const unsubscribe = f.provider().subscribe(f.providerQuery, ["a"], vi.fn());
    const sent = f.coordinator.captureRequestSequence(f.publicQuery, ["a"]);
    await beforeSeed?.(f);
    const encoded = encodeTransportTuple(["a"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    expect(
      f.coordinator.acceptPairedValue({
        queryKey: "tasks:a",
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encoded.encoded,
        value: "B",
        metadata: hydrationMetadata("B", "tasks:a", "server:tasks", "binding_flight", "5"),
        ...(sent === undefined ? {} : { requestSequence: sent }),
      }),
    ).toBe(true);
    unsubscribe();
    const refresh = vi.fn();
    f.provider().subscribe(f.providerQuery, ["a"], refresh);
    const read = Promise.resolve(
      f.provider().invoke(f.providerQuery, ["a"], () => Promise.resolve("B")),
    );
    await vi.waitFor(() => expect(f.connections.at(-1)?.binding).toBe("binding_remount"));
    f.connections.at(-1)!.publish({ type: "ready", generation: 1 });
    await expect(read).resolves.toBe("B");
    await tick();
    return { f, refresh };
  }

  // The Router seeds its cache with the flight's value (`query.set`) before the coordinator accepts
  // it, so a later cache hit shows that value: a binding answering the same digest is current.
  it("keeps a cache hit of an action's seeded value whose binding answers the same value", async () => {
    const counted = countReads();
    try {
      const { f, refresh } = await remountAfterSeed();
      expect(refresh).not.toHaveBeenCalled();
      expect(counted.reads).toEqual(["binding-request"]);
      f.coordinator.dispose();
    } finally {
      counted.stop();
    }
  });

  // A Router read sent after the action may land before or after the Router's seed, so the page
  // may show either value: neither digest vouches for it, and the cache hit refreshes once.
  it("refreshes a cache hit of a seeded value when a Router read went out after the action", async () => {
    const counted = countReads();
    try {
      const { f, refresh } = await remountAfterSeed(async (f) => {
        const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
        const context = f.adapter().responseHandler!.capture!({
          id: "server:tasks",
          meta: { method: "GET" },
        });
        request.finish();
        const response = new Response("", {
          headers: { "x-karst-query-binding": "binding_read", "x-karst-query-envelope": "3" },
        });
        const meta = { id: "server:tasks", meta: { method: "GET" as const }, args: ["a"], context };
        f.adapter().responseHandler!.handle(response, meta);
        f.adapter().responseHandler!.decoded!(response, {
          ...meta,
          payload: {
            value: "C",
            karstQuery: hydrationMetadata("C", "tasks:a", "server:tasks", "binding_read", "4"),
          },
          result: "C",
        });
        const accepted = request.accept();
        f.connections.at(-1)!.publish({ type: "ready", generation: 1 });
        await expect(accepted).resolves.toBe(true);
      });
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      expect(counted.reads.filter((reason) => reason === "binding-request")).toHaveLength(1);
      f.coordinator.dispose();
    } finally {
      counted.stop();
    }
  });

  it("runs a held refresh when the action's answer did not carry the query", async () => {
    const { f, refresh, keys, settled } = await attachedSession();
    const release = f.coordinator.holdRefresh(keys);
    f.connections[0]!.publish({ type: "refresh", generation: 1 });
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    release();
    release();
    await settled();
    expect(refresh).toHaveBeenCalledOnce();
    expect(f.connections).toHaveLength(1);
    f.coordinator.dispose();
  });

  it("holds a refresh until the last of two overlapping actions settles", async () => {
    const { f, refresh, keys, settled } = await attachedSession();
    const releaseFirst = f.coordinator.holdRefresh(keys);
    const releaseSecond = f.coordinator.holdRefresh(keys);
    f.connections[0]!.publish({ type: "refresh", generation: 1 });
    releaseFirst();
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    releaseSecond();
    await settled();
    expect(refresh).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  it("stops holding a refresh for an action that outlasts the hold", async () => {
    const { f, refresh, keys } = await attachedSession();
    vi.useFakeTimers();
    try {
      f.coordinator.holdRefresh(keys);
      f.connections[0]!.publish({ type: "refresh", generation: 1 });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
    f.coordinator.dispose();
  });

  it("keeps a newer read's candidate over a single-flight answer's binding", async () => {
    const { f, refresh, answer, settled, keys } = await attachedSession();
    const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const context = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    request.finish();
    f.adapter().responseHandler!.handle(
      new Response("", { headers: { "x-karst-query-binding": "binding_read" } }),
      { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context },
    );
    const accepted = request.accept();
    const release = f.coordinator.holdRefresh(keys);
    expect(answer("A5", "binding_flight")).toBe(true);
    release();
    f.connections[1]!.publish({ type: "ready", generation: 1 });
    // Refusing this read would fault the page over a value it has already paired.
    await expect(accepted).resolves.toBe(true);
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    expect(f.connections.map((connection) => connection.binding)).toEqual([
      "binding_A",
      "binding_read",
    ]);
    f.coordinator.dispose();
  });

  /** An operation's request as the transport presents it: `answer` is its decoded response. */
  function operation(f: ReturnType<typeof fixture>) {
    const handler = f.adapter().responseHandler!;
    const request = { id: "server:add", meta: {} };
    const context = handler.capture!(request);
    return {
      answer: () =>
        handler.decoded!(new Response(""), {
          ...request,
          args: [],
          context,
          payload: undefined,
          result: undefined,
        }),
    };
  }

  /** A read of `tasks:a` through response headers; `land` is its answer naming `binding`. */
  function read(f: ReturnType<typeof fixture>, binding: string) {
    const request = f.coordinator.beginRequest(f.publicQuery, ["a"])!;
    const context = f.adapter().responseHandler!.capture!({
      id: "server:tasks",
      meta: { method: "GET" },
    });
    request.finish();
    return {
      land: () => {
        f.adapter().responseHandler!.handle(
          new Response("", { headers: { "x-karst-query-binding": binding } }),
          { id: "server:tasks", meta: { method: "GET" }, args: ["a"], context },
        );
        return request.accept();
      },
    };
  }

  it("lets the read after a direct answer stand for the refresh its write caused", async () => {
    const { f, refresh, settled } = await attachedSession();
    const call = operation(f);
    f.connections[0]!.publish({ type: "refresh", generation: 1 });
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    // Router's revalidation begins in the microtasks after the answer.
    call.answer();
    const reading = read(f, "binding_read");
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    const accepted = reading.land();
    f.connections[1]!.publish({ type: "ready", generation: 1 });
    await expect(accepted).resolves.toBe(true);
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    f.coordinator.dispose();
  });

  it("drops a refresh that arrives while that read is in flight, for the binding it opens", async () => {
    const { f, refresh, settled } = await attachedSession();
    const call = operation(f);
    call.answer();
    const reading = read(f, "binding_read");
    await settled();
    f.connections[0]!.publish({ type: "refresh", generation: 1 });
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    const accepted = reading.land();
    f.connections[1]!.publish({ type: "ready", generation: 1 });
    await expect(accepted).resolves.toBe(true);
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    // The read's binding has the session's refresh authority.
    f.connections[1]!.publish({ type: "refresh", generation: 1 });
    await settled();
    expect(refresh).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  it("publishes the refresh held for an operation nothing reads after", async () => {
    const { f, refresh, settled } = await attachedSession();
    const call = operation(f);
    f.connections[0]!.publish({ type: "refresh", generation: 1 });
    call.answer();
    expect(refresh).not.toHaveBeenCalled();
    await settled();
    expect(refresh).toHaveBeenCalledOnce();
    expect(f.connections).toHaveLength(1);
    f.coordinator.dispose();
  });

  it("publishes a refresh held for a read that never lands", async () => {
    const { f, refresh } = await attachedSession();
    vi.useFakeTimers();
    try {
      const call = operation(f);
      call.answer();
      read(f, "binding_read");
      await vi.advanceTimersByTimeAsync(0);
      f.connections[0]!.publish({ type: "refresh", generation: 1 });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
    f.coordinator.dispose();
  });

  it("publishes a refresh once the last of two overlapping operations answers", async () => {
    const { f, refresh, settled } = await attachedSession();
    const first = operation(f);
    const second = operation(f);
    f.connections[0]!.publish({ type: "refresh", generation: 1 });
    first.answer();
    await settled();
    expect(refresh).not.toHaveBeenCalled();
    second.answer();
    await settled();
    expect(refresh).toHaveBeenCalledOnce();
    f.coordinator.dispose();
  });

  it("publishes a refresh within the hold's limit from when a slow operation started", async () => {
    const { f, refresh } = await attachedSession();
    vi.useFakeTimers();
    try {
      const first = operation(f);
      await vi.advanceTimersByTimeAsync(3_000);
      const second = operation(f);
      f.connections[0]!.publish({ type: "refresh", generation: 1 });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(refresh).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(refresh).toHaveBeenCalledOnce();
      first.answer();
      second.answer();
    } finally {
      vi.useRealTimers();
    }
    f.coordinator.dispose();
  });

  // #1350: each operation brings its own limit, so a refresh waits as long as operations keep
  // overlapping. Remove `.fails` when a held refresh has one limit of its own.
  it.fails("publishes a refresh within the limit while operations keep overlapping", async () => {
    const { f, refresh } = await attachedSession();
    vi.useFakeTimers();
    try {
      operation(f);
      f.connections[0]!.publish({ type: "refresh", generation: 1 });
      for (let elapsed = 0; elapsed < 12_000; elapsed += 3_000) {
        await vi.advanceTimersByTimeAsync(3_000);
        operation(f);
      }
      expect(refresh).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      f.coordinator.dispose();
    }
  });

  it("stops holding for an operation whose answer never comes", async () => {
    const { f, refresh } = await attachedSession();
    vi.useFakeTimers();
    try {
      operation(f);
      f.connections[0]!.publish({ type: "refresh", generation: 1 });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
    f.coordinator.dispose();
  });

  it.each([
    { name: "in the same turn", between: undefined },
    { name: "while the first's binding request is on the wire", between: tick },
  ])("lets two cached reads of different keys start $name", async ({ between }) => {
    let answer!: () => void;
    const f = fixture({
      value: "fresh",
      binding: "binding_fresh",
      position: "5",
      onTheWire: new Promise((resolve) => {
        answer = resolve;
      }),
    });
    // The Router serves both from cache, so each read asks only for a binding.
    const first = f.provider().invoke!(f.providerQuery, ["a"], () => "cached:a");
    if (between !== undefined) await between();
    const second = f.provider().invoke!(f.providerQuery, ["b"], () => "cached:b");
    await tick();
    answer();
    await tick();
    for (const connection of f.connections) connection.publish({ type: "ready", generation: 1 });
    await expect(first).resolves.toBe("cached:a");
    await expect(second).resolves.toBe("cached:b");
    f.coordinator.dispose();
  });

  /** A page of live queries on the real refresh transport; each read lands when the test says. */
  function burstPage(names: readonly string[]) {
    const posts: Array<{ bindings: string[]; ready: () => void }> = [];
    const transport = createHttpQueryRefreshTransport({
      fetch: async (body) => {
        const { bindings } = JSON.parse(body) as { bindings: string[] };
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
          start(next) {
            controller = next;
          },
        });
        posts.push({
          bindings,
          ready: () =>
            controller.enqueue(
              new TextEncoder().encode(
                bindings
                  .map(
                    (_, index) =>
                      `${JSON.stringify({ index, event: { type: "ready", generation: 1 } })}\n`,
                  )
                  .join(""),
              ),
            ),
        });
        return new Response(stream, { status: 200 });
      },
    });
    let adapter!: SolidServerFunctionClientAdapter;
    const coordinator = createLiveQueryRefreshCoordinator({
      sourceReference: (queryId: string) => queryId.replace(/^query:/, "server:"),
      refresh: transport,
      invocation: {
        acceptServerReference: () => {
          throw new Error("a read that hits the wire asks for no separate binding");
        },
        installSolidServerFunctionClient(installed: SolidServerFunctionClientAdapter) {
          adapter = installed;
          return () => undefined;
        },
      } as never,
      onFault: vi.fn(),
    });
    const provider = (
      (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] as {
        refresh: {
          subscribe: (query: Query, args: readonly unknown[], refresh: () => void) => () => void;
          invoke: (query: Query, args: readonly unknown[], run: () => unknown) => Promise<unknown>;
        };
      }
    ).refresh;
    const reads = names.map((name) => {
      const publicQuery = query(name);
      const providerQuery = query(name);
      coordinator.register({
        sourceCallableKey: `key:${name}`,
        queryId: `query:${name}`,
        querySiteId: `site:${name}`,
        producerIdentity: publicQuery,
        routerKey: name,
        publicQuery,
        providerQuery,
      });
      provider.subscribe(providerQuery, ["a"], vi.fn());
      const id = `server:${name}`;
      let land!: () => void;
      const shown = vi.fn();
      void provider
        .invoke(providerQuery, ["a"], () => {
          const context = adapter.responseHandler!.capture!({ id, meta: { method: "GET" } });
          return new Promise((resolve) => {
            land = () => {
              const binding = `binding_${name}`;
              const response = new Response("", {
                headers: { "x-karst-query-binding": binding, "x-karst-query-envelope": "3" },
              });
              const call = { id, meta: { method: "GET" as const }, args: ["a"], context };
              adapter.responseHandler!.handle(response, call);
              adapter.responseHandler!.decoded!(response, {
                ...call,
                payload: {
                  value: name,
                  karstQuery: hydrationMetadata(name, `${name}:a`, id, binding),
                },
                result: name,
              });
              resolve(name);
            };
          });
        })
        // A page disposed before `ready` refuses its read.
        .then(shown, () => undefined);
      return { land: () => land(), shown };
    });
    return { coordinator, posts, reads };
  }

  it("attaches a burst's bindings on one stream, and shows no value before its binding", async () => {
    const page = burstPage(["one", "two", "three"]);
    // The answers land in separate turns.
    for (const read of page.reads) {
      read.land();
      await tick();
    }
    await vi.waitFor(() => expect(page.posts).toHaveLength(1));
    expect(page.posts[0]!.bindings).toEqual(["binding_three", "binding_two", "binding_one"]);
    for (const read of page.reads) expect(read.shown).not.toHaveBeenCalled();

    page.posts[0]!.ready();
    await vi.waitFor(() => {
      for (const read of page.reads) expect(read.shown).toHaveBeenCalledOnce();
    });
    expect(page.posts).toHaveLength(1);
    page.coordinator.dispose();
  });

  it("adds no timer and no turn to a one-query page's stream", async () => {
    vi.useFakeTimers();
    try {
      const page = burstPage(["one"]);
      page.reads[0]!.land();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(page.posts.map((post) => post.bindings)).toEqual([["binding_one"]]);
      expect(vi.getTimerCount()).toBe(0);
      page.coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not tie a value to a slow sibling read past the short wait", async () => {
    vi.useFakeTimers();
    try {
      const page = burstPage(["fast", "slow"]);
      page.reads[0]!.land();
      await vi.advanceTimersByTimeAsync(50);
      expect(page.posts.map((post) => post.bindings)).toEqual([["binding_fast"]]);
      expect(page.reads[0]!.shown).not.toHaveBeenCalled();
      page.posts[0]!.ready();
      await vi.waitFor(() => expect(page.reads[0]!.shown).toHaveBeenCalledOnce());
      expect(page.reads[1]!.shown).not.toHaveBeenCalled();

      page.reads[1]!.land();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(page.posts[1]!.bindings).toEqual(["binding_slow", "binding_fast"]);
      expect(page.reads[1]!.shown).not.toHaveBeenCalled();
      page.posts[1]!.ready();
      await vi.waitFor(() => expect(page.reads[1]!.shown).toHaveBeenCalledOnce());
      page.coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("arms no recovery timer for a session no callback can refetch", () => {
    vi.useFakeTimers();
    try {
      const key = "tasks:a";
      installHydration({
        [key]: "A",
        [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata(
          "A",
          key,
          "server:tasks",
          "binding_A",
        ),
      });
      const f = fixture();
      // Only a managed view: a refresh has no Router read or checked producer to run.
      const stop = f.coordinator.registerManagedView(f.publicQuery, ["a"], {
        tokens: new Set<string>(),
        sequenceOf: () => undefined,
        acceptBase: vi.fn(),
        reportCapacity: vi.fn(),
        onProducerChange: vi.fn(),
      });
      expect(f.connections).toHaveLength(1);
      f.connections[0]!.publish({ type: "ready", generation: 1 });
      f.connections[0]!.publish({
        type: "failure",
        generation: 1,
        failure: {
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          fault: "system",
          message: "refresh unavailable",
          retryable: true,
        },
      });
      expect(vi.getTimerCount()).toBe(0);
      stop();
      f.coordinator.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads once more for a managed view that mounts on a live session's cached value", async () => {
    const key = "tasks:a";
    installHydration({
      [key]: "A",
      [LIVE_QUERY_HYDRATION_PREFIX + key]: hydrationMetadata("A", key, "server:tasks", "binding_A"),
    });
    const f = fixture();
    const refresh = vi.fn();
    const stopRead = f.provider().subscribe(f.providerQuery, ["a"], refresh);
    f.connections[0]!.publish({ type: "ready", generation: 1 });
    const hydratedBase = vi.fn();
    const lateBase = vi.fn();
    const managed = (acceptBase: typeof hydratedBase) => ({
      tokens: new Set<string>(),
      sequenceOf: () => undefined,
      acceptBase,
      reportCapacity: vi.fn(),
      onProducerChange: vi.fn(),
    });
    // A view mounted while the hydrated snapshot stands receives it and needs no read.
    const stopHydrated = f.coordinator.registerManagedView(
      f.publicQuery,
      ["a"],
      managed(hydratedBase),
    );
    expect(hydratedBase).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(refresh).not.toHaveBeenCalled();
    // A newer paired response supersedes the snapshot; the Router serves that value from cache.
    const encoded = encodeTransportTuple(["a"]);
    if (!encoded.ok) throw new Error("fixture cannot encode");
    expect(
      f.coordinator.acceptPairedValue({
        queryKey: key,
        sourceCallableKey: "key:tasks",
        sourceServerReferenceId: "server:tasks",
        encodedArguments: encoded.encoded,
        value: "B",
        metadata: hydrationMetadata("B", key, "server:tasks", "binding_B", "2"),
      }),
    ).toBe(true);
    const stopLate = f.coordinator.registerManagedView(f.publicQuery, ["a"], managed(lateBase));
    expect(lateBase).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledOnce();
    stopLate();
    stopHydrated();
    stopRead();
    f.coordinator.dispose();
  });

  it("refuses a drifted hydration registry instead of retaining an unowned value", () => {
    sharedConfig.has = () => true;
    sharedConfig.load = undefined;
    (globalThis as typeof globalThis & { _$HY?: unknown })._$HY = { r: { "tasks:a": "A" } };
    const f = fixture();
    expect(() => f.provider().subscribe(f.providerQuery, ["a"], vi.fn())).toThrow(
      "pinned Solid hydration registry shape drifted",
    );
    f.coordinator.dispose();
  });
});
