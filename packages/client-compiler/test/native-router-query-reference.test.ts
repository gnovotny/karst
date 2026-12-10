// @vitest-environment jsdom
import {
  _$onHydrationAdopt,
  createRouter,
  memoryHistory,
  query,
  revalidate,
} from "@solidjs/router";
import * as router from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createMemo,
  createOptimistic,
  createOptimisticStore,
  createProjection,
  createRoot,
  flush,
  onCleanup,
} from "solid-js";
import { createErrorBoundary, createLoadingBoundary } from "solid-js/internal";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { QueryRefreshEvent, SolidServerFunctionClientAdapter } from "@karst/client-runtime";
import { SubmissionLedger } from "@karst/client-runtime";
import { encodeTransportTuple, type InvocationId } from "@karst/server-operation";
import { createQueryResponseMetadataV3 } from "@karst/server-operation/query";
import { withLiveRefresh } from "../../karst/src/exports/reactive-data/live-refresh";

import * as solid from "solid-js";
import { createTransportQuery } from "@karst/server-operation";
import {
  ADMITTED_SERVER_OPERATION_BINDER,
  MANAGED_QUERY_READ_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
  type AdmittedServerOperationBinder,
} from "../../client-runtime/src/image-shared/module-execution";
import { emitRevision } from "../src/compile/emit-revision";
import {
  createAdmittedServerOperationRuntime,
  createGeneratedSolidServerReference,
} from "../../client-runtime/src/image/admitted-server-operation";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import {
  ClientExecutionError,
  containedFaultCause,
  DETERMINISTIC_READ_FAULT_CODES,
  failureDetail,
  isUnavailableReadFailure,
  managedReadSystemFault,
  markComponentCause,
} from "../../client-runtime/src/execution-error";
import { componentRenderDiagnostic } from "../../client-runtime/src/shared-client-adapter";
import { installClientExecutionErrorHandler } from "../../client-runtime/src/image/unhandled-error";
import type { LoaderDiagnostic } from "../../client-runtime/src/image/patch-loader";
import {
  anySlotFailing,
  clearFaults,
  clearSlotFailing,
  markSlotFailing,
  restoreClientFaults,
  snapshotClientFaults,
} from "../../client-runtime/src/image/faults";
import { LIVE_QUERY_PROVIDER_SYMBOL } from "../../client-runtime/src/image/live-query-refresh";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import * as web from "../../client-runtime/src/image/web-backend";
import { deriveProject } from "../../authoring/src/project-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import {
  nativeServerIdentitiesV1,
  nativeSolidDataOperationsOf,
  type NativeServerIdentitiesV1,
} from "@karst/atlas";
import { clientEcosystemBuilderFixture } from "../../authoring/test/fixtures";
import { installClientExecution } from "../../client-runtime/src/image/install";
import { createServerIdentityCell } from "../../client-runtime/src/image/server-identities";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import {
  installRouterRevalidate,
  beginManagedQuerySubscriberReplacement,
  beginNativeRouterQueryBindings,
  followManagedQueryServerSide,
  managedQueryReadBinderFor,
  noteRouterHydration,
  resetRouterHydrationForTest,
  captureManagedQueryView,
  nativeRouterQueryBinderFor,
  revalidateChangedNativeQuerySources,
  settleManagedQuerySingleFlight,
  type ManagedQueryAdmission,
  type ManagedQueryDelivery,
  type ManagedQueryRead,
} from "../../client-runtime/src/image/managed-query-read";

/** Each Router revalidation the managed reads ask for, in order. */
const routerReads: Array<string | string[] | undefined> = [];
/** The document's Router `revalidate`, recording each call. */
const recordedRevalidate = (key?: string | string[]) => {
  routerReads.push(key);
  revalidate(key);
};
installRouterRevalidate(recordedRevalidate, _$onHydrationAdopt);

const PLAN = Object.freeze({
  ownerSlot: "app.tsx#_$query_todos",
  querySiteId: "query-site-todos",
  queryId: "query-todos",
  sourceCallableKey: "key:load-todos",
  routerKey: "todos",
  arguments: Object.freeze({ elements: Object.freeze([{ kind: "string" as const }]) }),
  result: Object.freeze({ kind: "string" as const }),
});
/** PLAN's per-release identity: compiled code never names it, the release table does. */
const QUERY_VERSION = "query-todos-v1";
const SOURCE_REFERENCE_ID = "ref-load-todos";

type Source = (...args: readonly unknown[]) => unknown;
type Plan = Omit<typeof PLAN, "result"> & Pick<ManagedQueryAdmission, "result">;

/** A release table naming each plan's source reference and version. */
function identitiesOf(
  rows: readonly {
    readonly plan: Readonly<{ queryId: string; routerKey: string; sourceCallableKey: string }>;
    readonly queryVersion: string;
    readonly sourceServerReferenceId: string;
  }[] = [{ plan: PLAN, queryVersion: QUERY_VERSION, sourceServerReferenceId: SOURCE_REFERENCE_ID }],
): NativeServerIdentitiesV1 {
  return Object.freeze({
    revision: 2,
    callables: rows
      .map((row) => ({
        callableKey: row.plan.sourceCallableKey,
        serverReferenceId: row.sourceServerReferenceId,
      }))
      .sort((left, right) => (left.callableKey < right.callableKey ? -1 : 1)),
    actions: [],
    queries: rows
      .map((row) => ({
        queryId: row.plan.queryId,
        queryVersion: row.queryVersion,
        sourceServerReferenceId: row.sourceServerReferenceId,
        routerKey: row.plan.routerKey,
        declarationId: `${row.plan.queryId}:declaration`,
      }))
      .sort((left, right) => (left.queryId < right.queryId ? -1 : 1)),
    routes: [],
    optimisticMappings: [],
  });
}

function installed(source: Source, plan: Plan = PLAN) {
  const client = installClientExecution(undefined, {
    releaseImageId: "b3:test-image",
    identities: createServerIdentityCell(identitiesOf()),
  });
  const sourceBinder: AdmittedServerOperationBinder = (binding) => {
    if (
      binding === null ||
      typeof binding !== "object" ||
      (binding as { callableKey?: unknown }).callableKey !== plan.sourceCallableKey
    )
      throw new Error("unexpected source binding");
    return (...args) => Promise.resolve(source(...args));
  };
  let target: Source | undefined;
  const generatedSource = (value: string) => {
    if (target === undefined) throw new Error("unbound generated source");
    return target(value);
  };
  const publicQuery = query(generatedSource, plan.routerKey);
  target = nativeRouterQueryBinderFor(client, sourceBinder)(plan)(publicQuery);
  return { client, publicQuery };
}

/** Binds and opens one managed read of `plan` the way an emitted module does; call it under an owner. */
function openRead<Result>(
  client: ReturnType<typeof installClientExecution>,
  plan: Plan = PLAN,
  occurrence = "query-use-todos",
  delivery?: ManagedQueryDelivery,
): ManagedQueryRead<Result> {
  const target = Object.freeze({ queryId: plan.queryId });
  const [open] = managedQueryReadBinderFor(client)([
    {
      admission: { ...target, arguments: plan.arguments, result: plan.result },
      options: {
        owner: "app.tsx#Todos",
        occurrence,
        target,
        ...(delivery === undefined ? {} : { delivery }),
      },
    },
  ]);
  return open!() as ManagedQueryRead<Result>;
}

function mountedRead(
  client: ReturnType<typeof installClientExecution>,
  delivery?: {
    readonly settlement: "route-preload" | "active-key" | "ordinary-revalidation";
    readonly activeLeafRouteIds: readonly string[];
  },
  occurrence = "query-use-todos",
): { readonly read: ManagedQueryRead<string>; readonly dispose: () => void } {
  let read!: ManagedQueryRead<string>;
  const dispose = createRoot((disposeRoot) => {
    read = openRead<string>(client, PLAN, occurrence, delivery);
    return disposeRoot;
  });
  return { read, dispose };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  query.clear();
  document.body.replaceChildren();
});

