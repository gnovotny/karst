import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createHttpInvocationTransport,
  encodeSubmissionCorrelationHeader,
  SUBMISSION_CORRELATION_HEADER,
  type InvocationFetch,
} from "../src/invocation-transport";

import { describe, expect, it, vi } from "vitest";
import {
  decodeTransportTupleJson,
  MSG_KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
  encodeTransportJson,
  TRANSPORT_CODEC_HEADER,
} from "@karst/server-operation";

function response(
  status: number,
  payload: unknown,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const body = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({
      "x-server-function-format": "8",
      ...headers,
    }),
    text: async () => (body === undefined ? "" : body),
  } as Response;
}

const SERVER_REFERENCE_ID = "server-ref";
const UNKNOWN_OUTCOME_REFUSAL = {
  ok: false,
  code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
  fault: "system",
  message: "server-operation transport failed with an unknown acceptance outcome",
  repair: {
    id: "report-system-fault",
    params: { phase: "outcome-unknown" },
  },
} as const;

async function decode(
  payload: unknown,
  status = 200,
  args: readonly unknown[] = ["hello"],
  headers: Readonly<Record<string, string>> = {},
  transport: "operation" | "query" = "operation",
) {
  const port = createHttpInvocationTransport({
    fetch: async () => response(status, payload, headers),
  });
  return port.acceptServerReference!({
    serverReferenceId: SERVER_REFERENCE_ID,
    transport,
    args,
    signal: new AbortController().signal,
  });
}

function acceptedFailure(_invocationId: string, fault: unknown): unknown {
  return fault;
}

async function expectAcceptedProtocolFailure(
  payload: unknown,
  invocationId: string,
): Promise<void> {
  const accepted = await decode(payload, 200, ["hello"], {
    "x-karst-invocation-id": invocationId,
    "x-server-function-error": "true",
  });
  expect(accepted).toMatchObject({ ok: true, invocationId });
  if (!accepted.ok) throw new Error("expected accepted protocol failure");
  await expect(accepted.settlement).resolves.toEqual({
    status: "failed",
    invocationId,
    fault: {
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      fault: "system",
      message: "durable invocation system invariant",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "settle",
          invocationId,
        },
      },
    },
  });
}

