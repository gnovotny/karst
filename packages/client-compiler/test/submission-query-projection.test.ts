import { query } from "@solidjs/router";
import { describe, expect, it, vi } from "vitest";

import {
  configureGeneratedSolidSingleFlightClient,
  createSolidSingleFlightAdapter,
  type SolidSingleFlightActionManifest,
  type SolidSingleFlightActiveViewEntry,
} from "../../client-runtime/src/image/single-flight";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  decodeActiveQueryKeyRequest,
  createQueryRuntime,
  createQueryResponseMetadataV3,
  queryVersionId,
  type ActiveQuerySnapshotCapture,
  type QueryContract,
  type QueryScopeId,
} from "@karst/server-operation/query";
import {
  encodeTransportJson,
  encodeTransportTuple,
  TRANSPORT_CODEC_HEADER,
  type InvocationId,
} from "@karst/server-operation";
import {
  serializeString,
  SINGLE_FLIGHT_HEADER,
  subscribeFlightData,
} from "@solidjs/web/server-functions/client";

const NO_ARGUMENTS = (() => {
  const encoded = encodeTransportTuple([]);
  if (!encoded.ok) throw new Error("fixture arguments must encode");
  return encoded.encoded;
})();

/** One live `active-key` read whose public query keys every call as `cacheKey`. */
function activeEntry(
  cacheKey: string,
  snapshot: object | ActiveQuerySnapshotCapture,
  site = "use:tasks",
): SolidSingleFlightActiveViewEntry {
  return {
    settlement: "active-key",
    queryUseSiteId: site,
    queryId: "query:tasks",
    queryVersion: "tasks.v1",
    publicQuery: Object.assign(() => undefined, { key: cacheKey, keyFor: () => cacheKey }),
    snapshot:
      "target" in snapshot
        ? (snapshot as ActiveQuerySnapshotCapture)
        : {
            target: snapshot as never,
            versionId: queryVersionId("tasks.v1"),
            arguments: [],
            encodedArguments: NO_ARGUMENTS,
          },
  };
}

const TASKS_ROUTE = Object.freeze([{ routeId: "route:tasks", params: {} }]);

function manifestOf(
  transportId: string,
  entries: readonly SolidSingleFlightActiveViewEntry[] = [],
  actionId = transportId,
): SolidSingleFlightActionManifest {
  return {
    actionId,
    transportId,
    activeView: {
      leafRouteId: "route:tasks",
      capture: () => ({ ok: true, matches: TASKS_ROUTE, entries }),
    },
  };
}

/** An accepted invocation that has already succeeded with `result`. */
function succeeded<Result>(invocationId: InvocationId, result: Result) {
  return Promise.resolve(
    Object.freeze({
      ok: true as const,
      invocationId,
      settlement: Promise.resolve(
        Object.freeze({ status: "succeeded" as const, invocationId, result }),
      ),
    }),
  );
}

const singleFlightResponse = (body: string, flight = "true") =>
  new Response(body, {
    headers: { [SINGLE_FLIGHT_HEADER]: flight, "X-Server-Function-Format": "0" },
  });

/** Answers as the host does: flight data only for a request that asked for it. */
function hostFetch(requests: RequestInit[]) {
  return async (_url: unknown, init: RequestInit) => {
    requests.push(init);
    const flight = new Headers(init.headers).get(SINGLE_FLIGHT_HEADER) === "true";
    return new Response(
      JSON.stringify(flight ? { value: "saved", data: {} } : { value: "saved" }),
      {
        headers: {
          "X-Server-Function-Format": "8",
          "X-Karst-Invocation-Id": "inv:tasks.save",
          ...(flight ? { [SINGLE_FLIGHT_HEADER]: "true" } : {}),
        },
      },
    );
  };
}

/** A request the page sent as a direct call: no flight or active-key header. */
function expectDirectRequest(requests: readonly RequestInit[]) {
  expect(requests).toHaveLength(1);
  const headers = new Headers(requests[0]!.headers);
  expect(headers.get(SINGLE_FLIGHT_HEADER)).toBeNull();
  expect(headers.get(ACTIVE_QUERY_KEYS_HEADER)).toBeNull();
}

const tasksIdentities = (
  reads: readonly {
    queryUseSiteId: string;
    queryId: string;
    queryVersion: string;
    settlement: "active-key" | "route-preload";
  }[],
) =>
  Object.freeze({
    revision: 2 as const,
    optimisticMappings: Object.freeze([]),
    callables: Object.freeze([
      Object.freeze({ callableKey: "key:tasks.save", serverReferenceId: "ref:tasks.save" }),
    ]),
    actions: Object.freeze([
      Object.freeze({
        actionProjectionId: "tasks.save",
        declarationSiteId: "site:tasks.save",
        serverReferenceId: "ref:tasks.save",
      }),
    ]),
    queries: Object.freeze(
      reads.map((read) =>
        Object.freeze({
          queryId: read.queryId,
          queryVersion: read.queryVersion,
          sourceServerReferenceId: `server:${read.queryId}`,
          routerKey: read.queryId,
          declarationId: `declaration:${read.queryId}`,
        }),
      ),
    ),
    routes: Object.freeze([
      Object.freeze({
        leafRouteId: "route:tasks",
        reads: Object.freeze(reads.map((read) => Object.freeze(read))),
      }),
    ]),
  });