describe("native Router query references", () => {
  test("retains the document Router callback and refuses a second instance", () => {
    expect(() => installRouterRevalidate(recordedRevalidate)).not.toThrow();
    expect(() => installRouterRevalidate(() => undefined)).toThrow(
      expect.objectContaining({
        code: "KST_QUERY_CAPABILITY_INVALID",
        params: { reason: "different-router-instance" },
      }),
    );
  });

  test("captures the exact active key, omits an ordinary-revalidation read and refuses an undelivered one", () => {
    const { client } = installed((value) => `ready:${String(value)}`);
    const active = mountedRead(client, {
      settlement: "active-key",
      activeLeafRouteIds: Object.freeze(["route-root"]),
    });
    try {
      expect(active.read("selected")).toBeInstanceOf(Promise);
      const captured = captureManagedQueryView(client, "route-root");
      expect(captured).toMatchObject({
        ok: true,
        leafRouteId: "route-root",
        entries: [
          {
            settlement: "active-key",
            queryUseSiteId: "query-use-todos",
            queryId: PLAN.queryId,
            queryVersion: QUERY_VERSION,
            snapshot: {
              versionId: QUERY_VERSION,
              arguments: ["selected"],
            },
          },
        ],
      });
      if (!captured.ok) throw new Error("active key must capture");
      expect(captured.entries[0]!.snapshot).not.toHaveProperty("scope");
    } finally {
      active.dispose();
      client.dispose();
    }

    // An ordinary-revalidation read refreshes through live refresh only: a write on its
    // page still captures the active view, without it.
    const page = installed((value) => `ready:${String(value)}`);
    const keyed = mountedRead(page.client, {
      settlement: "active-key",
      activeLeafRouteIds: Object.freeze(["route-root"]),
    });
    const ordinary = mountedRead(
      page.client,
      {
        settlement: "ordinary-revalidation",
        activeLeafRouteIds: Object.freeze([]),
      },
      "query-use-todos-ordinary",
    );
    try {
      expect(keyed.read("selected")).toBeInstanceOf(Promise);
      expect(ordinary.read("other")).toBeInstanceOf(Promise);
      const captured = captureManagedQueryView(page.client, "route-root");
      expect(captured).toMatchObject({
        ok: true,
        entries: [{ settlement: "active-key", queryUseSiteId: "query-use-todos" }],
      });
      expect(captured.ok && captured.entries).toHaveLength(1);
    } finally {
      ordinary.dispose();
      keyed.dispose();
      page.client.dispose();
    }

    const undelivered = installed((value) => `ready:${String(value)}`);
    const ineligible = mountedRead(undelivered.client);
    try {
      expect(ineligible.read("selected")).toBeInstanceOf(Promise);
      expect(captureManagedQueryView(undelivered.client, "route-root")).toEqual({
        ok: false,
        reason: "unclassified-active-read",
      });
    } finally {
      ineligible.dispose();
      undelivered.client.dispose();
    }
  });

  test("a late query result for a disposed leaf cannot recreate its owner or reach the new route's view", async () => {
    const pending = new Map<string, (value: string) => void>();
    const { client } = installed(
      (value) =>
        new Promise<string>((resolve) => {
          pending.set(String(value), resolve);
        }),
    );
    const delivery = (leaf: string) => ({
      settlement: "active-key" as const,
      activeLeafRouteIds: Object.freeze([leaf]),
    });
    const departed = mountedRead(client, delivery("route-tasks-7"));
    let current: ReturnType<typeof mountedRead> | undefined;
    try {
      expect(departed.read("7")).toBeInstanceOf(Promise);
      await settle();
      expect([...pending.keys()]).toEqual(["7"]);
      // Navigation disposes the leaf while its read is in flight, then mounts the new route's view.
      departed.dispose();
      current = mountedRead(client, delivery("route-tasks-8"));
      expect(current.read("8")).toBeInstanceOf(Promise);
      await settle();
      // The departed result arrives late.
      pending.get("7")!("stale:7");
      await settle();
      expect(departed.read.occurrence.state().status).not.toBe("ready");
      // Only the new route's read is active: the old owner was not recreated by its result.
      expect(captureManagedQueryView(client, "route-tasks-8")).toMatchObject({
        ok: true,
        entries: [{ snapshot: { arguments: ["8"] } }],
      });
      expect(captureManagedQueryView(client, "route-tasks-7")).toEqual({
        ok: false,
        reason: "inactive-route-read",
      });
      expect(current.read("8")).toBeInstanceOf(Promise);
      pending.get("8")!("fresh:8");
      await settle();
      expect(current.read("8")).toBe("fresh:8");
    } finally {
      current?.dispose();
      client.dispose();
    }
  });

  // A re-run reader keeps an entry only for the arguments it reads; a successor that a replacement
  // mounts takes the parked entry only for the same arguments.
  test("a reader whose arguments change reads the new key: by a signal, a navigation and a replacement", async () => {
    const requested: string[] = [];
    const { client } = installed((value) => {
      requested.push(String(value));
      return `ready:${String(value)}`;
    });
    const delivery = {
      settlement: "active-key" as const,
      activeLeafRouteIds: Object.freeze(["route-todos"]),
    };
    const shownKeys = () => {
      const capture = captureManagedQueryView(client, "route-todos");
      return capture.ok ? capture.entries.map((entry) => entry.snapshot.arguments) : capture;
    };
    const [suffix, setSuffix] = solid.createSignal("");
    let navigate!: ReturnType<typeof router.useNavigate>;
    const mounted: ReturnType<typeof mountedRead>[] = [];
    const Router = createRouter({
      history: memoryHistory("/todos/a"),
      routes: [
        {
          path: "/todos/:id",
          component: () => {
            navigate = router.useNavigate();
            const params = router.useParams<{ id: string }>();
            const read = mountedRead(client, delivery);
            mounted.push(read);
            const value = createMemo(() => read.read(`${params.id}${suffix()}`) as Promise<string>);
            return createLoadingBoundary(
              () => value(),
              () => "loading",
            ) as unknown as JSX.Element;
          },
        },
      ],
    });
    const host = document.createElement("div");
    document.body.append(host);
    let disposeView = render(() => Router({}), host);
    try {
      await vi.waitFor(() => expect(host.textContent).toBe("ready:a"));
      setSuffix("!");
      await vi.waitFor(() => expect(host.textContent).toBe("ready:a!"));
      navigate("/todos/b", { scroll: false });
      await vi.waitFor(() => expect(host.textContent).toBe("ready:b!"));
      expect(mounted).toHaveLength(1);
      expect(requested).toEqual(["a", "a!", "b!"]);
      expect(shownKeys()).toEqual([["b!"]]);

      // An in-place update re-runs the reader under a successor that reads another argument.
      const finish = beginManagedQuerySubscriberReplacement(client, ["app.tsx#Todos"]);
      disposeView();
      for (const read of mounted.splice(0)) read.dispose();
      const Successor = createRouter({
        history: memoryHistory(),
        routes: [
          {
            path: "/",
            component: () => {
              const read = mountedRead(client, delivery);
              mounted.push(read);
              const value = createMemo(() => read.read("c") as Promise<string>);
              return createLoadingBoundary(
                () => value(),
                () => "loading",
              ) as unknown as JSX.Element;
            },
          },
        ],
      });
      disposeView = render(() => Successor({}), host);
      flush();
      finish();
      await vi.waitFor(() => expect(host.textContent).toBe("ready:c"));
      expect(requested).toEqual(["a", "a!", "b!", "c"]);
      expect(shownKeys()).toEqual([["c"]]);
    } finally {
      disposeView();
      for (const read of mounted) read.dispose();
      host.remove();
      client.dispose();
    }
  });

  test("refuses a generated plan with extra authority before binding a source", () => {
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:test-image",
      identities: createServerIdentityCell(identitiesOf()),
    });
    let sourceBindings = 0;
    const publicQuery = query(async () => "ready", PLAN.routerKey);
    try {
      expect(() =>
        nativeRouterQueryBinderFor(client, () => {
          sourceBindings += 1;
          return async () => "ready";
        })({ ...PLAN, endpoint: "/hidden" })(publicQuery),
      ).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: expect.objectContaining({ reason: "malformed-admission" }),
        }),
      );
      expect(sourceBindings).toBe(0);
    } finally {
      client.dispose();
    }
  });

  test("reuses a public route-preload/navigation result for the managed producer", async () => {
    let requests = 0;
    const { client, publicQuery } = installed((value) => {
      requests += 1;
      return `ready:${String(value)}`;
    });
    try {
      await expect(publicQuery("a")).resolves.toBe("ready:a");
      const mounted = mountedRead(client);
      try {
        expect(mounted.read("a")).toBeInstanceOf(Promise);
        await settle();
        expect(mounted.read("a")).toBe("ready:a");
        expect(requests).toBe(1);
      } finally {
        mounted.dispose();
      }
    } finally {
      client.dispose();
    }
  });

  test("adopts one actual Router revalidation result and its checked failure", async () => {
    let response: () => string | Promise<string> = () => "ready:a";
    let sourceRequests = 0;
    const { client, publicQuery } = installed(() => {
      sourceRequests += 1;
      return response();
    });
    let mounted!: ReturnType<typeof mountedRead>;
    const observed = (): string | null => document.body.textContent;
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => {
            mounted = mountedRead(client);
            const value = createMemo(() => mounted.read("a") as Promise<string>);
            return createLoadingBoundary(
              () => value(),
              () => "loading",
            ) as unknown as JSX.Element;
          },
        },
      ],
    });
    const disposeObserver = render(() => Router({}), document.body);
    try {
      expect(observed()).toBe("loading");
      await vi.waitFor(() => expect(observed()).toBe("ready:a"));
      expect(sourceRequests).toBe(1);

      response = () => "ready:b";
      revalidate(publicQuery.key);
      await vi.waitFor(() => {
        expect(observed()).toBe("ready:b");
        expect(sourceRequests).toBe(2);
      });

      response = () => Promise.reject(new Error("refused revalidation"));
      revalidate(publicQuery.key);
      await vi.waitFor(() => {
        expect(observed()).toBe("ready:b");
        expect(mounted.read.occurrence.state()).toMatchObject({
          status: "stale",
          latest: "ready:b",
          error: { code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" },
        });
        expect(sourceRequests).toBe(3);
      });

      response = () => "ready:c";
      revalidate(publicQuery.key);
      await vi.waitFor(() => {
        expect(observed()).toBe("ready:c");
        expect(mounted.read.occurrence.state()).toMatchObject({
          status: "ready",
          latest: "ready:c",
          error: undefined,
        });
        expect(sourceRequests).toBe(4);
      });
    } finally {
      disposeObserver();
      mounted.dispose();
      client.dispose();
    }
  });

  test("post-commit recovery bypasses a tracked pre-commit Router promise even after another generation supersedes it", async () => {
    const requests: Array<(value: string) => void> = [];
    const { client, publicQuery } = installed(
      () => new Promise<string>((resolve) => requests.push(resolve)),
    );
    let mounted!: ReturnType<typeof mountedRead>;
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => {
            mounted = mountedRead(client);
            const value = createMemo(() => mounted.read("a") as Promise<string>);
            return createLoadingBoundary(
              () => value(),
              () => "loading",
            ) as unknown as JSX.Element;
          },
        },
      ],
    });
    const dispose = render(() => Router({}), document.body);
    try {
      expect(requests).toHaveLength(1);
      requests[0]!("before");
      await vi.waitFor(() => expect(document.body.textContent).toBe("before"));
      const captured = mounted.read.occurrence.captureSnapshotTarget()!;

      // A native refresh starts before the action commits and is still cached
      // and tracked when its old single-flight snapshot arrives.
      revalidate(publicQuery.key);
      await vi.waitFor(() => expect(requests).toHaveLength(2));
      const ledger = new SubmissionLedger({});
      const created = ledger.create({
        ownerId: "App",
        occurrenceId: "add",
        actionId: "tasks.add",
        instanceKey: { chain: ["app"] },
        decoderPin: "tasks.add.v1",
        args: ["new task"],
      });
      if (!created.accepted) throw new Error("submission refused");
      const invocationId = "inv:cached-query-recovery" as InvocationId;
      ledger.correlate(created.record.id, invocationId);
      expect(
        settleManagedQuerySingleFlight(client, {
          ledger,
          submissionId: created.record.id,
          invocationId,
          actionId: "tasks.add",
          result: "committed",
          snapshots: [{ target: captured, value: "action response" }],
        }).status,
      ).toBe("awaiting-query");
      expect(requests).toHaveLength(3);
      flush();
      // Ordinary refetch is coalesced while this recovery is in flight. A
      // second committed action can supersede it with another fresh request.
      expect(mounted.read.occurrence.refetch()).toBe(false);
      const second = ledger.create({
        ownerId: "App",
        occurrenceId: "add",
        actionId: "tasks.add",
        instanceKey: { chain: ["app"] },
        decoderPin: "tasks.add.v1",
        args: ["second task"],
      });
      if (!second.accepted) throw new Error("second submission refused");
      const secondInvocation = "inv:cached-query-recovery:second" as InvocationId;
      ledger.correlate(second.record.id, secondInvocation);
      expect(
        settleManagedQuerySingleFlight(client, {
          ledger,
          submissionId: second.record.id,
          invocationId: secondInvocation,
          actionId: "tasks.add",
          result: "second committed",
          snapshots: [{ target: captured, value: "second action response" }],
        }).status,
      ).toBe("awaiting-query");
      expect(requests).toHaveLength(4);
      requests[1]!("stale pre-commit");
      requests[2]!("superseded first recovery");
      await settle();
      flush();
      expect(ledger.record(created.record.id)?.status).toBe("pending");
      expect(document.body.textContent).toBe("before");
      expect(ledger.record(second.record.id)?.status).toBe("pending");
      requests[3]!("after commit");
      await vi.waitFor(() => {
        expect(ledger.record(created.record.id)).toMatchObject({
          status: "succeeded",
          result: "committed",
        });
        expect(ledger.record(second.record.id)).toMatchObject({
          status: "succeeded",
          result: "second committed",
        });
        expect(document.body.textContent).toBe("after commit");
      });
      expect(requests).toHaveLength(4);
    } finally {
      dispose();
      mounted.dispose();
      client.dispose();
    }
  });

  test("routes a synchronous public-query source error through the checked producer failure", async () => {
    const { client } = installed(() => {
      throw new Error("synchronous source failure");
    });
    const mounted = mountedRead(client);
    try {
      await expect(mounted.read("a")).rejects.toMatchObject({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      });
      expect(mounted.read.occurrence.state()).toMatchObject({ status: "failed" });
      // Router 2.0.0 never serves a rejected entry as fresh: the next read runs the source again.
      await expect(mounted.read("a")).rejects.toMatchObject({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        repair: expect.objectContaining({
          params: expect.objectContaining({ phase: "adapter", generation: 2 }),
        }),
      });
    } finally {
      mounted.dispose();
      client.dispose();
    }
  });

  test("keeps distinct public cache entries for distinct admitted arguments", async () => {
    const requested: unknown[] = [];
    const { client, publicQuery } = installed((value) => {
      requested.push(value);
      return String(value);
    });
    try {
      await expect(Promise.all([publicQuery("a"), publicQuery("b")])).resolves.toEqual(["a", "b"]);
      expect(requested).toEqual(["a", "b"]);
    } finally {
      client.dispose();
    }
  });

  test("returns one settling thenable for an initial read", async () => {
    let resolve!: (value: string) => void;
    const pending = new Promise<string>((done) => {
      resolve = done;
    });
    const { client } = installed(() => pending);
    const mounted = mountedRead(client);
    try {
      const suspended = mounted.read("a");
      expect(suspended).toBeInstanceOf(Promise);
      expect(mounted.read("a")).toBe(suspended);
      resolve("ready:a");
      await expect(suspended as Promise<string>).resolves.toBe("ready:a");
      expect(mounted.read("a")).toBe("ready:a");
    } finally {
      mounted.dispose();
      client.dispose();
    }
  });

  // Solid replays a hydrated memo under `subFetch` (solid-kernel client/hydration.ts), which
  // swaps the global `Promise` for an inert mock whose `then` never calls back, while the Router
  // serves the server's value from its cache. A managed read first opened there must still
  // settle with that value once the swap ends.
  test("a first read under the hydration Promise swap still settles and becomes ready", async () => {
    class MockPromise {
      then() {
        return new MockPromise();
      }
      catch() {
        return new MockPromise();
      }
      finally() {
        return new MockPromise();
      }
      static resolve() {
        return new MockPromise();
      }
      static reject() {
        return new MockPromise();
      }
    }
    let requests = 0;
    const { client, publicQuery } = installed((value) => {
      requests += 1;
      return `ready:${String(value)}`;
    });
    const RealPromise = Promise;
    try {
      await expect(publicQuery("a")).resolves.toBe("ready:a");
      const mounted = mountedRead(client);
      try {
        let suspended: unknown;
        globalThis.Promise = MockPromise as unknown as PromiseConstructor;
        try {
          suspended = mounted.read("a");
        } finally {
          globalThis.Promise = RealPromise;
        }
        expect(suspended).toBeInstanceOf(RealPromise);
        await expect(suspended as Promise<string>).resolves.toBe("ready:a");
        expect(mounted.read("a")).toBe("ready:a");
        expect(requests).toBe(1);
      } finally {
        mounted.dispose();
      }
    } finally {
      globalThis.Promise = RealPromise;
      client.dispose();
    }
  });

  test("refuses arguments outside the admitted contract with the coded argument refusal", () => {
    let requests = 0;
    const { client } = installed(() => {
      requests += 1;
      return "ready";
    });
    const mounted = mountedRead(client);
    try {
      for (const args of [[42], [undefined], [], ["a", "extra"]]) {
        expect(() => mounted.read(...args)).toThrow(
          expect.objectContaining({
            code: "KST_SERVER_OPERATION_INPUT_REFUSED",
            fault: "user",
            repairId: "correct-server-operation-input",
            params: expect.objectContaining({
              reason: expect.any(String),
              queryId: PLAN.queryId,
            }),
          }),
        );
      }
      expect(requests).toBe(0);
      // A component that contains the refusal names it, its reason and its query as the cause.
      const refusal = (() => {
        try {
          void mounted.read(42);
        } catch (error) {
          return error;
        }
      })();
      expect(componentRenderDiagnostic("src/board.tsx#Board", refusal).params).toEqual({
        slot: "src/board.tsx#Board",
        causeCode: "KST_SERVER_OPERATION_INPUT_REFUSED",
        causeMessage: expect.stringMatching(
          /^managed Router query arguments refused: \S+ .*queryId=query-todos/,
        ),
      });
    } finally {
      mounted.dispose();
      client.dispose();
    }
  });

  test("names a runtime fault the adapter refused on, and never an authored error's own code", async () => {
    const refused = async (failure: Error): Promise<unknown> => {
      const { client } = installed(() => {
        throw failure;
      });
      const mounted = mountedRead(client);
      try {
        await mounted.read("a");
        return undefined;
      } catch (error) {
        return error;
      } finally {
        mounted.dispose();
        client.dispose();
      }
    };
    const runtime = await refused(
      new ClientExecutionError("KST_SERVER_TRANSPORT_UNAVAILABLE", "pre-accept refusal", "system"),
    );
    expect(runtime).toMatchObject({
      code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      repair: {
        params: {
          phase: "adapter",
          causeCode: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          causeMessage: "pre-accept refusal",
          causeFault: "system",
        },
      },
    });
    expect(containedFaultCause(runtime)).toEqual({
      causeCode: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      causeMessage: "pre-accept refusal",
    });
    // A host or protocol refusal: the component reports that system fault with its own repair,
    // and it is not a load failure a retry clears.
    expect(isUnavailableReadFailure(runtime)).toBe(false);
    expect(managedReadSystemFault(runtime, "src/board.tsx#Board")).toMatchObject({
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
      repairId: "retry-after",
      params: { slot: "src/board.tsx#Board", causeMessage: "pre-accept refusal" },
    });
    query.clear();
    const lost = await refused(
      new ClientExecutionError("KST_SERVER_OPERATION_OUTCOME_UNKNOWN", "answer lost", "system"),
    );
    // No answer: the server could not be reached, a load failure (`isUnavailableReadFailure`).
    expect(isUnavailableReadFailure(lost)).toBe(true);
    expect(managedReadSystemFault(lost, "s")).toMatchObject({
      code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      repairId: "report-system-fault",
      params: { slot: "s", causeMessage: "answer lost" },
    });
    query.clear();
    // Another transient system cause (a retry or the next revision can clear it) stays the
    // component's own failure with the cause.
    for (const code of [
      "KST_IMAGE_TRANSITION_PENDING",
      "KST_ACCOUNT_STORE_UNAVAILABLE",
      "KST_DATABASE_EXECUTION_FAILED",
    ]) {
      const transient = await refused(new ClientExecutionError(code, "transient", "system"));
      expect(transient, code).toMatchObject({ repair: { params: { causeFault: "system" } } });
      expect(managedReadSystemFault(transient, "s"), code).toBeUndefined();
      expect(isUnavailableReadFailure(transient), code).toBe(false);
      query.clear();
    }
    expect([...DETERMINISTIC_READ_FAULT_CODES]).toEqual(["KST_QUERY_HOST_AUTHORITY_FAILED"]);
    // The host's refusal of a key no producer derives (BUGS #1615), as the server function client
    // throws it (`throwCoded`): unmarked, so its message names no params.
    const unmatched = await refused(
      new ClientExecutionError(
        "KST_QUERY_HOST_AUTHORITY_FAILED",
        "managed query key matches no admitted producer",
        "system",
        { reason: "query-producer-missing" },
        "report-system-fault",
      ),
    );
    expect(managedReadSystemFault(unmatched, "src/board.tsx#Board")).toMatchObject({
      code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      fault: "system",
      repairId: "report-system-fault",
      params: {
        slot: "src/board.tsx#Board",
        phase: "adapter",
        causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
        causeMessage: "managed query key matches no admitted producer",
      },
    });
    expect(managedReadSystemFault({ ...(unmatched as object) }, "s")).toBeUndefined();
    query.clear();
    // A server function's coded answer, as `throwFault` raises it: the reading component's
    // KST_AUTHORED_CODE_FAILED names its code and message in place of the invariant's fixed text.
    const answered = await refused(
      markComponentCause(
        new ClientExecutionError(
          "KST_UNCAUGHT_THROW",
          "Error: stats exploded on purpose",
          "user",
          { add: [], remove: [] },
          "inspect-thrown-value",
        ),
      ),
    );
    expect(componentRenderDiagnostic("src/board.tsx#Board", answered).params).toEqual({
      slot: "src/board.tsx#Board",
      causeCode: "KST_UNCAUGHT_THROW",
      causeMessage: "Error: stats exploded on purpose",
    });
    expect(answered).toMatchObject({ repair: { params: { causeFault: "user" } } });
    expect(managedReadSystemFault(answered, "src/board.tsx#Board")).toBeUndefined();
    query.clear();
    // A user-fault answer (here the refusal of an authored filter) fails the read as that user
    // fault, by its own code, message and repair, not as the system
    // KST_QUERY_PRODUCER_INVARIANT_BROKEN: whatever prints the failure (an `Errored` that drops it
    // logs it to the console) names the authored cause (BACKLOG #1353, luna todo #39).
    const invalidFilter = await refused(
      markComponentCause(
        new ClientExecutionError(
          "KST_COLLECTION_OPERATION_INVALID",
          "KST_COLLECTION_OPERATION_INVALID: invalid-filter",
          "user",
          { reason: "invalid-filter", operation: "find", path: "filters" },
          "correct-collection-operation",
        ),
      ),
    );
    expect(invalidFilter).toEqual({
      code: "KST_COLLECTION_OPERATION_INVALID",
      fault: "user",
      message: "KST_COLLECTION_OPERATION_INVALID: invalid-filter operation=find path=filters",
      retryable: true,
      repair: {
        id: "correct-collection-operation",
        params: {
          phase: "adapter",
          generation: expect.any(Number),
          causeCode: "KST_COLLECTION_OPERATION_INVALID",
          causeMessage: "invalid-filter operation=find path=filters",
          causeFault: "user",
        },
      },
    });
    expect(failureDetail(invalidFilter)).toBe(
      "KST_COLLECTION_OPERATION_INVALID: invalid-filter operation=find path=filters",
    );
    expect(componentRenderDiagnostic("src/list.tsx#List", invalidFilter).params).toEqual({
      slot: "src/list.tsx#List",
      causeCode: "KST_COLLECTION_OPERATION_INVALID",
      causeMessage: "invalid-filter operation=find path=filters",
    });
    expect(managedReadSystemFault(invalidFilter, "src/list.tsx#List")).toBeUndefined();
    query.clear();
    // The message the page received, less only the `CODE: ` the constructor adds. A text equal to
    // the code (an untyped user fault's) has none; `CODE:x` was kept whole by the constructor;
    // `CODE: x` reads as the constructor's prefix on `x`; another code's prefix is the author's.
    for (const [text, causeMessage] of [
      ["KST_UNCAUGHT_THROW", undefined],
      ["KST_UNCAUGHT_THROW:x", "KST_UNCAUGHT_THROW:x"],
      ["KST_UNCAUGHT_THROW: x", "x"],
      ["KST_SERVER_TRANSPORT_UNAVAILABLE: x", "KST_SERVER_TRANSPORT_UNAVAILABLE: x"],
    ] as const) {
      const cause = await refused(
        new ClientExecutionError("KST_UNCAUGHT_THROW", text, "user", {}, "x"),
      );
      expect(containedFaultCause(cause), text).toEqual({
        causeCode: "KST_UNCAUGHT_THROW",
        ...(causeMessage === undefined ? {} : { causeMessage }),
      });
      query.clear();
    }
    // A marked answer's repair params follow its message; with only the code, they are all of it.
    const typed = await refused(
      markComponentCause(
        new ClientExecutionError(
          "KST_REQUIRED_FIELD_MISSING",
          "KST_REQUIRED_FIELD_MISSING",
          "user",
          { entity: "Item", field: "name" },
          "x",
        ),
      ),
    );
    expect(containedFaultCause(typed)).toEqual({
      causeCode: "KST_REQUIRED_FIELD_MISSING",
      causeMessage: "entity=Item field=name",
    });
    query.clear();
    // An unmarked runtime fault names its code and message alone, never its params.
    const unmarked = await refused(
      new ClientExecutionError(
        "KST_SERVER_TRANSPORT_UNAVAILABLE",
        "KST_SERVER_TRANSPORT_UNAVAILABLE",
        "system",
        { phase: "pre-accept" },
      ),
    );
    expect(containedFaultCause(unmarked)).toEqual({
      causeCode: "KST_SERVER_TRANSPORT_UNAVAILABLE",
    });
    query.clear();
    // A refusal on no runtime fault, and a copy no managed read threw, name no cause.
    const { client: invalid } = installed(() => 42);
    const invalidRead = mountedRead(invalid);
    try {
      const rejection = await Promise.resolve(invalidRead.read("a")).catch(
        (error: unknown) => error,
      );
      expect(rejection).toMatchObject({ code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN" });
      expect(containedFaultCause(rejection)).toBeUndefined();
      expect(componentRenderDiagnostic("s", rejection).params).toEqual({
        slot: "s",
        causeMessage: "authoritative query producer invariant",
      });
    } finally {
      invalidRead.dispose();
      invalid.dispose();
    }
    expect(containedFaultCause({ ...(answered as object) })).toBeUndefined();
    query.clear();
    const authored = (await refused(
      Object.assign(new Error("authored"), { code: "KST_SERVER_TRANSPORT_UNAVAILABLE" }),
    )) as { repair: { params: object } };
    expect(authored.repair.params).not.toHaveProperty("causeCode");
    query.clear();
    // Authored code can reach the constructor: the value is bounded, not trusted.
    const forged = (await refused(
      new ClientExecutionError("x".repeat(100_000), "forged", "system"),
    )) as { repair: { params: object } };
    expect(forged.repair.params).not.toHaveProperty("causeCode");
  });

  test("refuses a malformed resolved public-query value", async () => {
    const { client } = installed(() => 42);
    const mounted = mountedRead(client);
    try {
      await expect(mounted.read("a")).rejects.toMatchObject({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
      });
      expect(() => mounted.read("a")).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          repair: expect.objectContaining({
            params: expect.objectContaining({ phase: "adapter" }),
          }),
        }),
      );
    } finally {
      mounted.dispose();
      client.dispose();
    }
  });

  test("refuses correlation to a different public Router query key", () => {
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:test-image",
      identities: createServerIdentityCell(identitiesOf()),
    });
    const publicQuery = query(async () => "ready", "other-key");
    try {
      expect(() =>
        nativeRouterQueryBinderFor(client, () => async () => "ready")(PLAN)(publicQuery),
      ).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: expect.objectContaining({ reason: "malformed-native-query" }),
        }),
      );
    } finally {
      client.dispose();
    }
  });

  test("a generated source loses authority with its client image capability", async () => {
    let requests = 0;
    const { client, publicQuery } = installed(() => {
      requests += 1;
      return "ready";
    });
    client.dispose();
    await expect(publicQuery("late")).rejects.toMatchObject({
      code: "KST_QUERY_CAPABILITY_INVALID",
      params: expect.objectContaining({ reason: "missing-capability" }),
    });
    expect(requests).toBe(0);
  });

  test("an aborted successor cannot replace the predecessor query adapter", async () => {
    const requested: string[] = [];
    const { client, publicQuery: predecessorQuery } = installed((value) => {
      requested.push(`old:${String(value)}`);
      return `old:${String(value)}`;
    });
    let successorSource!: Source;
    const successorQuery = query((value: string) => successorSource(value), PLAN.routerKey);
    const transaction = beginNativeRouterQueryBindings(
      client,
      () => async (value) => {
        requested.push(`new:${String(value)}`);
        return `new:${String(value)}`;
      },
      "b3:test-image",
      "b3:successor-image",
      new Set([PLAN.ownerSlot]),
    );
    successorSource = transaction.binderFor(PLAN.ownerSlot)(PLAN)(successorQuery);
    try {
      await expect(successorQuery("before-commit")).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
      });
      await expect(predecessorQuery("still-live")).resolves.toBe("old:still-live");
      transaction.abort();
      await expect(predecessorQuery("after-abort-old")).resolves.toBe("old:after-abort-old");
      await expect(successorQuery("after-abort-new")).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
      });
      expect(requested).toEqual(["old:still-live", "old:after-abort-old"]);
    } finally {
      client.dispose();
    }
  });

  test("a committed successor installs its query adapter and revokes the replaced source", async () => {
    const requested: string[] = [];
    const { client, publicQuery: predecessorQuery } = installed((value) => {
      requested.push(`old:${String(value)}`);
      return `old:${String(value)}`;
    });
    let successorSource!: Source;
    const successorQuery = query((value: string) => successorSource(value), PLAN.routerKey);
    const transaction = beginNativeRouterQueryBindings(
      client,
      () => async (value) => {
        requested.push(`new:${String(value)}`);
        return `new:${String(value)}`;
      },
      "b3:test-image",
      "b3:successor-image",
      new Set([PLAN.ownerSlot]),
    );
    successorSource = transaction.binderFor(PLAN.ownerSlot)(PLAN)(successorQuery);
    transaction.commit();
    try {
      await expect(predecessorQuery("revoked")).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
      });
      await expect(successorQuery("installed")).resolves.toBe("new:installed");
      const mounted = mountedRead(client);
      try {
        expect(mounted.read("managed")).toBeInstanceOf(Promise);
        await settle();
        expect(mounted.read("managed")).toBe("new:managed");
      } finally {
        mounted.dispose();
      }
      expect(requested).toEqual(["new:installed", "new:managed"]);
    } finally {
      client.dispose();
    }
  });

  test("a query whose declaration moved to another module installs in the new slot", async () => {
    // A page moved into its folder as the index keeps its declaration, and so its query id; only
    // the owner slot changes, and the successor removes the old one.
    const { client, publicQuery: predecessorQuery } = installed((value) => `old:${String(value)}`);
    const moved = { ...PLAN, ownerSlot: "routes/index.tsx#_$query_todos" };
    let successorSource!: Source;
    const successorQuery = query((value: string) => successorSource(value), PLAN.routerKey);
    const transaction = beginNativeRouterQueryBindings(
      client,
      () => async (value) => `new:${String(value)}`,
      "b3:test-image",
      "b3:successor-image",
      new Set([PLAN.ownerSlot, moved.ownerSlot]),
    );
    successorSource = transaction.binderFor(moved.ownerSlot)(moved)(successorQuery);
    transaction.commit();
    try {
      await expect(predecessorQuery("revoked")).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
      });
      await expect(successorQuery("installed")).resolves.toBe("new:installed");
      // A slot the successor keeps still holds its query: a second module declaring it refuses.
      const kept = beginNativeRouterQueryBindings(
        client,
        () => async () => "unused",
        "b3:successor-image",
        "b3:third-image",
        new Set([PLAN.ownerSlot]),
      );
      expect(() => kept.binderFor(PLAN.ownerSlot)(PLAN)).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: expect.objectContaining({ reason: "native-query-correlation-mismatch" }),
        }),
      );
      kept.abort();
    } finally {
      client.dispose();
    }
  });

  test("a re-landed old slot that still declares a moved query's id refuses beside the new slot", () => {
    // Both modules declaring one query id: the transaction binds one plan per id, so the second
    // owner refuses whichever slot binds first.
    const { client } = installed((value) => `old:${String(value)}`);
    const moved = { ...PLAN, ownerSlot: "routes/index.tsx#_$query_todos" };
    try {
      for (const [first, second] of [
        [moved, PLAN],
        [PLAN, moved],
      ] as const) {
        const transaction = beginNativeRouterQueryBindings(
          client,
          () => async () => "unused",
          "b3:test-image",
          "b3:successor-image",
          new Set([PLAN.ownerSlot, moved.ownerSlot]),
        );
        transaction.binderFor(first.ownerSlot)(first);
        expect(() => transaction.binderFor(second.ownerSlot)(second)).toThrow(
          expect.objectContaining({
            code: "KST_QUERY_CAPABILITY_INVALID",
            params: expect.objectContaining({ reason: "native-query-correlation-mismatch" }),
          }),
        );
        transaction.abort();
      }
    } finally {
      client.dispose();
    }
  });

  test("a lazy successor first correlates after commit and an untouched later patch", async () => {
    const { client, publicQuery: predecessorQuery } = installed((value) => `old:${String(value)}`);
    const changed = beginNativeRouterQueryBindings(
      client,
      () => async (value) => `new:${String(value)}`,
      "b3:test-image",
      "b3:successor-image",
      new Set([PLAN.ownerSlot]),
    );
    const correlate = changed.binderFor(PLAN.ownerSlot)(PLAN);
    expect(changed.touchedSlots).toEqual(new Set([PLAN.ownerSlot]));
    changed.commit();
    const mounted = mountedRead(client);
    try {
      expect(() => mounted.read("pending")).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: expect.objectContaining({ reason: "missing-native-query-adapter" }),
        }),
      );
      const unchanged = beginNativeRouterQueryBindings(
        client,
        () => async () => "unused",
        "b3:successor-image",
        "b3:third-image",
        new Set(),
      );
      unchanged.commit();
      let source!: Source;
      const publicQuery = query((value: string) => source(value), PLAN.routerKey);
      source = correlate(publicQuery);
      await expect(predecessorQuery("revoked")).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
      });
      await expect(publicQuery("late")).resolves.toBe("new:late");
      expect(correlate(publicQuery)).toBeTypeOf("function");
      const differentQuery = query(async () => "wrong", PLAN.routerKey);
      expect(() => correlate(differentQuery)).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: expect.objectContaining({ reason: "native-query-correlation-mismatch" }),
        }),
      );
    } finally {
      mounted.dispose();
      client.dispose();
    }
  });

  test("aborted and removed lazy callbacks cannot correlate a public query", () => {
    const { client } = installed(() => "old");
    try {
      const aborted = beginNativeRouterQueryBindings(
        client,
        () => async () => "aborted",
        "b3:test-image",
        "b3:aborted-image",
        new Set([PLAN.ownerSlot]),
      );
      const abandoned = aborted.binderFor(PLAN.ownerSlot)(PLAN);
      aborted.abort();
      expect(() => abandoned(query(async () => "wrong", PLAN.routerKey))).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: expect.objectContaining({ reason: "closed-native-query-transaction" }),
        }),
      );

      const changed = beginNativeRouterQueryBindings(
        client,
        () => async () => "changed",
        "b3:test-image",
        "b3:successor-image",
        new Set([PLAN.ownerSlot]),
      );
      const removedLater = changed.binderFor(PLAN.ownerSlot)(PLAN);
      changed.commit();
      beginNativeRouterQueryBindings(
        client,
        () => async () => "unused",
        "b3:successor-image",
        "b3:third-image",
        new Set([PLAN.ownerSlot]),
      ).commit();
      expect(() => removedLater(query(async () => "wrong", PLAN.routerKey))).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: expect.objectContaining({ reason: "missing-capability" }),
        }),
      );
    } finally {
      client.dispose();
    }
  });

  test("a pending adapter enrolls live refresh only after its exact late correlation", () => {
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:test-image",
      identities: createServerIdentityCell(identitiesOf()),
      refresh: {
        open: () => ({
          dispose() {
            /* no request is made */
          },
        }),
      },
      invocation: {
        async acceptServerReference() {
          throw new Error("unexpected invocation");
        },
        installSolidServerFunctionClient() {
          return () => undefined;
        },
      },
    });
    const transaction = beginNativeRouterQueryBindings(
      client,
      () => async () => "ready",
      "b3:test-image",
      "b3:successor-image",
      new Set([PLAN.ownerSlot]),
    );
    const correlate = transaction.binderFor(PLAN.ownerSlot)(PLAN);
    const inner = query(async (_value: string) => "ready", PLAN.routerKey);
    const publicQuery = Object.assign((value: string) => inner(value), {
      key: inner.key,
      keyFor: inner.keyFor,
    });
    Object.defineProperty(publicQuery, Symbol.for("karst.reactive-data.refresh-source.v1"), {
      configurable: false,
      enumerable: false,
      writable: false,
      value: inner,
    });
    const provider = (globalThis as Record<PropertyKey, unknown>)[
      Symbol.for("karst.reactive-data.provider.v1")
    ] as {
      refresh: {
        subscribe: (
          queryRef: typeof inner,
          args: readonly unknown[],
          onRefresh: () => void,
        ) => (() => void) | null;
      };
    };
    try {
      transaction.commit();
      expect(provider.refresh.subscribe(inner, ["a"], () => undefined)).toBeNull();
      correlate(publicQuery);
      const unsubscribe = provider.refresh.subscribe(inner, ["a"], () => undefined);
      expect(unsubscribe).toBeTypeOf("function");
      unsubscribe?.();
    } finally {
      client.dispose();
    }
  });

  test("a module scope first read inside a component keeps its query through a later direct read", async () => {
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:test-image",
      identities: createServerIdentityCell(identitiesOf()),
    });
    const scopeSlot = "app.tsx#<module-scope>";
    const parentSlot = "app.tsx#Parent";
    const scopePlan = Object.freeze({ ...PLAN, ownerSlot: scopeSlot });
    const correlate = nativeRouterQueryBinderFor(
      client,
      () => async (value) => `ready:${String(value)}`,
    )(scopePlan);
    let constructions = 0;
    let cleanups = 0;
    client._$define(scopeSlot, () => {
      constructions += 1;
      onCleanup(() => {
        cleanups += 1;
      });
      let source!: Source;
      const publicQuery = query((value: string) => source(value), PLAN.routerKey);
      source = correlate(publicQuery);
      return { publicQuery };
    });
    type ScopedQuery = ((value: string) => Promise<string>) & { readonly key: string };
    const readScope = () =>
      (client._$ref(scopeSlot)({}) as () => unknown)() as {
        publicQuery: ScopedQuery;
      };
    let first!: ScopedQuery;
    client._$define(parentSlot, () => {
      first = readScope().publicQuery;
      return null;
    });
    const disposeParent = createRoot((dispose) => {
      (client._$ref(parentSlot)({}) as () => unknown)();
      return dispose;
    });
    try {
      disposeParent();
      const second = readScope().publicQuery;
      expect(second).toBe(first);
      await settle();
      flush();
      const third = readScope().publicQuery;
      expect(third).toBe(first);
      expect(constructions).toBe(1);
    } finally {
      disposeParent();
      client.dispose();
    }
    expect(cleanups).toBe(1);
  });

  test("a failed structural reveal restores the exact predecessor query factory", async () => {
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:test-image",
      identities: createServerIdentityCell(identitiesOf()),
    });
    const scopeSlot = "app.tsx#<module-scope>";
    const failingSlot = "app.tsx#Sibling";
    const plan = Object.freeze({ ...PLAN, ownerSlot: scopeSlot });
    const correlateOld = nativeRouterQueryBinderFor(client, () => async () => "old")(plan);
    let predecessorConstructions = 0;
    let predecessorBodyRuns = 0;
    let predecessorSource!: Source;
    let cachedPredecessorQuery: ReturnType<typeof query> | undefined;
    const predecessorBody = () => {
      predecessorBodyRuns += 1;
      const publicQuery = (cachedPredecessorQuery ??= (() => {
        predecessorConstructions += 1;
        return query((value: string) => predecessorSource(value), PLAN.routerKey);
      })());
      predecessorSource = correlateOld(publicQuery);
      return { publicQuery };
    };
    client._$define(scopeSlot, predecessorBody);
    client._$define(failingSlot, () => "sibling");
    const disposeSibling = createRoot((dispose) => {
      (client._$ref(failingSlot)({}) as () => unknown)();
      return dispose;
    });
    const readScope = () =>
      (client._$ref(scopeSlot)({}) as () => unknown)() as {
        publicQuery: ((value: string) => Promise<string>) & { readonly key: string };
      };
    const predecessorQuery = readScope().publicQuery;
    const native = beginNativeRouterQueryBindings(
      client,
      () => async () => "new",
      "b3:test-image",
      "b3:successor-image",
      new Set([scopeSlot]),
    );
    const correlateNew = native.binderFor(scopeSlot)(plan);
    const patch = beginPatch(
      { write: [scopeSlot, failingSlot], add: [], remove: [] },
      {
        store: client,
        mode: "prepare",
        report: () => undefined,
        onRevealFailure: () => native.abort(),
      },
    );
    patch.land(scopeSlot, () => {
      let source!: Source;
      const publicQuery = query((value: string) => source(value), PLAN.routerKey);
      source = correlateNew(publicQuery);
      return { publicQuery };
    });
    patch.land(failingSlot, () => {
      throw new Error("forced later reveal failure");
    });
    await patch.settled;
    try {
      native.commit();
      expect(() => patch.commit()).toThrow();
      native.abort();
      patch.abort();
      const restored = readScope().publicQuery;
      expect(restored).toBe(predecessorQuery);
      expect(predecessorConstructions).toBe(1);
      expect(predecessorBodyRuns).toBeGreaterThan(1);
    } finally {
      disposeSibling();
      client.dispose();
    }
  });

  test("a retained managed read consumes the replacement adapter's first source revision", async () => {
    let predecessorResponse = "old:a";
    const { client, publicQuery: predecessorQuery } = installed(() => predecessorResponse);
    const mounted = mountedRead(client);
    try {
      await expect(predecessorQuery("a")).resolves.toBe("old:a");
      expect(mounted.read("a")).toBeInstanceOf(Promise);
      await settle();
      expect(mounted.read("a")).toBe("old:a");

      predecessorResponse = "old:b";
      revalidate(predecessorQuery.key);
      await settle();
      await settle();
      expect(mounted.read("a")).toBe("old:a");
      await settle();
      expect(mounted.read("a")).toBe("old:b");

      let successorSource!: Source;
      const successorQuery = query((value: string) => successorSource(value), PLAN.routerKey);
      const transaction = beginNativeRouterQueryBindings(
        client,
        () => async (value) => `new:${String(value)}`,
        "b3:test-image",
        "b3:successor-image",
        new Set([PLAN.ownerSlot]),
      );
      successorSource = transaction.binderFor(PLAN.ownerSlot)(PLAN)(successorQuery);
      transaction.commit();

      revalidate(successorQuery.key);
      await settle();
      await settle();
      await expect(successorQuery("a")).resolves.toBe("new:a");
      expect(mounted.read("a")).toBe("old:b");
      await settle();
      expect(mounted.read("a")).toBe("new:a");
    } finally {
      mounted.dispose();
      client.dispose();
    }
  });

  test("a successor with no query delta retags the retained adapter", async () => {
    const { client, publicQuery } = installed((value) => `retained:${String(value)}`);
    const transaction = beginNativeRouterQueryBindings(
      client,
      () => async () => "unused",
      "b3:test-image",
      "b3:successor-image",
      new Set(),
    );
    transaction.commit();
    try {
      await expect(publicQuery("after-patch")).resolves.toBe("retained:after-patch");
      transaction.abort();
      await expect(publicQuery("after-rollback")).resolves.toBe("retained:after-rollback");
    } finally {
      client.dispose();
    }
  });

  test("a changed query remains callable across a later unchanged-image commit", async () => {
    const { client, publicQuery: predecessorQuery } = installed((value) => `old:${String(value)}`);
    let successorSource!: Source;
    const successorQuery = query((value: string) => successorSource(value), PLAN.routerKey);
    const changed = beginNativeRouterQueryBindings(
      client,
      () => async (value) => `new:${String(value)}`,
      "b3:test-image",
      "b3:successor-image",
      new Set([PLAN.ownerSlot]),
    );
    successorSource = changed.binderFor(PLAN.ownerSlot)(PLAN)(successorQuery);
    changed.commit();
    const unchanged = beginNativeRouterQueryBindings(
      client,
      () => async () => "unused",
      "b3:successor-image",
      "b3:third-image",
      new Set(),
    );
    unchanged.commit();
    try {
      await expect(predecessorQuery("revoked-a")).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
      });
      await expect(successorQuery("retained-b")).resolves.toBe("new:retained-b");
    } finally {
      client.dispose();
    }
  });

  test("a removed query loses authority and abort restores only the predecessor", async () => {
    const { client, publicQuery } = installed((value) => `old:${String(value)}`);
    const removed = beginNativeRouterQueryBindings(
      client,
      () => async () => "unused",
      "b3:test-image",
      "b3:successor-image",
      new Set([PLAN.ownerSlot]),
    );
    removed.commit();
    try {
      await expect(publicQuery("removed")).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
      });
      removed.abort();
      await expect(publicQuery("restored")).resolves.toBe("old:restored");
    } finally {
      client.dispose();
    }
  });

  test("a successor image's binding revokes the predecessor query closure", async () => {
    const { client, publicQuery: predecessorQuery } = installed((value) => `old:${String(value)}`);
    let replacementSource!: Source;
    const replacementQuery = query((value: string) => replacementSource(value), PLAN.routerKey);
    const replacement = beginNativeRouterQueryBindings(
      client,
      () => async (value) => `new:${String(value)}`,
      "b3:test-image",
      "b3:successor-image",
      new Set([PLAN.ownerSlot]),
    );
    replacementSource = replacement.binderFor(PLAN.ownerSlot)(PLAN)(replacementQuery);
    replacement.commit();
    try {
      await expect(predecessorQuery("revoked-v1")).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
      });
      await expect(replacementQuery("active-v2")).resolves.toBe("new:active-v2");
    } finally {
      client.dispose();
    }
  });

  test("a read opened under a replaced table and answered after it is dropped and read again", async () => {
    const SAVED = identitiesOf();
    const PREVIEW = identitiesOf([
      { plan: PLAN, queryVersion: "query-todos-preview", sourceServerReferenceId: "ref-preview" },
    ]);
    const identities = createServerIdentityCell(SAVED);
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:test-image",
      identities,
    });
    const answers: Array<(value: string) => void> = [];
    const sourceBinder: AdmittedServerOperationBinder = () => () =>
      new Promise<string>((resolve) => answers.push(resolve));
    let target: Source | undefined;
    const publicQuery = query((value: string) => target!(value), PLAN.routerKey);
    target = nativeRouterQueryBinderFor(client, sourceBinder)(PLAN)(publicQuery);
    let mounted!: ReturnType<typeof mountedRead>;
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => {
            mounted = mountedRead(client);
            const value = createMemo(() => mounted.read("a") as Promise<string>);
            return createLoadingBoundary(
              () => value(),
              () => "loading",
            ) as unknown as JSX.Element;
          },
        },
      ],
    });
    const restore = identities.replace(PREVIEW);
    const disposeObserver = render(() => Router({}), document.body);
    try {
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      restore();
      answers[0]!("preview:a");
      await settle();
      await settle();
      expect(mounted.read.occurrence.state().status).not.toBe("ready");
      expect(document.body.textContent).toBe("loading");
      // A restore that revalidates nothing (an island binding's abort) still re-reads the dropped
      // read's key under the current table.
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1]!("saved:a");
      await vi.waitFor(() => expect(document.body.textContent).toBe("saved:a"));
      expect(mounted.read.occurrence.state()).toMatchObject({ status: "ready" });
    } finally {
      disposeObserver();
      mounted?.dispose();
      client.dispose();
    }
  });

  describe("a successor whose server function changed", () => {
    const OTHERS = Object.freeze({
      ...PLAN,
      ownerSlot: "app.tsx#_$query_others",
      querySiteId: "query-site-others",
      queryId: "query-others",
      sourceCallableKey: "key:load-others",
      routerKey: "others",
    });
    // An edit to `load`'s body or to a helper it reaches moves its reference id and query version
    // in the release table; it changes no plan.
    const OTHERS_ROW = Object.freeze({
      plan: OTHERS,
      queryVersion: "query-others-v1",
      sourceServerReferenceId: "ref-load-others",
    });
    const BEFORE = identitiesOf([
      { plan: PLAN, queryVersion: QUERY_VERSION, sourceServerReferenceId: SOURCE_REFERENCE_ID },
      OTHERS_ROW,
    ]);
    const AFTER = identitiesOf([
      {
        plan: PLAN,
        queryVersion: "query-todos-v2",
        sourceServerReferenceId: "ref-load-todos-edited",
      },
      OTHERS_ROW,
    ]);
    const RESULTS: Readonly<Record<string, string>> = {
      "ref-load-todos": "a",
      "ref-load-others": "a",
      "ref-load-todos-edited": "b",
    };

    /** Both queries read once; then a successor re-lands both modules under the edited table. */
    async function edited() {
      const identities = createServerIdentityCell(BEFORE);
      const client = installClientExecution(undefined, {
        releaseImageId: "b3:test-image",
        identities,
      });
      const calls: string[] = [];
      const sourceBinder: AdmittedServerOperationBinder = (binding) => {
        const { callableKey } = binding as { readonly callableKey: string };
        return async (value) => {
          // The transport resolves the reference id from the current table when it sends.
          const id = identities
            .current()
            .callables.find((row) => row.callableKey === callableKey)!.serverReferenceId;
          calls.push(id);
          return `${RESULTS[id]}:${String(value)}`;
        };
      };
      const bindQuery = (
        bind: ReturnType<typeof nativeRouterQueryBinderFor>,
        plan: { readonly routerKey: string },
      ) => {
        let source!: Source;
        const publicQuery = query((value: string) => source(value), plan.routerKey);
        source = bind(plan)(publicQuery);
        return publicQuery;
      };
      const bind = nativeRouterQueryBinderFor(client, sourceBinder);
      const predecessor = { todos: bindQuery(bind, PLAN), others: bindQuery(bind, OTHERS) };
      await expect(predecessor.todos("x")).resolves.toBe("a:x");
      await expect(predecessor.others("x")).resolves.toBe("a:x");
      const transaction = beginNativeRouterQueryBindings(
        client,
        sourceBinder,
        "b3:test-image",
        "b3:successor-image",
        new Set([PLAN.ownerSlot, OTHERS.ownerSlot]),
      );
      const successor = {
        todos: bindQuery(transaction.binderFor(PLAN.ownerSlot), PLAN),
        others: bindQuery(transaction.binderFor(OTHERS.ownerSlot), OTHERS),
      };
      return { client, identities, calls, transaction, predecessor, successor };
    }

    test("revalidates the changed query's Router key once the edited table is current, and the unrelated one once for the switch", async () => {
      const { client, identities, calls, transaction, successor } = await edited();
      try {
        transaction.commit();
        identities.replace(AFTER);
        revalidateChangedNativeQuerySources(client, BEFORE, AFTER);
        await settle();
        // Neither query has a live binding, so the switch marks each stale; the changed one reads
        // under its edited reference.
        await expect(successor.todos("x")).resolves.toBe("b:x");
        await expect(successor.others("x")).resolves.toBe("a:x");
        expect(calls).toEqual([
          "ref-load-todos",
          "ref-load-others",
          "ref-load-todos-edited",
          "ref-load-others",
        ]);
      } finally {
        client.dispose();
      }
    });

    test("a reveal that fails after the commit revalidates nothing", async () => {
      const { client, calls, transaction, predecessor } = await edited();
      try {
        transaction.commit();
        transaction.abort();
        await settle();
        await expect(predecessor.todos("x")).resolves.toBe("a:x");
        expect(calls).toEqual(["ref-load-todos", "ref-load-others"]);
      } finally {
        client.dispose();
      }
    });
  });

  test("a reactive checked producer recovers after a failed replacement", async () => {
    const connections: Array<{
      readonly binding: string;
      readonly publish: (event: QueryRefreshEvent) => void;
      readonly dispose: () => void;
      disposed: boolean;
    }> = [];
    let adapter: SolidServerFunctionClientAdapter | undefined;
    let phase: "A" | "B" | "C" = "A";
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:test-image",
      identities: createServerIdentityCell(identitiesOf()),
      refresh: {
        open(request, sink) {
          const connection = {
            binding: request.binding,
            publish: sink.publish,
            disposed: false,
            dispose() {
              connection.disposed = true;
            },
          };
          connections.push(connection);
          return connection;
        },
      },
      invocation: {
        async acceptServerReference() {
          throw new Error("unexpected direct binding request");
        },
        installSolidServerFunctionClient(installedAdapter) {
          adapter = installedAdapter;
          return () => {
            adapter = undefined;
          };
        },
      },
    });
    const sourceBinder: AdmittedServerOperationBinder =
      () =>
      async (...args) => {
        const next = {
          value: phase === "A" ? "initial:a" : phase === "B" ? "replacement:a" : "recovered:a",
          binding: `binding_${phase}`,
        };
        const request = { id: SOURCE_REFERENCE_ID, meta: { method: "GET" as const } };
        const context = adapter!.responseHandler!.capture!(request);
        const response = new Response(next.value, {
          headers: { "x-karst-query-binding": next.binding },
        });
        adapter!.responseHandler!.handle(response, { ...request, args: [...args], context });
        return next.value;
      };
    let target: Source | undefined;
    const generatedSource = (value: string) => {
      if (target === undefined) throw new Error("unbound generated source");
      return target(value);
    };
    const inner = query(generatedSource, PLAN.routerKey);
    const publicQuery = withLiveRefresh(inner);
    target = nativeRouterQueryBinderFor(client, sourceBinder)(PLAN)(publicQuery);

    let read!: ManagedQueryRead<string>;
    let initial: unknown;
    const observed = (): string | null => document.body.textContent;
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => {
            read = openRead<string>(client, PLAN);
            const value = createMemo(() => {
              const result = read("a");
              initial ??= result;
              return result as Promise<string>;
            });
            return createLoadingBoundary(
              () => value(),
              () => "loading",
            ) as unknown as JSX.Element;
          },
        },
      ],
    });
    const dispose = render(() => Router({}), document.body);
    try {
      expect(initial).toBeInstanceOf(Promise);
      await settle();
      expect(connections.map(({ binding }) => binding)).toEqual(["binding_A"]);
      expect(read("a")).toBe(initial);
      connections[0]!.publish({ type: "ready", generation: 1 });
      await vi.waitFor(() => expect(observed()).toBe("initial:a"));
      expect(read("a")).toBe("initial:a");

      phase = "B";
      query.clear();
      expect(read.occurrence.refetch()).toBe(true);
      await settle();
      expect(connections.map(({ binding }) => binding)).toEqual(["binding_A", "binding_B"]);
      const failed = connections[1]!;
      expect(read("a")).toBe("initial:a");
      expect(connections[0]!.disposed).toBe(true);
      phase = "C";
      failed!.publish({
        type: "failure",
        generation: 2,
        failure: {
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          fault: "system",
          message: "candidate stream failed",
          retryable: true,
        },
      });
      await settle();
      expect(failed!.disposed).toBe(true);
      expect(read("a")).toBe("initial:a");

      revalidate(publicQuery.key);
      await vi.waitFor(() =>
        expect(connections.map(({ binding }) => binding)).toEqual([
          "binding_A",
          "binding_B",
          "binding_C",
        ]),
      );
      const recovered = connections[2]!;
      expect(observed()).toBe("initial:a");
      recovered!.publish({ type: "ready", generation: 3 });
      await vi.waitFor(() => expect(observed()).toBe("recovered:a"));
      expect(read("a")).toBe("recovered:a");
    } finally {
      dispose();
      client.dispose();
    }
  });
});

