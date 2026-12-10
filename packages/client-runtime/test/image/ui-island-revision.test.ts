// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { createFrameHost } from "@solidjs/web/frames";
import { query } from "@solidjs/router";
import { createTransportQuery } from "@karst/server-operation";
import {
  createHttpInvocationTransport,
  createInvocationTransportPort,
} from "@karst/client-runtime";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  decodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";
import {
  asReleaseImageId,
  nativeCallableKeyOf,
  uiNativeSlotAddressV1,
  type UiPlanV1,
  type RuntimeSignalPlanV1,
  type NativeSolidDataOperations,
} from "@karst/atlas";

import {
  applyGuardedUiFrameResponse,
  prepareUiIslandRevision,
} from "../../src/image/ui-island-revision";
import { currentClient, installClientExecution } from "../../src/image/install";
import { installGeneratedSingleFlight } from "../../src/image/boot";
import { installRouterRevalidate } from "../../src/image/managed-query-read";
import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation";
import { NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT } from "../../src/image-shared/native-single-flight-publication";
import {
  ADMITTED_SERVER_OPERATION_BINDER,
  MANAGED_ROUTER_ACTION_BINDER,
  NATIVE_ROUTER_QUERY_BINDER,
} from "../../src/image-shared/module-execution";
import { callableIdentities } from "./server-identities-fixture";

/** Arms a throw after the patch loader's binding-only abort ran (T2.9). */
const bindingAbortFault = vi.hoisted(() => ({ armed: false }));
vi.mock("../../src/image/patch-loader", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/image/patch-loader")>();
  return {
    ...original,
    createPatchLoader: (...args: Parameters<typeof original.createPatchLoader>) => {
      const loader = original.createPatchLoader(...args);
      return Object.create(loader, {
        prepareBindingOnlySuccessor: {
          value: (input: Parameters<typeof loader.prepareBindingOnlySuccessor>[0]) => {
            const binding = loader.prepareBindingOnlySuccessor(input);
            return Object.freeze({
              commit: () => binding.commit(),
              abort: () => {
                binding.abort();
                if (bindingAbortFault.armed) throw new Error("binding abort fault");
              },
            });
          },
        },
      }) as typeof loader;
    },
  };
});
import {
  registerClientReactiveJournal,
  resetClientReactiveJournalDecision,
} from "../../src/image/reactive-journal";

const imageId = asReleaseImageId(`b3:${"a".repeat(32)}`);
const site = { container: { kind: "module", modulePath: "app/editor.tsx" }, siteId: "s1" };
const slot = {
  component: site,
  occurrence: { declarationSlot: "app/main.tsx#App", siteId: "site-1" },
};
const moduleKey = `assets/m/b3-${"c".repeat(32)}.js`;
const clientSlot = "app/editor.tsx#Editor";

function input(plan: UiPlanV1, projectedModule: unknown) {
  return {
    plan,
    projectedModule,
    releaseImageId: imageId,
    signalPlan: { imageId } as RuntimeSignalPlanV1,
    nativeData: nativeDataOf({ leaves: ["route:root"] }),
    routeId: null,
    projectedModuleUrl: `/${moduleKey.slice("assets/".length)}`,
    invocation: createInvocationTransportPort(
      async () => {
        throw new Error("unexpected action");
      },
      async () => {
        throw new Error("unexpected query");
      },
    ),
    moduleBroker: {
      importAuthored: async () => {
        throw new Error("unexpected import");
      },
      importServed: async () => {
        throw new Error("unexpected served import");
      },
    },
    report: vi.fn(),
    mount: document.createElement("main"),
    hydration: { renderId: "t", clientOnlySlots: [], derivedRegions: [] },
    frameHost: createFrameHost(),
  };
}

const saveKey = nativeCallableKeyOf({ callableId: "callable:save", transport: "operation" });
const itemsKey = nativeCallableKeyOf({ callableId: "callable:items", transport: "query" });

/**
 * Native data with one root and `leaves` under it. With `actionReference` it serves the
 * `callable:save` operation and its managed action under that reference id; with `query` it serves
 * the `callable:items` query source and its native query at that version.
 */
