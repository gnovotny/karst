import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal, onCleanup } from "solid-js";
import { encodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import {
  createQueryResponseMetadataV3,
  type QueryResponseMetadataV3,
} from "@karst/server-operation/query";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import type { NativeServerIdentitiesV1 } from "@karst/atlas";

import {
  createOptimisticView,
  type OptimisticScalarView,
} from "../../../karst/src/exports/reactive-data/index";
import { installGeneratedManagedOptimism } from "../../src/image/managed-optimism";
import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation";
import { installGeneratedSingleFlight } from "../../src/image/boot";
import { installClientExecution } from "../../src/image/install";
import { callableIdentities } from "./server-identities-fixture";

const providerSymbol = Symbol.for("karst.reactive-data.provider.v1");

// Boot installs optimism with the store's live coordinator; a boot-level case swaps in a fake one
// so its refresh requests are observable. Every other case passes its own input through.
const bootOptimismCoordinator = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("../../src/image/managed-optimism", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/image/managed-optimism")>();
  return {
    ...actual,
    installGeneratedManagedOptimism: (
      input: Parameters<typeof actual.installGeneratedManagedOptimism>[0],
    ) =>
      actual.installGeneratedManagedOptimism(
        bootOptimismCoordinator.current === undefined
          ? input
          : { ...input, coordinator: bootOptimismCoordinator.current as typeof input.coordinator },
      ),
  };
});

type OptimismCoordinator = Parameters<typeof installGeneratedManagedOptimism>[0]["coordinator"];

const ACTION_KEY = "key:action";
const TASKS = {
  queryId: "query:tasks",
  reference: "query-ref",
  siteId: "query-site",
  key: "tasks",
};
const COUNT = {
  queryId: "query:count",
  reference: "count-ref",
  siteId: "count-site",
  key: "count",
};

/** The release table: the managed `action`, its callable, one mapped query and its mappings. */
function optimismIdentities(
  query: typeof TASKS,
  optimisticMappings: NativeServerIdentitiesV1["optimisticMappings"],
  routes: NativeServerIdentitiesV1["routes"] = [],
): NativeServerIdentitiesV1 {
  return callableIdentities(
    { [ACTION_KEY]: "action-ref" },
    {
      actions: [
        {
          actionProjectionId: "action",
          declarationSiteId: "action-site",
          serverReferenceId: "action-ref",
        },
      ],
      queries: [
        {
          queryId: query.queryId,
          queryVersion: `${query.queryId}:v1`,
          sourceServerReferenceId: query.reference,
          routerKey: query.key,
          declarationId: query.siteId,
        },
      ],
      routes,
      optimisticMappings,
    },
  );
}

const ACTION_BINDING = Object.freeze({
  actionProjectionId: "action",
  declarationSiteId: "action-site",
  callableKey: ACTION_KEY,
});

/** Identity for `tasks:<value>` views; records the arguments of each requested refresh. */
function selectionCoordinator(
  requestManagedRefresh: (...args: unknown[]) => void,
): OptimismCoordinator {
  return {
    managedQueryIdentity: (_query: unknown, args: readonly string[]) => {
      const encoded = encodeTransportTuple(args);
      if (!encoded.ok) throw new Error("fixture cannot encode");
      return {
        queryId: TASKS.queryId,
        querySiteId: "query-site",
        encodedArguments: encoded.encoded,
        queryKey: `tasks:${args[0]}`,
      };
    },
    registerManagedView: () => () => undefined,
    managedRosterChanged: vi.fn(),
    requestManagedRefresh,
  } as unknown as OptimismCoordinator;
}

/** One `action` mapping per literal `tasks` argument. */
function selectionMapping(value: string) {
  return {
    revision: 1 as const,
    mappingSiteId: `mapping:${value}`,
    actionSiteId: "action-site",
    actionProjectionId: "action",
    operationServerReferenceId: "action-ref",
    querySiteId: "query-site",
    queryServerReferenceId: "query-ref",
    queryArguments: [{ kind: "literal" as const, value }],
    predictions: [
      {
        op: "set" as const,
        key: { kind: "literal" as const, value: "item" },
        fields: { name: { kind: "argument" as const, index: 0, path: [] } },
      },
    ],
    view: { kind: "list" as const, key: "id" },
  };
}

/** Bind one optimistic view per value through the installed provider; returns its sinks. */
function bindSelectionViews(values: readonly string[]) {
  const provider = (globalThis as Record<PropertyKey, unknown>)[providerSymbol] as {
    optimism: { bindView: (...args: unknown[]) => () => void };
  };
  const query = Object.assign(() => undefined, {
    key: "tasks",
    keyFor: (value: string) => `tasks:${value}`,
  });
  const sinks = values.map(() => ({
    dispatch: vi.fn(() => true),
    outcome: vi.fn(),
    base: vi.fn(),
    reset: vi.fn(),
    reportCapacity: vi.fn(),
    reportPredictionFault: vi.fn(),
  }));
  let dispose!: () => void;
  createRoot((stop) => {
    dispose = stop;
    values.forEach((value, index) =>
      onCleanup(provider.optimism.bindView(query, () => [value], {}, sinks[index])),
    );
  });
  return { sinks, dispose };
}