const LIST_PLAN = Object.freeze({
  ...PLAN,
  result: Object.freeze({
    kind: "array" as const,
    element: Object.freeze({ kind: "string" as const }),
  }),
});

type Rows = readonly string[];
type AuthoredCompute = () => Promise<Rows>;

/** Each computation form the census admits around a managed query read. */
const COMPUTATIONS: Readonly<Record<string, (compute: AuthoredCompute) => () => Rows>> = {
  createMemo: (compute) => createMemo(compute),
  createOptimistic: (compute) => createOptimistic(compute)[0],
  createProjection: (compute) => {
    const store = createProjection<string[]>(compute as () => Promise<string[]>, []);
    return () => store;
  },
  createOptimisticStore: (compute) => {
    const [store] = createOptimisticStore<string[]>(compute as () => Promise<string[]>, []);
    return () => store;
  },
};

/** The error boundary's `reset` of the last failure `mountedRows` showed, and that failure. */
let resetShown: (() => void) | undefined;
let errorShown: unknown;

function mountedRows(
  client: ReturnType<typeof installClientExecution>,
  computation: keyof typeof COMPUTATIONS,
): () => void {
  const Router = createRouter({
    history: memoryHistory(),
    routes: [
      {
        path: "/",
        component: () => {
          const read = openRead<Rows>(client, LIST_PLAN);
          // The installed accessor type is the settled array, so authored reads are unguarded.
          const rows = COMPUTATIONS[computation]!(() => read("a") as Promise<Rows>);
          return createErrorBoundary(
            () =>
              createLoadingBoundary(
                () => (rows().length === 0 ? "empty" : rows().join(",")),
                () => "loading",
              )(),
            (error, reset) => {
              resetShown = reset;
              errorShown = error();
              return `error:${String((error() as { readonly code?: unknown }).code)}`;
            },
          ) as unknown as JSX.Element;
        },
      },
    ],
  });
  return render(() => Router({}), document.body);
}

