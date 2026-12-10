import { expect, it, vi } from "vitest";
import { action } from "solid-js";
import { actionDepth } from "solid-js/internal";
import { SINGLE_FLIGHT_HEADER, subscribeFlightData } from "@solidjs/web/server-functions/client";
import { createHttpInvocationTransport } from "@karst/client-runtime";
import {
  encodeTransportJson,
  encodeTransportTuple,
  TRANSPORT_CODEC_HEADER,
} from "@karst/server-operation";
import { createAdmittedServerOperationRuntime } from "../../src/image/admitted-server-operation";
import { queryVersionId } from "@karst/server-operation/query";
import {
  createSolidSingleFlightAdapter,
  type SolidSingleFlightActionManifest,
} from "../../src/image/single-flight";
import { callableIdentities } from "./server-identities-fixture";

const NO_ARGUMENTS = (() => {
  const encoded = encodeTransportTuple([]);
  if (!encoded.ok) throw new Error("fixture arguments must encode");
  return encoded.encoded;
})();

/** A manifest whose live view holds one `active-key` read per cache key. */
function manifestOf(
  reads: readonly (readonly [cacheKey: string, target: never])[],
): SolidSingleFlightActionManifest {
  return {
    actionId: "orders.save",
    transportId: "reference:orders.save",
    activeView: {
      leafRouteId: "route:orders",
      capture: () => ({
        ok: true,
        matches: [{ routeId: "route:orders", params: {} }],
        entries: reads.map(([cacheKey, target], index) => ({
          settlement: "active-key" as const,
          queryUseSiteId: `use:${index}`,
          queryId: `query:${index}`,
          queryVersion: "v1",
          publicQuery: Object.assign(() => undefined, { key: cacheKey, keyFor: () => cacheKey }),
          snapshot: {
            target,
            versionId: queryVersionId("v1"),
            arguments: [],
            encodedArguments: NO_ARGUMENTS,
          },
        })),
      }),
    },
  };
}

it.each(["plain", "dated", "optional"] as const)(
  "native single-flight preserves own record keys in %s results",
  async (domain) => {
    const metadata = JSON.parse(
      '{"__proto__":{"retained":true},"constructor":"own-document-key","nested":{"flags":[false,"",null,0]}}',
    );
    const row = {
      metadata,
      ...(domain === "dated" ? { date: new Date(123) } : {}),
      ...(domain === "optional" ? { optional: undefined } : {}),
    };
    const payload = { value: true, data: { "orders[]": [row] } };
    const encoded = encodeTransportJson(payload);
    if (!encoded.ok) throw new Error("own record refused");
    const adapter = createSolidSingleFlightAdapter();
    const target = Object.freeze({}) as never;
    const manifest = manifestOf([["orders[]", target]]);
    const transport = createHttpInvocationTransport({
      fetch: async () =>
        new Response(encoded.body, {
          headers: {
            [SINGLE_FLIGHT_HEADER]: "true",
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:record-flight",
            ...(encoded.codec === undefined ? {} : { [TRANSPORT_CODEC_HEADER]: encoded.codec }),
          },
        }),
    });
    const uninstall = transport.installSolidServerFunctionClient!({
      prepareRequest: adapter.prepareRequest,
      responseHandler: adapter.responseHandler,
    });
    const consumer = vi.fn((data: unknown) => {
      const received = (data as typeof payload.data)["orders[]"][0]!.metadata;
      expect(Object.hasOwn(received, "__proto__")).toBe(true);
      expect(Object.hasOwn(received, "constructor")).toBe(true);
      expect(JSON.parse(JSON.stringify(received))).toEqual(metadata);
      expect(Object.getPrototypeOf(received)).toBe(domain === "plain" ? Object.prototype : null);
      expect(Object.hasOwn(Object.prototype, "retained")).toBe(false);
    });
    const unsubscribe = subscribeFlightData(consumer);
    try {
      const accepted = await adapter.captureAcceptance({
        manifest,
        submissionId: "submission:record-flight" as never,
        accept: () =>
          transport.acceptServerReference!({
            serverReferenceId: manifest.transportId,
            args: [],
            signal: new AbortController().signal,
          }),
      });
      if (!accepted.ok) throw new Error("own-record action refused");
      await expect(accepted.settlement).resolves.toMatchObject({
        status: "succeeded",
        result: true,
      });
      expect(consumer).toHaveBeenCalledOnce();
      const snapshots = adapter.takeCapturedSettlement(
        "submission:record-flight" as never,
        accepted.invocationId,
      );
      if (snapshots === undefined || snapshots === "direct") throw new Error("no flight snapshots");
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]!.target).toBe(target);
      expect(snapshots[0]!.value).toEqual([row]);
    } finally {
      unsubscribe();
      uninstall();
    }
  },
);

