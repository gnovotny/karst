// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import {
  createHttpQueryRefreshTransport,
  type QueryRefreshEvent,
  type QueryRefreshFetch,
} from "../src/index";

function streamResponse(bytes: Uint8Array, cuts: readonly number[]): Response {
  const chunks: Uint8Array[] = [];
  let start = 0;
  for (const end of cuts) {
    chunks.push(bytes.slice(start, end));
    start = end;
  }
  chunks.push(bytes.slice(start));
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[index];
        if (chunk === undefined) {
          controller.close();
          return;
        }
        index += 1;
        controller.enqueue(chunk);
      },
    }),
    {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    },
  );
}

/** One wire line: `event` for the request's binding at `index`. */
const line = (event: unknown, index = 0): string => JSON.stringify({ index, event });
const body = (...bindings: string[]): string => JSON.stringify({ bindings });

const routeRefusal = (generation: number, reason = "query-route-refused"): QueryRefreshEvent => ({
  type: "failure",
  generation,
  failure: {
    code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
    fault: "system",
    message: "this deployment refused the query read",
    retryable: true,
    repair: {
      id: "report-system-fault",
      params: {
        reason,
        generation,
      },
    },
  },
});

const protocolFailure = (
  generation: number,
  reason: "query-frame-unparseable" | "query-event-nonconforming",
): QueryRefreshEvent => ({
  type: "failure",
  generation,
  failure: {
    code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
    fault: "system",
    message: "authoritative query producer invariant",
    retryable: true,
    repair: {
      id: "report-system-fault",
      params: {
        phase: "adapter",
        generation,
        reason,
      },
    },
  },
});