describe.each(Object.keys(COMPUTATIONS))("managed query read inside %s", (computation) => {
  test("suspends under Loading until the checked result, then follows refresh and disposal", async () => {
    let resolve!: (rows: Rows) => void;
    let response: () => Rows | Promise<Rows> = () =>
      new Promise<Rows>((done) => {
        resolve = done;
      });
    let requests = 0;
    const { client, publicQuery } = installed(() => {
      requests += 1;
      return response();
    }, LIST_PLAN);
    const dispose = mountedRows(client, computation);
    let disposed = false;
    try {
      await settle();
      expect(document.body.textContent).toBe("loading");

      resolve([]);
      await vi.waitFor(() => expect(document.body.textContent).toBe("empty"));
      expect(requests).toBe(1);

      response = () => ["a", "b"];
      revalidate(publicQuery.key);
      await vi.waitFor(() => expect(document.body.textContent).toBe("a,b"));
      expect(requests).toBe(2);

      dispose();
      disposed = true;
      revalidate(publicQuery.key);
      await settle();
      await settle();
      expect(requests).toBe(2);
    } finally {
      if (!disposed) dispose();
      client.dispose();
    }
  });

  test("routes a rejected first result to the error boundary", async () => {
    const { client } = installed(() => Promise.reject(new Error("offline")), LIST_PLAN);
    const dispose = mountedRows(client, computation);
    try {
      await vi.waitFor(() =>
        expect(document.body.textContent).toBe("error:KST_QUERY_PRODUCER_INVARIANT_BROKEN"),
      );
    } finally {
      dispose();
      client.dispose();
    }
  });

  // As with stock Router, which marks a rejected entry stale: the boundary's reset alone reads the
  // failed query again, and it fetches.
  test("a rejected read fetches again when its error boundary resets", async () => {
    let fail = true;
    let requests = 0;
    const { client } = installed(() => {
      requests += 1;
      return fail ? Promise.reject(new Error("offline")) : Promise.resolve(["a", "b"]);
    }, LIST_PLAN);
    const dispose = mountedRows(client, computation);
    try {
      await vi.waitFor(() =>
        expect(document.body.textContent).toBe("error:KST_QUERY_PRODUCER_INVARIANT_BROKEN"),
      );
      await settle();
      expect(requests).toBe(1);
      // As a component boundary above would: no Karst boundary runs here. The reader's clean run
      // on the answer clears the mark, though the component's body does not run again.
      markSlotFailing("app.tsx#Todos", errorShown);
      fail = false;
      resetShown!();
      await vi.waitFor(() => expect(document.body.textContent).toBe("a,b"));
      expect(requests).toBe(2);
      expect(anySlotFailing()).toBe(false);
    } finally {
      dispose();
      client.dispose();
    }
  });

  // BUGS #6448: the component's own error boundary shows the failure; the read still reports a
  // deterministic host fault, once, for the reading component, and a user fault not at all.
  test.each([
    {
      kind: "host fault",
      failure: () =>
        new ClientExecutionError(
          "KST_QUERY_HOST_AUTHORITY_FAILED",
          "managed query key matches no admitted producer",
          "system",
          { reason: "query-producer-missing" },
          "report-system-fault",
        ),
      reported: [
        expect.objectContaining({
          code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
          fault: "system",
          repairId: "report-system-fault",
          params: expect.objectContaining({
            slot: "app.tsx#Todos",
            causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
          }),
        }),
      ],
      failing: true,
      // A host fault fails the read as the system invariant naming its cause.
      shown: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
    },
    {
      kind: "user fault",
      failure: () =>
        markComponentCause(
          new ClientExecutionError(
            "KST_UNCAUGHT_THROW",
            "Error: no such list",
            "user",
            { add: [], remove: [] },
            "inspect-thrown-value",
          ),
        ),
      reported: [],
      failing: false,
      // A user fault fails the read as itself.
      shown: "KST_UNCAUGHT_THROW",
    },
  ])(
    "a $kind the component's own error boundary catches is reported as the read fails, or not",
    async ({ failure, reported, failing, shown }) => {
      const diagnostics: LoaderDiagnostic[] = [];
      const handler = installClientExecutionErrorHandler({ emit: (d) => diagnostics.push(d) });
      const { client } = installed(() => {
        throw failure();
      }, LIST_PLAN);
      const dispose = mountedRows(client, computation);
      try {
        await vi.waitFor(() => expect(document.body.textContent).toBe(`error:${shown}`));
        await settle();
        expect(diagnostics).toEqual(reported);
        // BUGS #6452: another instance's clean run of the slot leaves the failing read counted.
        clearSlotFailing("app.tsx#Todos");
        expect(anySlotFailing()).toBe(failing);
        // A cold reveal installs afresh; its rollback gets the predecessor's failing reads back.
        const predecessor = snapshotClientFaults();
        clearFaults();
        expect(anySlotFailing()).toBe(false);
        restoreClientFaults(predecessor);
        clearSlotFailing("app.tsx#Todos");
        expect(anySlotFailing()).toBe(failing);
      } finally {
        dispose();
        client.dispose();
        handler.uninstall();
      }
      // The read closed with its component: nothing fails any more.
      expect(anySlotFailing()).toBe(false);
    },
  );
});