it("captures only the selected reads of a single-flight response and reports its selection", async () => {
  const onRevalidateSelection = vi.fn();
  const adapter = createSolidSingleFlightAdapter({ onRevalidateSelection });
  const ordersTarget = Object.freeze({}) as never;
  const customersTarget = Object.freeze({}) as never;
  const manifest = manifestOf([
    ["orders[1]", ordersTarget],
    ["customers[]", customersTarget],
  ]);
  // The host collected only the selected read.
  const transport = createHttpInvocationTransport({
    fetch: async () =>
      new Response(JSON.stringify({ value: true, data: { "orders[1]": ["fresh"] } }), {
        headers: {
          [SINGLE_FLIGHT_HEADER]: "true",
          "x-server-function-format": "8",
          "x-karst-invocation-id": "inv:selected-flight",
          "x-revalidate": "orders[1]",
        },
      }),
  });
  // The runtime's unclaimed delivery is installed too: the frame's own delivery is the only one.
  const runtime = createAdmittedServerOperationRuntime(transport);
  const uninstall = transport.installSolidServerFunctionClient!({
    prepareRequest: adapter.prepareRequest,
    responseHandler: adapter.responseHandler,
  });
  const consumer = vi.fn((_data: unknown, _context: { readonly response: Response }) => undefined);
  const unsubscribe = subscribeFlightData(consumer);
  try {
    const accepted = await adapter.captureAcceptance({
      manifest,
      submissionId: "submission:selected" as never,
      accept: () =>
        transport.acceptServerReference!({
          serverReferenceId: manifest.transportId,
          args: [],
          signal: new AbortController().signal,
        }),
    });
    if (!accepted.ok) throw new Error("selected action refused");
    await expect(accepted.settlement).resolves.toMatchObject({ status: "succeeded", result: true });
    expect(consumer).toHaveBeenCalledOnce();
    expect(consumer.mock.calls[0]![0]).toEqual({ "orders[1]": ["fresh"] });
    expect(consumer.mock.calls[0]![1].response.headers.get("x-revalidate")).toBe("orders[1]");
    const snapshots = adapter.takeCapturedSettlement(
      "submission:selected" as never,
      accepted.invocationId,
    );
    expect(snapshots).toEqual([{ target: ordersTarget, value: ["fresh"] }]);
    expect(onRevalidateSelection).toHaveBeenCalledExactlyOnceWith(
      "submission:selected",
      "orders[1]",
    );
  } finally {
    unsubscribe();
    uninstall();
    runtime.retire();
  }
});

// The host answers a committed action without flight data when collecting it failed. The action
// succeeded: it settles direct, and Router reads again (the selection's keys, or every key).
it.each([
  { name: "a selection", header: "orders[1]" },
  { name: "no selection", header: undefined },
] as const)(
  "settles a succeeded answer without flight data direct, with $name",
  async ({ header }) => {
    const onRevalidateSelection = vi.fn();
    const release = vi.fn();
    const adapter = createSolidSingleFlightAdapter({
      onRevalidateSelection,
      holdRefresh: () => release,
    });
    const manifest = manifestOf([["orders[1]", Object.freeze({}) as never]]);
    const transport = createHttpInvocationTransport({
      fetch: async () =>
        new Response(JSON.stringify({ id: "row:1" }), {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:direct-fallback",
            ...(header === undefined ? {} : { "x-revalidate": header }),
          },
        }),
    });
    const runtime = createAdmittedServerOperationRuntime(transport);
    const uninstall = transport.installSolidServerFunctionClient!({
      prepareRequest: adapter.prepareRequest,
      responseHandler: adapter.responseHandler,
    });
    const consumer = vi.fn(
      (_data: unknown, _context: { readonly response: Response }) => undefined,
    );
    const unsubscribe = subscribeFlightData(consumer);
    try {
      const accepted = await adapter.captureAcceptance({
        manifest,
        submissionId: "submission:direct-fallback" as never,
        accept: () =>
          transport.acceptServerReference!({
            serverReferenceId: manifest.transportId,
            args: [],
            signal: new AbortController().signal,
          }),
      });
      if (!accepted.ok) throw new Error("committed action refused");
      await expect(accepted.settlement).resolves.toMatchObject({
        status: "succeeded",
        result: { id: "row:1" },
      });
      expect(
        adapter.takeCapturedSettlement(
          "submission:direct-fallback" as never,
          accepted.invocationId,
        ),
      ).toBe("direct");
      // A selection reaches Router as a direct answer's does; without one Router reads every key.
      expect(consumer).toHaveBeenCalledTimes(header === undefined ? 0 : 1);
      if (header !== undefined) expect(consumer.mock.calls[0]![0]).toBeUndefined();
      // No view received data, so each predicted view reads its coverage once.
      expect(onRevalidateSelection).toHaveBeenCalledExactlyOnceWith(
        "submission:direct-fallback",
        "",
      );
      expect(release).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
      uninstall();
      runtime.retire();
    }
  },
);