afterEach(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[providerSymbol];
});

describe("image-bound managed optimistic enrollment", () => {
  // A departed view's prediction leaves with it while the submission keeps its outcome; a newly
  // mounted view over the same query folds the outstanding submission; once no live view awaits it,
  // it is no longer adopted.
  it("detaches a disposed owner during acceptance and folds its outstanding write into a newly mounted view", async () => {
    (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = Object.freeze({ revision: 1 });
    let finishResponse!: (response: Response) => void;
    const received = new Promise<Response>((resolve) => {
      finishResponse = resolve;
    });
    const transport = createHttpInvocationTransport({ fetch: async () => received });
    const identities = optimismIdentities(TASKS, [
      {
        revision: 1,
        mappingSiteId: "mapping",
        actionSiteId: "action-site",
        actionProjectionId: "action",
        operationServerReferenceId: "action-ref",
        querySiteId: "query-site",
        queryServerReferenceId: "query-ref",
        queryArguments: [{ kind: "argument", index: 0, path: [] }],
        predictions: [
          {
            op: "set",
            key: { kind: "literal", value: "item" },
            fields: { name: { kind: "argument", index: 1, path: ["name"] } },
          },
        ],
        view: { kind: "list", key: "id" },
      },
    ]);
    const runtime = createAdmittedServerOperationRuntime(transport, { identities });
    const coordinator = {
      managedQueryIdentity: (_query: unknown, args: readonly unknown[]) => {
        const encoded = encodeTransportTuple(args);
        if (!encoded.ok) throw new Error("fixture cannot encode");
        return {
          queryId: TASKS.queryId,
          querySiteId: "query-site",
          encodedArguments: encoded.encoded,
          queryKey: "tasks:a",
        };
      },
      registerManagedView: () => () => undefined,
      managedRosterChanged: vi.fn(),
      requestManagedRefresh: vi.fn(),
    } as unknown as Parameters<typeof installGeneratedManagedOptimism>[0]["coordinator"];
    const stopDriver = installGeneratedManagedOptimism({
      coordinator,
      runtime,
      identities: () => identities,
    });
    const provider = (globalThis as Record<PropertyKey, unknown>)[providerSymbol] as {
      optimism: { bindView: (...args: unknown[]) => () => void };
    };
    const query = Object.assign(() => undefined, {
      key: "tasks",
      keyFor: (value: string) => `tasks:${value}`,
    });
    const sink = () => ({
      dispatch: vi.fn(() => true),
      outcome: vi.fn(),
      base: vi.fn(),
      reset: vi.fn(),
      reportCapacity: vi.fn(),
      reportPredictionFault: vi.fn(),
    });
    const first = sink();
    const second = sink();
    const remounted = sink();
    const afterCommit = sink();
    const mount = (target: ReturnType<typeof sink>) => {
      let dispose!: () => void;
      createRoot((stop) => {
        dispose = stop;
        onCleanup(provider.optimism.bindView(query, () => ["a"], {}, target));
      });
      return dispose;
    };
    const disposeFirst = mount(first);
    const disposeSecond = mount(second);
    let disposeRemount: (() => void) | undefined;
    let disposeAfterCommit: (() => void) | undefined;
    try {
      const action = runtime.bindManagedAction(ACTION_BINDING);
      const pending = action("a", { name: "Alice" });
      expect(first.dispatch).toHaveBeenCalledOnce();
      expect(second.dispatch).toHaveBeenCalledOnce();
      disposeFirst();
      disposeRemount = mount(remounted);
      expect(remounted.dispatch).toHaveBeenCalledOnce();
      expect(remounted.dispatch.mock.calls[0]).toEqual(first.dispatch.mock.calls[0]);
      finishResponse(
        new Response(JSON.stringify("saved"), {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:accepted",
          },
        }),
      );
      await pending;
      await vi.waitFor(() =>
        expect(second.outcome).toHaveBeenCalledWith(expect.any(String), "awaiting-data"),
      );
      expect(first.outcome).not.toHaveBeenCalled();
      expect(remounted.outcome).toHaveBeenCalledWith(expect.any(String), "awaiting-data");
      disposeRemount();
      disposeRemount = undefined;
      // Succeeded and still awaited by a live view's coverage: a new view folds it as awaiting data.
      disposeAfterCommit = mount(afterCommit);
      expect(afterCommit.dispatch).toHaveBeenCalledOnce();
      expect(afterCommit.outcome).toHaveBeenCalledWith(expect.any(String), "awaiting-data");
      expect(second.outcome).toHaveBeenCalledOnce();
      disposeAfterCommit();
      disposeAfterCommit = undefined;
      disposeSecond();
      // No live view awaits the succeeded submission any more: a later view starts from committed data.
      const late = sink();
      const disposeLate = mount(late);
      expect(late.dispatch).not.toHaveBeenCalled();
      disposeLate();
    } finally {
      disposeAfterCommit?.();
      disposeRemount?.();
      disposeSecond();
      stopDriver();
      runtime.retire();
    }
  });

  // A mapped view the committed selection excluded gets no flight data; once the action
  // succeeds, each such view still holding its prediction reads its coverage once.
  it.each([
    { name: "a named key", selection: "tasks:a" as string | undefined, refreshed: [["b"]] },
    { name: "an empty", selection: "", refreshed: [["a"], ["b"]] },
    { name: "an all", selection: "*", refreshed: [] },
    { name: "an omitted", selection: undefined, refreshed: [] },
  ])(
    "refreshes only excluded predictions after $name selection succeeds",
    async ({ selection, refreshed }) => {
      (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = Object.freeze({ revision: 1 });
      let finishResponse!: (response: Response) => void;
      const received = new Promise<Response>((resolve) => {
        finishResponse = resolve;
      });
      const transport = createHttpInvocationTransport({ fetch: async () => received });
      const identities = optimismIdentities(TASKS, [selectionMapping("a"), selectionMapping("b")]);
      const runtime = createAdmittedServerOperationRuntime(transport, { identities });
      const requestManagedRefresh = vi.fn();
      let noteSelection: ((submissionId: never, selection: string) => void) | undefined;
      const stop = installGeneratedManagedOptimism({
        coordinator: selectionCoordinator(requestManagedRefresh),
        runtime,
        identities: () => identities,
        observeRevalidateSelection: (listener) => {
          noteSelection = listener as typeof noteSelection;
          return () => {
            noteSelection = undefined;
          };
        },
      });
      const { sinks, dispose } = bindSelectionViews(["a", "b"]);
      try {
        const action = runtime.bindManagedAction(ACTION_BINDING);
        const pending = action("Alice");
        for (const sink of sinks) expect(sink.dispatch).toHaveBeenCalledOnce();
        const [record] = runtime.managedActionLedger.all({
          actionId: "action",
          instanceKey: { chain: ["native-router-action", "action"] },
          mode: "exact",
        });
        if (record === undefined) throw new Error("managed action recorded no submission");
        // The single-flight adapter reports the committed selection before the ledger settles.
        if (selection !== undefined) noteSelection!(record.id as never, selection);
        finishResponse(
          new Response(JSON.stringify("saved"), {
            headers: {
              "x-server-function-format": "8",
              "x-karst-invocation-id": "inv:selected",
            },
          }),
        );
        await pending;
        await vi.waitFor(() => {
          for (const sink of sinks)
            expect(sink.outcome).toHaveBeenCalledWith(expect.any(String), "awaiting-data");
        });
        expect(requestManagedRefresh.mock.calls.map(([, args]) => args)).toEqual(refreshed);
      } finally {
        dispose();
        stop();
        runtime.retire();
      }
    },
  );

  // An action answered directly (the installation answers directly: a routeless document or an
  // unclassified interpreted read): no view receives flight data, so each mapped view still
  // holding the prediction reads its coverage once.
  it("refreshes every mapped prediction after a direct-delivery action succeeds", async () => {
    (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = Object.freeze({ revision: 1 });
    const transport = createHttpInvocationTransport({
      fetch: async () =>
        new Response(JSON.stringify("saved"), {
          headers: { "x-server-function-format": "8", "x-karst-invocation-id": "inv:direct" },
        }),
    });
    const identities = optimismIdentities(TASKS, [selectionMapping("a"), selectionMapping("b")]);
    const runtime = createAdmittedServerOperationRuntime(transport, { identities });
    const requestManagedRefresh = vi.fn();
    const stop = installGeneratedManagedOptimism({
      coordinator: selectionCoordinator(requestManagedRefresh),
      runtime,
      identities: () => identities,
    });
    const uninstall = runtime.installManagedSingleFlight({
      answersDirectly: () => true,
      acceptInvocation: () => {
        throw new Error("a direct answer must not accept through single-flight");
      },
      settleSucceeded: () => undefined,
    });
    const { sinks, dispose } = bindSelectionViews(["a", "b"]);
    try {
      const action = runtime.bindManagedAction(ACTION_BINDING);
      await action("Alice");
      for (const sink of sinks) expect(sink.dispatch).toHaveBeenCalledOnce();
      await vi.waitFor(() => {
        for (const sink of sinks)
          expect(sink.outcome).toHaveBeenCalledWith(expect.any(String), "awaiting-data");
      });
      expect(requestManagedRefresh.mock.calls.map(([, args]) => args)).toEqual([["a"], ["b"]]);
    } finally {
      dispose();
      uninstall();
      stop();
      runtime.retire();
    }
  });

  // The production relay: the boot single-flight setup hands the response's selection to the
  // optimism it installed before the ledger settles. Had it arrived after, the settled ledger
  // would already have passed the excluded view `b` without a refresh.
  it("relays a single-flight response's selection from boot setup to optimism before the ledger settles", async () => {
    // The store's live coordinator installs the provider that optimism extends.
    const transport = createHttpInvocationTransport({
      fetch: async () =>
        new Response(JSON.stringify({ value: "saved", data: {} }), {
          headers: {
            "x-server-function-format": "8",
            "x-single-flight": "true",
            "x-revalidate": "tasks:a",
            "x-karst-invocation-id": "inv:boot-selected",
          },
        }),
    });
    const runtime = createAdmittedServerOperationRuntime(transport, {
      identities: optimismIdentities(
        TASKS,
        [selectionMapping("a"), selectionMapping("b")],
        [{ leafRouteId: "route:tasks", reads: [] }],
      ),
    });
    const store = installClientExecution(undefined, {
      releaseImageId: `b3:${"e".repeat(32)}` as never,
      identities: runtime.identities,
      refresh: { open: () => ({ dispose() {} }) },
      invocation: transport,
    });
    const requestManagedRefresh = vi.fn();
    bootOptimismCoordinator.current = selectionCoordinator(requestManagedRefresh);
    const publication = { revision: 2, routerSlot: "s3#native-router-root" };
    let uninstall: (() => void) | undefined;
    let views: ReturnType<typeof bindSelectionViews> | undefined;
    try {
      uninstall = installGeneratedSingleFlight(publication, store, runtime, transport, {
        route: () => [{ routeId: "route:tasks", params: {} }],
        fixedLeafRouteId: "route:tasks",
      });
      views = bindSelectionViews(["a", "b"]);
      const action = runtime.bindManagedAction(ACTION_BINDING);
      await expect(action("Alice")).resolves.toBe("saved");
      await vi.waitFor(() => {
        for (const sink of views!.sinks)
          expect(sink.outcome).toHaveBeenCalledWith(expect.any(String), "awaiting-data");
      });
      expect(requestManagedRefresh.mock.calls.map(([, args]) => args)).toEqual([["b"]]);
    } finally {
      bootOptimismCoordinator.current = undefined;
      views?.dispose();
      uninstall?.();
      runtime.retire();
      store.dispose();
    }
  });

  // Selected half: the view the selection names keeps same-snapshot coverage. Its
  // paired base (the flight value and sidecar) settles the prediction with no extra read.
  it("settles a selected mapped view from its paired coverage under an explicit selection", async () => {
    (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = Object.freeze({ revision: 1 });
    const T = "c".repeat(32);
    const encoded = (args: readonly unknown[]) => {
      const result = encodeTransportTuple(args);
      if (!result.ok) throw new Error("fixture cannot encode");
      return result.encoded;
    };
    const registered: Array<{ view: { acceptBase: (...input: unknown[]) => void } }> = [];
    const refreshes = vi.fn();
    const coordinator = {
      managedQueryIdentity: (_query: unknown, args: readonly unknown[]) => ({
        queryId: COUNT.queryId,
        querySiteId: "count-site",
        encodedArguments: encoded(args),
        queryKey: `count:${String(args[0])}`,
      }),
      registerManagedView: (_query: unknown, _args: unknown, view: never) => {
        registered.push({ view });
        return () => undefined;
      },
      managedRosterChanged: vi.fn(),
      requestManagedRefresh: refreshes,
    } as unknown as OptimismCoordinator;
    const records = new Map<string, { status: string }>();
    let notify = (): void => undefined;
    let dispatchEvent!: (event: unknown) => void;
    const runtime = {
      installManagedDispatch(listener: (event: unknown) => void) {
        dispatchEvent = listener;
        return () => undefined;
      },
      managedActionLedger: {
        subscribe: (listener: () => void) => {
          notify = listener;
          return () => undefined;
        },
        recordForCorrelationToken: (token: string) => records.get(token),
        record: (submissionId: string) =>
          submissionId === "submission:T" ? { correlationToken: T } : undefined,
      },
    } as unknown as Parameters<typeof installGeneratedManagedOptimism>[0]["runtime"];
    let noteSelection!: (submissionId: never, selection: string) => void;
    const mapping = (id: string) => ({
      revision: 1 as const,
      mappingSiteId: `increment:${id}`,
      actionSiteId: "action-site",
      actionProjectionId: "action",
      operationServerReferenceId: "action-ref",
      querySiteId: "count-site",
      queryServerReferenceId: "count-ref",
      queryArguments: [{ kind: "literal" as const, value: id }],
      predictions: [{ op: "add" as const, by: { kind: "argument" as const, index: 0, path: [] } }],
      view: { kind: "number" as const },
    });
    const identities = optimismIdentities(COUNT, [mapping("a"), mapping("b")]);
    const stop = installGeneratedManagedOptimism({
      coordinator,
      runtime,
      identities: () => identities,
      observeRevalidateSelection: (listener) => {
        noteSelection = listener as typeof noteSelection;
        return () => undefined;
      },
    });
    const count = Object.assign(() => undefined, {
      key: "count",
      keyFor: (id: string) => `count:${id}`,
    });
    const mount = (id: string) => {
      let view!: OptimisticScalarView;
      let dispose!: () => void;
      createRoot((stopRoot) => {
        dispose = stopRoot;
        view = createOptimisticView(count as never, () => [id] as never);
      });
      const registration = registered.at(-1)!;
      let position = 0;
      return {
        view,
        dispose,
        base(value: number, coverage?: Readonly<Record<string, "covered">>) {
          position += 1;
          const tokens = Object.keys(coverage ?? {});
          const result = encodeOperationResult(value);
          if (!result.ok) throw new Error("fixture cannot encode");
          registration.view.acceptBase(
            {
              sourceServerReferenceId: "count-ref",
              encodedArguments: encoded([id]),
              queryKey: `count:${id}`,
              head: { streamId: "s", position: String(position) },
              coverage:
                coverage === undefined
                  ? null
                  : {
                      rows: tokens.map((token) => ({
                        token,
                        status: coverage[token],
                        encodedResult: result.encoded,
                      })),
                    },
            },
            value,
            coverage === undefined ? undefined : { rosterRevision: position, tokens },
          );
        },
      };
    };
    const drain = async () => {
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    };
    const selected = mount("a");
    const excluded = mount("b");
    selected.base(4);
    excluded.base(4);
    await drain();
    records.set(T, { status: "pending" });
    dispatchEvent({
      actionProjectionId: "action",
      declarationSiteId: "action-site",
      serverReferenceId: "action-ref",
      correlationToken: T,
      sequence: 1,
      args: [1],
    });
    await drain();
    expect([selected.view.value(), excluded.view.value()]).toEqual([5, 5]);
    noteSelection("submission:T" as never, "count:a");
    refreshes.mockClear();
    records.set(T, { status: "succeeded" });
    notify();
    await drain();
    // Only the excluded view reads again; the selected one awaits its flight snapshot.
    expect(refreshes.mock.calls.map(([, args]) => args)).toEqual([["b"]]);
    expect(selected.view.pending()).toMatchObject([{ status: "awaiting-data" }]);
    selected.base(5, { [T]: "covered" });
    await drain();
    expect(selected.view.value()).toBe(5);
    expect(selected.view.pending()).toHaveLength(0);
    expect(refreshes).toHaveBeenCalledOnce();
    excluded.base(5, { [T]: "covered" });
    await drain();
    expect(excluded.view.pending()).toHaveLength(0);
    selected.dispose();
    excluded.dispose();
    stop();
  });

  it("keeps the original correlation binding through a lost HTTP response until same-token lookup settles", async () => {
    const calls: RequestInit[] = [];
    const port = createHttpInvocationTransport({
      fetch: async (_url, init) => {
        calls.push(init);
        if (calls.length === 1) throw new Error("response lost after server acceptance");
        return new Response(JSON.stringify("saved"), {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:accepted",
          },
        });
      },
    });
    const runtime = createAdmittedServerOperationRuntime(port, {
      identities: callableIdentities(
        { "key:save": "server:save" },
        {
          actions: [
            {
              actionProjectionId: "action:save",
              declarationSiteId: "site:save",
              serverReferenceId: "server:save",
            },
          ],
        },
      ),
    });
    const binding = {
      actionProjectionId: "action:save",
      declarationSiteId: "site:save",
      callableKey: "key:save",
    };
    const action = runtime.bindManagedAction(binding);
    await expect(action("same")).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
    });
    const records = runtime.managedActionLedger.all({
      actionId: binding.actionProjectionId,
      instanceKey: { chain: ["native-router-action", binding.actionProjectionId] },
      mode: "exact",
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: "pending", resolution: "outcome-unknown" });
    expect(await runtime.resolveManagedSubmission(records[0]!.id)).toBe("settling");
    await vi.waitFor(() =>
      expect(runtime.managedActionLedger.record(records[0]!.id)).toMatchObject({
        status: "succeeded",
        result: "saved",
      }),
    );
    expect(calls).toHaveLength(2);
    const first = new Headers(calls[0]!.headers);
    const second = new Headers(calls[1]!.headers);
    expect(second.get("x-karst-submission-correlation")).toBe(
      first.get("x-karst-submission-correlation"),
    );
    expect(second.get("x-karst-correlation-resolve")).toBe("1");
    runtime.retire();
  });
  it("enrolls a checked action synchronously and resets on changed query arguments", async () => {
    (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = Object.freeze({ revision: 1 });
    let dispatchEvent: ((event: unknown) => void) | undefined;
    const registrations: unknown[] = [];
    const coordinator = {
      managedQueryIdentity: (
        query: { key: string; querySiteId?: string },
        args: readonly string[],
      ) => {
        const encoded = encodeTransportTuple(args);
        if (!encoded.ok) throw new Error("fixture cannot encode");
        return {
          queryId: TASKS.queryId,
          encodedArguments: encoded.encoded,
          queryKey: `${query.key}:${args[0]}`,
          querySiteId: query.querySiteId ?? "query-site",
        };
      },
      registerManagedView: (_query: unknown, args: readonly string[], view: unknown) => {
        registrations.push({ args, view });
        return vi.fn();
      },
      managedRosterChanged: vi.fn(),
      requestManagedRefresh: vi.fn(),
    } as unknown as Parameters<typeof installGeneratedManagedOptimism>[0]["coordinator"];
    const runtime = {
      installManagedDispatch(listener: (event: unknown) => void) {
        dispatchEvent = listener;
        return () => {
          dispatchEvent = undefined;
        };
      },
      managedActionLedger: { subscribe: () => vi.fn(), recordForCorrelationToken: () => undefined },
    } as unknown as Parameters<typeof installGeneratedManagedOptimism>[0]["runtime"];
    const identities = optimismIdentities(TASKS, [
      {
        revision: 1,
        mappingSiteId: "mapping",
        actionSiteId: "action-site",
        actionProjectionId: "action",
        operationServerReferenceId: "action-ref",
        querySiteId: "query-site",
        queryServerReferenceId: "query-ref",
        queryArguments: [{ kind: "argument", index: 0, path: [] }],
        predictions: [
          {
            op: "set",
            key: { kind: "literal", value: "item" },
            fields: { name: { kind: "argument", index: 1, path: ["name"] } },
          },
        ],
        view: { kind: "list", key: "id" },
      },
    ]);
    const stop = installGeneratedManagedOptimism({
      coordinator,
      runtime,
      identities: () => identities,
    });
    const dispatch = vi.fn((_input: unknown) => true);
    const otherDispatch = vi.fn((_input: unknown) => true);
    const reportPredictionFault = vi.fn();
    const reset = vi.fn();
    const base = vi.fn(() => ({ accepted: true, retired: [] }));
    let setArgs!: (value: string) => void;
    let disposeRoot!: () => void;
    createRoot((dispose) => {
      disposeRoot = dispose;
      const [arg, update] = createSignal("a");
      setArgs = update;
      const provider = (globalThis as Record<PropertyKey, unknown>)[providerSymbol] as {
        optimism: { bindView: (...args: unknown[]) => () => void };
      };
      const query = Object.assign(() => undefined, {
        key: "tasks",
        keyFor: (value: string) => `tasks:${value}`,
      });
      onCleanup(
        provider.optimism.bindView(
          query,
          () => [arg()],
          {},
          {
            dispatch,
            reportPredictionFault,
            reset,
            outcome: vi.fn(),
            base,
          },
        ),
      );
      const other = Object.assign(() => undefined, {
        key: "tasks",
        keyFor: (value: string) => `tasks:${value}`,
        querySiteId: "other-query-site",
      });
      onCleanup(
        provider.optimism.bindView(
          other,
          () => [arg()],
          {},
          {
            dispatch: otherDispatch,
            reportPredictionFault: vi.fn(),
            reset: vi.fn(),
            outcome: vi.fn(),
            base: vi.fn(),
          },
        ),
      );
    });
    const fire = (name: unknown) =>
      dispatchEvent!({
        actionProjectionId: "action",
        declarationSiteId: "action-site",
        serverReferenceId: "action-ref",
        correlationToken: "a".repeat(32),
        sequence: 1,
        args: ["a", name],
      });
    fire({ name: "Alice" });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(otherDispatch).not.toHaveBeenCalled();
    expect(dispatch.mock.calls[0]![0]).toMatchObject({
      token: "a".repeat(32),
      mapping: "mapping",
      operations: [{ op: "set", key: "item", fields: { name: "Alice" } }],
    });
    expect(
      Object.isFrozen((dispatch.mock.calls[0]![0] as { operations: unknown }).operations),
    ).toBe(true);
    fire({ wrong: "field" });
    expect(reportPredictionFault).toHaveBeenCalledWith({
      mapping: "mapping",
      operation: 0,
      reason: "missing-field",
      message: "optimistic argument path is absent",
    });
    expect(dispatch).toHaveBeenCalledOnce();
    setArgs("b");
    await Promise.resolve();
    expect(reset).toHaveBeenCalledOnce();
    expect(registrations).toHaveLength(4);
    const invokeBase = (registration: unknown, arg: string, value: number) => {
      const encoded = encodeTransportTuple([arg]);
      if (!encoded.ok) throw new Error("fixture cannot encode");
      const metadata = createQueryResponseMetadataV3({
        queryKey: `tasks:${arg}`,
        sourceServerReferenceId: "query-ref",
        encodedArguments: encoded.encoded,
        binding: `binding_${arg}`,
        head: { streamId: `scope:${arg}`, position: "1" },
        value,
        coverage: null,
      });
      if (metadata === undefined) throw new Error("fixture metadata cannot encode");
      (
        registration as {
          view: {
            acceptBase: (
              metadata: QueryResponseMetadataV3,
              value: number,
              roster: undefined,
            ) => void;
          };
        }
      ).view.acceptBase(metadata, value, undefined);
    };
    invokeBase(registrations[0], "a", 1);
    expect(base).not.toHaveBeenCalled();
    invokeBase(registrations[2], "b", 2);
    expect(base).toHaveBeenCalledOnce();
    fire({ name: "Alice" });
    expect(dispatch).toHaveBeenCalledOnce();
    const secondOwnerDispatch = vi.fn(() => true);
    let disposeSecondOwner!: () => void;
    createRoot((dispose) => {
      disposeSecondOwner = dispose;
      const provider = (globalThis as Record<PropertyKey, unknown>)[providerSymbol] as {
        optimism: { bindView: (...args: unknown[]) => () => void };
      };
      const query = Object.assign(() => undefined, {
        key: "tasks",
        keyFor: (value: string) => `tasks:${value}`,
      });
      onCleanup(
        provider.optimism.bindView(
          query,
          () => ["a"],
          {},
          {
            dispatch: secondOwnerDispatch,
            reportPredictionFault: vi.fn(),
            reset: vi.fn(),
            outcome: vi.fn(),
            base: vi.fn(),
          },
        ),
      );
    });
    disposeRoot();
    dispatchEvent!({
      actionProjectionId: "action",
      declarationSiteId: "action-site",
      serverReferenceId: "action-ref",
      correlationToken: "b".repeat(32),
      sequence: 2,
      args: ["a", { name: "Bob" }],
    });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(secondOwnerDispatch).toHaveBeenCalledOnce();
    disposeSecondOwner();
    stop();
  });

  it.each(["succeeded", "committed-query-failure"] as const)(
    "retains and retires navigation predictions through %s",
    async (settlement) => {
      (globalThis as Record<PropertyKey, unknown>)[providerSymbol] = Object.freeze({ revision: 1 });
      const T = "a".repeat(32),
        U = "b".repeat(32);
      const encoded = (args: readonly unknown[]) => {
        const result = encodeTransportTuple(args);
        if (!result.ok) throw new Error("fixture cannot encode");
        return result.encoded;
      };
      // Views register with the coordinator; the test delivers each paired base the way it would.
      const registered: Array<{
        args: readonly unknown[];
        view: { acceptBase: (...input: unknown[]) => void };
      }> = [];
      const refreshes = vi.fn();
      const coordinator = {
        managedQueryIdentity: (_query: unknown, args: readonly unknown[]) => ({
          queryId: COUNT.queryId,
          querySiteId: "count-site",
          encodedArguments: encoded(args),
          queryKey: `count:${String(args[0])}`,
        }),
        registerManagedView: (_query: unknown, args: readonly unknown[], view: never) => {
          const row = { args, view };
          registered.push(row);
          return () => {
            registered.splice(registered.indexOf(row), 1);
          };
        },
        managedRosterChanged: vi.fn(),
        requestManagedRefresh: refreshes,
      } as unknown as Parameters<typeof installGeneratedManagedOptimism>[0]["coordinator"];
      const records = new Map<
        string,
        { status: string; resolution?: string; committed?: { result: unknown } }
      >();
      let notify = (): void => undefined;
      let dispatchEvent!: (event: unknown) => void;
      const runtime = {
        installManagedDispatch(listener: (event: unknown) => void) {
          dispatchEvent = listener;
          return () => undefined;
        },
        managedActionLedger: {
          subscribe: (listener: () => void) => {
            notify = listener;
            return () => undefined;
          },
          recordForCorrelationToken: (token: string) => records.get(token),
        },
      } as unknown as Parameters<typeof installGeneratedManagedOptimism>[0]["runtime"];
      const identities = optimismIdentities(COUNT, [
        {
          revision: 1,
          mappingSiteId: "increment",
          actionSiteId: "action-site",
          actionProjectionId: "action",
          operationServerReferenceId: "action-ref",
          querySiteId: "count-site",
          queryServerReferenceId: "count-ref",
          queryArguments: [{ kind: "argument", index: 0, path: [] }],
          predictions: [{ op: "add", by: { kind: "argument", index: 1, path: [] } }],
          view: { kind: "number" },
        },
      ]);
      const stop = installGeneratedManagedOptimism({
        coordinator,
        runtime,
        identities: () => identities,
      });
      const count = Object.assign(() => undefined, {
        key: "count",
        keyFor: (id: string) => `count:${id}`,
      });
      const mount = (id: string) => {
        let view!: OptimisticScalarView;
        let dispose!: () => void;
        createRoot((stopRoot) => {
          dispose = stopRoot;
          view = createOptimisticView(count as never, () => [id] as never);
        });
        const registration = registered.at(-1)!;
        let position = 0;
        return {
          view,
          dispose,
          /** A paired base; `coverage` classifies the submissions its request carried. */
          base(value: number, coverage?: Readonly<Record<string, "covered" | "uncovered">>) {
            position += 1;
            const tokens = Object.keys(coverage ?? {});
            const result = encodeOperationResult(value);
            if (!result.ok) throw new Error("fixture cannot encode");
            registration.view.acceptBase(
              {
                sourceServerReferenceId: "count-ref",
                encodedArguments: encoded([id]),
                queryKey: `count:${id}`,
                head: { streamId: "s", position: String(position) },
                coverage:
                  coverage === undefined
                    ? null
                    : {
                        rows: tokens.map((token) => ({
                          token,
                          status: coverage[token],
                          encodedResult: result.encoded,
                        })),
                      },
              },
              value,
              coverage === undefined ? undefined : { rosterRevision: position, tokens },
            );
          },
        };
      };
      const drain = async () => {
        for (let i = 0; i < 4; i += 1) await Promise.resolve();
      };
      const submit = (token: string, id: string, by: number, sequence: number) => {
        records.set(token, { status: "pending" });
        dispatchEvent({
          actionProjectionId: "action",
          declarationSiteId: "action-site",
          serverReferenceId: "action-ref",
          correlationToken: token,
          sequence,
          args: [id, by],
        });
      };
      const layout = mount("p7");
      const leaf = mount("p7");
      layout.base(4);
      leaf.base(4);
      await drain();
      submit(T, "p7", 1, 1);
      await drain();
      expect([layout.view.value(), leaf.view.value()]).toEqual([5, 5]);

      // Navigation disposes the leaf; the shared layout keeps its outstanding prediction.
      leaf.dispose();
      await drain();
      expect(layout.view.value()).toBe(5);
      expect(layout.view.pending()).toHaveLength(1);

      // The new leaf's view folds T before its first base. A base whose request did not carry T
      // cannot certify it; one that did applies T exactly once, covered or not.
      const uncovered = mount("p7");
      uncovered.base(4);
      await drain();
      expect(() => uncovered.view.value()).toThrow();
      expect(refreshes).toHaveBeenCalled();
      uncovered.base(4, { [T]: "uncovered" });
      const covered = mount("p7");
      covered.base(5, { [T]: "covered" });
      await drain();
      expect([uncovered.view.value(), covered.view.value()]).toEqual([5, 5]);
      expect([uncovered.view.pending().length, covered.view.pending().length]).toEqual([1, 0]);

      // A failed client installation must not roll back a committed write. Its
      // existing and newly mounted views await a replacement paired base.
      records.set(
        T,
        settlement === "succeeded"
          ? { status: "succeeded" }
          : { status: "failed", committed: { result: 5 } },
      );
      refreshes.mockClear();
      notify();
      await drain();
      expect(layout.view.pending()).toMatchObject([{ status: "awaiting-data" }]);
      if (settlement === "committed-query-failure") expect(refreshes).toHaveBeenCalled();
      const afterSettlement = mount("p7");
      afterSettlement.base(4, { [T]: "uncovered" });
      await drain();
      expect(afterSettlement.view.value()).toBe(5);
      expect(afterSettlement.view.pending()).toMatchObject([{ status: "awaiting-data" }]);
      afterSettlement.base(5, { [T]: "covered" });
      layout.base(5, { [T]: "covered" });
      uncovered.base(5, { [T]: "covered" });
      await drain();
      expect([layout.view.value(), uncovered.view.value(), covered.view.value()]).toEqual([
        5, 5, 5,
      ]);
      expect(layout.view.pending()).toHaveLength(0);

      // A prediction whose only view departs leaves the display; its outcome still resolves.
      const only = mount("p8");
      only.base(10);
      await drain();
      submit(U, "p8", 2, 2);
      await drain();
      expect(only.view.value()).toBe(12);
      only.dispose();
      records.set(U, { status: "succeeded" });
      notify();
      await drain();
      const later = mount("p8");
      later.base(12);
      await drain();
      // No live view awaited U: the later view starts from committed data and shows it once.
      expect(later.view.value()).toBe(12);
      expect(later.view.pending()).toHaveLength(0);
      for (const view of [layout, uncovered, covered, afterSettlement, later]) {
        expect(view.view.pending()).toHaveLength(0);
        view.dispose();
      }
      stop();
    },
  );
});