describe("component-scoped queries with an inline server source", () => {
  test("two components each replace their inline source with their own query stub and load through it", async () => {
    // The catalog template loader shape: the query's source is an inline `"use server"` function.
    const files = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'import { createMemo, Loading } from "solid-js";',
          "export function Left() {",
          '  const records = withLiveRefresh(query(async (term: string): Promise<string> => { "use server"; return "left-body:" + term; }, "Left i:1/"));',
          '  const rows = createMemo(async () => await records("a"));',
          "  return <p>L={rows()}</p>;",
          "}",
          "export function Right() {",
          '  const records = withLiveRefresh(query(async (term: string): Promise<string> => { "use server"; return "right-body:" + term; }, "Right i:2/"));',
          '  const rows = createMemo(async () => await records("b"));',
          "  return <p>R={rows()}</p>;",
          "}",
          'export default function Page() { return <main><Loading fallback="wait"><Left /><Right /></Loading></main>; }',
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, {
      routing: undefined,
      artifactPins: { programId: "inline-nested", activationId: "inline-nested" },
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    expect(
      witness.census.queries.map((row) => [row.routerKey, row.declarationOccurrencePath]).sort(),
    ).toEqual([
      ["Left i:1/", "root.3.2.0"],
      ["Right i:2/", "root.4.2.0"],
    ]);
    const project = {
      autofixCount: derived.autofixCount,
      rewrites: Object.freeze([]),
      classDegrades: [],
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
    };
    const admitted = await admittedNativeClientInput({
      project,
      projectId: "inline-nested",
      admittedServerReferences: derived.nativeServerReferences,
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
        sessionId: "inline-nested",
        walEpoch: "test",
        seq: 0,
        projectId: `npr2_b3:${"c".repeat(32)}`,
      }),
      nativeSolidDataProjection: witness,
      nativeRouterActions: derived.nativeRouterActions!,
    });
    const input = admitted.revision;
    // The release table: compiled code names each source by its callable key only.
    const identities = nativeServerIdentitiesV1(
      nativeSolidDataOperationsOf(admitted.nativeSolidDataOperations!),
    );
    const cold = await withRealmTextEncoder(async () =>
      emitRevision(input, await clientEcosystemBuilderFixture()),
    );
    const code = new TextDecoder().decode(cold.cold.bytes);
    // The server bodies stay on the server.
    expect(code).not.toContain("left-body:");
    expect(code).not.toContain("right-body:");
    expect(code).not.toContain("use server");

    const connections: Array<{ binding: string; publish: (event: QueryRefreshEvent) => void }> = [];
    let adapter: SolidServerFunctionClientAdapter | undefined;
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:inline-nested-image",
      identities: createServerIdentityCell(identities),
      refresh: {
        open(request, sink) {
          connections.push({ binding: request.binding, publish: sink.publish });
          return {
            dispose() {
              /* the test reads every connection */
            },
          };
        },
      },
      invocation: {
        async acceptServerReference() {
          throw new Error("unexpected direct binding request");
        },
        installSolidServerFunctionClient(installedAdapter) {
          adapter = installedAdapter;
          return () => {
            adapter = undefined;
          };
        },
      },
    });
    const sources = new Map(
      witness.census.queries.map((row) => [row.sourceServerReferenceId, row.routerKey]),
    );
    const bound: string[] = [];
    const sourceBinder: AdmittedServerOperationBinder = (binding) => {
      const { callableKey } = binding as { readonly callableKey: string };
      const serverReferenceId = identities.callables.find(
        (row) => row.callableKey === callableKey,
      )!.serverReferenceId;
      const key = sources.get(serverReferenceId);
      expect(key).toBeDefined();
      bound.push(key!);
      return async (...args) => {
        const request = { id: serverReferenceId, meta: { method: "GET" as const } };
        const context = adapter!.responseHandler!.capture!(request);
        adapter!.responseHandler!.handle(
          new Response("ok", {
            headers: { "x-karst-query-binding": `binding_${key!.slice(0, 1)}` },
          }),
          { ...request, args: [...args], context },
        );
        return `${key}:${String(args[0])}`;
      };
    };
    const imports: Record<string, unknown> = {
      ...router,
      ...solid,
      ...web,
      query,
      withLiveRefresh,
      _$createGeneratedSolidServerReference: createGeneratedSolidServerReference,
      _$createTransportQuery: createTransportQuery,
    };
    const initializer = evaluateEmitted(code, imports);
    setSiteModuleUrl(cold.cold.url);
    initializer({
      ...client,
      [ADMITTED_SERVER_OPERATION_BINDER]: () => async () => {
        throw new Error("unexpected operation call");
      },
      [MANAGED_QUERY_READ_BINDER]: managedQueryReadBinderFor(client),
      [NATIVE_ROUTER_QUERY_BINDER]: nativeRouterQueryBinderFor(client, sourceBinder),
    } as never);
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => solid.createComponent(client._$ref(input.entry) as solid.Component, {}),
        },
      ],
    });
    const dispose = render(() => Router({}), document.body);
    try {
      await vi.waitFor(() =>
        expect(connections.map(({ binding }) => binding).sort()).toEqual([
          "binding_L",
          "binding_R",
        ]),
      );
      for (const connection of connections) connection.publish({ type: "ready", generation: 1 });
      await vi.waitFor(() => expect(document.body.textContent).toBe("L=Left i:1/:aR=Right i:2/:b"));
      expect([...bound].sort()).toEqual(["Left i:1/", "Right i:2/"]);
    } finally {
      dispose();
      client.dispose();
      setSiteModuleUrl(undefined);
    }
  }, 60_000);
});