describe("HTTP invocation transport", () => {
  it("preserves Date arguments, results and single-flight payloads through the marked wire", async () => {
    const milliseconds = 1791936000123;
    let captured: unknown;
    const port = createHttpInvocationTransport({
      fetch: async (url, init) => {
        const headers = new Headers(init.headers);
        const body =
          init.method === "GET"
            ? new URL(url, "http://localhost").searchParams.get("args")!
            : (init.body as string);
        const args = decodeTransportTupleJson(body, headers.get(TRANSPORT_CODEC_HEADER));
        expect(args.ok && (args.value as Date[])[0]).toBeInstanceOf(Date);
        expect(args.ok && (args.value as Date[])[0].getTime()).toBe(milliseconds);
        const payload =
          init.method === "GET"
            ? { date: new Date(milliseconds) }
            : {
                value: new Date(milliseconds),
                data: { tasks: [{ date: new Date(milliseconds) }] },
              };
        const encoded = encodeTransportJson(payload);
        if (!encoded.ok) throw new Error("fixture dated response refused");
        return new Response(encoded.body, {
          headers: {
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:date",
            [TRANSPORT_CODEC_HEADER]: encoded.codec!,
            ...(init.method === "GET" ? {} : { "x-single-flight": "true" }),
          },
        });
      },
    });
    port.installSolidServerFunctionClient!({
      responseHandler: {
        handle() {},
        decoded(_response, context) {
          captured = context.payload;
        },
      },
    });
    for (const transport of ["operation", "query"] as const) {
      const result = await port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport,
        args: [new Date(milliseconds)],
        signal: new AbortController().signal,
      });
      if (!result.ok) throw new Error("expected dated acceptance");
      const settled = await result.settlement;
      if (settled.status !== "succeeded") throw new Error("expected dated success");
      expect(
        transport === "operation" ? settled.result : (settled.result as { date: Date }).date,
      ).toBeInstanceOf(Date);
      expect(
        transport === "operation"
          ? (captured as { data: { tasks: { date: Date }[] } }).data.tasks[0]!.date
          : (captured as { date: Date }).date,
      ).toEqual(new Date(milliseconds));
    }
  });

  it("refuses an unknown typed response codec while preserving the accepted identity", async () => {
    const port = createHttpInvocationTransport({
      fetch: async () =>
        response(200, "lookalike", {
          "x-karst-invocation-id": "inv:unknown-codec",
          [TRANSPORT_CODEC_HEADER]: "unknown",
        }),
    });
    const result = await port.acceptServerReference!({
      serverReferenceId: SERVER_REFERENCE_ID,
      args: [],
      signal: new AbortController().signal,
    });
    if (!result.ok) throw new Error("expected accepted failure");
    await expect(result.settlement).resolves.toMatchObject({
      status: "failed",
      invocationId: "inv:unknown-codec",
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    });
  });
  it("keeps the gateway's KST_ACCOUNT_STORE_UNAVAILABLE refusal, and refuses any other shape of that code", async () => {
    const refusal = {
      ok: false,
      code: "KST_ACCOUNT_STORE_UNAVAILABLE",
      fault: "system",
      message: "The account store is unavailable.",
      repair: { id: "report-system-fault", params: { reason: "store-fault" } },
    };
    const failed = { "x-server-function-error": "true" };
    expect(await decode(refusal, 503, ["hello"], failed)).toEqual(refusal);
    expect(await decode(refusal, 503, ["hello"], failed, "query")).toEqual(refusal);
    expect(
      await decode(
        { ...refusal, repair: { id: "report-system-fault", params: { reason: "open-failed" } } },
        503,
        ["hello"],
        failed,
      ),
    ).toMatchObject({ code: "KST_SERVER_TRANSPORT_UNAVAILABLE", repair: { id: "retry-after" } });
  });

  it("runs the operation gate before GET and POST adapters but preserves same-token resolution", async () => {
    const refusal = Object.freeze({
      ok: false,
      code: "KST_IMAGE_TRANSITION_PENDING",
      fault: "system",
      message: "UI successor transition is pending",
      repair: Object.freeze({
        id: "retry-after",
        params: Object.freeze({ reason: "transition-pending" }),
      }),
    } as const);
    const preflight = vi.fn(() => refusal);
    const fetch = vi.fn<InvocationFetch>(async () =>
      response(409, refusal, {
        "x-server-function-error": "true",
        "x-karst-correlation-state": "refused",
      }),
    );
    const port = createHttpInvocationTransport({ fetch, preflight });
    const capture = vi.fn(() => undefined);
    const prepareRequest = vi.fn(() => {
      throw new Error("client adapter ran before operation gate");
    });
    port.installSolidServerFunctionClient!({
      prepareRequest,
      responseHandler: { capture, handle() {} },
    });
    for (const transport of ["query", "operation"] as const) {
      const result = await port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport,
        args: [],
        signal: new AbortController().signal,
      });
      expect(result).toEqual(refusal);
    }
    expect(preflight).toHaveBeenCalledTimes(2);
    expect(capture).not.toHaveBeenCalled();
    expect(prepareRequest).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    const token = "f".repeat(32);
    await expect(
      port.resolveServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "operation",
        args: [],
        signal: new AbortController().signal,
        correlationToken: token,
      }),
    ).resolves.toEqual({ state: "refused" });
    expect(preflight).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("encodes one canonical revision-1 correlation header for original, lookup, and retransmit", async () => {
    const token = "0123456789abcdef0123456789abcdef";
    const expected = Buffer.from(JSON.stringify({ revision: 1, token }), "utf8").toString(
      "base64url",
    );
    expect(encodeSubmissionCorrelationHeader(token)).toBe(expected);
    expect(expected.length).toBeLessThanOrEqual(12_288);
    const calls: RequestInit[] = [];
    const port = createHttpInvocationTransport({
      fetch: async (_url, init) => {
        calls.push(init);
        return response(200, "saved", { "x-karst-invocation-id": "inv:correlated:1" });
      },
    });
    const input = {
      serverReferenceId: SERVER_REFERENCE_ID,
      transport: "operation" as const,
      args: ["same"],
      signal: new AbortController().signal,
      correlationToken: token,
    };
    await port.acceptServerReference!(input);
    await port.resolveServerReference!(input);
    await port.resolveServerReference!({ ...input, retransmit: true });
    expect(calls).toHaveLength(3);
    expect(
      calls.map((init) => new Headers(init.headers).get(SUBMISSION_CORRELATION_HEADER)),
    ).toEqual([expected, expected, expected]);
    expect(
      calls.map((init) => new Headers(init.headers).get("x-karst-correlation-resolve")),
    ).toEqual([null, "1", null]);
    expect(calls.map((init) => init.body)).toEqual(['["same"]', '["same"]', '["same"]']);
  });

  it("reports a refused retransmission as refused, not as a failure to settle", async () => {
    const refused = Object.freeze({
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
      message: "refused before acceptance",
      repair: Object.freeze({ id: "retry-after", params: Object.freeze({ phase: "pre-accept" }) }),
    } as const);
    const port = createHttpInvocationTransport({
      fetch: async () =>
        response(503, refused, {
          "x-server-function-error": "true",
          "x-karst-correlation-state": "refused",
        }),
    });
    const input = {
      serverReferenceId: SERVER_REFERENCE_ID,
      transport: "operation" as const,
      args: ["same"],
      signal: new AbortController().signal,
      correlationToken: "f".repeat(32),
    };
    await expect(port.resolveServerReference!({ ...input, retransmit: true })).resolves.toEqual({
      state: "refused",
    });
    // The original send has no recovery to report to, and keeps its acceptance.
    await expect(port.acceptServerReference!(input)).resolves.toMatchObject({
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
    });
  });

  it("refuses a malformed correlation before issuing a native request", async () => {
    const fetch = vi.fn<InvocationFetch>();
    const port = createHttpInvocationTransport({ fetch });
    expect(encodeSubmissionCorrelationHeader("not-a-token")).toBeUndefined();
    await expect(
      port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "operation",
        args: [],
        signal: new AbortController().signal,
        correlationToken: "not-a-token",
      }),
    ).resolves.toMatchObject({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves an action result whose authored data uses a query-envelope field name", async () => {
    const authored = { value: 1, karstQuery: "user data" };
    const port = createHttpInvocationTransport({
      fetch: async () =>
        response(200, authored, {
          "x-karst-invocation-id": "inv:authored",
        }),
    });
    const accepted = await port.acceptServerReference!({
      serverReferenceId: SERVER_REFERENCE_ID,
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    await expect(accepted.settlement).resolves.toMatchObject({
      status: "succeeded",
      result: authored,
    });
  });

  it("unwraps only a marked direct query envelope", async () => {
    const authored = { value: 1, karstQuery: "user data" };
    const responses = [
      response(200, authored, { "x-karst-invocation-id": "inv:plain" }),
      response(
        200,
        { value: "checked", karstQuery: { revision: 3 } },
        {
          "x-karst-query-envelope": "3",
          "x-karst-invocation-id": "inv:paired",
        },
      ),
    ];
    const port = createHttpInvocationTransport({ fetch: async () => responses.shift()! });
    const call = () =>
      port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "query",
        args: [],
        signal: new AbortController().signal,
      });
    const plain = await call();
    const paired = await call();
    if (!plain.ok || !paired.ok) throw new Error("fixture direct requests refused");
    await expect(plain.settlement).resolves.toMatchObject({ result: authored });
    await expect(paired.settlement).resolves.toMatchObject({ result: "checked" });
  });

  it("restores undefined only from the marked unit result and keeps null distinct", async () => {
    const raw = (body: string, headers: Readonly<Record<string, string>>): Response =>
      new Response(body, {
        headers: { "x-server-function-format": "8", ...headers },
      });
    const id = { "x-karst-invocation-id": "inv:unit" };
    const unit = { ...id, "x-karst-unit-result": "1" };
    const flight = { "x-single-flight": "true" };
    const settle = async (reply: Response, transport: "operation" | "query" = "operation") => {
      const port = createHttpInvocationTransport({ fetch: async () => reply });
      const accepted = await port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport,
        args: [],
        signal: new AbortController().signal,
      });
      if (!accepted.ok) throw new Error("fixture request refused");
      return accepted.settlement;
    };
    const succeeded = (result: unknown) => ({
      status: "succeeded",
      invocationId: "inv:unit",
      result,
    });

    await expect(settle(raw("", unit))).resolves.toEqual(succeeded(undefined));
    await expect(
      settle(raw(JSON.stringify({ data: {} }), { ...unit, ...flight })),
    ).resolves.toEqual(succeeded(undefined));
    await expect(settle(raw("null", id))).resolves.toEqual(succeeded(null));
    await expect(
      settle(raw(JSON.stringify({ value: null, data: {} }), { ...id, ...flight })),
    ).resolves.toEqual(succeeded(null));

    for (const [label, reply, transport] of [
      ["unit body carries a value", raw("null", unit), "operation"],
      [
        "unit flight carries a value",
        raw(JSON.stringify({ value: null, data: {} }), { ...unit, ...flight }),
        "operation",
      ],
      [
        "unmarked flight omits its value",
        raw(JSON.stringify({ data: {} }), { ...id, ...flight }),
        "operation",
      ],
      ["unmarked empty body", raw("", id), "operation"],
      ["malformed marker", raw("", { ...id, "x-karst-unit-result": "true" }), "operation"],
      ["query unit", raw("", unit), "query"],
    ] as const) {
      await expect(settle(reply, transport), label).resolves.toMatchObject({
        status: "failed",
        fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
      });
    }
  });

  it("keeps a correlated accepted mutation recoverable when its body is truncated", async () => {
    const port = createHttpInvocationTransport({
      fetch: async () =>
        new Response("{truncated", {
          headers: { "x-server-function-format": "8", "x-karst-invocation-id": "inv:committed" },
        }),
    });
    const accepted = await port.acceptServerReference!({
      serverReferenceId: SERVER_REFERENCE_ID,
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
      correlationToken: "a".repeat(32),
    });
    expect(accepted).toMatchObject({
      ok: false,
      code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      repair: { id: "report-system-fault", params: { phase: "outcome-unknown" } },
    });
  });

  it.each(["remove", "replace"] as const)(
    "refuses an adapter that would %s the accepted correlation before POST",
    async (change) => {
      const fetch = vi.fn<InvocationFetch>();
      const port = createHttpInvocationTransport({ fetch });
      port.installSolidServerFunctionClient!({
        prepareRequest(init) {
          const headers = new Headers(init.headers);
          if (change === "remove") headers.delete(SUBMISSION_CORRELATION_HEADER);
          else headers.set(SUBMISSION_CORRELATION_HEADER, "forged");
          return { ...init, headers };
        },
      });
      const accepted = await port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "operation",
        args: ["same"],
        signal: new AbortController().signal,
        correlationToken: "0123456789abcdef0123456789abcdef",
      });
      expect(accepted).toMatchObject({
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        repair: { id: "retry-after", params: { phase: "pre-accept" } },
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(["x-karst-query-key", "x-karst-query-coverage", "x-karst-active-query-keys"])(
    "refuses an adapter that drops an already captured %s header",
    async (header) => {
      const fetch = vi.fn<InvocationFetch>();
      const port = createHttpInvocationTransport({ fetch });
      port.installSolidServerFunctionClient!({
        prepareRequest(init) {
          const headers = new Headers(init.headers);
          headers.set(header, "checked-roster");
          return { ...init, headers };
        },
      });
      port.installSolidServerFunctionClient!({
        prepareRequest(init) {
          const headers = new Headers(init.headers);
          headers.delete(header);
          return { ...init, headers };
        },
      });
      const accepted = await port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: header === "x-karst-active-query-keys" ? "operation" : "query",
        args: ["open"],
        signal: new AbortController().signal,
      });
      expect(accepted).toMatchObject({ ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE" });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("keeps the retired callable/occurrence HTTP envelope fail-closed", async () => {
    const fetch = vi.fn<InvocationFetch>();
    const port = createHttpInvocationTransport({ fetch });
    await expect(
      port.accept({
        callableId: "retired-callable",
        occurrence: { ownerId: "owner", declaration: "call" },
        args: ["hello"],
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      repair: { id: "retry-after", params: { phase: "pre-accept" } },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("injects the endpoint-bound network capability and sends the exact Solid operation request", async () => {
    const ambient = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("ambient fetch must not be used"));
    const calls: Array<{
      readonly url: string;
      readonly init: RequestInit;
    }> = [];
    const fetch: InvocationFetch = async (url, init) => {
      calls.push({ url, init });
      return response(
        200,
        { ok: true },
        {
          "x-karst-invocation-id": "inv:host:1",
        },
      );
    };
    const signal = new AbortController().signal;
    const port = createHttpInvocationTransport({ fetch });

    const accepted = await port.acceptServerReference!({
      serverReferenceId: "server-ref-toggle",
      transport: "operation",
      args: ["todo:1"] as const,
      signal,
    });

    expect(ambient).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: "/_server/data/server-ref-toggle",
      init: {
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify(["todo:1"]),
        signal,
      },
    });
    expect(calls[0].init.headers).toEqual({
      "x-server-function-instance": expect.stringMatching(/^server-function:\d+$/),
      "content-type": "application/json",
      "x-server-function-format": "8",
    });
    expect(accepted).toMatchObject({
      ok: true,
      invocationId: "inv:host:1",
    });
    if (!accepted.ok) throw new Error("expected acceptance");
    await expect(accepted.settlement).resolves.toEqual({
      status: "succeeded",
      invocationId: "inv:host:1",
      result: { ok: true },
    });
    ambient.mockRestore();
  });

  it("sends a bound FormData action through Solid's native POST body codec", async () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    const form = new FormData();
    form.append("title", "first");
    form.append("title", "second");
    const port = createHttpInvocationTransport({
      fetch: async (url, init) => {
        calls.push({ url, init });
        return response(200, "saved", {
          "x-karst-invocation-id": "inv:form:1",
        });
      },
    });

    const accepted = await port.acceptServerReference!({
      serverReferenceId: "save-form",
      transport: "operation",
      args: ["project:1", form],
      signal: new AbortController().signal,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      `/_server/data/save-form?args=${encodeURIComponent(JSON.stringify(["project:1"]))}`,
    );
    expect(calls[0]!.init.body).toBe(form);
    expect(calls[0]!.init.headers).toEqual({
      "x-server-function-instance": expect.stringMatching(/^server-function:\d+$/),
      "x-server-function-format": "2",
    });
    expect(accepted).toMatchObject({ ok: true, invocationId: "inv:form:1" });
  });

  it("sends URLSearchParams through Solid's native POST body codec", async () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    const params = new URLSearchParams([
      ["title", "first"],
      ["title", "second"],
    ]);
    const port = createHttpInvocationTransport({
      fetch: async (url, init) => {
        calls.push({ url, init });
        return response(200, "saved", {
          "x-karst-invocation-id": "inv:params:1",
        });
      },
    });

    await port.acceptServerReference!({
      serverReferenceId: "save-params",
      transport: "operation",
      args: [params],
      signal: new AbortController().signal,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/_server/data/save-params");
    expect(calls[0]!.init.body).toBe(params);
    expect(calls[0]!.init.headers).toEqual({
      "x-server-function-instance": expect.stringMatching(/^server-function:\d+$/),
      "content-type": "application/x-www-form-urlencoded",
      "x-server-function-format": "3",
    });
  });

  it("sends queries as the exact Solid GET form with encoded id and args", async () => {
    const calls: Array<{
      readonly url: string;
      readonly init: RequestInit;
    }> = [];
    const invocationId = "inv:query:1";
    const fetch: InvocationFetch = async (url, init) => {
      calls.push({ url, init });
      return response(
        200,
        { todos: ["todo:1"] },
        {
          "x-karst-invocation-id": invocationId,
        },
      );
    };
    const signal = new AbortController().signal;
    const port = createHttpInvocationTransport({ fetch });
    const args = ["open todos"] as const;

    const accepted = await port.acceptServerReference!({
      serverReferenceId: "server-ref/query",
      transport: "query",
      args,
      signal,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `/_server/data/${encodeURIComponent("server-ref/query")}?args=${encodeURIComponent(JSON.stringify(args))}`,
      init: {
        method: "GET",
        credentials: "same-origin",
      },
    });
    // The read's try carries its own signal, which the caller's aborts (R4's deadline).
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].init.headers).toEqual({
      "x-server-function-instance": expect.stringMatching(/^server-function:\d+$/),
    });
    expect(calls[0].init).not.toHaveProperty("body");
    expect(accepted).toMatchObject({ ok: true, invocationId });
    if (!accepted.ok) throw new Error("expected acceptance");
    await expect(accepted.settlement).resolves.toEqual({
      status: "succeeded",
      invocationId,
      result: { todos: ["todo:1"] },
    });
  });

  it("runs the installed Solid hook pair and returns only the action value from one flight response", async () => {
    const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    const handled: Array<{
      readonly payload: unknown;
      readonly context: unknown;
    }> = [];
    const port = createHttpInvocationTransport({
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(
          JSON.stringify({
            value: "saved",
            data: { 'todos:["open"]': [{ id: "todo:1" }] },
          }),
          {
            headers: {
              "x-server-function-format": "8",
              "x-single-flight": "true",
              "x-karst-invocation-id": "inv:flight:1",
            },
          },
        );
      },
    });
    const uninstall = port.installSolidServerFunctionClient!({
      prepareRequest(init, context) {
        expect(context).toMatchObject({
          id: "save-todo",
          meta: {},
          captured: { capturedId: "save-todo" },
        });
        const headers = new Headers(init.headers);
        headers.set("x-single-flight", "true");
        return { ...init, headers };
      },
      responseHandler: {
        capture(context) {
          return Object.freeze({ capturedId: context.id });
        },
        handle(response, context) {
          void response
            .clone()
            .json()
            .then((payload: unknown) => {
              handled.push({ payload, context: context.context });
            });
        },
      },
    });

    const accepted = await port.acceptServerReference!({
      serverReferenceId: "save-todo",
      transport: "operation",
      args: ["todo:1"],
      signal: new AbortController().signal,
    });

    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0]!.init.headers).get("x-single-flight")).toBe("true");
    expect(accepted).toMatchObject({ ok: true, invocationId: "inv:flight:1" });
    if (!accepted.ok) throw new Error("expected accepted flight response");
    await expect(accepted.settlement).resolves.toEqual({
      status: "succeeded",
      invocationId: "inv:flight:1",
      result: "saved",
    });
    await vi.waitFor(() =>
      expect(handled).toEqual([
        {
          payload: {
            value: "saved",
            data: { 'todos:["open"]': [{ id: "todo:1" }] },
          },
          context: { capturedId: "save-todo" },
        },
      ]),
    );

    uninstall();
    expect(() => port.installSolidServerFunctionClient!({})).not.toThrow();
  });

  it("uses nested Solid adapters in LIFO order and restores the predecessor", async () => {
    const adapters: string[] = [];
    let responseNumber = 0;
    const port = createHttpInvocationTransport({
      fetch: async (_url, init) => {
        adapters.push(new Headers(init.headers).get("x-test-adapter") ?? "none");
        responseNumber += 1;
        return response(200, "ok", {
          "x-karst-invocation-id": `inv:adapter:${responseNumber}`,
        });
      },
    });
    const request = () =>
      port.acceptServerReference!({
        serverReferenceId: "adapter-test",
        transport: "operation",
        args: [],
        signal: new AbortController().signal,
      });
    const base = port.installSolidServerFunctionClient!({
      prepareRequest(init) {
        const headers = new Headers(init.headers);
        headers.set("x-test-adapter", "base");
        return { ...init, headers };
      },
    });
    const nested = port.installSolidServerFunctionClient!({
      prepareRequest(init) {
        const headers = new Headers(init.headers);
        headers.set("x-test-adapter", "nested");
        return { ...init, headers };
      },
    });

    await request();
    nested();
    await request();

    expect(adapters).toEqual(["nested", "base"]);
    base();
  });

  it("composes every installed response hook on one raw query response", async () => {
    const handled: string[] = [];
    const port = createHttpInvocationTransport({
      fetch: async () =>
        response(200, "ok", {
          "x-karst-invocation-id": "inv:composed:1",
          "x-karst-query-binding": "binding_A",
        }),
    });
    const install = (name: string) =>
      port.installSolidServerFunctionClient!({
        responseHandler: {
          capture: () => name,
          handle(received, context) {
            handled.push(
              `${String(context.context)}:${received.headers.get("x-karst-query-binding")}`,
            );
          },
        },
      });
    const first = install("first");
    const second = install("second");
    await port.acceptServerReference!({
      serverReferenceId: "query-test",
      transport: "query",
      args: [],
      signal: new AbortController().signal,
    });
    expect(handled).toEqual(["first:binding_A", "second:binding_A"]);
    second();
    first();
  });

  it("removes a buried adapter without disturbing the active top and keeps disposal idempotent", async () => {
    const adapters: string[] = [];
    let responseNumber = 0;
    const port = createHttpInvocationTransport({
      fetch: async (_url, init) => {
        adapters.push(new Headers(init.headers).get("x-test-adapter") ?? "none");
        responseNumber += 1;
        return response(200, "ok", {
          "x-karst-invocation-id": `inv:buried:${responseNumber}`,
        });
      },
    });
    const request = () =>
      port.acceptServerReference!({
        serverReferenceId: "buried-test",
        transport: "operation",
        args: [],
        signal: new AbortController().signal,
      });
    const install = (name: string) =>
      port.installSolidServerFunctionClient!({
        prepareRequest(init) {
          const headers = new Headers(init.headers);
          headers.set("x-test-adapter", name);
          return { ...init, headers };
        },
      });
    const base = install("base");
    const buried = install("buried");
    const top = install("top");

    buried();
    buried();
    await request();
    top();
    top();
    await request();

    expect(adapters).toEqual(["top", "base"]);
    base();
  });

  it("keeps an in-flight request on its adapter snapshot and passes the exact response to capture handling", async () => {
    const prepared: string[] = [];
    const handled: Array<{
      readonly adapter: string;
      readonly response: Response;
      readonly context: unknown;
    }> = [];
    let releaseResponse: ((response: Response) => void) | undefined;
    const exactResponse = response(200, "captured", {
      "x-karst-invocation-id": "inv:capture:1",
    });
    const port = createHttpInvocationTransport({
      fetch: async (_url, init) => {
        prepared.push(new Headers(init.headers).get("x-test-adapter") ?? "none");
        if (prepared.length === 1) {
          return new Promise<Response>((resolve) => {
            releaseResponse = resolve;
          });
        }
        return response(200, "second", {
          "x-karst-invocation-id": "inv:capture:2",
        });
      },
    });
    const install = (name: string) =>
      port.installSolidServerFunctionClient!({
        prepareRequest(init) {
          const headers = new Headers(init.headers);
          headers.set("x-test-adapter", name);
          return { ...init, headers };
        },
        responseHandler: {
          capture(context) {
            return { adapter: name, id: context.id };
          },
          handle(receivedResponse, context) {
            handled.push({
              adapter: name,
              response: receivedResponse,
              context: context.context,
            });
          },
        },
      });
    const first = install("first");
    const pending = port.acceptServerReference!({
      serverReferenceId: "capture-test",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(releaseResponse).toEqual(expect.any(Function)));

    const second = install("second");
    if (releaseResponse === undefined) throw new Error("request did not reach fetch");
    releaseResponse(exactResponse);
    const accepted = await pending;
    expect(accepted).toMatchObject({ ok: true, invocationId: "inv:capture:1" });
    expect(handled).toHaveLength(1);
    expect(handled[0]).toMatchObject({
      adapter: "first",
      context: { adapter: "first", id: "capture-test" },
    });
    expect(handled[0]!.response).toBe(exactResponse);

    await port.acceptServerReference!({
      serverReferenceId: "capture-test",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
    expect(prepared).toEqual(["first", "second"]);
    expect(handled).toHaveLength(3);
    expect(handled[1]).toMatchObject({
      adapter: "first",
      context: { adapter: "first", id: "capture-test" },
    });
    expect(handled[2]).toMatchObject({
      adapter: "second",
      context: { adapter: "second", id: "capture-test" },
    });
    second();
    first();
  });

  it("settles an immediate function's lost outcome with its own code and repair", async () => {
    const accepted = await decode(
      {
        code: "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN",
        fault: "system",
        message: "raw detail",
        repair: {
          id: "check-kept-writes",
          params: { invocationId: "inv:host:lost", fence: 1 },
        },
      },
      500,
      ["todo:1"],
      {
        "x-karst-invocation-id": "inv:host:lost",
        "x-server-function-error": "true",
      },
    );
    if (!accepted.ok) throw new Error("expected acceptance");
    await expect(accepted.settlement).resolves.toEqual({
      status: "failed",
      invocationId: "inv:host:lost",
      fault: {
        code: "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN",
        fault: "system",
        message: MSG_KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
        repair: {
          id: "check-kept-writes",
          params: { invocationId: "inv:host:lost", fence: 1 },
        },
      },
    });
  });

  it("maps an accepted failed outcome to a failed settlement with the same host id and sanitized fault", async () => {
    const accepted = await decode(
      {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
        message: "raw database password and stack",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "attempt",
            invocationId: "inv:host:failed",
            fence: 1,
          },
        },
      },
      200,
      ["todo:1"],
      {
        "x-karst-invocation-id": "inv:host:failed",
        "x-server-function-error": "true",
      },
    );

    expect(accepted).toMatchObject({
      ok: true,
      invocationId: "inv:host:failed",
    });
    if (!accepted.ok) throw new Error("expected acceptance");
    const settlement = await accepted.settlement;
    expect(settlement).toEqual({
      status: "failed",
      invocationId: "inv:host:failed",
      fault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
        message: "durable invocation system invariant",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "attempt",
            invocationId: "inv:host:failed",
            fence: 1,
          },
        },
      },
    });
    expect(JSON.stringify(settlement)).not.toMatch(/password|raw database/);
  });

  it("inherits the response header id when KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN legitimately omits its optional invocationId", async () => {
    const invocationId = "inv:host:optional-fault-id";
    const accepted = await decode(
      acceptedFailure(invocationId, {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
        message: "raw provider detail",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "attempt",
          },
        },
      }),
      200,
      ["hello"],
      {
        "x-karst-invocation-id": invocationId,
        "x-server-function-error": "true",
      },
    );

    expect(accepted).toMatchObject({ ok: true, invocationId });
    if (!accepted.ok) throw new Error("expected acceptance");
    await expect(accepted.settlement).resolves.toMatchObject({
      status: "failed",
      invocationId,
      fault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "attempt",
            invocationId,
          },
        },
      },
    });
  });

  it("an unreconstructable accepted fault settles failed under the host id", async () => {
    const invocationId = "inv:host:accepted-malformed-fault";
    const accepted = await decode(
      acceptedFailure(invocationId, {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
        message: "raw provider detail",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "outside-terminal-set",
            invocationId,
          },
        },
      }),
      200,
      ["todo:1"],
      {
        "x-karst-invocation-id": invocationId,
        "x-server-function-error": "true",
      },
    );

    expect(accepted).toMatchObject({ ok: true, invocationId });
    if (!accepted.ok) throw new Error("expected acceptance");
    await expect(accepted.settlement).resolves.toEqual({
      status: "failed",
      invocationId,
      fault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
        message: "durable invocation system invariant",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "settle",
            invocationId,
          },
        },
      },
    });
  });

  it.each([
    {
      name: "user refusal",
      status: 400,
      payload: {
        ok: false,
        code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
        fault: "user",
        message: "untrusted message",
        repair: {
          id: "use-opaque-operation-ref",
          params: {
            reason: "unknown-callable",
            path: ["callable"],
          },
        },
      },
      expected: {
        ok: false,
        code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
        fault: "user",
        message: "server-operation invocation refused before acceptance: unknown-callable",
        repair: {
          id: "use-opaque-operation-ref",
          params: {
            reason: "unknown-callable",
            path: ["callable"],
          },
        },
      },
    },
    {
      name: "pre-accept system refusal",
      status: 500,
      payload: {
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "raw provider error",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
        systemReason: "database-password",
      },
      expected: {
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        message: "pre-accept transport/session infrastructure refusal",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
      },
    },
  ])(
    "maps a recognized $name without inventing an identity",
    async ({ status, payload, expected }) => {
      const result = await decode(payload, status, ["missing"], {
        "x-server-function-error": "true",
      });

      expect(result).toEqual(expected);
      expect(JSON.stringify(result)).not.toContain("systemReason");
      expect(result).not.toHaveProperty("invocationId");
    },
  );

  it.each([
    {
      name: "an extra top-level key",
      payload: {
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        fault: "user",
        message: "raw",
        repair: {
          id: "correct-server-operation-input",
          params: { reason: "type-mismatch" },
        },
        extra: true,
      },
    },
    {
      name: "an empty reason",
      payload: {
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        fault: "user",
        message: "raw",
        repair: {
          id: "correct-server-operation-input",
          params: { reason: "" },
        },
      },
    },
  ])(
    "HRD-081 · a KST_SERVER_OPERATION_INPUT_REFUSED body with $name stays a user refusal",
    async ({ payload }) => {
      await expect(
        decode(payload, 200, ["hello"], {
          "x-server-function-error": "true",
        }),
      ).resolves.toEqual({
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        fault: "user",
        message: "server-operation invocation refused before acceptance: invalid-refusal-envelope",
        repair: {
          id: "correct-server-operation-input",
          params: { reason: "invalid-refusal-envelope" },
        },
      });
    },
  );

  it("keeps another typed user refusal's code and repair instead of KST_SERVER_TRANSPORT_UNAVAILABLE", async () => {
    // BUG-020: the host's KST_LIVE_QUERY_ATTACHMENT_REFUSED route refusal reached the page as KST_SERVER_TRANSPORT_UNAVAILABLE pre-accept.
    const refusal = {
      ok: false,
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      fault: "user",
      message: "native single-flight request refused: active-key-route-mismatch",
      repair: { id: "use-opaque-query-ref", params: { reason: "active-key-route-mismatch" } },
    };
    const failed = { "x-server-function-error": "true" };
    await expect(decode(refusal, 400, ["hello"], failed)).resolves.toEqual(refusal);
    for (const malformed of [
      { ...refusal, code: "kst_not_a_code" },
      { ...refusal, message: "" },
      { ...refusal, repair: { id: "use-opaque-query-ref", params: { reason: 1 } } },
      { ...refusal, code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    ]) {
      await expect(decode(malformed, 400, ["hello"], failed)).resolves.toMatchObject({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        repair: { params: { phase: "pre-accept" } },
      });
    }
  });

  it("keeps the host's query-read refusal as its own system fault and reason", async () => {
    // BUGS #1615: a read whose key matches no admitted producer reached the page as KST_SERVER_TRANSPORT_UNAVAILABLE.
    const refusal = {
      ok: false,
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      fault: "system",
      message: "managed query key matches no admitted producer",
      repair: { id: "report-system-fault", params: { reason: "query-producer-missing" } },
    };
    const failed = { "x-server-function-error": "true" };
    await expect(decode(refusal, 500, ["hello"], failed)).resolves.toEqual(refusal);
    for (const malformed of [
      { ...refusal, repair: { id: "retry-after", params: { reason: "query-producer-missing" } } },
      { ...refusal, repair: { id: "report-system-fault", params: { reason: "" } } },
      { ...refusal, repair: { id: "report-system-fault", params: { reason: "x", extra: "y" } } },
    ]) {
      await expect(decode(malformed, 500, ["hello"], failed)).resolves.toMatchObject({
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        repair: { params: { phase: "pre-accept" } },
      });
    }
  });

  it("HRD-088 · a whitespace-only invocation id refuses rather than becoming an identity", async () => {
    await expect(
      decode("ok", 200, ["hello"], {
        "x-karst-invocation-id": "   ",
      }),
    ).resolves.toEqual(UNKNOWN_OUTCOME_REFUSAL);
  });

  it.each([
    {
      name: "network throw",
      fetch: async () => {
        throw new Error("network raw text");
      },
    },
    {
      name: "non-JSON body",
      fetch: async () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers({ "x-server-function-format": "8" }),
          text: async () => {
            throw new SyntaxError("raw body");
          },
        }) as unknown as Response,
    },
    {
      name: "HTTP error with an unrecognized body",
      fetch: async () => response(503, { error: "provider payload" }),
    },
    {
      name: "unknown success body",
      fetch: async () => response(200, { surprise: true }),
    },
    {
      name: "success body missing invocation id header",
      fetch: async () => response(200, { ok: "ok" }),
    },
  ])("returns coded KST_SERVER_TRANSPORT_UNAVAILABLE for $name", async ({ fetch }) => {
    const port = createHttpInvocationTransport({
      fetch: fetch as InvocationFetch,
    });

    await expect(
      port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "operation",
        args: ["hello"],
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual(UNKNOWN_OUTCOME_REFUSAL);
  });

  describe("adversarial decoder conformance", () => {
    const success = "ok";
    const successInvocationId = "inv:matrix:success";

    it("treats a well-formed accepted body as accepted even when HTTP status is 500", async () => {
      const accepted = await decode(success, 500, ["hello"], {
        "x-karst-invocation-id": successInvocationId,
      });
      expect(accepted).toMatchObject({
        ok: true,
        invocationId: successInvocationId,
      });
      if (!accepted.ok) throw new Error("expected acceptance");
      await expect(accepted.settlement).resolves.toEqual({
        status: "succeeded",
        invocationId: successInvocationId,
        result: "ok",
      });
    });

    it("decodes a well-formed ok:false body on HTTP 200 as its typed refusal", async () => {
      await expect(
        decode(
          {
            ok: false,
            code: "KST_SERVER_OPERATION_INPUT_REFUSED",
            fault: "user",
            message: "raw",
            repair: {
              id: "correct-server-operation-input",
              params: { reason: "type-mismatch" },
            },
          },
          200,
          ["hello"],
          { "x-server-function-error": "true" },
        ),
      ).resolves.toMatchObject({
        ok: false,
        code: "KST_SERVER_OPERATION_INPUT_REFUSED",
        fault: "user",
      });
    });

    it.each([
      {
        name: "body",
        payload: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          message: "raw",
          repair: {
            id: "report-system-fault",
            params: { phase: "attempt" },
          },
          extra: true,
        },
      },
      {
        name: "repair",
        payload: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          message: "raw",
          repair: {
            id: "report-system-fault",
            params: { phase: "attempt" },
            extra: true,
          },
        },
      },
      {
        name: "repair params",
        payload: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          message: "raw",
          repair: {
            id: "report-system-fault",
            params: { phase: "attempt", extra: true },
          },
        },
      },
      {
        name: "__proto__ own JSON key",
        payload: JSON.parse(
          '{"code":"KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN","fault":"system","message":"raw","repair":{"id":"report-system-fault","params":{"phase":"attempt"}},"__proto__":{"polluted":true}}',
        ) as unknown,
      },
    ])(
      "keeps the accepted identity but fails closed for an extra key at $name level",
      async ({ payload }) => {
        await expectAcceptedProtocolFailure(payload, "inv:matrix:success");
      },
    );

    it.each([
      { name: "null", payload: null },
      { name: "array", payload: [] },
      { name: "boolean", payload: true },
      { name: "number", payload: 1 },
      { name: "string", payload: "body" },
    ])("refuses a $name body with unknown outcome", async ({ payload }) => {
      await expect(decode(payload)).resolves.toEqual(UNKNOWN_OUTCOME_REFUSAL);
    });

    it.each([
      { name: "zero", fence: 0 },
      { name: "negative", fence: -1 },
      { name: "fractional", fence: 1.5 },
      { name: "string", fence: "3" },
      { name: "NaN", fence: Number.NaN },
      { name: "Infinity", fence: Number.POSITIVE_INFINITY },
    ])("settles under the accepted identity for an invalid $name fence", async ({ fence }) => {
      const invocationId = `inv:matrix:fence:${String(fence)}`;
      await expectAcceptedProtocolFailure(
        acceptedFailure(invocationId, {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          message: "raw",
          repair: {
            id: "report-system-fault",
            params: { phase: "attempt", invocationId, fence },
          },
        }),
        invocationId,
      );
    });

    it.each([
      {
        name: "a phase outside the terminal set",
        invocationId: "inv:matrix:phase",
        params: {
          phase: "pre-accept",
          invocationId: "inv:matrix:phase",
        },
      },
      {
        name: "a fault id different from its envelope id",
        invocationId: "inv:matrix:mismatch",
        params: {
          phase: "attempt",
          invocationId: "inv:matrix:other",
        },
      },
    ])("settles under the response header id for $name", async ({ invocationId, params }) => {
      await expectAcceptedProtocolFailure(
        acceptedFailure(invocationId, {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          message: "raw",
          repair: {
            id: "report-system-fault",
            params,
          },
        }),
        invocationId,
      );
    });

    it("maps malformed JSON to a failed settlement when the response carries an accepted id", async () => {
      const invocationId = "inv:matrix:malformed-json";
      const port = createHttpInvocationTransport({
        fetch: async () =>
          ({
            ok: true,
            status: 200,
            headers: new Headers({
              "x-server-function-format": "8",
              "x-karst-invocation-id": invocationId,
            }),
            text: async () => "{not-json",
          }) as unknown as Response,
      });
      const accepted = await port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "operation",
        args: ["hello"],
        signal: new AbortController().signal,
      });

      expect(accepted).toMatchObject({ ok: true, invocationId });
      if (!accepted.ok) throw new Error("expected acceptance");
      await expect(accepted.settlement).resolves.toMatchObject({
        status: "failed",
        invocationId,
        fault: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system",
          repair: {
            id: "report-system-fault",
            params: { phase: "settle", invocationId },
          },
        },
      });
    });

    it("settles a committed redirect without a page location as a coded failure", async () => {
      // This lane has no `globalThis.location`: nothing can resolve or follow the target.
      const invocationId = "inv:matrix:redirect-without-page";
      const port = createHttpInvocationTransport({
        fetch: async () =>
          new Response("", {
            headers: {
              "x-server-function-format": "8",
              "x-karst-invocation-id": invocationId,
              "x-karst-unit-result": "1",
              "x-karst-redirect": "302 /about",
            },
          }),
      });
      const accepted = await port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "operation",
        args: ["hello"],
        signal: new AbortController().signal,
      });
      expect(accepted).toMatchObject({ ok: true, invocationId });
      if (!accepted.ok) throw new Error("expected acceptance");
      await expect(accepted.settlement).resolves.toMatchObject({
        status: "failed",
        invocationId,
        fault: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          repair: { params: { phase: "settle", invocationId } },
        },
      });
    });

    it("maps a rejecting response body to the coded unknown-outcome refusal", async () => {
      const port = createHttpInvocationTransport({
        fetch: async () =>
          ({
            ok: true,
            status: 200,
            headers: new Headers({ "x-server-function-format": "8" }),
            text: async () => {
              throw new Error("raw json rejection");
            },
          }) as unknown as Response,
      });
      await expect(
        port.acceptServerReference!({
          serverReferenceId: SERVER_REFERENCE_ID,
          transport: "operation",
          args: ["hello"],
          signal: new AbortController().signal,
        }),
      ).resolves.toEqual(UNKNOWN_OUTCOME_REFUSAL);
    });

    it("maps bigint arguments to a pre-accept coded refusal without calling the injected fetch", async () => {
      const fetch = vi.fn<InvocationFetch>();
      const port = createHttpInvocationTransport({ fetch });
      await expect(
        port.acceptServerReference!({
          serverReferenceId: SERVER_REFERENCE_ID,
          transport: "operation",
          args: [1n],
          signal: new AbortController().signal,
        }),
      ).resolves.toMatchObject({
        ok: false,
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
        fault: "system",
        repair: {
          id: "retry-after",
          params: { phase: "pre-accept" },
        },
      });
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  // A read whose request got no answer is sent again after 0.5 s, 1.5 s and 3 s; one try unanswered
  // for 15 s is aborted and counts as none. A write is sent once: its outcome may have run.
  describe("a read that gets no answer", () => {
    const answered = () => response(200, { rows: 1 }, { "x-karst-invocation-id": "inv:read" });
    const lostNetwork = () => Promise.reject(new TypeError("Failed to fetch"));
    /** A carrier that answers only by aborting, as a stalled request does. */
    const stalled = (init: RequestInit) =>
      new Promise<Response>((_resolve, reject) =>
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
      );
    function sent(
      answers: Array<(init: RequestInit) => Promise<Response>>,
      transport: "query" | "operation" = "query",
      signal: AbortSignal = new AbortController().signal,
      queryPublicationGuard?: () => () => boolean,
    ) {
      const calls: Array<{ readonly at: number; readonly init: RequestInit }> = [];
      const start = Date.now();
      const fetch = vi.fn<InvocationFetch>(async (_url, init) => {
        calls.push({ at: Date.now() - start, init });
        return answers[Math.min(calls.length, answers.length) - 1]!(init);
      });
      const port = createHttpInvocationTransport({
        fetch,
        ...(queryPublicationGuard === undefined ? {} : { queryPublicationGuard }),
      });
      let settled: unknown;
      const accepted = port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport,
        args: ["k"],
        signal,
      });
      void accepted.then((value) => (settled = value));
      return { calls, accepted, settled: () => settled };
    }
    const withFakeTimers = async (run: () => Promise<void>) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        await run();
      } finally {
        vi.useRealTimers();
      }
    };

    it("sends it again after 0.5 s and 1.5 s, and returns the answer of the third try", () =>
      withFakeTimers(async () => {
        const read = sent([lostNetwork, lostNetwork, async () => answered()]);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(read.calls.map((call) => call.at)).toEqual([0, 500, 2_000]);
        await expect(read.accepted).resolves.toMatchObject({ ok: true, invocationId: "inv:read" });
      }));

    it("fails as an unknown outcome after three more tries, the last 3 s after the third", () =>
      withFakeTimers(async () => {
        const read = sent([lostNetwork]);
        await vi.advanceTimersByTimeAsync(4_999);
        expect(read.calls).toHaveLength(3);
        expect(read.settled()).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(read.calls.map((call) => call.at)).toEqual([0, 500, 2_000, 5_000]);
        await expect(read.accepted).resolves.toEqual(UNKNOWN_OUTCOME_REFUSAL);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(read.calls).toHaveLength(4);
      }));

    it("aborts a try unanswered for 15 s and sends the read again", () =>
      withFakeTimers(async () => {
        const read = sent([stalled, async () => answered()]);
        await vi.advanceTimersByTimeAsync(14_999);
        expect(read.calls).toHaveLength(1);
        expect(read.calls[0]!.init.signal!.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(read.calls[0]!.init.signal!.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(500);
        expect(read.calls.map((call) => call.at)).toEqual([0, 15_500]);
        await expect(read.accepted).resolves.toMatchObject({ ok: true, invocationId: "inv:read" });
      }));

    it("ends a try whose carrier ignores its signal at the deadline", () =>
      withFakeTimers(async () => {
        const read = sent([() => new Promise<Response>(() => undefined)]);
        await vi.advanceTimersByTimeAsync(4 * 15_000 + 5_000);
        expect(read.calls).toHaveLength(4);
        await expect(read.accepted).resolves.toEqual(UNKNOWN_OUTCOME_REFUSAL);
      }));

    /** An answer whose body arrives on `release`, and fails when the try's signal aborts first. */
    function heldBody() {
      let release!: () => void;
      const answer = (init: RequestInit) =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({
            "x-server-function-format": "8",
            "x-karst-invocation-id": "inv:read",
          }),
          text: () =>
            new Promise<string>((resolve, reject) => {
              release = () => resolve(JSON.stringify({ rows: 1 }));
              init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
            }),
        } as unknown as Response);
      return { answer, release: () => release() };
    }

    it("keeps only the answered try's abort listener while its body is read, and none after", () =>
      withFakeTimers(async () => {
        const signal = new AbortController().signal;
        let listeners = 0;
        const add = signal.addEventListener.bind(signal);
        const remove = signal.removeEventListener.bind(signal);
        signal.addEventListener = (...args: Parameters<typeof add>) => {
          if (args[0] === "abort") listeners += 1;
          add(...args);
        };
        signal.removeEventListener = (...args: Parameters<typeof remove>) => {
          if (args[0] === "abort") listeners -= 1;
          remove(...args);
        };
        const first = sent([async () => answered()], "query", signal);
        await vi.advanceTimersByTimeAsync(1);
        await expect(first.accepted).resolves.toMatchObject({ ok: true });
        expect(listeners).toBe(0);
        const body = heldBody();
        const retried = sent([lostNetwork, body.answer], "query", signal);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(retried.calls).toHaveLength(2);
        expect(listeners).toBe(1);
        body.release();
        await expect(retried.accepted).resolves.toMatchObject({ ok: true });
        expect(listeners).toBe(0);
      }));

    it("aborts an answered read's body when the caller aborts", () =>
      withFakeTimers(async () => {
        const caller = new AbortController();
        const body = heldBody();
        const read = sent([body.answer], "query", caller.signal);
        await vi.advanceTimersByTimeAsync(1);
        expect(read.settled()).toBeUndefined();
        caller.abort();
        expect(read.calls[0]!.init.signal!.aborted).toBe(true);
        // The body failed after the host named the invocation: an accepted protocol failure.
        const accepted = await read.accepted;
        if (!accepted.ok) throw new Error("expected the host's invocation");
        await expect(accepted.settlement).resolves.toMatchObject({ status: "failed" });
      }));

    it("sends once a read that got any answer: an HTTP error, a refusal, a body that does not decode", () =>
      withFakeTimers(async () => {
        const answers: Array<[() => Response, unknown]> = [
          [() => new Response("unavailable", { status: 503 }), UNKNOWN_OUTCOME_REFUSAL],
          [
            () =>
              response(
                503,
                {
                  ok: false,
                  code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
                  fault: "system",
                  message: "unavailable",
                  repair: { id: "retry-after", params: { phase: "pre-accept" } },
                },
                { "x-server-function-error": "true" },
              ),
            { ok: false, code: "KST_SERVER_TRANSPORT_UNAVAILABLE" },
          ],
          [
            () => new Response("{", { headers: { "x-server-function-format": "8" } }),
            UNKNOWN_OUTCOME_REFUSAL,
          ],
        ];
        for (const [answer, outcome] of answers) {
          const read = sent([async () => answer()]);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(read.calls).toHaveLength(1);
          await expect(read.accepted).resolves.toMatchObject(outcome as object);
        }
      }));

    it("sends a write once, with no deadline", () =>
      withFakeTimers(async () => {
        const lost = sent([lostNetwork], "operation");
        await vi.advanceTimersByTimeAsync(60_000);
        expect(lost.calls).toHaveLength(1);
        await expect(lost.accepted).resolves.toEqual(UNKNOWN_OUTCOME_REFUSAL);
        const waiting = sent([stalled], "operation");
        await vi.advanceTimersByTimeAsync(120_000);
        expect(waiting.calls).toHaveLength(1);
        expect(waiting.calls[0]!.init.signal!.aborted).toBe(false);
        expect(waiting.settled()).toBeUndefined();
      }));

    it("stops at once when the caller aborts, in a try or between tries", () =>
      withFakeTimers(async () => {
        const during = new AbortController();
        const inTry = sent([stalled], "query", during.signal);
        await vi.advanceTimersByTimeAsync(1_000);
        during.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(inTry.calls[0]!.init.signal!.aborted).toBe(true);
        expect(inTry.settled()).toEqual(UNKNOWN_OUTCOME_REFUSAL);

        const between = new AbortController();
        const inWait = sent([lostNetwork], "query", between.signal);
        await vi.advanceTimersByTimeAsync(600);
        expect(inWait.calls).toHaveLength(2);
        between.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(inWait.settled()).toEqual(UNKNOWN_OUTCOME_REFUSAL);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(inTry.calls).toHaveLength(1);
        expect(inWait.calls).toHaveLength(2);
      }));

    it("does not send again a read its page superseded", () =>
      withFakeTimers(async () => {
        let current = true;
        const read = sent([lostNetwork], "query", undefined, () => () => current);
        await vi.advanceTimersByTimeAsync(600);
        expect(read.calls).toHaveLength(2);
        current = false;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(read.calls).toHaveLength(2);
        expect(read.settled()).toEqual(UNKNOWN_OUTCOME_REFUSAL);
      }));
  });

  it("keeps ambient fetch and transport policy out of non-transport invocation modules", async () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
    const names = (await readdir(src)).filter(
      (name) => name.startsWith("invocation-") && name.endsWith(".ts"),
    );
    const sources = await Promise.all(
      names.map(async (name) => [name, await readFile(join(src, name), "utf8")] as const),
    );
    const source = sources.map(([name, contents]) => `${name}\n${contents}`).join("\n");
    const nonTransportSource = sources
      .filter(([name]) => name !== "invocation-transport.ts")
      .map(([name, contents]) => `${name}\n${contents}`)
      .join("\n");

    expect(source).not.toMatch(/\b(?:globalThis|window)\.fetch\s*\(|(?<!\.)\bfetch\s*\(/);
    expect(source).not.toContain("platform/invocation");
    expect(nonTransportSource).not.toMatch(/https?:\/\//);
    expect(nonTransportSource).not.toMatch(
      /\bmethod\s*:\s*["'`](?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]/,
    );
    expect(source).not.toContain("mintInvocationId");
    expect(source).not.toContain("serverFunctionRefMeta");
    expect(source).not.toContain("@karst/server-operation/host");
  });
});

/**
 * Hardening-ledger proving tests. Each row in
 * `HARDENING.md` owes a skipped test that would prove it, so a
 * deferred failure class is pinned to an executable claim rather than to prose.
 * These stay `.skip` at `disposable-local`; the row names the exposure that would
 * un-defer them. Every one was EXECUTED by a review panel against the landed
 * code — the behaviour asserted here is observed, not hypothesised.
 */
describe("hardening-ledger proving tests", () => {
  it.skip("HRD-089 · a transport failure after durable acceptance never lets a later run mint a second host identity", () => {
    // Panel axis D, EXECUTED: the first fetch threw after the host had accepted;
    // the handle returned to `idle` with a coded KST_SERVER_TRANSPORT_UNAVAILABLE, and a second explicit
    // run accepted a DIFFERENT host id. Proving shape: host settles id A, the
    // transport fails before the body is read, then a second `run` either
    // recovers A or is refused as already-accepted — never mints B.
    // Chokepoint: a host-side idempotency key, or the total-response
    // envelope itself.
  });

  it("HRD-090 · an invalid Solid response format cannot settle as success", async () => {
    const invocationId = "inv:invalid-format";
    const port = createHttpInvocationTransport({
      fetch: async () =>
        response(200, "wrong", {
          "x-server-function-format": "1",
          "x-karst-invocation-id": invocationId,
        }),
    });
    const accepted = await port.acceptServerReference!({
      serverReferenceId: SERVER_REFERENCE_ID,
      transport: "operation",
      args: ["hello"],
      signal: new AbortController().signal,
    });
    expect(accepted).toMatchObject({ ok: true, invocationId });
    if (!accepted.ok) throw new Error("expected accepted failure");
    await expect(accepted.settlement).resolves.toMatchObject({
      status: "failed",
      invocationId,
      fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
    });
  });

  it("HRD-091 · nested undefined refuses rather than crossing as null", async () => {
    const fetch = vi.fn<InvocationFetch>();
    const port = createHttpInvocationTransport({ fetch });
    await expect(
      port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "operation",
        args: [[undefined]],
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      repair: { id: "retry-after", params: { phase: "pre-accept" } },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("HRD-093 · an aborted invocation does not repair as retry-after while its host work may be durable", async () => {
    const controller = new AbortController();
    let hostCommitted = false;
    const port = createHttpInvocationTransport({
      fetch: async () => {
        hostCommitted = true;
        controller.abort();
        throw new Error("response lost after commit");
      },
    });

    await expect(
      port.acceptServerReference!({
        serverReferenceId: SERVER_REFERENCE_ID,
        transport: "operation",
        args: ["hello"],
        signal: controller.signal,
      }),
    ).resolves.toEqual(UNKNOWN_OUTCOME_REFUSAL);
    expect(hostCommitted).toBe(true);
  });

  it.skip("HRD-094 · a stalled host and a signal-ignoring fetch both end in a coded refusal, not an unbounded pending", () => {
    // Panel axis C: EXECUTED for the signal-ignoring fetch (a probe whose
    // injected fetch ignored the signal returned ok:true after abort); static for
    // the missing timeout — a write has no deadline (a read's tries do: "a read
    // that gets no answer"), so a host that never answers a write leaves `accept`
    // pending forever. Proving shape: both paths terminate in a coded refusal.
  });
});

describe("hardening-ledger proving test — final panel", () => {
  it.skip("HRD-096 · a fabricated settle fault is distinguishable from a host-emitted one", () => {
    // FINAL panel axis D, EXECUTED: `acceptedProtocolFailure` synthesises a
    // KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN that is BYTE-EQUAL to a real host settle fault under the same id,
    // and a host SUCCESS carrying an extra key is laundered into a fabricated
    // FAILURE. It replaced a worse defect — an unreconstructable accepted fault
    // used to return the handle to `idle`, letting a later run mint a second
    // durable identity — and it mints no authority, since the id comes from the
    // host's own envelope. Proving shape: the synthetic path carries this
    // package's own KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN with a decode phase, so the authoring model can tell
    // "the host failed" from "I could not read what the host said".
  });
});