function nativeDataOf(input: {
  readonly leaves: readonly string[];
  readonly actionReference?: string;
  readonly actionSiteId?: string;
  readonly query?: { readonly reference: string; readonly version: string };
}): NativeSolidDataOperations {
  const rootIsLeaf = input.leaves.length === 1 && input.leaves[0] === "route:root";
  const leaves = rootIsLeaf ? [] : input.leaves;
  const reference = (serverReferenceId: string, callableId: string, transport: string) => ({
    serverReferenceId,
    transport,
    callableId,
    declarationId: callableId,
    callableVersion: serverReferenceId,
    modulePath: "app/server.ts",
    exportName: callableId,
  });
  return {
    serverReferences: [
      ...(input.actionReference === undefined
        ? []
        : [reference(input.actionReference, "callable:save", "operation")]),
      ...(input.query === undefined
        ? []
        : [reference(input.query.reference, "callable:items", "query")]),
    ],
    actions:
      input.actionReference === undefined
        ? []
        : [
            {
              actionProjectionId: "action:save",
              declarationSiteId: input.actionSiteId ?? "site:save",
              serverReferenceId: input.actionReference,
            },
          ],
    queries:
      input.query === undefined
        ? []
        : [
            {
              queryId: "query:items",
              queryVersion: input.query.version,
              sourceServerReferenceId: input.query.reference,
              routerKey: "items",
              declarationId: "site:items",
            },
          ],
    optimisticMappings: [],
    reads: [],
    activeView: [],
    routes: [
      { routeId: "route:root", pathContract: "/" },
      ...leaves.map((routeId) => ({
        routeId,
        parentRouteId: "route:root",
        pathContract: `/${routeId}`,
      })),
    ],
    router: {
      rootRouteId: "route:root",
      routes: [
        {
          routeId: "route:root",
          pathContract: "/",
          children: leaves,
          preloadQueryUseSiteIds: [],
        },
        ...leaves.map((routeId) => ({
          routeId,
          pathContract: `/${routeId}`,
          children: [],
          preloadQueryUseSiteIds: [],
        })),
      ],
    },
  } as unknown as NativeSolidDataOperations;
}