describe("component-scoped live query through the real binding acceptance", () => {
  /** The template loader shape mounted over the HTTP transport, the coordinator and a recorded refresh port. */
  async function mountLiveRecordList(
    liveRefresh: unknown,
    /** `serverSide`: the opened release's value (absent: unknown); `hidden`: no list until `show`. */
    options: { readonly serverSide?: string; readonly hidden?: boolean } = {},
  ) {
    // The catalog template loader shape: an inline source, a per-instance key, read in a memo.
    const files = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'import { createMemo, Loading } from "solid-js";',
          "export default function RecordList() {",
          '  const records = withLiveRefresh(query(async (search: string): Promise<string> => { "use server"; return "body:" + search; }, "RecordList i:k1/root/0;"));',
          '  const rows = createMemo(async () => await records("s"));',
          '  return <main><Loading fallback="wait"><p>{rows()}</p></Loading></main>;',
          "}",
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, {
      routing: undefined,
      artifactPins: { programId: "live-accept", activationId: "live-accept" },
    });
    const witness = derived.nativeSolidDataCompileWitness!;
    const [record] = witness.census.queries;
    const project = {
      autofixCount: derived.autofixCount,
      rewrites: Object.freeze([]),
      classDegrades: [],
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
    };
    const admitted = await admittedNativeClientInput({
      project,
      projectId: "live-accept",
      admittedServerReferences: derived.nativeServerReferences,
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
        sessionId: "live-accept",
        walEpoch: "test",
        seq: 0,
        projectId: `npr2_b3:${"d".repeat(32)}`,
      }),
      nativeSolidDataProjection: witness,
      nativeRouterActions: derived.nativeRouterActions!,
    });
    const input = admitted.revision;
    // The release table: compiled code names each source by its callable key only.
    const identities = nativeServerIdentitiesV1(
      nativeSolidDataOperationsOf(admitted.nativeSolidDataOperations!),
    );
    const cold = await withRealmTextEncoder(async () =>
      emitRevision(input, await clientEcosystemBuilderFixture()),
    );

    // The host: each GET answers the current rows and issues one binding.
    let rows = "first";
    /** While set, the host holds every answer until it resolves. */
    let held: Promise<void> | undefined;
    /** While set, the host refuses every read, as it does one sent under a release it no longer serves. */
    let refusing = false;
    /** While set, the host answers with no binding. */
    let unbound = false;
    const gets: Array<{ readonly id: string; readonly key: string | null }> = [];
    const transport = createHttpInvocationTransport({
      fetch: async (url, init) => {
        const address = new URL(String(url), "http://karst.test");
        gets.push({
          id: decodeURIComponent(address.pathname.split("/").at(-1)!),
          key: new Headers(init.headers).get("x-karst-query-key"),
        });
        const args = JSON.parse(address.searchParams.get("args")!) as string[];
        const answer = `${rows}:${args[0]}`;
        await held;
        if (refusing)
          return new Response(JSON.stringify({ code: "KST_IMAGE_TRANSITION_PENDING" }), {
            status: 409,
            headers: { "x-server-function-format": "8" },
          });
        return new Response(JSON.stringify(answer), {
          status: 200,
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": `inv:${gets.length}`,
            ...(unbound ? {} : { "x-karst-query-binding": "binding_records" }),
          },
        });
      },
    });
    const runtime = createAdmittedServerOperationRuntime(transport, { identities });
    const connections: Array<{ binding: string; publish: (event: QueryRefreshEvent) => void }> = [];
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:live-accept-image",
      identities: runtime.identities,
      ...(options.serverSide === undefined ? {} : { serverSide: options.serverSide }),
      refresh: {
        open(request, sink) {
          connections.push({ binding: request.binding, publish: sink.publish });
          return {
            dispose() {
              /* the test reads every connection */
            },
          };
        },
      },
      invocation: transport,
    });
    // `withLiveRefresh` revalidates through its own package's Router copy, not the one this file
    // renders. Bridge only that last step: the coordinator's refresh delivery stays real.
    const target = globalThis as Record<PropertyKey, unknown>;
    const hub = target[LIVE_QUERY_PROVIDER_SYMBOL] as {
      readonly drivers: unknown;
      readonly refresh: {
        readonly subscribe: (
          query: { keyFor: (...args: never[]) => string },
          args: readonly unknown[],
          onRefresh: () => void,
        ) => (() => void) | null;
        readonly invoke: (...args: never[]) => unknown;
      };
    };
    const deliveries: string[] = [];
    target[LIVE_QUERY_PROVIDER_SYMBOL] = Object.freeze({
      revision: 1,
      drivers: hub.drivers,
      refresh: Object.freeze({
        subscribe: (
          query: { keyFor: (...args: never[]) => string },
          args: readonly unknown[],
          onRefresh: () => void,
        ) =>
          hub.refresh.subscribe(query, args, () => {
            const key = Reflect.apply(query.keyFor, query, args) as string;
            deliveries.push(key);
            onRefresh();
            revalidate(key);
          }),
        invoke: hub.refresh.invoke,
      }),
    });
    const imports: Record<string, unknown> = {
      ...router,
      ...solid,
      ...web,
      query,
      withLiveRefresh: liveRefresh,
      _$createGeneratedSolidServerReference: createGeneratedSolidServerReference,
      _$createTransportQuery: createTransportQuery,
    };
    const initializer = evaluateEmitted(new TextDecoder().decode(cold.cold.bytes), imports);
    setSiteModuleUrl(cold.cold.url);
    initializer({
      ...client,
      [ADMITTED_SERVER_OPERATION_BINDER]: runtime.bind,
      [MANAGED_QUERY_READ_BINDER]: managedQueryReadBinderFor(client),
      [NATIVE_ROUTER_QUERY_BINDER]: nativeRouterQueryBinderFor(client, runtime.bindQuery),
    } as never);
    /** Each change mounts the list again, as a reveal re-runs its component. */
    const [run, setRun] = solid.createSignal(0);
    const [shown, setShown] = solid.createSignal(options.hidden !== true);
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => {
            const list = solid.createMemo(() => {
              run();
              if (!shown()) return null;
              return solid.untrack(() =>
                solid.createComponent(client._$ref(input.entry) as solid.Component, {}),
              );
            });
            return (() => list()) as unknown as JSX.Element;
          },
        },
      ],
    });
    const dispose = render(() => Router({}), document.body);
    let image = "b3:live-accept-image";
    let moves = 0;
    return {
      /**
       * A release that moves the list's reference id and re-runs its reader, in boot's order: the
       * release's table, the reveal, then the table change.
       */
      moveRelease: () => {
        const prior = runtime.identities.current();
        const from = record!.sourceServerReferenceId;
        const to = `${from}-moved${(moves += 1)}`;
        const next = Object.freeze({
          ...prior,
          callables: prior.callables.map((row) =>
            row.serverReferenceId === from ? { ...row, serverReferenceId: to } : row,
          ),
          queries: prior.queries.map((row) =>
            row.sourceServerReferenceId === from ? { ...row, sourceServerReferenceId: to } : row,
          ),
        });
        const finish = beginManagedQuerySubscriberReplacement(client, []);
        runtime.identities.replace(next);
        setRun((value) => value + 1);
        solid.flush();
        finish();
        revalidateChangedNativeQuerySources(client, prior, next);
      },
      /** An in-place switch that re-runs no reader of the list (a preview's apply or end, a release). */
      switchOver: () => beginManagedQuerySubscriberReplacement(client, [])(),
      /** A release's table commit that re-runs no reader and moves no reference. */
      commitTable: () => revalidateChangedNativeQuerySources(client, identities, identities),
      /** The running release delivered again with a renewed server side (an applied environment). */
      followServerSide: (serverSide: string | undefined = "side-renewed") =>
        followManagedQueryServerSide(client, serverSide),
      /** Mounts a list `hidden` left out: a reader that comes after the hydration. */
      show: () => {
        setShown(true);
        solid.flush();
      },
      /** A release of another image that re-runs no reader: its query bindings, then its table. */
      release: () => {
        const successor = `${image}0`;
        beginNativeRouterQueryBindings(
          client,
          runtime.bindQuery,
          image,
          successor,
          new Set(),
        ).commit();
        image = successor;
        revalidateChangedNativeQuerySources(client, identities, identities);
      },
      record: record!,
      rows: (next: string) => {
        rows = next;
      },
      refuse: (next: boolean) => {
        refusing = next;
      },
      unbind: (next: boolean) => {
        unbound = next;
      },
      /** Holds the host's answers; the result lets them go. */
      hold: () => {
        let resume!: () => void;
        held = new Promise((resolve) => {
          resume = () => {
            held = undefined;
            resolve();
          };
        });
        return resume;
      },
      gets,
      connections,
      deliveries,
      cleanup() {
        target[LIVE_QUERY_PROVIDER_SYMBOL] = hub;
        dispose();
        client.dispose();
        runtime.retire();
        setSiteModuleUrl(undefined);
      },
    };
  }

  test("the HTTP transport's binding header opens live refresh, and a refresh event refetches the list", async () => {
    const mounted = await mountLiveRecordList(withLiveRefresh);
    const { record, gets, connections, deliveries } = mounted;
    try {
      // The GET names the query's source and its exact Router cache key; its binding opens refresh.
      await vi.waitFor(() =>
        expect(connections.map(({ binding }) => binding)).toEqual(["binding_records"]),
      );
      expect(gets).toEqual([
        {
          id: record.sourceServerReferenceId,
          key: expect.stringMatching(/^RecordList i:k1\/root\/0;/u),
        },
      ]);
      connections[0]!.publish({ type: "ready", generation: 1 });
      await vi.waitFor(() => expect(document.body.textContent).toBe("first:s"));

      // A committed write wakes the binding: the list refetches and shows the new rows.
      mounted.rows("second");
      connections[0]!.publish({ type: "refresh", generation: 2 });
      await vi.waitFor(() => expect(document.body.textContent).toBe("second:s"));
      expect(deliveries).toEqual([gets[0]!.key]);
      expect(gets).toHaveLength(2);
      expect(connections).toHaveLength(1);
    } finally {
      mounted.cleanup();
    }
  }, 60_000);

  // A live binding hears what a switch changes from the host (`refresh`, `close`); a query without
  // one reads once after each switch instead.
  test.each([
    [true, "switchOver"],
    [false, "switchOver"],
    [true, "commitTable"],
    [false, "commitTable"],
    [true, "release"],
    [false, "release"],
    [true, "followServerSide"],
    [false, "followServerSide"],
  ] as const)(
    "a switch reads a list once unless it is live (live: %s, %s)",
    async (live, kind) => {
      const mounted = await mountLiveRecordList(live ? withLiveRefresh : (inner: unknown) => inner);
      try {
        // A live read shows once its binding is ready.
        if (live) {
          await vi.waitFor(() => expect(mounted.connections).toHaveLength(1));
          mounted.connections[0]!.publish({ type: "ready", generation: 1 });
        }
        await vi.waitFor(() => expect(document.body.textContent).toBe("first:s"));
        // The switch's server admits another row, which no reference id records.
        mounted.rows("second");
        mounted[kind]();
        mounted[kind]();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(mounted.gets).toHaveLength(live ? 1 : 2);
        expect(document.body.textContent).toBe(live ? "first:s" : "second:s");
      } finally {
        mounted.cleanup();
      }
    },
    60_000,
  );

  // A read the wait's 10 s bound sent under the page's old release is refused by the host. The
  // page keeps the value it shows; for a live binding's `failure`, recovery reads again.
  test.each([true, false])(
    "a refused read after a switch keeps the shown value (live: %s)",
    async (live) => {
      const mounted = await mountLiveRecordList(live ? withLiveRefresh : (inner: unknown) => inner);
      try {
        if (live) {
          await vi.waitFor(() => expect(mounted.connections).toHaveLength(1));
          mounted.connections[0]!.publish({ type: "ready", generation: 1 });
        }
        await vi.waitFor(() => expect(document.body.textContent).toBe("first:s"));
        mounted.rows("second");
        mounted.refuse(true);
        if (live)
          mounted.connections[0]!.publish({
            type: "failure",
            generation: 2,
            failure: {
              code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
              fault: "system",
              message: "binding lost",
              retryable: true,
            },
          } as QueryRefreshEvent);
        else mounted.switchOver();
        await vi.waitFor(() => expect(mounted.gets.length).toBeGreaterThanOrEqual(2));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(document.body.textContent).toBe("first:s");
        mounted.refuse(false);
        if (live) {
          // Recovery reads again and opens a binding.
          await vi.waitFor(() => expect(mounted.connections.length).toBeGreaterThan(1), {
            timeout: 10_000,
          });
          mounted.connections.at(-1)!.publish({ type: "ready", generation: 1 });
        } else mounted.switchOver();
        await vi.waitFor(() => expect(document.body.textContent).toBe("second:s"));
      } finally {
        mounted.cleanup();
      }
    },
    60_000,
  );

  // Router keeps a hydration payload entry (`_$HY.r`) until a read takes it, at any age, with no
  // fetch: a reader that mounts after the hydration (a lazy module, a branch the server rendered
  // that the client shows later) takes the answer the document was rendered under. Once a switch
  // read the server side again, that answer predates the switch, so a query without a live binding
  // reads its key once; before any such switch, or after one that kept the server side, it stands.
  test.each([
    ["a server-changing switch", false, "side-2", 1, "first:s"],
    ["no switch", false, undefined, 0, "payload:s"],
    ["an equal-value switch", false, "side-1", 0, "payload:s"],
    ["a server-changing switch, live", true, "side-2", 2, "first:s"],
  ] as const)(
    "a payload entry a reader takes after %s",
    async (_name, live, switchTo, reads, shows) => {
      const mounted = await mountLiveRecordList(
        live ? withLiveRefresh : (inner: unknown) => inner,
        {
          serverSide: "side-1",
          hidden: true,
        },
      );
      const target = globalThis as { _$HY?: { r: Record<string, unknown> } };
      const prior = target._$HY;
      try {
        noteRouterHydration();
        const key = `${mounted.record.routerKey}["s"]`;
        target._$HY = { r: { [key]: "payload:s" } };
        if (switchTo !== undefined) mounted.followServerSide(switchTo);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(mounted.gets).toHaveLength(0);
        mounted.show();
        // A live read opens its binding with its own read and shows once the binding is ready.
        if (live) {
          await vi.waitFor(() => expect(mounted.connections).toHaveLength(1));
          mounted.connections[0]!.publish({ type: "ready", generation: 1 });
        }
        await vi.waitFor(() => expect(document.body.textContent).toBe(shows));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(mounted.gets).toHaveLength(reads);
        expect(document.body.textContent).toBe(shows);
        // A live binding hears of the change from the host: its refresh reads the key, not the hook.
        expect(mounted.deliveries).toEqual(live ? [key] : []);
      } finally {
        target._$HY = prior;
        resetRouterHydrationForTest();
        mounted.cleanup();
      }
    },
    60_000,
  );

  // A store made after the document hydrated (a fresh rebuild after a refused patch, a later
  // island) may open under another server side than the document was rendered under, and Router
  // still holds the payload: the key a reader takes from it reads once, with no switch. Two
  // capabilities that bind the same query read it with one revalidation: Router's keys are the
  // document's. The two-store case asserts counts, not the second store's text: a store shows a
  // refetched answer only when its own source ran, and Router runs the first reader's.
  test.each([1, 2])(
    "a payload entry a reader takes in %i stores made after the hydration reads once",
    async (stores) => {
      noteRouterHydration();
      const target = globalThis as { _$HY?: { r: Record<string, unknown> } };
      const prior = target._$HY;
      const mounted: Awaited<ReturnType<typeof mountLiveRecordList>>[] = [];
      try {
        for (let index = 0; index < stores; index += 1)
          mounted.push(
            await mountLiveRecordList((inner: unknown) => inner, {
              serverSide: "side-2",
              hidden: true,
            }),
          );
        const key = `${mounted[0]!.record.routerKey}["s"]`;
        target._$HY = { r: { [key]: "payload:s" } };
        routerReads.length = 0;
        for (const one of mounted) one.show();
        // The first store's list leads the document's text.
        await vi.waitFor(() => expect(document.body.textContent?.startsWith("first:s")).toBe(true));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(mounted.flatMap((one) => one.gets)).toHaveLength(1);
        expect(routerReads).toEqual([[key]]);
      } finally {
        target._$HY = prior;
        resetRouterHydrationForTest();
        for (const one of mounted.reverse()) one.cleanup();
      }
    },
    60_000,
  );

  // The running release delivered again (an applied environment change): its renewed server side
  // is a switch with no update.
  test("a renewed server side reads a list without live refresh once; the value it was read under again reads nothing, an unknown one reads", async () => {
    const mounted = await mountLiveRecordList((inner: unknown) => inner);
    try {
      await vi.waitFor(() => expect(document.body.textContent).toBe("first:s"));
      mounted.rows("second");
      mounted.followServerSide("side-2");
      await vi.waitFor(() => expect(document.body.textContent).toBe("second:s"));
      expect(mounted.gets).toHaveLength(2);
      mounted.rows("third");
      mounted.followServerSide("side-2");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mounted.gets).toHaveLength(2);
      expect(document.body.textContent).toBe("second:s");
      mounted.followServerSide(undefined);
      await vi.waitFor(() => expect(document.body.textContent).toBe("third:s"));
      expect(mounted.gets).toHaveLength(3);
    } finally {
      mounted.cleanup();
    }
  }, 60_000);

  test("a list without live refresh whose read a release's commit overtook shows each later switch's answer", async () => {
    const mounted = await mountLiveRecordList((inner: unknown) => inner);
    try {
      await vi.waitFor(() => expect(document.body.textContent).toBe("first:s"));
      // A switch's read goes out under this image; a release commits before its answer lands.
      mounted.rows("second");
      const resume = mounted.hold();
      mounted.switchOver();
      await vi.waitFor(() => expect(mounted.gets).toHaveLength(2));
      mounted.release();
      resume();
      await vi.waitFor(() => expect(document.body.textContent).toBe("second:s"));
      // A later release's read shows its answer too.
      mounted.rows("third");
      mounted.release();
      await vi.waitFor(() => expect(document.body.textContent).toBe("third:s"));
    } finally {
      mounted.cleanup();
    }
  }, 60_000);

  /** Mounts the live list and shows its first answer under a ready binding. */
  async function liveRecordList() {
    const mounted = await mountLiveRecordList(withLiveRefresh);
    await vi.waitFor(() => expect(mounted.connections).toHaveLength(1));
    mounted.connections[0]!.publish({ type: "ready", generation: 1 });
    await vi.waitFor(() => expect(document.body.textContent).toBe("first:s"));
    return mounted;
  }

  /** A write after the last binding opened reaches the list: the list is live. */
  async function expectLive(mounted: Awaited<ReturnType<typeof liveRecordList>>) {
    mounted.rows("written");
    mounted.connections.at(-1)!.publish({ type: "refresh", generation: 2 });
    await vi.waitFor(() => expect(document.body.textContent).toBe("written:s"));
  }

  // A release that moves the list's reference id: the host fences the binding, the reveal re-runs
  // the reader (a Router cache hit, which would ask for a binding), and the table change reads the
  // list. That one read opens the new binding.
  test("a release that moves a live list's reference reads it once, and the list stays live", async () => {
    const mounted = await liveRecordList();
    try {
      mounted.connections[0]!.publish({ type: "close", generation: 1 });
      mounted.rows("second");
      mounted.moveRelease();
      await vi.waitFor(() => expect(mounted.connections).toHaveLength(2));
      mounted.connections[1]!.publish({ type: "ready", generation: 1 });
      await vi.waitFor(() => expect(document.body.textContent).toBe("second:s"));
      // Past the recovery delay, nothing else reads.
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      expect(mounted.gets).toHaveLength(2);
      expect(mounted.connections).toHaveLength(2);
      await expectLive(mounted);
    } finally {
      mounted.cleanup();
    }
  }, 60_000);

  // The cache hit's binding request stood aside for the table change's read; when that read opens
  // no binding, recovery reads again.
  test.each(["fails", "answers with no binding"] as const)(
    "recovery reads a moved live list again when the release's read %s, and the list ends live",
    async (outcome) => {
      const mounted = await liveRecordList();
      try {
        mounted.connections[0]!.publish({ type: "close", generation: 1 });
        mounted.rows("second");
        if (outcome === "fails") mounted.refuse(true);
        else mounted.unbind(true);
        mounted.moveRelease();
        await vi.waitFor(() => expect(mounted.gets).toHaveLength(2));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(mounted.connections).toHaveLength(1);
        mounted.refuse(false);
        mounted.unbind(false);
        await vi.waitFor(() => expect(mounted.connections).toHaveLength(2), { timeout: 10_000 });
        mounted.connections[1]!.publish({ type: "ready", generation: 1 });
        await vi.waitFor(() => expect(document.body.textContent).toBe("second:s"));
        await expectLive(mounted);
      } finally {
        mounted.cleanup();
      }
    },
    60_000,
  );

  test("an identity withLiveRefresh carries no refresh source, so the binding never opens", async () => {
    // The shape a stub `karst/reactive-data` (`withLiveRefresh(query) { return query; }`) produces.
    const mounted = await mountLiveRecordList((inner: unknown) => inner);
    try {
      await vi.waitFor(() => expect(document.body.textContent).toBe("first:s"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mounted.gets).toHaveLength(1);
      expect(mounted.connections).toEqual([]);
    } finally {
      mounted.cleanup();
    }
  }, 60_000);
});