describe("managed query response carriers", () => {
  it("keeps mandatory active keys and dispatches when combined coverage exceeds the header", async () => {
    const queryRef = Object.assign((..._args: readonly unknown[]) => undefined, {
      key: "tasks",
      keyFor: (...args: readonly unknown[]) => `tasks:${String(args[0])}`,
    });
    const tokens = Array.from({ length: 200 }, (_, index) => index.toString(16).padStart(32, "0"));
    const coverage = { revision: 1 as const, rosterRevision: 1, tokens };
    const entries = ["a", "b"].map((value, index) => {
      const encoded = encodeTransportTuple([value]);
      if (!encoded.ok) throw new Error("fixture arguments cannot encode");
      return {
        settlement: "active-key" as const,
        queryUseSiteId: `use:${index}`,
        queryId: `query:${index}`,
        queryVersion: `version:${index}`,
        sourceServerReferenceId: `server:${index}`,
        publicQuery: queryRef,
        snapshot: {
          target: Object.freeze({}) as never,
          versionId: queryVersionId(`version:${index}`),
          arguments: [value],
          encodedArguments: encoded.encoded,
        },
      };
    });
    const reportCoverageCapacity = vi.fn();
    const adapter = createSolidSingleFlightAdapter({
      captureCoverage: () => coverage,
      reportCoverageCapacity,
    });
    let header: string | null = null;
    const accepted = await adapter.captureAcceptance({
      manifest: manifestOf("server:save", entries, "action:save"),
      submissionId: "submission:capacity" as never,
      accept: () => {
        const init = adapter.prepareRequest(
          { method: "POST", headers: {} },
          { id: "server:save", meta: {} },
        );
        if (init instanceof Promise) throw new Error("request hook must be synchronous");
        header = new Headers(init.headers).get(ACTIVE_QUERY_KEYS_HEADER);
        return succeeded("inv:capacity" as InvocationId, "saved");
      },
    });
    if (!accepted.ok) throw new Error("capacity action must be accepted");
    // The case delivers no flight response, so its settlement refuses.
    await expect(accepted.settlement).rejects.toThrow("managed single-flight response refused");
    const decoded = decodeActiveQueryKeyRequest(header);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.request.keys).toHaveLength(2);
    expect(decoded.request.keys.every((row) => row.coverage === undefined)).toBe(true);
    // Once at acceptance and once when the request is prepared, for each covered read.
    expect(reportCoverageCapacity).toHaveBeenCalledTimes(4);
    expect(reportCoverageCapacity.mock.calls[0]![2]).toMatchObject({
      axis: "request-header-bytes",
      limit: 12_288,
    });
    expect(reportCoverageCapacity.mock.calls[0]![2].actual).toBeGreaterThan(12_288);
  });
  it("materializes one generated action/route manifest from the release identities", () => {
    const disposeTransportAdapter = vi.fn();
    const installSolidServerFunctionClient = vi.fn(() => disposeTransportAdapter);
    const setup = configureGeneratedSolidSingleFlightClient({
      currentRoute: () => TASKS_ROUTE,
      invocationTransport: { installSolidServerFunctionClient },
      identities: () =>
        tasksIdentities([
          {
            queryUseSiteId: "use:tasks",
            queryId: "query:tasks",
            queryVersion: "tasks.v1",
            settlement: "active-key",
          },
        ]),
      captureActiveView: () => Object.freeze({ ok: true as const, entries: Object.freeze([]) }),
    });
    const manifest = setup.manifestFor("tasks.save", "route:tasks");
    expect(manifest).toMatchObject({
      actionId: "tasks.save",
      transportId: "ref:tasks.save",
      activeView: { leafRouteId: "route:tasks" },
    });
    expect(installSolidServerFunctionClient).toHaveBeenCalledWith({
      prepareRequest: setup.adapter.prepareRequest,
      responseHandler: setup.adapter.responseHandler,
    });
    expect(() => setup.manifestFor("tasks.forged", "route:tasks")).toThrow(
      "action is not admitted",
    );
    setup.dispose();
    expect(disposeTransportAdapter).toHaveBeenCalledOnce();
  });

  it("requires the Solid response hook only when the release identities admit an action", () => {
    const actionlessIdentities = Object.freeze({
      revision: 2 as const,
      optimisticMappings: Object.freeze([]),
      callables: Object.freeze([]),
      actions: Object.freeze([]),
      queries: Object.freeze([]),
      routes: Object.freeze([
        Object.freeze({
          leafRouteId: "route:root",
          reads: Object.freeze([]),
        }),
      ]),
    });
    const setup = configureGeneratedSolidSingleFlightClient({
      currentRoute: () => TASKS_ROUTE,
      invocationTransport: {},
      identities: () => actionlessIdentities,
      captureActiveView: () =>
        Object.freeze({
          ok: true as const,
          entries: Object.freeze([]),
        }),
    });

    expect(() => setup.manifestFor("action:absent", "route:root")).toThrow(
      "action is not admitted",
    );
    expect(() => setup.dispose()).not.toThrow();
    expect(() =>
      configureGeneratedSolidSingleFlightClient({
        currentRoute: () => TASKS_ROUTE,
        invocationTransport: {},
        identities: () =>
          Object.freeze({
            ...actionlessIdentities,
            actions: Object.freeze([
              Object.freeze({
                actionProjectionId: "action:save",
                declarationSiteId: "site:save",
                serverReferenceId: "reference:save",
              }),
            ]),
          }),
        captureActiveView: () =>
          Object.freeze({
            ok: true as const,
            entries: Object.freeze([]),
          }),
      }),
    ).toThrow("the transport has no Solid response hook");
  });

  it("names the route read at capture, and refuses a capture whose leaf moved since acceptance", () => {
    let route: readonly { routeId: string; params: Record<string, string> }[] | undefined = [
      { routeId: "route:tasks", params: { id: "1" } },
    ];
    const setup = configureGeneratedSolidSingleFlightClient({
      currentRoute: () => route,
      invocationTransport: { installSolidServerFunctionClient: () => () => undefined },
      identities: () => tasksIdentities([]),
      captureActiveView: () => Object.freeze({ ok: true as const, entries: Object.freeze([]) }),
    });
    const { capture } = setup.manifestFor("tasks.save", "route:tasks").activeView;
    expect(capture()).toMatchObject({ ok: true, matches: route });
    // A param change on the same leaf is read again: the request names the document's params now.
    route = [{ routeId: "route:tasks", params: { id: "2" } }];
    expect(capture()).toMatchObject({ ok: true, matches: route });
    route = [{ routeId: "route:other", params: {} }];
    expect(capture()).toEqual({ ok: false, reason: "active-route-changed" });
    route = undefined;
    expect(capture()).toEqual({ ok: false, reason: "active-route-changed" });
    setup.dispose();
  });

  // A navigation, or a source preview's reads, can change the view: Router reads again instead.
  it("sends the action directly when the leaf moves between acceptance and the request", async () => {
    let route: readonly { routeId: string; params: Record<string, string> }[] = TASKS_ROUTE;
    const requests: RequestInit[] = [];
    const transport = createHttpInvocationTransport({ fetch: hostFetch(requests) });
    const setup = configureGeneratedSolidSingleFlightClient({
      currentRoute: () => route,
      invocationTransport: transport,
      identities: () => tasksIdentities([]),
      captureActiveView: () => Object.freeze({ ok: true as const, entries: Object.freeze([]) }),
    });
    try {
      const submissionId = "submission:moved" as never;
      const accepted = await setup.captureAcceptance({
        actionProjectionId: "tasks.save",
        leafRouteId: "route:tasks",
        submissionId,
        // Acceptance captured route:tasks; a navigation lands before the request captures again.
        accept: () => {
          route = [{ routeId: "route:other", params: {} }];
          return transport.acceptServerReference!({
            serverReferenceId: "ref:tasks.save",
            transport: "operation",
            args: [],
            signal: new AbortController().signal,
          });
        },
      });
      if (!accepted.ok) throw new Error(`expected a direct call, got ${accepted.code}`);
      await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
      expectDirectRequest(requests);
      expect(setup.adapter.takeCapturedSettlement(submissionId, accepted.invocationId)).toBe(
        "direct",
      );
    } finally {
      setup.dispose();
    }
  });

  // A client-only preview of a new page carries no table: its route is not on the saved roster.
  it("sends the action directly from a leaf the roster does not list", async () => {
    const route = [{ routeId: "route:new", params: {} }] as const;
    const requests: RequestInit[] = [];
    const transport = createHttpInvocationTransport({ fetch: hostFetch(requests) });
    const setup = configureGeneratedSolidSingleFlightClient({
      currentRoute: () => route,
      invocationTransport: transport,
      identities: () => tasksIdentities([]),
      captureActiveView: () => Object.freeze({ ok: true as const, entries: Object.freeze([]) }),
    });
    try {
      const submissionId = "submission:off-roster" as never;
      const accepted = await setup.captureAcceptance({
        actionProjectionId: "tasks.save",
        leafRouteId: "route:new",
        submissionId,
        accept: () =>
          transport.acceptServerReference!({
            serverReferenceId: "ref:tasks.save",
            transport: "operation",
            args: [],
            signal: new AbortController().signal,
          }),
      });
      if (!accepted.ok) throw new Error(`expected a direct call, got ${accepted.code}`);
      await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
      expectDirectRequest(requests);
      expect(setup.adapter.takeCapturedSettlement(submissionId, accepted.invocationId)).toBe(
        "direct",
      );
    } finally {
      setup.dispose();
    }
  });

  it("refuses an action the identity table does not admit", async () => {
    const setup = configureGeneratedSolidSingleFlightClient({
      currentRoute: () => TASKS_ROUTE,
      invocationTransport: { installSolidServerFunctionClient: () => () => undefined },
      identities: () => tasksIdentities([]),
      captureActiveView: () => Object.freeze({ ok: true as const, entries: Object.freeze([]) }),
    });
    const accept = vi.fn();
    await expect(
      setup.captureAcceptance({
        actionProjectionId: "tasks.unknown",
        leafRouteId: "route:tasks",
        submissionId: "submission:unknown" as never,
        accept,
      }),
    ).resolves.toMatchObject({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE" });
    expect(accept).not.toHaveBeenCalled();
    setup.dispose();
  });

  it("sends directly when a capture throws, at acceptance or at the request, and reports it once", async () => {
    const requests: RequestInit[] = [];
    const transport = createHttpInvocationTransport({ fetch: hostFetch(requests) });
    const faults = vi.fn();
    let throwAt = 1;
    let captures = 0;
    const setup = configureGeneratedSolidSingleFlightClient({
      currentRoute: () => TASKS_ROUTE,
      invocationTransport: transport,
      identities: () => tasksIdentities([]),
      captureActiveView: () => {
        if (++captures === throwAt) throw new Error("a Karst bug in capture");
        return Object.freeze({ ok: true as const, entries: Object.freeze([]) });
      },
      onCaptureFault: faults,
    });
    const send = (submissionId: string) =>
      setup.captureAcceptance({
        actionProjectionId: "tasks.save",
        leafRouteId: "route:tasks",
        submissionId: submissionId as never,
        accept: () =>
          transport.acceptServerReference!({
            serverReferenceId: "ref:tasks.save",
            transport: "operation",
            args: [],
            signal: new AbortController().signal,
          }),
      });
    try {
      // Throws at acceptance: the first capture.
      const first = await send("submission:throw-accept");
      if (!first.ok) throw new Error(`expected a direct call, got ${first.code}`);
      await first.settlement;
      // Throws at the request: acceptance captured, the request's capture throws.
      captures = 0;
      throwAt = 2;
      const second = await send("submission:throw-request");
      if (!second.ok) throw new Error(`expected a direct call, got ${second.code}`);
      await second.settlement;
      expect(requests.map((r) => new Headers(r.headers).get(SINGLE_FLIGHT_HEADER))).toEqual([
        null,
        null,
      ]);
      expect(
        setup.adapter.takeCapturedSettlement(
          "submission:throw-request" as never,
          second.invocationId,
        ),
      ).toBe("direct");
      expect(faults).toHaveBeenCalledOnce();
    } finally {
      setup.dispose();
    }
  });

  it("accepts an omitted inactive active-view read before dispatch", async () => {
    const setup = configureGeneratedSolidSingleFlightClient({
      currentRoute: () => TASKS_ROUTE,
      invocationTransport: { installSolidServerFunctionClient: () => () => undefined },
      identities: () =>
        tasksIdentities([
          {
            queryUseSiteId: "use:tasks",
            queryId: "query:tasks",
            queryVersion: "tasks.v1",
            settlement: "active-key",
          },
          {
            queryUseSiteId: "use:inactive",
            queryId: "query:inactive",
            queryVersion: "inactive.v1",
            settlement: "route-preload",
          },
        ]),
      captureActiveView: () => Object.freeze({ ok: true as const, entries: Object.freeze([]) }),
    });
    const accept = vi.fn(() => succeeded("invocation:incomplete" as InvocationId, "saved"));
    const accepted = await setup.captureAcceptance({
      actionProjectionId: "tasks.save",
      leafRouteId: "route:tasks",
      submissionId: "submission:incomplete" as never,
      accept,
    });
    expect(accepted.ok).toBe(true);
    expect(accept).toHaveBeenCalledOnce();
    if (accepted.ok)
      await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    setup.dispose();
  });

  it.each(["duplicate", "extra", "mismatch"] as const)(
    "sends the action directly when the active view is a %s roster",
    async (reason) => {
      const entry = activeEntry("tasks[]", Object.freeze({}));
      const entries =
        reason === "duplicate"
          ? [entry, { ...entry }]
          : reason === "extra"
            ? [entry, { ...entry, queryUseSiteId: "use:extra" }]
            : [{ ...entry, queryId: "query:other" }];
      const requests: RequestInit[] = [];
      const transport = createHttpInvocationTransport({ fetch: hostFetch(requests) });
      const setup = configureGeneratedSolidSingleFlightClient({
        currentRoute: () => TASKS_ROUTE,
        invocationTransport: transport,
        identities: () =>
          tasksIdentities([
            {
              queryUseSiteId: "use:tasks",
              queryId: "query:tasks",
              queryVersion: "tasks.v1",
              settlement: "active-key",
            },
          ]),
        captureActiveView: () =>
          Object.freeze({ ok: true as const, entries: Object.freeze(entries) }),
      });
      try {
        expect(setup.manifestFor("tasks.save", "route:tasks").activeView.capture()).toEqual({
          ok: false,
          reason: "active-view-roster-mismatch",
        });
        const submissionId = `submission:${reason}` as never;
        const accepted = await setup.captureAcceptance({
          actionProjectionId: "tasks.save",
          leafRouteId: "route:tasks",
          submissionId,
          accept: () =>
            transport.acceptServerReference!({
              serverReferenceId: "ref:tasks.save",
              transport: "operation",
              args: [],
              signal: new AbortController().signal,
            }),
        });
        if (!accepted.ok) throw new Error(`expected a direct call, got ${accepted.code}`);
        await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
        expectDirectRequest(requests);
        expect(setup.adapter.takeCapturedSettlement(submissionId, accepted.invocationId)).toBe(
          "direct",
        );
      } finally {
        setup.dispose();
      }
    },
  );

  it("captures active arguments before dispatch and puts only their canonical key on the request", async () => {
    const queries = createQueryRuntime({
      producer: { open: () => Object.freeze({ dispose: () => undefined }) },
    });
    const contract: QueryContract<readonly [string], readonly string[]> = Object.freeze({
      versionId: queryVersionId("tasks.v1"),
      arguments: Object.freeze({ elements: Object.freeze([{ kind: "string" as const }]) }),
      result: Object.freeze({
        kind: "array" as const,
        element: Object.freeze({ kind: "string" as const }),
      }),
    });
    const opened = queries.openBinding<readonly string[]>({
      owner: "TaskList@app",
      occurrence: "tasks",
    });
    if (!opened.ok) throw new Error("query binding must open");
    opened.binding.select({
      contract,
      arguments: Object.freeze(["selected"]),
      scope: Object.freeze({}) as QueryScopeId,
    });
    const publicQuery = Object.assign((..._args: readonly unknown[]) => Promise.resolve([]), {
      key: "tasks",
      keyFor: (value: unknown) => `tasks:${String(value)}`,
    });
    const adapter = createSolidSingleFlightAdapter();
    const manifest: SolidSingleFlightActionManifest = {
      actionId: "tasks.save",
      transportId: "tasks.save",
      activeView: {
        leafRouteId: "route:tasks",
        capture: () => {
          const snapshot = opened.binding.captureActiveSnapshot();
          if (snapshot === undefined) return { ok: false as const, reason: "inactive" };
          return {
            ok: true as const,
            matches: TASKS_ROUTE,
            entries: Object.freeze([
              Object.freeze({
                settlement: "active-key" as const,
                queryUseSiteId: "use:tasks",
                queryId: "query:tasks",
                queryVersion: "tasks.v1",
                publicQuery,
                snapshot,
              }),
            ]),
          };
        },
      },
    };
    let header: string | null = null;
    const responseBody = await serializeString({
      value: Object.freeze({ saved: true }),
      data: Object.freeze({ "tasks:selected": Object.freeze(["committed"]) }),
    });
    const accepted = await adapter.captureAcceptance({
      manifest,
      submissionId: "submission:active" as never,
      accept: () => {
        const prepared = adapter.prepareRequest({}, { id: "tasks.save", meta: {} });
        if (prepared instanceof Promise) throw new Error("test hook must stay synchronous");
        header = new Headers(prepared.headers).get(ACTIVE_QUERY_KEYS_HEADER);
        const context = adapter.responseHandler.capture?.({ id: "tasks.save", meta: {} });
        adapter.responseHandler.handle(singleFlightResponse(responseBody), {
          id: "tasks.save",
          meta: {},
          args: [],
          context,
        });
        return succeeded("invocation:active" as InvocationId, Object.freeze({ saved: true }));
      },
    });
    if (!accepted.ok) throw new Error("active action must be accepted");
    await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    expect(decodeActiveQueryKeyRequest(header)).toMatchObject({
      ok: true,
      request: {
        leafRouteId: "route:tasks",
        keys: [
          {
            queryUseSiteId: "use:tasks",
            queryVersion: "tasks.v1",
            arguments: ["selected"],
          },
        ],
      },
    });
    const decoded = decodeActiveQueryKeyRequest(header);
    if (!decoded.ok) throw new Error("active-key header must decode");
    expect(decoded.request.keys[0]).not.toHaveProperty("scope");
  });

  it("pairs each producer of a shared key against the complete captured roster", async () => {
    const key = "tasks[]";
    const sourceServerReferenceId = "server:tasks";
    const token = "c".repeat(32);
    const coverage = { revision: 1 as const, rosterRevision: 3, tokens: [token] };
    const value = ["committed"];
    const metadata = createQueryResponseMetadataV3({
      queryKey: key,
      sourceServerReferenceId,
      encodedArguments: NO_ARGUMENTS,
      binding: "binding_shared",
      head: { streamId: "stream:shared", position: "1" },
      value,
      coverageRequest: coverage,
      coverage: { revision: 1, rosterRevision: 3, rows: [{ token, status: "uncovered" }] },
    });
    if (metadata === undefined) throw new Error("fixture metadata cannot encode");
    // Each producer's source as the current table maps its callable key.
    const source = Object.freeze({
      callableKey: "key:tasks",
      serverReferenceId: sourceServerReferenceId,
    });
    const first = { ...activeEntry(key, Object.freeze({}), "use:first"), source };
    const active = { ...activeEntry(key, Object.freeze({}), "use:active"), source };
    const acceptPairedValue = vi.fn((_input: unknown) => true);
    const adapter = createSolidSingleFlightAdapter({
      captureCoverage: (query) => (query === active.publicQuery ? coverage : undefined),
      captureProducerEpoch: (query) => (query === active.publicQuery ? 2 : 1),
      // Each producer's live session's request sequence as the action is sent.
      captureRequestSequence: (query) => (query === active.publicQuery ? 7 : 3),
      acceptPairedValue,
    });
    const decoded = { value: "saved", data: { [key]: value }, karstQueries: { [key]: metadata } };
    const responseBody = await serializeString(decoded);
    let activeHeader: string | null = null;
    const accepted = await adapter.captureAcceptance({
      manifest: manifestOf("tasks.save", [first, active]),
      submissionId: "submission:shared-key" as never,
      accept: () => {
        const prepared = adapter.prepareRequest({}, { id: "tasks.save", meta: {} });
        if (prepared instanceof Promise) throw new Error("request hook must be synchronous");
        activeHeader = new Headers(prepared.headers).get(ACTIVE_QUERY_KEYS_HEADER);
        const context = adapter.responseHandler.capture?.({ id: "tasks.save", meta: {} });
        const response = singleFlightResponse(responseBody);
        adapter.responseHandler.handle(response, { id: "tasks.save", meta: {}, args: [], context });
        adapter.responseHandler.decoded?.(response, {
          id: "tasks.save",
          meta: {},
          args: [],
          context,
          payload: decoded,
          result: "saved",
        });
        return succeeded("invocation:shared-key" as InvocationId, "saved");
      },
    });
    if (!accepted.ok) throw new Error("shared-key action must be accepted");
    await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    expect(decodeActiveQueryKeyRequest(activeHeader)).toMatchObject({
      ok: true,
      request: {
        keys: [{ queryUseSiteId: "use:active", coverage }, { queryUseSiteId: "use:first" }],
      },
    });
    expect(acceptPairedValue.mock.calls.map(([input]) => input)).toEqual([
      expect.objectContaining({
        metadata,
        coverageRequest: coverage,
        producerEpoch: 1,
        requestSequence: 3,
      }),
      expect.objectContaining({
        metadata,
        coverageRequest: coverage,
        producerEpoch: 2,
        requestSequence: 7,
      }),
    ]);
  });

  it("settles an unclassified active view as a direct call", async () => {
    const adapter = createSolidSingleFlightAdapter();
    const invocationId = "invocation:unclassified" as InvocationId;
    const accept = vi.fn(() => succeeded(invocationId, "saved"));
    const submissionId = "submission:unclassified" as never;
    const accepted = await adapter.captureAcceptance({
      manifest: {
        actionId: "tasks.save",
        transportId: "tasks.save",
        activeView: {
          leafRouteId: "route:tasks",
          capture: () => ({ ok: false, reason: "unclassified-active-read" }),
        },
      },
      submissionId,
      accept,
    });
    if (!accepted.ok) throw new Error(`expected a direct call, got ${accepted.code}`);
    await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    expect(accept).toHaveBeenCalledOnce();
    expect(adapter.takeCapturedSettlement(submissionId, invocationId)).toBe("direct");
  });

  it("refuses a request hook for a different action before its transport runs", async () => {
    const adapter = createSolidSingleFlightAdapter();
    const accepted = await adapter.captureAcceptance({
      manifest: manifestOf("tasks.save", [activeEntry("tasks:one", Object.freeze({}))]),
      submissionId: "submission:wrong-action" as never,
      accept: () => adapter.prepareRequest({}, { id: "other.action", meta: {} }) as never,
    });
    expect(accepted).toMatchObject({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE" });
  });

  it("delivers dated HTTP flight data to the native consumer before accepted settlement", async () => {
    const milliseconds = 1791936000123;
    const payload = { value: true, data: { "tasks[]": [{ due: new Date(milliseconds) }] } };
    const encoded = encodeTransportJson(payload);
    if (!encoded.ok || encoded.codec === undefined) throw new Error("expected dated fixture");
    const adapter = createSolidSingleFlightAdapter();
    const target = Object.freeze({}) as never;
    const manifest = manifestOf(
      "reference:tasks.save",
      [activeEntry("tasks[]", target)],
      "tasks.save",
    );
    const transport = createHttpInvocationTransport({
      fetch: async () =>
        new Response(encoded.body, {
          headers: {
            [SINGLE_FLIGHT_HEADER]: "true",
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:dated-flight",
            [TRANSPORT_CODEC_HEADER]: encoded.codec!,
          },
        }),
    });
    const uninstall = transport.installSolidServerFunctionClient!({
      prepareRequest: adapter.prepareRequest,
      responseHandler: adapter.responseHandler,
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const consumer = vi.fn(async (data: unknown) => {
      expect((data as typeof payload.data)["tasks[]"][0]!.due).toBeInstanceOf(Date);
      expect((data as typeof payload.data)["tasks[]"][0]!.due.getTime()).toBe(milliseconds);
      (data as typeof payload.data)["tasks[]"][0]!.due.setTime(0);
      await gate;
    });
    const unsubscribe = subscribeFlightData(consumer);
    let settled = false;
    try {
      const accepted = await adapter.captureAcceptance({
        manifest,
        submissionId: "submission:dated-flight" as never,
        accept: () =>
          transport.acceptServerReference!({
            serverReferenceId: manifest.transportId,
            args: [],
            signal: new AbortController().signal,
          }),
      });
      if (!accepted.ok) throw new Error("expected accepted dated action");
      const settlement = Promise.resolve(accepted.settlement).then((result) => {
        settled = true;
        return result;
      });
      await vi.waitFor(() => expect(consumer).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
      release();
      await expect(settlement).resolves.toMatchObject({ status: "succeeded", result: true });
      const snapshots = adapter.takeCapturedSettlement(
        "submission:dated-flight" as never,
        accepted.invocationId,
      );
      if (snapshots === undefined || snapshots === "direct") throw new Error("no flight snapshots");
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]!.target).toBe(target);
      const value = snapshots[0]!.value as { due: Date }[];
      expect(value[0]!.due).toBeInstanceOf(Date);
      expect(value[0]!.due.getTime()).toBe(milliseconds);
      expect(consumer).toHaveBeenCalledOnce();
    } finally {
      release();
      unsubscribe();
      uninstall();
    }
  });

  it.each([
    { source: "named", data: Object.freeze({}), expectedConsumerCalls: 0 },
    { source: "true", data: undefined, expectedConsumerCalls: 1 },
  ])(
    "refuses a $source flight payload that cannot settle the exact manifest",
    async ({ source, data, expectedConsumerCalls }) => {
      const consumer = vi.fn();
      const unsubscribe = subscribeFlightData(consumer);
      try {
        const adapter = createSolidSingleFlightAdapter();
        const responseBody = await serializeString({
          value: Object.freeze({ saved: true }),
          data,
        });
        const accepted = await adapter.captureAcceptance({
          manifest: manifestOf("tasks.save"),
          submissionId: `submission:${source}` as never,
          accept: () => {
            const context = adapter.responseHandler.capture?.({ id: "tasks.save", meta: {} });
            adapter.responseHandler.handle(singleFlightResponse(responseBody, source), {
              id: "tasks.save",
              meta: {},
              args: [],
              context,
            });
            return succeeded(
              `invocation:${source}` as InvocationId,
              Object.freeze({ saved: true }),
            );
          },
        });
        if (!accepted.ok) throw new Error("fixture action must be accepted");
        await expect(accepted.settlement).rejects.toThrow("managed single-flight response refused");
        expect(consumer).toHaveBeenCalledTimes(expectedConsumerCalls);
        if (expectedConsumerCalls === 1)
          expect(consumer).toHaveBeenCalledWith(undefined, expect.any(Object));
      } finally {
        unsubscribe();
      }
    },
  );

  it("rejects accepted action settlement when its flight consumer fails", async () => {
    const consumerError = new Error("router flight consumer failed");
    const unsubscribe = subscribeFlightData(() => Promise.reject(consumerError));
    try {
      const adapter = createSolidSingleFlightAdapter();
      const responseBody = await serializeString({
        value: Object.freeze({ saved: true }),
        data: Object.freeze({}),
      });
      const submissionId = "submission:consumer-failure" as never;
      const invocationId = "invocation:consumer-failure" as InvocationId;
      const accepted = await adapter.captureAcceptance({
        manifest: manifestOf("tasks.save"),
        submissionId,
        accept: () => {
          const context = adapter.responseHandler.capture?.({ id: "tasks.save", meta: {} });
          adapter.responseHandler.handle(
            new Response(responseBody, {
              headers: {
                [SINGLE_FLIGHT_HEADER]: "true",
                "X-Server-Function-Format": "0",
              },
            }),
            { id: "tasks.save", meta: {}, args: [], context },
          );
          return Promise.resolve(
            Object.freeze({
              ok: true as const,
              invocationId,
              settlement: Promise.resolve(
                Object.freeze({
                  status: "succeeded" as const,
                  invocationId,
                  result: Object.freeze({ saved: true }),
                }),
              ),
            }),
          );
        },
      });
      expect(accepted.ok).toBe(true);
      if (!accepted.ok) throw new Error("fixture action must be accepted");
      await expect(accepted.settlement).rejects.toThrow("managed single-flight response refused");
      expect(adapter.takeCapturedSettlement(submissionId, invocationId)).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });

  it("keeps a captured action frame through an earlier async request adapter", async () => {
    const manifest = manifestOf(
      "reference:tasks.save",
      [activeEntry("tasks[]", Object.freeze({}))],
      "tasks.save",
    );
    let releaseAdapter!: () => void;
    const adapterGate = new Promise<void>((resolve) => {
      releaseAdapter = resolve;
    });
    const requests: RequestInit[] = [];
    const transport = createHttpInvocationTransport({
      fetch: async (_url, init) => {
        requests.push(init);
        const managed = new Headers(init.headers).get(SINGLE_FLIGHT_HEADER) === "true";
        return new Response(
          JSON.stringify(
            managed ? { value: "saved", data: { "tasks[]": ["fresh"] } } : { value: "ordinary" },
          ),
          {
            headers: {
              "X-Server-Function-Format": "8",
              "X-Karst-Invocation-Id": managed ? "inv:managed" : "inv:ordinary",
              ...(managed ? { [SINGLE_FLIGHT_HEADER]: "true" } : {}),
            },
          },
        );
      },
    });
    transport.installSolidServerFunctionClient!({
      async prepareRequest(init) {
        await adapterGate;
        return init;
      },
    });
    const adapter = createSolidSingleFlightAdapter();
    transport.installSolidServerFunctionClient!({
      prepareRequest: adapter.prepareRequest,
      responseHandler: adapter.responseHandler,
    });
    let capturedFrame: unknown;
    const managed = adapter.captureAcceptance({
      manifest,
      submissionId: "submission:async-adapter" as never,
      accept: () => {
        capturedFrame = adapter.responseHandler.capture?.({ id: manifest.transportId, meta: {} });
        return transport.acceptServerReference!({
          serverReferenceId: manifest.transportId,
          transport: "operation",
          args: ["managed"],
          signal: new AbortController().signal,
        });
      },
    });
    const ordinary = transport.acceptServerReference!({
      serverReferenceId: manifest.transportId,
      transport: "operation",
      args: ["ordinary"],
      signal: new AbortController().signal,
    });
    expect(requests).toHaveLength(0);
    releaseAdapter();
    const [managedAccepted, ordinaryAccepted] = await Promise.all([managed, ordinary]);
    expect(managedAccepted.ok).toBe(true);
    expect(ordinaryAccepted.ok).toBe(true);
    if (!managedAccepted.ok || !ordinaryAccepted.ok) return;
    await expect(managedAccepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    await expect(ordinaryAccepted.settlement).resolves.toMatchObject({ status: "succeeded" });
    expect(requests).toHaveLength(2);
    const managedRequest = requests.find(
      (request) => new Headers(request.headers).get(SINGLE_FLIGHT_HEADER) === "true",
    );
    const ordinaryRequest = requests.find(
      (request) => new Headers(request.headers).get(SINGLE_FLIGHT_HEADER) === null,
    );
    expect(managedRequest).toBeDefined();
    expect(ordinaryRequest).toBeDefined();
    expect(
      decodeActiveQueryKeyRequest(
        new Headers(managedRequest!.headers).get(ACTIVE_QUERY_KEYS_HEADER),
      ),
    ).toMatchObject({ ok: true, request: { keys: [{ queryUseSiteId: "use:tasks" }] } });
    expect(new Headers(ordinaryRequest!.headers).get(ACTIVE_QUERY_KEYS_HEADER)).toBeNull();
    expect(() =>
      adapter.prepareRequest({}, {
        id: manifest.transportId,
        meta: {},
        captured: capturedFrame,
      } as never),
    ).toThrow("request frame is stale");
  });

  it("requires one response payload carrying every captured key without reading Router cache", async () => {
    const cacheKey = "tasks.exact[]";
    const manifest = manifestOf(
      "reference:tasks.exact.save",
      [activeEntry(cacheKey, Object.freeze({}))],
      "tasks.exact.save",
    );
    const settle = async (
      suffix: string,
      responseValues: readonly ("missing" | "extra" | readonly string[])[],
    ) => {
      const adapter = createSolidSingleFlightAdapter();
      const accepted = await adapter.captureAcceptance({
        manifest,
        submissionId: `submission:exact:${suffix}` as never,
        accept: () => {
          const context = adapter.responseHandler.capture?.({ id: manifest.transportId, meta: {} });
          return (async () => {
            for (const value of responseValues) {
              const body = await serializeString({
                value: Object.freeze({ saved: true }),
                data:
                  value === "missing"
                    ? Object.freeze({ other: Object.freeze(["wrong-key"]) })
                    : value === "extra"
                      ? Object.freeze({
                          [cacheKey]: Object.freeze(["fresh"]),
                          other: Object.freeze(["unadmitted"]),
                        })
                      : Object.freeze({ [cacheKey]: value }),
              });
              adapter.responseHandler.handle(singleFlightResponse(body), {
                id: manifest.transportId,
                meta: {},
                args: [],
                context,
              });
            }
            return succeeded(
              `invocation:exact:${suffix}` as InvocationId,
              Object.freeze({ saved: true }),
            );
          })();
        },
      });
      if (!accepted.ok) throw new Error("exact action must be accepted");
      return accepted.settlement;
    };

    const cacheRead = vi.spyOn(query, "get");
    try {
      for (const [suffix, values] of [
        ["zero", []],
        ["missing", ["missing"]],
        ["multiple", [Object.freeze(["one"]), Object.freeze(["two"])]],
      ] as const) {
        await expect(settle(suffix, values)).rejects.toThrow(
          "managed single-flight response refused",
        );
      }
      await expect(settle("exact", [Object.freeze(["fresh"])])).resolves.toMatchObject({
        status: "succeeded",
      });
      // A matched route-preload read the client did not capture rides along for Router.
      await expect(settle("extra", ["extra"])).resolves.toMatchObject({ status: "succeeded" });
      expect(cacheRead).not.toHaveBeenCalled();
    } finally {
      cacheRead.mockRestore();
    }
  });
});