function plan(slots: unknown[] = [slot]): UiPlanV1 {
  return {
    entry: { server: { declarationSlot: "app/main.tsx#App" }, client: null },
    routeIds: [],
    browserEntryKey: moduleKey,
    modules: [{ side: "client", entryKey: moduleKey }],
    sites: [
      { site, placement: "client", client: { entryKey: moduleKey, declarationSlot: clientSlot } },
    ],
    slots,
  } as unknown as UiPlanV1;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** The document's one Router revalidate: a second instance refuses, so the cases share it. */
const revalidated: Array<string | string[]> = [];
installRouterRevalidate((key) => revalidated.push(key ?? "<every query>"));

describe("island revision", () => {
  test("forwards checked records to the visible RC9 Frame host and surfaces a stream error", async () => {
    const apply = vi.fn();
    const frameHost = { apply } as unknown as ReturnType<typeof createFrameHost>;
    await applyGuardedUiFrameResponse({
      frameHost,
      records: (async function* () {
        yield JSON.stringify({ type: "start", id: "tr-ui-root", version: 0 });
        yield JSON.stringify({
          id: "tr-ui-root",
          version: 0,
          r: { "": { kind: "html", value: "<p>hello</p>" } },
        });
        yield JSON.stringify({ id: "tr-ui-root", version: 0, r: { ":complete": true } });
      })(),
    });
    expect(apply.mock.calls.map(([chunk]) => chunk.type ?? Object.keys(chunk.r)[0])).toEqual([
      "start",
      "",
      ":complete",
    ]);

    apply.mockClear();
    await expect(
      applyGuardedUiFrameResponse({
        frameHost,
        records: (async function* () {
          yield JSON.stringify({ type: "start", id: "tr-ui-root", version: 1 });
          throw new Error("outer frame refused");
        })(),
      }),
    ).rejects.toThrow("outer frame refused");
    // An errored source leaves the open Frame to the caller's terminal policy.
    expect(apply.mock.calls.map(([chunk]) => chunk.type)).toEqual(["start"]);
  });

  test("a clean end with a started Frame makes the native host write its own error record", async () => {
    const apply = vi.fn();
    const frameHost = { apply } as unknown as ReturnType<typeof createFrameHost>;
    await applyGuardedUiFrameResponse({
      frameHost,
      records: (async function* () {
        yield JSON.stringify({ type: "start", id: "tr-ui-root", version: 2 });
      })(),
    });
    // Solid rc.10+: the guard must fail the source before a clean end (createUiNativeRecordGuard).
    expect(
      apply.mock.calls.map(([chunk]) => [chunk.type ?? Object.keys(chunk.r)[0], chunk.version]),
    ).toEqual([
      ["start", 2],
      [":error", 2],
    ]);
  });
  test("prepares without evaluating the projected module and rejects unadmitted slots", () => {
    const initialize = vi.fn();
    const prepared = prepareUiIslandRevision(input(plan(), { default: initialize }));
    expect(initialize).not.toHaveBeenCalled();
    prepared.dispose();
    expect(initialize).not.toHaveBeenCalled();
    expect(() => prepared.reveal()).toThrow(/no longer prepared/);

    expect(() =>
      prepareUiIslandRevision(
        input(plan([{ ...slot, component: { ...site, siteId: "s9" } }]), { default: initialize }),
      ),
    ).toThrow(/no admitted client implementation/);
    expect(() =>
      prepareUiIslandRevision(input(plan([slot, slot]), { default: initialize })),
    ).toThrow(/address is duplicated/);
  });

  test("runs only admitted island definitions and disposes a failed reveal", () => {
    vi.stubGlobal("_$HY", { r: {} });
    const initialize = vi.fn((client: { _$define: (slot: string, body: unknown) => void }) => {
      client._$define("app/main.tsx#App", () => "server-only registration is not requested");
    });
    const prepared = prepareUiIslandRevision(input(plan(), { default: initialize }));
    expect(() => prepared.reveal()).toThrow(`UI island implementation is absent: ${clientSlot}`);
    expect(initialize).toHaveBeenCalledOnce();
    expect(() => currentClient()).toThrow(/no client installed/);
  });

  test.each([
    [undefined, true],
    [false, false],
  ] as const)(
    "creates the island store with execution.runtimeTracking %s (store value %s)",
    (runtimeTracking, expected) => {
      vi.stubGlobal("_$HY", { r: {} });
      let seen: boolean | undefined;
      const prepared = prepareUiIslandRevision({
        ...input(plan(), {
          default: (client: { _$clientStore?: { runtimeTracking?: boolean } }) => {
            seen = client._$clientStore?.runtimeTracking;
            throw new Error("stop after reading the store");
          },
        }),
        ...(runtimeTracking === undefined ? {} : { runtimeTracking }),
      });
      expect(() => prepared.reveal()).toThrow("stop after reading the store");
      expect(seen).toBe(expected);
    },
  );

  test("the document's first reveal installs the reactive journal before the initializer only when asked", () => {
    vi.stubGlobal("_$HY", { r: {} });
    const events: string[] = [];
    registerClientReactiveJournal(
      () => ({
        dispose: () => {
          events.push("release-cap");
        },
      }),
      () => undefined,
      () => undefined,
      () => {
        events.push("install");
      },
    );
    const reveal = (reactiveJournal: boolean) => {
      const prepared = prepareUiIslandRevision({
        ...input(plan(), {
          default: () => {
            events.push("initialize");
            throw new Error("stop");
          },
        }),
        reactiveJournal,
      });
      expect(() => prepared.reveal()).toThrow("stop");
    };
    // Earlier reveals in this file already decided this module's document.
    resetClientReactiveJournalDecision();
    reveal(false);
    reveal(true);
    expect(events).toEqual(["initialize", "initialize"]);
    resetClientReactiveJournalDecision();
    reveal(true);
    reveal(true);
    expect(events).toEqual([
      "initialize",
      "initialize",
      "release-cap",
      "install",
      "initialize",
      "initialize",
    ]);
  });

  test("opens native hydration before authored code and lowers island Loading sites", () => {
    const initialize = vi.fn();
    const refused = prepareUiIslandRevision(input(plan(), { default: initialize }));
    expect(() => refused.reveal()).toThrow(/document carries no live hydration records/);
    expect(initialize).not.toHaveBeenCalled();

    vi.stubGlobal("_$HY", { r: {} });
    let lowered = false;
    const admitted = prepareUiIslandRevision(
      input(plan(), {
        default: (client: { _$at: unknown }) => {
          lowered = client._$at !== currentClient()._$at;
          throw new Error("stop after lowered initializer");
        },
      }),
    );
    expect(() => admitted.reveal()).toThrow("stop after lowered initializer");
    expect(lowered).toBe(true);
    expect(() => currentClient()).toThrow(/no client installed/);
  });

  test("selects the issued route for shared single-flight setup and refuses a roster without it", () => {
    vi.stubGlobal("_$HY", { r: {} });
    const issuedPlan = { ...plan(), routeIds: ["route:issued"] };
    const initialize = (client: { _$define: (slot: string, body: unknown) => void }) => {
      client._$define("app/main.tsx#App", () => "server-only registration is not requested");
    };
    // The module carries only the source-derived publication; the roster is the revision's.
    const publication = { revision: 2, routerSlot: "s3#native-router-root" };
    const withLeaf = (leafRouteId: string) => ({
      ...input(issuedPlan, {
        default: initialize,
        [NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT]: publication,
      }),
      nativeData: nativeDataOf({ leaves: [leafRouteId] }),
    });
    expect(() =>
      prepareUiIslandRevision({
        ...input(issuedPlan, { default: initialize }),
        routeId: "route:unknown",
      }),
    ).toThrow(/route differs from the issued document/);

    const matching = prepareUiIslandRevision({
      ...withLeaf("route:issued"),
      routeId: "route:issued",
    });
    expect(() => matching.reveal()).toThrow(`UI island implementation is absent: ${clientSlot}`);
    expect(() => currentClient()).toThrow(/no client installed/);

    const mismatched = prepareUiIslandRevision({
      ...withLeaf("route:other"),
      routeId: "route:issued",
    });
    expect(() => mismatched.reveal()).toThrow(/selected route is absent from roster/);
    expect(() => currentClient()).toThrow(/no client installed/);

    // An unmatched path's document (the Router's default page) names no route, so single-flight
    // holds no fixed leaf: the native root, which has children, is never in the leaf roster.
    const unmatched = prepareUiIslandRevision({ ...withLeaf("route:issued"), routeId: null });
    expect(() => unmatched.reveal()).toThrow(`UI island implementation is absent: ${clientSlot}`);
    expect(() => currentClient()).toThrow(/no client installed/);

    const rootOnly = prepareUiIslandRevision({
      ...withLeaf("route:root"),
      plan: plan(),
      routeId: null,
    });
    expect(() => rootOnly.reveal()).toThrow(`UI island implementation is absent: ${clientSlot}`);
    expect(() => currentClient()).toThrow(/no client installed/);
  });

  test("single-flight view ownership follows the live admitted route, read at each acceptance", async () => {
    const publication = Object.freeze({ revision: 2, routerSlot: "s3#native-router-root" });
    const identities = callableIdentities(
      { [saveKey]: "ref:save" },
      {
        actions: [
          {
            actionProjectionId: "action:save",
            declarationSiteId: "site:save",
            serverReferenceId: "ref:save",
          },
        ],
        routes: [
          { leafRouteId: "route:tasks", reads: [] },
          { leafRouteId: "route:settings", reads: [] },
        ],
      },
    );
    const requests: Headers[] = [];
    const invocation = createHttpInvocationTransport({
      fetch: async (_url, init) => {
        const headers = new Headers(init?.headers);
        requests.push(headers);
        const flight = headers.get("x-single-flight") === "true";
        return new Response(JSON.stringify(flight ? { value: "saved", data: {} } : "saved"), {
          headers: {
            "x-server-function-format": "8",
            ...(flight ? { "x-single-flight": "true" } : {}),
            "x-karst-invocation-id": `inv:live:${requests.length}`,
          },
        });
      },
    });
    const runtime = createAdmittedServerOperationRuntime(invocation, { identities });
    const store = installClientExecution(undefined, {
      releaseImageId: imageId,
      identities: runtime.identities,
    });
    // The live admitted leaf: a streamed navigation changes it without reinstalling the setup.
    let leaf: string | undefined = "route:tasks";
    const dispose = installGeneratedSingleFlight(publication, store, runtime, invocation, {
      route: () => (leaf === undefined ? undefined : [{ routeId: leaf, params: {} }]),
    });
    try {
      const action = runtime.bindManagedAction({
        actionProjectionId: "action:save",
        declarationSiteId: "site:save",
        callableKey: saveKey,
      });
      const leafOf = (headers: Headers) => {
        const decoded = decodeActiveQueryKeyRequest(headers.get(ACTIVE_QUERY_KEYS_HEADER));
        return decoded.ok ? decoded.request.leafRouteId : undefined;
      };
      await expect(action()).resolves.toBe("saved");
      leaf = "route:settings";
      await expect(action()).resolves.toBe("saved");
      expect(requests.map(leafOf)).toEqual(["route:tasks", "route:settings"]);
      // A route outside the admitted publication (a client-only preview's new page) and a
      // location Router cannot place both take a direct answer.
      for (const next of ["route:unknown", undefined]) {
        leaf = next;
        await expect(action()).resolves.toBe("saved");
        expect(requests.at(-1)!.get(ACTIVE_QUERY_KEYS_HEADER)).toBeNull();
        expect(requests.at(-1)!.get("x-single-flight")).toBeNull();
      }
      expect(requests).toHaveLength(4);
    } finally {
      dispose?.();
      runtime.retire();
      store.dispose();
    }
  });

  test("the identity cell's current table serves each acceptance; its restore serves the prior one", async () => {
    const publication = Object.freeze({ revision: 2, routerSlot: "s3#native-router-root" });
    const table = (callable: string, action: string, leaves: readonly string[]) =>
      callableIdentities(
        { [saveKey]: callable },
        {
          actions: [
            {
              actionProjectionId: "action:save",
              declarationSiteId: "site:save",
              serverReferenceId: action,
            },
          ],
          routes: leaves.map((leafRouteId) => ({ leafRouteId, reads: [] })),
        },
      );
    const urls: string[] = [];
    const flights: boolean[] = [];
    const invocation = createHttpInvocationTransport({
      fetch: async (url, init) => {
        urls.push(url);
        const flight = new Headers(init?.headers).get("x-single-flight") === "true";
        flights.push(flight);
        return new Response(JSON.stringify(flight ? { value: "saved", data: {} } : "saved"), {
          headers: {
            "x-server-function-format": "8",
            ...(flight ? { "x-single-flight": "true" } : {}),
            "x-karst-invocation-id": `inv:replace:${urls.length}`,
          },
        });
      },
    });
    const runtime = createAdmittedServerOperationRuntime(invocation, {
      identities: table("ref-save", "ref-save", ["route:tasks"]),
    });
    const store = installClientExecution(undefined, {
      releaseImageId: imageId,
      identities: runtime.identities,
    });
    let leaf = "route:tasks";
    const installed = installGeneratedSingleFlight(publication, store, runtime, invocation, {
      route: () => [{ routeId: leaf, params: {} }],
    })!;
    try {
      const action = runtime.bindManagedAction({
        actionProjectionId: "action:save",
        declarationSiteId: "site:save",
        callableKey: saveKey,
      });
      // B's table adds a leaf route: acceptance on it goes direct under A and single-flight under B.
      leaf = "route:added";
      await expect(action()).resolves.toBe("saved");
      const restore = runtime.identities.replace(
        table("ref-save", "ref-save", ["route:tasks", "route:added"]),
      );
      await expect(action()).resolves.toBe("saved");
      restore();
      await expect(action()).resolves.toBe("saved");
      expect(urls).toEqual([
        "/_server/data/ref-save",
        "/_server/data/ref-save",
        "/_server/data/ref-save",
      ]);
      expect(flights).toEqual([false, true, false]);
      // A body edit moves the action and its callable together: the same stub sends B's id.
      leaf = "route:tasks";
      const restoreMoved = runtime.identities.replace(
        table("ref-moved", "ref-moved", ["route:tasks"]),
      );
      await expect(action()).resolves.toBe("saved");
      expect(urls.at(-1)).toBe("/_server/data/ref-moved");
      restoreMoved();
      // A table whose action names another reference than the stub's callable refuses pre-send.
      const restoreSplit = runtime.identities.replace(
        table("ref-save", "ref-other", ["route:tasks"]),
      );
      const sent = urls.length;
      await expect(action()).rejects.toMatchObject({ code: "KST_SERVER_TRANSPORT_UNAVAILABLE" });
      expect(urls).toHaveLength(sent);
      restoreSplit();
      await expect(action()).resolves.toBe("saved");
      expect(urls.at(-1)).toBe("/_server/data/ref-save");
    } finally {
      installed();
      runtime.retire();
      store.dispose();
    }
  });

  test("binding a successor makes its table current: calls carry B's ids after commit; abort restores A's; a renewed server side reads the plain query once", async () => {
    vi.stubGlobal("_$HY", { r: {} });
    const sent: string[] = [];
    let invocations = 0;
    const invocation = createHttpInvocationTransport({
      fetch: async (url, init) => {
        const query = init?.method === "GET";
        sent.push(`${query ? "query" : "post"} ${url.split("?")[0]}`);
        return new Response(JSON.stringify(query ? "items" : { value: "saved", data: {} }), {
          headers: {
            "x-server-function-format": "8",
            ...(query ? {} : { "x-single-flight": "true" }),
            "x-karst-invocation-id": `inv:island:${++invocations}`,
          },
        });
      },
    });
    type Bind = (binding: unknown) => (...args: unknown[]) => Promise<unknown>;
    let operation: ((...args: unknown[]) => Promise<unknown>) | undefined;
    let action: ((...args: unknown[]) => Promise<unknown>) | undefined;
    let items: ((value: string) => Promise<unknown>) | undefined;
    const mount = document.createElement("main");
    mount.innerHTML = '<solid-frame data-fid="tr-ui-root"></solid-frame>';
    document.body.append(mount);
    const release = (suffix: string, extra: Partial<Parameters<typeof nativeDataOf>[0]> = {}) =>
      nativeDataOf({
        leaves: ["route:root"],
        actionReference: `ref-save-${suffix}`,
        query: { reference: `ref-items-${suffix}`, version: `items-${suffix}` },
        ...extra,
      });
    const handle = prepareUiIslandRevision({
      ...input(plan(), {
        default: (client: Record<PropertyKey, unknown>) => {
          (client._$define as (slot: string, body: unknown) => void)(clientSlot, () => null);
          // The module names source keys only.
          operation = (client[ADMITTED_SERVER_OPERATION_BINDER] as Bind)({ callableKey: saveKey });
          action = (client[MANAGED_ROUTER_ACTION_BINDER] as Bind)({
            actionProjectionId: "action:save",
            declarationSiteId: "site:save",
            callableKey: saveKey,
          });
          let target: (value: string) => Promise<unknown>;
          const q = createTransportQuery(query, (value: string) => target(value), "items");
          target = (
            client[NATIVE_ROUTER_QUERY_BINDER] as (
              plan: unknown,
            ) => (query: unknown) => (value: string) => Promise<unknown>
          )({
            ownerSlot: clientSlot,
            querySiteId: "site:items",
            queryId: "query:items",
            sourceCallableKey: itemsKey,
            routerKey: "items",
            arguments: { elements: [{ kind: "canonical" }] },
            result: { kind: "canonical" },
          })(q);
          items = q;
        },
        [NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT]: { revision: 2, routerSlot: "s3#router" },
      }),
      nativeData: release("a"),
      invocation,
      mount,
    });
    const imageB = asReleaseImageId(`b3:${"b".repeat(32)}`);
    const imageC = asReleaseImageId(`b3:${"d".repeat(32)}`);
    let call = 0;
    // One operation call, one managed action and one query request (fresh Router key each time).
    const sendAll = async () => {
      sent.length = 0;
      await expect(operation!()).resolves.toBe("saved");
      await expect(action!()).resolves.toBe("saved");
      await expect(items!(`call-${++call}`)).resolves.toBe("items");
      return [...sent];
    };
    const successor = (
      predecessorImageId: typeof imageId,
      successorImageId: typeof imageId,
      nativeData: NativeSolidDataOperations,
    ) =>
      handle.prepareBindingSuccessor({
        predecessorImageId,
        successorImageId,
        signalPlan: { imageId: successorImageId, predecessorImageId } as RuntimeSignalPlanV1,
        nativeData,
      });
    const underA = [
      "post /_server/data/ref-save-a",
      "post /_server/data/ref-save-a",
      "query /_server/data/ref-items-a",
    ];
    const underB = [
      "post /_server/data/ref-save-b",
      "post /_server/data/ref-save-b",
      "query /_server/data/ref-items-b",
    ];
    // The Router cache holds A's answer for a query whose source changed: the commit reloads it.
    revalidated.length = 0;
    try {
      handle.reveal();
      expect(await sendAll()).toEqual(underA);
      const aborted = successor(imageId, imageB, release("b"));
      aborted.abort();
      await Promise.resolve();
      // A query read while B's table was current re-reads under A's.
      expect(revalidated).toEqual([["items[", "items~karst~"]]);
      expect(await sendAll()).toEqual(underA);
      revalidated.length = 0;
      successor(imageId, imageB, release("b")).commit();
      await Promise.resolve();
      expect(revalidated).toEqual([["items[", "items~karst~"]]);
      expect(await sendAll()).toEqual(underB);

      // A binding whose abort throws still leaves B's table current.
      const failing = successor(imageB, imageC, release("c"));
      bindingAbortFault.armed = true;
      expect(() => failing.abort()).toThrow("binding abort fault");
      bindingAbortFault.armed = false;
      expect(await sendAll()).toEqual(underB);

      // A changed source key refuses at bind and keeps B's table: a moved action declaration
      // site, and a query whose source is another callable.
      expect(() => successor(imageB, imageC, release("c", { actionSiteId: "site:moved" }))).toThrow(
        /KST_SERVER_TRANSPORT_UNAVAILABLE/,
      );
      const otherSource = release("c");
      (otherSource.serverReferences as unknown[]).push({
        ...otherSource.serverReferences[0],
        serverReferenceId: "ref-other",
        callableId: "callable:other",
      });
      (
        otherSource.queries as unknown as { sourceServerReferenceId: string }[]
      )[0]!.sourceServerReferenceId = "ref-other";
      expect(() => successor(imageB, imageC, otherSource)).toThrow(/KST_QUERY_CAPABILITY_INVALID/);
      expect(await sendAll()).toEqual(underB);

      // A table without the issued route needs a new single-flight setup: refused at bind.
      expect(() => successor(imageB, imageC, release("c", { leaves: ["route:other"] }))).toThrow(
        /successor roster needs a new setup/,
      );
      expect(await sendAll()).toEqual(underB);

      // The release it runs delivered again with a renewed server side (an applied environment
      // change): a switch with no update reads the query, which has no live binding, once.
      await new Promise((resolve) => setTimeout(resolve, 0));
      revalidated.length = 0;
      handle.followServerSide();
      handle.followServerSide();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(revalidated).toHaveLength(1);
      expect([revalidated[0]!].flat().every((key) => key.startsWith("items"))).toBe(true);
    } finally {
      bindingAbortFault.armed = false;
      handle.dispose();
    }
  });

  test("maps the native slot address to the exact plan declaration", () => {
    expect(uiNativeSlotAddressV1(slot as unknown as UiPlanV1["slots"][number])).toBe(
      uiNativeSlotAddressV1({
        ...slot,
        component: { ...site, siteId: "s9" },
      } as unknown as UiPlanV1["slots"][number]),
    );
    expect(uiNativeSlotAddressV1(slot as unknown as UiPlanV1["slots"][number])).not.toBe(
      uiNativeSlotAddressV1({
        ...slot,
        occurrence: { ...slot.occurrence, siteId: "site-2" },
      } as unknown as UiPlanV1["slots"][number]),
    );
  });

  test("a levelled route requires the coordinator and the projected level Router; a single-root-Frame document needs neither", () => {
    const serverSite = { container: { kind: "module", modulePath: "app/main.tsx" }, siteId: "s2" };
    // Two levels (a pathless outlet root and one server leaf): the smallest levelled chain.
    const levelledPlan = {
      ...plan(),
      routeIds: ["leaf", "root"],
      sites: [...plan().sites, { site: serverSite, placement: "server", client: null }],
      routes: [
        {
          routeId: "leaf",
          component: serverSite,
          render: "server",
          params: [],
          search: false,
          slots: [],
          regions: [],
        },
        {
          routeId: "root",
          component: null,
          render: "outlet",
          params: [],
          search: false,
          slots: [],
          regions: [],
        },
      ],
    } as unknown as UiPlanV1;
    const nativeData = {
      actions: [],
      queries: [],
      router: {
        rootRouteId: "root",
        routes: [
          { routeId: "root", pathContract: "/", children: ["leaf"], preloadQueryUseSiteIds: [] },
          { routeId: "leaf", pathContract: "/leaf", children: [], preloadQueryUseSiteIds: [] },
        ],
      },
    } as unknown as NativeSolidDataOperations;
    const navigation = {
      intent: () => "document" as const,
      level: () => "",
      mounted() {},
      released() {},
      presented() {},
      writeHistory(write: () => void) {
        write();
      },
    };
    const levelRouter = {
      createRouter() {},
      defineRoutes() {},
      browserHistory() {},
      createBeforeLeave() {},
      serverRouteComponent() {},
    };
    const levelled = (module: Record<string, unknown>, withNavigation: boolean) => () =>
      prepareUiIslandRevision({
        ...input(levelledPlan, { default: vi.fn(), ...module }),
        nativeData,
        routeId: "leaf",
        ...(withNavigation ? { navigation } : {}),
      });
    expect(levelled({ _$karstUiLevelRouter: levelRouter }, false)).toThrow(
      /no navigation coordinator/,
    );
    expect(levelled({}, true)).toThrow(/no S5 Router/);
    expect(
      levelled({ _$karstUiLevelRouter: { ...levelRouter, serverRouteComponent: undefined } }, true),
    ).toThrow(/no S5 Router/);
    levelled({ _$karstUiLevelRouter: levelRouter }, true)().dispose();
    // An unlevelled document (no route facts, or no server level) keeps one island root Frame
    // whatever the module carries.
    prepareUiIslandRevision({ ...input(plan(), { default: vi.fn() }), navigation }).dispose();
    prepareUiIslandRevision({
      ...input(
        {
          ...levelledPlan,
          routes: [
            { ...levelledPlan.routes![0]!, render: "unbound", component: null },
            levelledPlan.routes![1]!,
          ],
        } as unknown as UiPlanV1,
        { default: vi.fn() },
      ),
      nativeData,
      routeId: "leaf",
      navigation,
    }).dispose();
    // A one-level chain (a single route, or an app without authored routes) keeps the single island
    // root Frame.
    prepareUiIslandRevision({
      ...input(levelledPlan, { default: vi.fn() }),
      nativeData,
      routeId: "root",
      navigation,
    }).dispose();
  });
});