it.each([
  {
    name: "a selection on a direct mutation",
    method: "POST",
    header: "orders",
    recovered: false,
    delivered: true,
  },
  {
    name: "a selection on a recovered mutation",
    method: "POST",
    header: "orders",
    recovered: true,
    delivered: true,
  },
  {
    name: "no selection on a direct mutation",
    method: "POST",
    header: undefined,
    recovered: false,
    delivered: false,
  },
  {
    name: "a selection on a query read",
    method: "GET",
    header: "orders",
    recovered: false,
    delivered: false,
  },
] as const)(
  "hands Router $name only under Solid's flight-metadata rule",
  async ({ method, header, recovered, delivered }) => {
    const transport = createHttpInvocationTransport({
      fetch: async () =>
        new Response(JSON.stringify(true), {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:direct-selected",
            ...(header === undefined ? {} : { "x-revalidate": header }),
          },
        }),
    });
    // The image runtime installs the delivery; a single-flight adapter without a frame claims nothing.
    const runtime = createAdmittedServerOperationRuntime(transport);
    const adapter = createSolidSingleFlightAdapter();
    const uninstall = transport.installSolidServerFunctionClient!({
      prepareRequest: adapter.prepareRequest,
      responseHandler: adapter.responseHandler,
    });
    const consumer = vi.fn(
      (_data: unknown, _context: { readonly response: Response }) => undefined,
    );
    const unsubscribe = subscribeFlightData(consumer);
    try {
      const request = {
        serverReferenceId: "reference:direct",
        args: [],
        signal: new AbortController().signal,
      };
      const accepted = recovered
        ? await transport.resolveServerReference!({
            ...request,
            transport: "operation",
            correlationToken: "a".repeat(32),
          }).then((resolution) => {
            if (resolution.state !== "response")
              throw new Error("recovery found no stored response");
            return resolution.acceptance;
          })
        : await transport.acceptServerReference!({
            ...request,
            ...(method === "GET" ? { transport: "query" as const } : {}),
          });
      if (!accepted.ok) throw new Error("direct call refused");
      // Delivered before the call observes its result, as Solid's own transport does.
      expect(consumer).toHaveBeenCalledTimes(delivered ? 1 : 0);
      await expect(accepted.settlement).resolves.toMatchObject({
        status: "succeeded",
        result: true,
      });
      if (delivered) {
        expect(consumer.mock.calls[0]![0]).toBeUndefined();
        expect(consumer.mock.calls[0]![1].response.headers.get("x-revalidate")).toBe(header);
      }
    } finally {
      unsubscribe();
      uninstall();
      runtime.retire();
    }
  },
);