describe("ordinary-revalidation component reads", () => {
  test("a twice-mounted reader opens its live refresh binding, a write's capture omits it, and a revalidation reaches both", async () => {
    const files = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'import { createMemo, Loading } from "solid-js";',
          'export async function load(term: string): Promise<string> { "use server"; return term; }',
          "export function List(props: { label: string }) {",
          '  const records = withLiveRefresh(query(load, "List i:1/"));',
          '  const rows = createMemo(() => records("a"));',
          "  return <p>{props.label}={rows()}</p>;",
          "}",
          'export default function Page() { return <main><Loading fallback="wait"><List label="one" /><List label="two" /></Loading></main>; }',
          "",
        ].join("\n"),
      },
    ];
    const derived = await deriveProject(files, {
      routing: undefined,
      artifactPins: { programId: "ordinary-read", activationId: "ordinary-read" },
    });
    const project = {
      autofixCount: derived.autofixCount,
      rewrites: Object.freeze([]),
      classDegrades: [],
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
    };
    const admitted = await admittedNativeClientInput({
      project,
      projectId: "ordinary-read",
      admittedServerReferences: derived.nativeServerReferences,
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
        sessionId: "ordinary-read",
        walEpoch: "test",
        seq: 0,
        projectId: `npr2_b3:${"b".repeat(32)}`,
      }),
      nativeSolidDataProjection: derived.nativeSolidDataCompileWitness!,
      nativeRouterActions: derived.nativeRouterActions!,
    });
    // One declaration mounted twice on one leaf: the read is ordinary-revalidation, in no active view.
    const operations = nativeSolidDataOperationsOf(admitted.nativeSolidDataOperations!);
    expect(operations.reads).toEqual([
      expect.objectContaining({
        ownerId: "app/main.tsx#List",
        settlement: "ordinary-revalidation",
        ownerRouteIds: [],
      }),
    ]);
    expect(operations.activeView).toEqual([]);
    const [record] = operations.queries;
    const leafRouteId = operations.routes[0]!.routeId;
    const input = admitted.revision;
    const cold = await withRealmTextEncoder(async () =>
      emitRevision(input, await clientEcosystemBuilderFixture()),
    );
    // The read opens with its ordinary-revalidation delivery, which the capture skips.
    expect(new TextDecoder().decode(cold.cold.bytes)).toContain(
      '"settlement":"ordinary-revalidation"',
    );

    const connections: Array<{ binding: string; publish: (event: QueryRefreshEvent) => void }> = [];
    let adapter: SolidServerFunctionClientAdapter | undefined;
    const identities = nativeServerIdentitiesV1(operations);
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:ordinary-read-image",
      identities: createServerIdentityCell(identities),
      refresh: {
        open(request, sink) {
          connections.push({ binding: request.binding, publish: sink.publish });
          return {
            dispose() {
              /* the test reads every connection */
            },
          };
        },
      },
      invocation: {
        async acceptServerReference() {
          throw new Error("unexpected direct binding request");
        },
        installSolidServerFunctionClient(installedAdapter) {
          adapter = installedAdapter;
          return () => {
            adapter = undefined;
          };
        },
      },
    });
    let phase = "first";
    let loads = 0;
    const sourceBinder: AdmittedServerOperationBinder = (binding) => {
      expect(binding).toEqual({
        callableKey: identities.callables.find(
          (row) => row.serverReferenceId === record!.sourceServerReferenceId,
        )!.callableKey,
      });
      return async (...args) => {
        loads += 1;
        const request = { id: record!.sourceServerReferenceId, meta: { method: "GET" as const } };
        const context = adapter!.responseHandler!.capture!(request);
        adapter!.responseHandler!.handle(
          new Response(phase, {
            headers: { "x-karst-query-binding": "binding_a" },
          }),
          { ...request, args: [...args], context },
        );
        return `${phase}:${String(args[0])}`;
      };
    };
    const wrapped: unknown[] = [];
    const imports: Record<string, unknown> = {
      ...router,
      ...solid,
      ...web,
      query,
      withLiveRefresh: (inner: Parameters<typeof withLiveRefresh>[0]) => {
        wrapped.push(inner);
        return withLiveRefresh(inner);
      },
      _$createGeneratedSolidServerReference: createGeneratedSolidServerReference,
      _$createTransportQuery: createTransportQuery,
    };
    const initializer = evaluateEmitted(new TextDecoder().decode(cold.cold.bytes), imports);
    setSiteModuleUrl(cold.cold.url);
    initializer({
      ...client,
      [ADMITTED_SERVER_OPERATION_BINDER]: () => async () => {
        throw new Error("unexpected operation call");
      },
      [MANAGED_QUERY_READ_BINDER]: managedQueryReadBinderFor(client),
      [NATIVE_ROUTER_QUERY_BINDER]: nativeRouterQueryBinderFor(client, sourceBinder),
    } as never);
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () =>
            solid.createComponent(client._$ref("app/main.tsx#Page") as solid.Component, {}),
        },
      ],
    });
    const dispose = render(() => Router({}), document.body);
    try {
      // The read registers its live refresh binding like any managed read.
      await vi.waitFor(() =>
        expect(connections.map(({ binding }) => binding)).toEqual(["binding_a"]),
      );
      connections[0]!.publish({ type: "ready", generation: 1 });
      await vi.waitFor(() => expect(document.body.textContent).toBe("one=first:atwo=first:a"));
      // Two instances evaluated one declaration: one public query, one source load, one binding.
      expect(wrapped).toHaveLength(1);
      expect(loads).toBe(1);
      // A Router action on this page captures the active view without the ordinary read.
      expect(captureManagedQueryView(client, leafRouteId)).toMatchObject({
        ok: true,
        leafRouteId,
        entries: [],
      });
      // Router revalidates the key after an action and on a live refresh event. (This file's
      // `withLiveRefresh` binds the stock Router copy, so the test revalidates directly.)
      phase = "second";
      revalidate(record!.routerKey);
      await vi.waitFor(() => expect(document.body.textContent).toBe("one=second:atwo=second:a"));
      expect(loads).toBe(2);
      expect(connections.map(({ binding }) => binding)).toEqual(["binding_a"]);
      expect(wrapped).toHaveLength(1);
    } finally {
      dispose();
      client.dispose();
      setSiteModuleUrl(undefined);
    }
  }, 60_000);
});