describe("HTTP query refresh transport", () => {
  it("uses only the injected request capability, presents only B, and preserves split NDJSON frames", async () => {
    const ambient = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("ambient fetch must not be used"));
    const events: QueryRefreshEvent[] = [];
    const frames: readonly QueryRefreshEvent[] = [
      { type: "ready", generation: 7 },
      { type: "refresh", generation: 7 },
      { type: "disconnect", generation: 7 },
      { type: "refresh", generation: 7 },
      { type: "close", generation: 7 },
    ];
    const wire = `${frames.map((frame) => line(frame)).join("\n")}\n{"index":0,"event":{"type":"refresh"`;
    const bytes = new TextEncoder().encode(wire);
    const calls: Array<{
      readonly body: string;
      readonly signal: AbortSignal;
    }> = [];
    const fetch: QueryRefreshFetch = async (body, signal) => {
      calls.push({ body, signal });
      return streamResponse(bytes, [1, 29, 61, 103, bytes.length - 9]);
    };
    const transport = createHttpQueryRefreshTransport({ fetch });

    const subscription = transport.open(
      { binding: "opaque-binding-handle" },
      { publish: (event) => events.push(event) },
    );

    await vi.waitFor(() => {
      expect(events).toEqual(frames);
    });
    expect(ambient).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toBe(body("opaque-binding-handle"));
    expect(JSON.parse(calls[0]!.body)).not.toHaveProperty("scope");
    expect(JSON.parse(calls[0]!.body)).not.toHaveProperty("cursor");
    expect(JSON.parse(calls[0]!.body)).not.toHaveProperty("generation");
    expect(JSON.parse(calls[0]!.body)).not.toHaveProperty("versionId");

    subscription.dispose();
    ambient.mockRestore();
  });

  it("refuses value-bearing snapshot and delta frames as protocol failures", async () => {
    const events: QueryRefreshEvent[] = [];
    const wire = `${line({
      type: "snapshot",
      generation: 1,
      authority: "server-committed",
      completeness: "complete",
      value: [{ id: "must-not-cross" }],
    })}\n`;
    const transport = createHttpQueryRefreshTransport({
      fetch: async () => streamResponse(new TextEncoder().encode(wire), [23]),
    });

    transport.open(
      { binding: "opaque-binding-handle" },
      { publish: (event) => events.push(event) },
    );

    await vi.waitFor(() =>
      expect(events).toEqual([protocolFailure(1, "query-event-nonconforming")]),
    );
    expect(JSON.stringify(events)).not.toContain("must-not-cross");
  });

  it("projects every non-2xx response as the same truthful route refusal", async () => {
    const responses = [
      new Response(
        JSON.stringify({
          ok: false,
          code: "KST_ANONYMOUS_REQUEST_REFUSED",
          fault: "user",
          message: "not authorized",
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
      new Response("not found", { status: 404 }),
      new Response(
        JSON.stringify({
          ok: false,
          code: "KST_TEST_UNKNOWN",
          fault: "system",
          message: "upstream failed",
        }),
        { status: 502, headers: { "content-type": "application/json" } },
      ),
    ];

    for (const response of responses) {
      const events: QueryRefreshEvent[] = [];
      const transport = createHttpQueryRefreshTransport({
        fetch: async () => response,
      });

      transport.open(
        { binding: "opaque-binding-handle" },
        { publish: (event) => events.push(event) },
      );

      await vi.waitFor(() => expect(events).toEqual([routeRefusal(1)]));
    }
  });

  // Only the gateway's refusals the page's next update ends: a release it has not installed, or a
  // UI delivery still pending. A changed page user is not one.
  it.each([
    ["project-release-refused", "query-release-pending"],
    ["project-ui-transition-pending", "query-release-pending"],
    ['{"ok":false,"code":"KST_IMAGE_TRANSITION_PENDING"}', "query-route-refused"],
  ] as const)("names a 409 whose body is %s `%s`", async (body, reason) => {
    const events: QueryRefreshEvent[] = [];
    const transport = createHttpQueryRefreshTransport({
      fetch: async () => new Response(body, { status: 409 }),
    });
    transport.open(
      { binding: "opaque-binding-handle" },
      { publish: (event) => events.push(event) },
    );
    await vi.waitFor(() => expect(events).toEqual([routeRefusal(1, reason)]));
  });

  it("projects malformed JSON and non-event frames as terminal KST_QUERY_PRODUCER_INVARIANT_BROKEN", async () => {
    for (const { invalidLine, reason } of [
      {
        invalidLine: "{not-json}",
        reason: "query-frame-unparseable" as const,
      },
      {
        invalidLine: line({
          type: "delta",
          generation: 4,
          authority: "server-committed",
          completeness: "complete",
          value: [],
        }),
        reason: "query-event-nonconforming" as const,
      },
    ]) {
      const events: QueryRefreshEvent[] = [];
      const wire = [
        line({ type: "ready", generation: 4 }),
        invalidLine,
        line({ type: "refresh", generation: 4 }),
        "",
      ].join("\n");
      const transport = createHttpQueryRefreshTransport({
        fetch: async () => streamResponse(new TextEncoder().encode(wire), [27, 71]),
      });

      transport.open(
        { binding: "opaque-binding-handle" },
        { publish: (event) => events.push(event) },
      );

      await vi.waitFor(() => expect(events).toHaveLength(2));
      expect(events[0]).toEqual({ type: "ready", generation: 4 });
      expect(events[1]).toEqual(protocolFailure(4, reason));
    }
  });

  it("projects fetch, read, null-body, and unterminated-stream gaps as disconnect", async () => {
    const cases: readonly {
      readonly name: string;
      readonly fetch: QueryRefreshFetch;
      readonly expectedPrefix?: readonly QueryRefreshEvent[];
    }[] = [
      {
        name: "fetch rejection",
        fetch: async () => {
          throw new TypeError("connection refused");
        },
      },
      {
        name: "read rejection",
        fetch: async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                controller.error(new TypeError("peer reset"));
              },
            }),
            { status: 200 },
          ),
      },
      {
        name: "missing response body",
        fetch: async () => new Response(null, { status: 204 }),
      },
      {
        name: "EOF after a non-terminal frame",
        fetch: async () =>
          streamResponse(
            new TextEncoder().encode(`${line({ type: "ready", generation: 5 })}\n`),
            [9],
          ),
        expectedPrefix: [{ type: "ready", generation: 5 }],
      },
    ];

    for (const row of cases) {
      const events: QueryRefreshEvent[] = [];
      createHttpQueryRefreshTransport({ fetch: row.fetch }).open(
        { binding: "opaque-binding-handle" },
        { publish: (event) => events.push(event) },
      );

      await vi.waitFor(() =>
        expect(events, row.name).toEqual([
          ...(row.expectedPrefix ?? []),
          { type: "disconnect", generation: row.expectedPrefix?.[0]?.generation ?? 1 },
        ]),
      );
    }
  });

  it("pins the first valid generation and refuses a later generation on the same B-bound stream", async () => {
    const events: QueryRefreshEvent[] = [];
    const bodies: string[] = [];
    const wire = [
      line({ type: "ready", generation: 7 }),
      line({ type: "refresh", generation: 8 }),
      line({ type: "close", generation: 8 }),
      "",
    ].join("\n");
    const transport = createHttpQueryRefreshTransport({
      fetch: async (body) => {
        bodies.push(body);
        return streamResponse(new TextEncoder().encode(wire), [27, 72]);
      },
    });

    transport.open(
      { binding: "opaque-binding-handle" },
      { publish: (event) => events.push(event) },
    );

    await vi.waitFor(() =>
      expect(events).toEqual([
        { type: "ready", generation: 7 },
        protocolFailure(7, "query-event-nonconforming"),
      ]),
    );
    expect(bodies).toEqual([body("opaque-binding-handle")]);
    expect(JSON.parse(bodies[0]!)).not.toHaveProperty("generation");
  });

  it("accepts a first-frame terminal at the pinned generation and refuses a later different generation", async () => {
    const firstTerminal: QueryRefreshEvent[] = [];
    const closeWire = `${line({ type: "close", generation: 8 })}\n`;
    createHttpQueryRefreshTransport({
      fetch: async () => streamResponse(new TextEncoder().encode(closeWire), [9]),
    }).open(
      { binding: "opaque-binding-handle" },
      { publish: (event) => firstTerminal.push(event) },
    );
    await vi.waitFor(() => expect(firstTerminal).toEqual([{ type: "close", generation: 8 }]));

    const mismatchAfterFirst: QueryRefreshEvent[] = [];
    const mismatchWire = [
      line({ type: "refresh", generation: 3 }),
      line({ type: "close", generation: 4 }),
      "",
    ].join("\n");
    createHttpQueryRefreshTransport({
      fetch: async () => streamResponse(new TextEncoder().encode(mismatchWire), [29]),
    }).open(
      { binding: "opaque-binding-handle" },
      { publish: (event) => mismatchAfterFirst.push(event) },
    );
    await vi.waitFor(() =>
      expect(mismatchAfterFirst).toEqual([
        { type: "refresh", generation: 3 },
        protocolFailure(3, "query-event-nonconforming"),
      ]),
    );
  });

  it("aborts an in-flight request exactly once, at the next microtask, when disposed repeatedly", async () => {
    let requestSignal: AbortSignal | undefined;
    let aborts = 0;
    const fetch: QueryRefreshFetch = (_body, signal) => {
      requestSignal = signal;
      signal.addEventListener("abort", () => {
        aborts += 1;
      });
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    };
    const transport = createHttpQueryRefreshTransport({ fetch });
    const publish = vi.fn();
    const subscription = transport.open({ binding: "opaque-binding-handle" }, { publish });
    await vi.waitFor(() => {
      expect(requestSignal).toBeDefined();
    });

    subscription.dispose();
    subscription.dispose();
    await Promise.resolve();

    expect(requestSignal?.aborted).toBe(true);
    expect(aborts).toBe(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it("dispose aborts locally without posting a retirement body", async () => {
    const bodies: string[] = [];
    const fetch: QueryRefreshFetch = (body, signal) => {
      bodies.push(body);
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    };
    const subscription = createHttpQueryRefreshTransport({ fetch }).open(
      { binding: "opaque-binding-handle" },
      { publish: vi.fn() },
    );
    await vi.waitFor(() => {
      expect(bodies).toEqual([body("opaque-binding-handle")]);
    });
    subscription.dispose();
    await Promise.resolve();
    expect(bodies).toEqual([body("opaque-binding-handle")]);
    expect(JSON.stringify(bodies)).not.toContain("final");
  });
});

/** A fetch whose every call returns a stream the test writes into. */
function controlledFetch(): {
  readonly fetch: QueryRefreshFetch;
  readonly calls: Array<{
    readonly body: string;
    readonly signal: AbortSignal;
    readonly push: (text: string) => void;
  }>;
} {
  const calls: Array<{ body: string; signal: AbortSignal; push: (text: string) => void }> = [];
  return {
    calls,
    fetch: async (body, signal) => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(next) {
          controller = next;
        },
      });
      signal.addEventListener("abort", () => {
        try {
          controller.error(new DOMException("aborted", "AbortError"));
        } catch {
          /* closed */
        }
      });
      calls.push({
        body,
        signal,
        push: (text) => controller.enqueue(new TextEncoder().encode(text)),
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    },
  };
}