// Catalog components make their writes inside a Solid core `action`. Stock Solid's transport adds
// `X-Single-Flight` to a mutation sent while `actionDepth > 0` and Router consumes flight data; the
// host admits that header only for a declared Router action. A Karst-bound reference sends through
// the Karst transport, so the call inside an action sends the same request as outside one.
it("sends a plain operation called inside a core action as it sends one outside", async () => {
  const sent: Headers[] = [];
  const transport = createHttpInvocationTransport({
    fetch: async (_path, init) => {
      sent.push(new Headers(init?.headers));
      return new Response(JSON.stringify(true), {
        headers: {
          "x-server-function-format": "8",
          "x-karst-invocation-id": `inv:plain-${sent.length}`,
        },
      });
    },
  });
  const runtime = createAdmittedServerOperationRuntime(transport, {
    identities: callableIdentities({ "key:save": "reference:save" }),
  });
  const adapter = createSolidSingleFlightAdapter();
  const uninstall = transport.installSolidServerFunctionClient!({
    prepareRequest: adapter.prepareRequest,
    responseHandler: adapter.responseHandler,
  });
  // A subscribed consumer is what makes stock Solid ask for flight data.
  const consumer = vi.fn();
  const unsubscribe = subscribeFlightData(consumer);
  const save = runtime.bind({ callableKey: "key:save" }) as unknown as () => Promise<unknown>;
  let depth = 0;
  const write = action(function* () {
    depth = actionDepth;
    return yield save();
  });
  try {
    await expect(save()).resolves.toBe(true);
    await expect(write()).resolves.toBe(true);
    expect(depth).toBeGreaterThan(0);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.has(SINGLE_FLIGHT_HEADER)).toBe(false);
    expect([...sent[1]!].filter(([name]) => name !== "x-server-function-instance")).toEqual(
      [...sent[0]!].filter(([name]) => name !== "x-server-function-instance"),
    );
    expect(consumer).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    uninstall();
    runtime.retire();
  }
});

it.each([
  {
    name: "a succeeded answer, after its value is accepted",
    respond: () =>
      new Response(JSON.stringify({ value: true, data: { "orders[]": ["fresh"] } }), {
        headers: {
          [SINGLE_FLIGHT_HEADER]: "true",
          "x-server-function-format": "8",
          "x-karst-invocation-id": "inv:hold-flight",
        },
      }),
  },
  {
    name: "a refused answer",
    respond: () =>
      new Response(
        JSON.stringify({
          ok: false,
          code: "KST_WRITE_TARGET_STALE",
          fault: "user",
          message: "gone",
        }),
        {
          status: 409,
          headers: {
            "content-type": "application/json",
            "x-karst-invocation-id": "inv:hold-flight",
          },
        },
      ),
  },
  {
    name: "a lost connection",
    respond: () => {
      throw new TypeError("connection lost");
    },
  },
])("holds the page's live refresh until $name", async ({ respond }) => {
  const release = vi.fn();
  const holdRefresh = vi.fn((_keys: readonly unknown[]) => release);
  const adapter = createSolidSingleFlightAdapter({ holdRefresh });
  const base = manifestOf([["orders[]", Object.freeze({}) as never]]);
  const manifest: SolidSingleFlightActionManifest = {
    ...base,
    activeView: {
      ...base.activeView,
      capture: () => {
        const captured = base.activeView.capture();
        if (!captured.ok) return captured;
        return {
          ...captured,
          entries: captured.entries.map((entry) => ({
            ...entry,
            source: { callableKey: "key:orders", serverReferenceId: "reference:orders" },
          })),
        };
      },
    },
  };
  let sent = false;
  const transport = createHttpInvocationTransport({
    fetch: async () => {
      sent = true;
      expect(holdRefresh).toHaveBeenCalledOnce();
      expect(release).not.toHaveBeenCalled();
      return respond();
    },
  });
  const uninstall = transport.installSolidServerFunctionClient!({
    prepareRequest: adapter.prepareRequest,
    responseHandler: adapter.responseHandler,
  });
  try {
    const accepted = await adapter
      .captureAcceptance({
        manifest,
        submissionId: "submission:hold" as never,
        accept: () =>
          transport.acceptServerReference!({
            serverReferenceId: manifest.transportId,
            args: [],
            signal: new AbortController().signal,
          }),
      })
      .catch(() => undefined);
    if (accepted?.ok === true) await Promise.resolve(accepted.settlement).catch(() => undefined);
    expect(sent).toBe(true);
    expect(holdRefresh.mock.calls[0]![0]).toEqual([
      { queryKey: "orders[]", sourceCallableKey: "key:orders", encodedArguments: NO_ARGUMENTS },
    ]);
    expect(release).toHaveBeenCalledOnce();
  } finally {
    uninstall();
  }
});