describe("single-flight settlement beside live refresh", () => {
  const STREAM = "stream:test";
  const CACHE_KEY = `${PLAN.routerKey}${JSON.stringify(["a"])}`;

  /**
   * A managed read of a `withLiveRefresh` Router query in one client, with the coordinator's real
   * request claims. Each source call is one held GET; `answer` delivers it with the binding and,
   * given a stream position, the response metadata pairing that value with the head. `wake`
   * delivers a live refresh event on the open binding.
   */
  function liveRead() {
    const requests: Array<{
      readonly answer: (value: string, position?: string) => void;
      readonly fail: (error: Error) => void;
    }> = [];
    const connections: Array<{
      readonly binding: string;
      readonly publish: (event: QueryRefreshEvent) => void;
    }> = [];
    let adapter: SolidServerFunctionClientAdapter | undefined;
    const client = installClientExecution(undefined, {
      releaseImageId: "b3:test-image",
      identities: createServerIdentityCell(identitiesOf()),
      refresh: {
        open(request, sink) {
          connections.push({ binding: request.binding, publish: sink.publish });
          queueMicrotask(() => sink.publish({ type: "ready", generation: connections.length }));
          return {
            dispose() {
              /* the test reads every connection */
            },
          };
        },
      },
      invocation: {
        async acceptServerReference() {
          throw new Error("unexpected direct binding request");
        },
        installSolidServerFunctionClient(installedAdapter) {
          adapter = installedAdapter;
          return () => {
            adapter = undefined;
          };
        },
      },
    });
    const encodedArguments = encodeTransportTuple(["a"]);
    if (!encodedArguments.ok) throw new Error("fixture arguments cannot encode");
    const sourceBinder: AdmittedServerOperationBinder =
      () =>
      (...args) => {
        const request = { id: SOURCE_REFERENCE_ID, meta: { method: "GET" as const } };
        const context = adapter!.responseHandler!.capture!(request);
        return new Promise((resolve, reject) =>
          requests.push({
            fail: reject,
            answer(value, position) {
              const response = new Response(value, {
                headers: {
                  "x-karst-query-binding": "binding_live",
                  ...(position === undefined ? {} : { "x-karst-query-envelope": "3" }),
                },
              });
              adapter!.responseHandler!.handle(response, { ...request, args: [...args], context });
              if (position !== undefined) {
                const karstQuery = createQueryResponseMetadataV3({
                  queryKey: CACHE_KEY,
                  sourceServerReferenceId: SOURCE_REFERENCE_ID,
                  encodedArguments: encodedArguments.encoded,
                  binding: "binding_live",
                  head: { streamId: STREAM, position },
                  value,
                  coverage: null,
                });
                adapter!.responseHandler!.decoded!(response, {
                  ...request,
                  args: [...args],
                  context,
                  payload: { value, karstQuery },
                  result: value,
                });
              }
              resolve(value);
            },
          }),
        );
      };
    let target: Source | undefined;
    const inner = query((value: string) => target!(value), PLAN.routerKey);
    const publicQuery = withLiveRefresh(inner);
    target = nativeRouterQueryBinderFor(client, sourceBinder)(PLAN)(publicQuery);
    // `withLiveRefresh` revalidates through its own package's Router copy; bridge that last step.
    const hub = (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] as {
      readonly drivers: unknown;
      readonly refresh: {
        readonly subscribe: (...input: never[]) => unknown;
        readonly invoke: unknown;
      };
    };
    (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] = Object.freeze({
      revision: 1,
      drivers: hub.drivers,
      refresh: Object.freeze({
        subscribe: (
          q: { keyFor: (...input: never[]) => string },
          args: readonly unknown[],
          onRefresh: () => void,
        ) =>
          Reflect.apply(hub.refresh.subscribe, hub.refresh, [
            q,
            args,
            () => {
              onRefresh();
              revalidate(Reflect.apply(q.keyFor, q, args) as string);
            },
          ]),
        invoke: hub.refresh.invoke,
      }),
    });
    let read!: ManagedQueryRead<string>;
    const Router = createRouter({
      history: memoryHistory(),
      routes: [
        {
          path: "/",
          component: () => {
            read = openRead<string>(client, PLAN);
            const value = createMemo(() => read("a") as Promise<string>);
            return createLoadingBoundary(
              () => value(),
              () => "loading",
            ) as unknown as JSX.Element;
          },
        },
      ],
    });
    const dispose = render(() => Router({}), document.body);
    const ledger = new SubmissionLedger({});
    return {
      requests,
      get read() {
        return read;
      },
      wake: () => connections.at(-1)!.publish({ type: "refresh", generation: connections.length }),
      /**
       * Settle one committed single-flight answer whose flight data carries `value` for the target
       * captured at dispatch, paired at `position` when given. Returns the submission's status.
       */
      settle(target: QuerySnapshotTargetOf, value: string, position?: string) {
        const created = ledger.create({
          ownerId: "App",
          occurrenceId: "add",
          actionId: "tasks.add",
          instanceKey: { chain: ["app"] },
          decoderPin: "tasks.add.v1",
          args: [value],
        });
        if (!created.accepted) throw new Error("submission refused");
        const invocationId = "inv:live-settlement" as InvocationId;
        ledger.correlate(created.record.id, invocationId);
        expect(
          settleManagedQuerySingleFlight(client, {
            ledger,
            submissionId: created.record.id,
            invocationId,
            actionId: "tasks.add",
            result: "committed",
            snapshots: [
              {
                target,
                value,
                ...(position === undefined ? {} : { head: { streamId: STREAM, position } }),
              },
            ],
          }).status,
        ).toBe("awaiting-query");
        return () => ledger.record(created.record.id);
      },
      cleanup() {
        (globalThis as Record<PropertyKey, unknown>)[LIVE_QUERY_PROVIDER_SYMBOL] = hub;
        dispose();
        client.dispose();
      },
    };
  }
  type QuerySnapshotTargetOf = NonNullable<
    ReturnType<ManagedQueryRead<string>["occurrence"]["captureSnapshotTarget"]>
  >;

  async function drain(): Promise<void> {
    for (let index = 0; index < 20; index += 1) {
      await settle();
      flush();
    }
  }

  /** Mount, show the first value, and start a live read the action's answer will find in flight. */
  async function mountedThenWoken() {
    const live = liveRead();
    live.requests[0]!.answer("before", "1");
    await vi.waitFor(() => expect(document.body.textContent).toBe("before"));
    const captured = live.read.occurrence.captureSnapshotTarget()!;
    live.wake();
    await drain();
    expect(live.requests).toHaveLength(2);
    return { live, captured };
  }

  test("a committed action succeeds when a live read overlaps its post-commit read", async () => {
    const { live, captured } = await mountedThenWoken();
    try {
      // The answer carries no paired head, so the superseded offer forces a post-commit read.
      const record = live.settle(captured, "flight");
      await drain();
      expect(live.requests).toHaveLength(3);
      // A later wake sends a newer read while the post-commit read is in flight. The newer
      // answers for both; the action must not fail on the older one's refusal.
      live.wake();
      await drain();
      expect(live.requests).toHaveLength(4);
      for (const [index, value] of ["pre", "post", "newest"].entries())
        live.requests[index + 1]!.answer(value);
      await drain();
      expect(record()).toMatchObject({ status: "succeeded", result: "committed" });
      expect(live.read.occurrence.state()).toMatchObject({ status: "ready", value: "newest" });
      expect(document.body.textContent).toBe("newest");
      expect(live.requests).toHaveLength(4);
    } finally {
      live.cleanup();
    }
  });

  test("a committed action succeeds when the newer overlapping live read fails", async () => {
    const { live, captured } = await mountedThenWoken();
    try {
      const record = live.settle(captured, "flight");
      await drain();
      live.wake();
      await drain();
      expect(live.requests).toHaveLength(4);
      // The post-commit read answers after the newer read was sent; the newer read then fails.
      // The post-commit read's own value still answers its caller.
      live.requests[1]!.answer("pre");
      live.requests[2]!.answer("post");
      await drain();
      live.requests[3]!.fail(new Error("transport lost"));
      await drain();
      expect(record()).toMatchObject({ status: "succeeded", result: "committed" });
    } finally {
      live.cleanup();
    }
  });

  test("a live read that landed at the commit's head settles the action without another read", async () => {
    const { live, captured } = await mountedThenWoken();
    try {
      live.requests[1]!.answer("live", "5");
      await vi.waitFor(() => expect(document.body.textContent).toBe("live"));
      const record = live.settle(captured, "flight", "5");
      await drain();
      expect(record()).toMatchObject({ status: "succeeded", result: "committed" });
      expect(live.requests).toHaveLength(2);
      expect(document.body.textContent).toBe("live");
    } finally {
      live.cleanup();
    }
  });

  test("a live read in flight settles the action when it lands at the commit's head", async () => {
    const { live, captured } = await mountedThenWoken();
    try {
      const record = live.settle(captured, "flight", "5");
      await drain();
      expect(record()?.status).toBe("pending");
      expect(live.requests).toHaveLength(2);
      live.requests[1]!.answer("live", "6");
      await drain();
      expect(record()).toMatchObject({ status: "succeeded", result: "committed" });
      expect(live.requests).toHaveLength(2);
      expect(document.body.textContent).toBe("live");
    } finally {
      live.cleanup();
    }
  });

  test("a live read that lands before the commit's head is not coverage: a post-commit read follows", async () => {
    const { live, captured } = await mountedThenWoken();
    try {
      const record = live.settle(captured, "flight", "5");
      await drain();
      live.requests[1]!.answer("pre-commit", "4");
      await drain();
      expect(record()?.status).toBe("pending");
      expect(live.requests).toHaveLength(3);
      live.requests[2]!.answer("post-commit", "5");
      await drain();
      expect(record()).toMatchObject({ status: "succeeded", result: "committed" });
      expect(document.body.textContent).toBe("post-commit");
    } finally {
      live.cleanup();
    }
  });
});

/** jsdom's `TextEncoder` returns another realm's `Uint8Array`, which esbuild refuses. */
async function withRealmTextEncoder<T>(run: () => Promise<T>): Promise<T> {
  const original = globalThis.TextEncoder;
  Object.defineProperty(globalThis, "TextEncoder", {
    configurable: true,
    value: class {
      readonly encoding = "utf-8";
      encode(input = ""): Uint8Array {
        return new Uint8Array(Buffer.from(input, "utf8"));
      }
    },
  });
  try {
    return await run();
  } finally {
    Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: original });
  }
}

/** Evaluate an emitted client module with its named imports supplied from `imports`. */
function evaluateEmitted(
  code: string,
  imports: Readonly<Record<string, unknown>>,
): (client: never) => void {
  const names: string[] = [];
  const values: unknown[] = [];
  const body = code
    .replace(/^import\s*\{([^}]*)\}\s*from\s*"[^"]+";?\n/gmu, (_all, clause: string) => {
      for (const spec of clause
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)) {
        const [name, local = name] = spec.split(/\s+as\s+/u);
        if (!Object.hasOwn(imports, name!) || imports[name!] === undefined)
          throw new Error(`unknown emitted import ${name}`);
        names.push(local!);
        values.push(imports[name!]);
      }
      return "";
    })
    .replace(/^export default /mu, "const init = ")
    .replace(/^export (const|function) /gmu, "$1 ");
  return new Function(...names, `${body}\nreturn init;`)(...values) as (client: never) => void;
}