describe("HTTP query refresh transport: one stream per transport", () => {
  it("attaches bindings opened together on one request and routes each line by index", async () => {
    const wire = controlledFetch();
    const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
    const users: QueryRefreshEvent[] = [];
    const tasks: QueryRefreshEvent[] = [];
    transport.open({ binding: "users-binding" }, { publish: (event) => users.push(event) });
    transport.open({ binding: "tasks-binding" }, { publish: (event) => tasks.push(event) });

    await vi.waitFor(() => expect(wire.calls).toHaveLength(1));
    // Newest first.
    expect(wire.calls[0]!.body).toBe(body("tasks-binding", "users-binding"));
    wire.calls[0]!.push(`${line({ type: "ready", generation: 1 }, 0)}\n`);
    wire.calls[0]!.push(`${line({ type: "refresh", generation: 2 }, 1)}\n`);

    await vi.waitFor(() => {
      expect(tasks).toEqual([{ type: "ready", generation: 1 }]);
      expect(users).toEqual([{ type: "refresh", generation: 2 }]);
    });
  });

  it("replaces the stream when a binding opens later, without reporting a disconnect", async () => {
    const wire = controlledFetch();
    const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
    const first: QueryRefreshEvent[] = [];
    const second: QueryRefreshEvent[] = [];
    transport.open({ binding: "first-binding" }, { publish: (event) => first.push(event) });
    await vi.waitFor(() => expect(wire.calls).toHaveLength(1));
    wire.calls[0]!.push(`${line({ type: "ready", generation: 3 })}\n`);
    await vi.waitFor(() => expect(first).toEqual([{ type: "ready", generation: 3 }]));

    transport.open({ binding: "second-binding" }, { publish: (event) => second.push(event) });
    await vi.waitFor(() => expect(wire.calls).toHaveLength(2));
    expect(wire.calls[0]!.signal.aborted).toBe(true);
    expect(wire.calls[1]!.body).toBe(body("second-binding", "first-binding"));
    wire.calls[1]!.push(`${line({ type: "ready", generation: 1 }, 0)}\n`);
    // The established binding's replayed ready is dropped; a replayed refresh reaches it.
    wire.calls[1]!.push(`${line({ type: "ready", generation: 3 }, 1)}\n`);
    wire.calls[1]!.push(`${line({ type: "refresh", generation: 3 }, 1)}\n`);

    await vi.waitFor(() => expect(second).toEqual([{ type: "ready", generation: 1 }]));
    await vi.waitFor(() =>
      expect(first).toEqual([
        { type: "ready", generation: 3 },
        { type: "refresh", generation: 3 },
      ]),
    );
    // The re-attached binding keeps its pinned generation across the replacement.
    wire.calls[1]!.push(`${line({ type: "refresh", generation: 4 }, 1)}\n`);
    await vi.waitFor(() =>
      expect(first.at(-1)).toEqual(protocolFailure(3, "query-event-nonconforming")),
    );
  });

  it("drops a replayed refresh only for a binding that already received one", async () => {
    const wire = controlledFetch();
    const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
    const dirty: QueryRefreshEvent[] = [];
    const quiet: QueryRefreshEvent[] = [];
    transport.open({ binding: "dirty-binding" }, { publish: (event) => dirty.push(event) });
    transport.open({ binding: "quiet-binding" }, { publish: (event) => quiet.push(event) });
    await vi.waitFor(() => expect(wire.calls).toHaveLength(1));
    wire.calls[0]!.push(`${line({ type: "ready", generation: 1 }, 0)}\n`);
    wire.calls[0]!.push(`${line({ type: "refresh", generation: 1 }, 1)}\n`);
    await vi.waitFor(() => expect(dirty).toEqual([{ type: "refresh", generation: 1 }]));

    transport.open({ binding: "third-binding" }, { publish: () => undefined });
    await vi.waitFor(() => expect(wire.calls).toHaveLength(2));
    expect(wire.calls[1]!.body).toBe(body("third-binding", "quiet-binding", "dirty-binding"));
    // The host re-attaches both while dirty. Only the binding that never saw `refresh` gets it.
    wire.calls[1]!.push(`${line({ type: "refresh", generation: 1 }, 2)}\n`);
    wire.calls[1]!.push(`${line({ type: "refresh", generation: 1 }, 1)}\n`);
    await vi.waitFor(() =>
      expect(quiet).toEqual([
        { type: "ready", generation: 1 },
        { type: "refresh", generation: 1 },
      ]),
    );
    expect(dirty).toHaveLength(1);
    // A later frame on the replacement stream is live, not a replay: the host's repeat arrives.
    wire.calls[1]!.push(`${line({ type: "refresh", generation: 1 }, 2)}\n`);
    await vi.waitFor(() =>
      expect(dirty).toEqual([
        { type: "refresh", generation: 1 },
        { type: "refresh", generation: 1 },
      ]),
    );
  });

  it("narrows the stream on dispose and closes it when no binding remains", async () => {
    const wire = controlledFetch();
    const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
    const kept: QueryRefreshEvent[] = [];
    const dropped = vi.fn();
    const keep = transport.open(
      { binding: "kept-binding" },
      { publish: (event) => kept.push(event) },
    );
    const drop = transport.open({ binding: "dropped-binding" }, { publish: dropped });
    await vi.waitFor(() => expect(wire.calls).toHaveLength(1));

    drop.dispose();
    await vi.waitFor(() => expect(wire.calls).toHaveLength(2));
    expect(wire.calls[0]!.signal.aborted).toBe(true);
    expect(wire.calls[1]!.body).toBe(body("kept-binding"));
    wire.calls[1]!.push(`${line({ type: "ready", generation: 1 })}\n`);
    await vi.waitFor(() => expect(kept).toEqual([{ type: "ready", generation: 1 }]));
    expect(dropped).not.toHaveBeenCalled();

    keep.dispose();
    await vi.waitFor(() => expect(wire.calls[1]!.signal.aborted).toBe(true));
    await Promise.resolve();
    expect(wire.calls).toHaveLength(2);
    expect(kept).toEqual([{ type: "ready", generation: 1 }]);
  });

  it("fails every still-open binding when the shared stream breaks protocol", async () => {
    const wire = controlledFetch();
    const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
    const left: QueryRefreshEvent[] = [];
    const right: QueryRefreshEvent[] = [];
    transport.open({ binding: "left-binding" }, { publish: (event) => left.push(event) });
    transport.open({ binding: "right-binding" }, { publish: (event) => right.push(event) });
    await vi.waitFor(() => expect(wire.calls).toHaveLength(1));
    wire.calls[0]!.push(`${line({ type: "ready", generation: 2 }, 1)}\n`);
    wire.calls[0]!.push(`${line({ type: "close", generation: 5 }, 0)}\n`);
    await vi.waitFor(() => expect(right).toEqual([{ type: "close", generation: 5 }]));
    wire.calls[0]!.push("{not-json}\n");

    await vi.waitFor(() =>
      expect(left).toEqual([
        { type: "ready", generation: 2 },
        protocolFailure(2, "query-frame-unparseable"),
      ]),
    );
    expect(right).toEqual([{ type: "close", generation: 5 }]);
  });

  it("replaces the stream at once when no live read is on the wire", async () => {
    vi.useFakeTimers();
    try {
      const wire = controlledFetch();
      const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
      transport.beginRead()();
      transport.open({ binding: "only-binding" }, { publish: vi.fn() });
      await Promise.resolve();
      expect(wire.calls.map((call) => call.body)).toEqual([body("only-binding")]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends one replacement for bindings that open while live reads are on the wire", async () => {
    vi.useFakeTimers();
    try {
      const wire = controlledFetch();
      const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
      const endFirst = transport.beginRead();
      const endSecond = transport.beginRead();
      endFirst();
      transport.open({ binding: "first-binding" }, { publish: vi.fn() });
      await vi.advanceTimersByTimeAsync(5);
      expect(wire.calls).toHaveLength(0);
      endSecond();
      transport.open({ binding: "second-binding" }, { publish: vi.fn() });
      await Promise.resolve();
      expect(wire.calls.map((call) => call.body)).toEqual([
        body("second-binding", "first-binding"),
      ]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("replaces the stream after the last read when that read opens nothing", async () => {
    vi.useFakeTimers();
    try {
      const wire = controlledFetch();
      const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
      const endRead = transport.beginRead();
      transport.open({ binding: "landed-binding" }, { publish: vi.fn() });
      endRead();
      await vi.advanceTimersByTimeAsync(0);
      expect(wire.calls.map((call) => call.body)).toEqual([body("landed-binding")]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still bounds the wait when a new read starts just after the last one ends", async () => {
    vi.useFakeTimers();
    try {
      const wire = controlledFetch();
      const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
      const endRead = transport.beginRead();
      transport.open({ binding: "landed-binding" }, { publish: vi.fn() });
      endRead();
      transport.beginRead();
      await vi.advanceTimersByTimeAsync(0);
      expect(wire.calls).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(50);
      expect(wire.calls.map((call) => call.body)).toEqual([body("landed-binding")]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a slow or lost read only briefly, and once", async () => {
    vi.useFakeTimers();
    try {
      const wire = controlledFetch();
      const transport = createHttpQueryRefreshTransport({ fetch: wire.fetch });
      const lost = transport.beginRead();
      transport.open({ binding: "landed-binding" }, { publish: vi.fn() });
      await vi.advanceTimersByTimeAsync(49);
      expect(wire.calls).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(wire.calls.map((call) => call.body)).toEqual([body("landed-binding")]);

      // The read that outlasted the wait holds nothing back, and its late end changes nothing.
      transport.open({ binding: "later-binding" }, { publish: vi.fn() });
      await Promise.resolve();
      expect(wire.calls).toHaveLength(2);
      lost();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
