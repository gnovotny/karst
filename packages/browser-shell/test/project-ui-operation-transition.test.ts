import { describe, expect, it, vi } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { createProjectBrowserTransport } from "../src/project-browser-transport";
import {
  PROJECT_BROWSER_PATHS_V1,
  type ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";

const hex = (digit: string) => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const release: ProjectBrowserReleaseV1 = Object.freeze({
  projectId: `npr2_b3:${hex("1")}` as ProjectBrowserReleaseV1["projectId"],
  versionId: `b3:${hex("2")}` as ProjectBrowserReleaseV1["versionId"],
  publicationRef: `pp1_b3:${hex("3")}` as ProjectBrowserReleaseV1["publicationRef"],
  revision: {
    path: "/assets/client-revision.json",
    digest: `b3:${hex("4")}` as const,
    bytes: 10,
    mediaType: "application/json" as const,
  },
  stylesheet: {
    path: `/__karst/stylesheet/input/b3:${hex("5")}`,
    digest: `b3:${hex("5")}` as const,
    bytes: 10,
    mediaType: "text/css" as const,
  },
});

function transport(fetch: typeof globalThis.fetch) {
  return createProjectBrowserTransport({
    bootstrap: {
      revision: 2,
      browserOrigin: "http://127.0.0.1:4987",
      browserClientId: `pbc1_${"a".repeat(32)}`,
      paths: PROJECT_BROWSER_PATHS_V1,
      bounds: {
        sseMaxEventBytes: 32_768,
        sseMaxFieldBytes: 32_768,
        immutableCacheEntries: 2,
        immutableCacheBytes: 1_024,
        immutableAssetBytes: 512,
      },
    },
    fetch,
    streamFetch: fetch,
  });
}

describe("operation transition", () => {
  it("refuses new island action and query attempts before network execution, then reopens on abort", async () => {
    const fetch = vi.fn(
      async () => new Response("null", { status: 200 }),
    ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const invocation = browser.invocationFor(release);
    const query = browser.queryFor(release);
    const queryPrepare = vi.fn(() => {
      throw new Error("query adapter ran during transition");
    });
    invocation.installSolidServerFunctionClient!({
      prepareRequest(init, context) {
        if (context.meta?.method === "GET") queryPrepare();
        return init;
      },
      responseHandler: { handle() {} },
    });
    const gate = browser.beginUiTransition!();
    const action = await invocation.acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    expect(action.ok).toBe(false);
    if (!action.ok) expect(action.code).toBe("KST_IMAGE_TRANSITION_PENDING");
    const queryGet = await invocation.acceptServerReference!({
      serverReferenceId: "query",
      transport: "query",
      args: [],
      signal: new AbortController().signal,
    });
    expect(queryGet.ok).toBe(false);
    if (!queryGet.ok)
      expect(queryGet).toMatchObject({
        code: "KST_IMAGE_TRANSITION_PENDING",
        repair: { id: "retry-after", params: { reason: "transition-pending" } },
      });
    expect(queryPrepare).not.toHaveBeenCalled();
    // A UI switch lifts: a refused live read may ask again.
    expect(invocation.operationsEnded!()).toBe(false);
    const events: unknown[] = [];
    query.open(
      { binding: "host-binding" },
      {
        publish: (event) => {
          events.push(event);
        },
      },
    );
    expect(events).toMatchObject([
      { type: "failure", failure: { code: "KST_IMAGE_TRANSITION_PENDING", retryable: true } },
    ]);
    expect(fetch).not.toHaveBeenCalled();
    gate.abort();
    await invocation.acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("drains the durable host answer without waiting for the client to consume its body", async () => {
    let answer!: (response: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const invocation = browser.invocationFor(release);
    const action = invocation.acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    const gate = browser.beginUiTransition!();
    const drain = gate.drainHostOutcomes(1_000);
    let completed = false;
    void drain.then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    answer(
      new Response(new ReadableStream<Uint8Array>({ start() {} }), {
        status: 200,
        headers: { "x-karst-invocation-id": "iv1_held", "content-type": "application/json" },
      }),
    );
    expect(await drain).toBe(true);
    // The client decode is still waiting for its body. Query coverage may likewise remain pending.
    let clientSettled = false;
    void action.then(() => {
      clientSettled = true;
    });
    await Promise.resolve();
    expect(clientSettled).toBe(false);
    gate.commitInstalledRelease(() => undefined);
  });

  it("keeps A when an action outcome is unknown, then accepts a same-token host resolution", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("transport lost after send"))
      .mockResolvedValueOnce(
        new Response("null", {
          status: 409,
          headers: {
            "x-karst-correlation-state": "refused",
            "x-server-function-error": "true",
            "x-server-function-format": "8",
            "content-type": "application/json",
          },
        }),
      ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const invocation = browser.invocationFor(release);
    const token = "f".repeat(32);
    await invocation.acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
      correlationToken: token,
    });
    const gate = browser.beginUiTransition!();
    expect(await gate.drainHostOutcomes(5)).toBe(false);
    await invocation.resolveServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
      correlationToken: token,
    });
    expect(await gate.drainHostOutcomes(100)).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    gate.abort();
  });

  it("aborts an in-flight A query when B closes operation admission", async () => {
    let sentSignal: AbortSignal | undefined;
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      sentSignal = init?.signal as AbortSignal;
      return new Promise<Response>(() => undefined);
    }) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    browser.queryFor(release).open({ binding: "host-binding" }, { publish() {} });
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    expect(sentSignal?.aborted).toBe(false);
    const gate = browser.beginUiTransition!();
    expect(sentSignal?.aborted).toBe(true);
    gate.abort();
  });

  it("fences a delayed island query GET body before its A result reaches B", async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const fetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              body = controller;
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const query = browser.invocationFor(release).acceptServerReference!({
      serverReferenceId: "query",
      transport: "query",
      args: [],
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    const gate = browser.beginUiTransition!();
    body.enqueue(new TextEncoder().encode("null"));
    body.close();
    const result = await query;
    expect(result.ok).toBe(false);
    gate.abort();
  });

  it("fences an A query if B begins after response bytes but before decoded publication", async () => {
    const fetch = vi.fn(
      async () =>
        new Response("1", {
          status: 200,
          headers: { "content-type": "application/json", "x-server-function-format": "8" },
        }),
    ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const invocation = browser.invocationFor(release);
    let gate: ReturnType<NonNullable<typeof browser.beginUiTransition>> | undefined;
    let decoded = false;
    invocation.installSolidServerFunctionClient?.({
      responseHandler: {
        handle() {
          gate = browser.beginUiTransition!();
        },
        decoded() {
          decoded = true;
        },
      },
    });
    const result = await invocation.acceptServerReference!({
      serverReferenceId: "query",
      transport: "query",
      args: [],
      signal: new AbortController().signal,
    });
    expect(result.ok).toBe(false);
    expect(decoded).toBe(false);
    gate?.abort();
  });

  it("fences a query-refresh frame received after B begins, even when headers arrived under A", async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const fetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              body = controller;
            },
          }),
          { status: 200 },
        ),
    ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const events: unknown[] = [];
    browser.queryFor(release).open(
      { binding: "host-binding" },
      {
        publish(event) {
          events.push(event);
        },
      },
    );
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    const gate = browser.beginUiTransition!();
    body.enqueue(
      new TextEncoder().encode(
        `${JSON.stringify({ index: 0, event: { type: "ready", generation: 1 } })}\n`,
      ),
    );
    body.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual([]);
    gate.abort();
  });

  it("terminally closes actions and queries after a painted Frame failure", async () => {
    const fetch = vi.fn(
      async () => new Response("null", { status: 200 }),
    ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const invocation = browser.invocationFor(release);
    const query = browser.queryFor(release);
    browser.haltUiOperations!();
    const action = await invocation.acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    expect(action.ok).toBe(false);
    if (!action.ok) expect(action.code).toBe("KST_UI_DELIVERY_FAILED_AFTER_APPLY");
    const queryGet = await invocation.acceptServerReference!({
      serverReferenceId: "query",
      transport: "query",
      args: [],
      signal: new AbortController().signal,
    });
    expect(queryGet.ok).toBe(false);
    if (!queryGet.ok) expect(queryGet.code).toBe("KST_UI_DELIVERY_FAILED_AFTER_APPLY");
    const events: unknown[] = [];
    query.open(
      { binding: "host-binding" },
      {
        publish: (event) => {
          events.push(event);
        },
      },
    );
    expect(events).toMatchObject([
      {
        type: "failure",
        failure: { code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY", retryable: false },
      },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("terminal halt outranks a still-closed successor transition", async () => {
    const fetch = vi.fn(
      async () => new Response("null", { status: 200 }),
    ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const invocation = browser.invocationFor(release);
    const gate = browser.beginUiTransition!();
    browser.haltUiOperations!();
    for (const transport of ["query", "operation"] as const) {
      const result = await invocation.acceptServerReference!({
        serverReferenceId: transport,
        transport,
        args: [],
        signal: new AbortController().signal,
      });
      expect(result).toMatchObject({
        ok: false,
        code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY",
        repair: { id: "reload-exact-predecessor", params: { reason: "terminal-ui-delivery" } },
      });
    }
    gate.abort();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the old route's island operations closed after B settles while navigation drains", async () => {
    const fetch = vi.fn(
      async () => new Response("null", { status: 200 }),
    ) as unknown as typeof globalThis.fetch;
    const browser = transport(fetch);
    const invocation = browser.invocationFor(release);
    const gate = browser.beginUiTransition!();
    expect(invocation.operationsEnded!()).toBe(false);
    browser.closeUiOperationsForNavigation!();
    gate.commitInstalledRelease(() => undefined);
    // Closed for good: a refused live read fails at once instead of asking again.
    expect(invocation.operationsEnded!()).toBe(true);
    const action = await invocation.acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    expect(action.ok).toBe(false);
    if (!action.ok) expect(action.code).toBe("KST_IMAGE_TRANSITION_PENDING");
    const events: unknown[] = [];
    browser.queryFor(release).open(
      { binding: "host-binding" },
      {
        publish(event) {
          events.push(event);
        },
      },
    );
    expect(events).toMatchObject([
      { type: "failure", failure: { code: "KST_IMAGE_TRANSITION_PENDING" } },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
