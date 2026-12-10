import { describe, expect, it, vi } from "vitest";
import type { InvocationId } from "@karst/server-operation";

import { InvocationRuntime } from "../src/invocation-runtime";
import {
  createHttpInvocationTransport,
  encodeSubmissionCorrelationHeader,
  type InvocationAcceptance,
  type InvocationCorrelationResolution,
  type InvocationRefusal,
  type InvocationTransportPort,
} from "../src/invocation-transport";
import { ManualInvocationTransport } from "./invocation-fixtures";
import { ManagedResourceRegistry } from "../src/managed-resources.js";

const UNKNOWN = Object.freeze({
  ok: false as const,
  code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN" as const,
  fault: "system" as const,
  message: "server-operation transport failed with an unknown acceptance outcome",
  repair: Object.freeze({
    id: "report-system-fault" as const,
    params: Object.freeze({ phase: "outcome-unknown" as const }),
  }),
});

function response(value: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    headers: { "x-server-function-format": "8", ...headers },
  });
}

describe("managed invocation correlation", () => {
  it.each([
    {
      ok: false,
      code: "KST_IMAGE_TRANSITION_PENDING",
      fault: "system",
      message: "transition pending",
      repair: { id: "retry-after", params: { reason: "transition-pending" } },
    },
    {
      ok: false,
      code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY",
      fault: "system",
      message: "terminal UI delivery",
      repair: { id: "reload-exact-predecessor", params: { reason: "terminal-ui-delivery" } },
    },
    {
      ok: false,
      code: "KST_ACCOUNT_STORE_UNAVAILABLE",
      fault: "system",
      message: "The account store is unavailable.",
      repair: { id: "report-system-fault", params: { reason: "store-fault" } },
    },
  ] as const satisfies readonly InvocationRefusal[])(
    "settles a local $code refusal without poisoning the next correlated action",
    async (refusal) => {
      const transport = new ManualInvocationTransport();
      const runtime = new InvocationRuntime({
        transport,
        resources: new ManagedResourceRegistry(),
        executionDoor: {
          enqueueAction: (action) => {
            action();
            return true;
          },
        },
        onDiagnostic: () => undefined,
        correlateInvocations: true,
      });
      const invocation = {
        ownerId: "owner",
        definition: "Todo",
        declaration: "save",
        key: { chain: ["root"] },
        callableId: "save-callable",
      };
      const first = runtime.invoke<typeof args, string>(invocation, ...args);
      await vi.waitFor(() => {
        expect(transport.calls).toHaveLength(1);
      });
      transport.refuseCall(0, refusal);
      await expect(first).rejects.toMatchObject({ code: refusal.code });
      const recordsAfterRefusal = runtime.ledger.all({
        actionId: invocation.callableId,
        instanceKey: invocation.key,
        mode: "exact",
      });
      expect(recordsAfterRefusal).toMatchObject([
        { status: "failed", fault: { code: refusal.code } },
      ]);
      expect(await runtime.resolveUnknownSubmission(recordsAfterRefusal[0]!.id)).toBe("refused");

      const second = runtime.invoke<typeof args, string>(invocation, ...args);
      await vi.waitFor(() => {
        expect(transport.calls).toHaveLength(2);
      });
      transport.acceptCall(1, "inv:retry" as InvocationId);
      transport.succeed(0, "saved");
      await expect(second).resolves.toBe("saved");
      const records = runtime.ledger.all({
        actionId: invocation.callableId,
        instanceKey: invocation.key,
        mode: "exact",
      });
      expect(records.map((record) => record.status)).toEqual(["failed", "succeeded"]);
      expect(records[0]!.correlationToken).not.toBe(records[1]!.correlationToken);
    },
  );

  it("keeps an explicit retransmit's `unknown` open, and a resolve reads `refused` as a state", async () => {
    const refused = {
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
      message: "nothing ran",
      repair: { id: "retry-after", params: { phase: "pre-accept" } },
    };
    const answering = (state: string) =>
      createHttpInvocationTransport({
        fetch: async () =>
          response(refused, {
            "x-karst-correlation-state": state,
            "x-server-function-error": "true",
          }),
      });
    const input = {
      serverReferenceId: "save",
      transport: "operation" as const,
      args: ["same-body"] as const,
      signal: new AbortController().signal,
      correlationToken: "0123456789abcdef0123456789abcdef",
    };
    const retransmit = { ...input, retransmit: true };
    expect(await answering("unknown").resolveServerReference!(retransmit)).toEqual({
      state: "unknown",
    });
    expect(await answering("unknown").acceptServerReference!(input)).toEqual(UNKNOWN);
    expect(await answering("refused").resolveServerReference!(input)).toEqual({ state: "refused" });
  });

  it("keeps exact POST body and token for lookup and explicit retransmission without duplicate client hooks", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let count = 0;
    const port = createHttpInvocationTransport({
      fetch: async (url, init) => {
        calls.push({ url, init });
        count += 1;
        if (count === 1) throw new Error("response lost after acceptance");
        if (count === 2)
          return response(
            { ok: false },
            {
              "x-karst-correlation-state": "unknown",
              "x-server-function-error": "true",
            },
          );
        return response({ saved: true }, { "x-karst-invocation-id": "inv:correlated" });
      },
    });
    const capture = vi.fn();
    const handle = vi.fn();
    port.installSolidServerFunctionClient!({
      responseHandler: { capture, handle },
    });
    const token = "0123456789abcdef0123456789abcdef";
    const input = {
      serverReferenceId: "save",
      transport: "operation" as const,
      args: ["same-body"] as const,
      signal: new AbortController().signal,
      correlationToken: token,
    };
    expect(await port.acceptServerReference!(input)).toEqual(UNKNOWN);
    expect(await port.resolveServerReference!(input)).toEqual({ state: "unknown" });
    const retransmitted = await port.resolveServerReference!({ ...input, retransmit: true });
    expect(retransmitted.state).toBe("response");
    if (retransmitted.state !== "response") throw new Error("expected response");
    expect(retransmitted.acceptance).toMatchObject({ ok: true, invocationId: "inv:correlated" });
    expect(calls).toHaveLength(3);
    expect(calls.map(({ init }) => init.body)).toEqual([
      JSON.stringify(["same-body"]),
      JSON.stringify(["same-body"]),
      JSON.stringify(["same-body"]),
    ]);
    for (const [index, { init }] of calls.entries()) {
      const headers = new Headers(init.headers);
      expect(headers.get("x-karst-submission-correlation")).toBe(
        encodeSubmissionCorrelationHeader(token),
      );
      expect(headers.get("x-karst-correlation-resolve")).toBe(index === 1 ? "1" : null);
    }
    expect(capture).toHaveBeenCalledTimes(1);
    expect(handle).not.toHaveBeenCalled();
  });

  it("retains distinct tokens and original inputs until same-token resolution settles one record", async () => {
    const sent: Array<Parameters<InvocationTransportPort["accept"]>[0]> = [];
    const recovered: Array<{
      request: Parameters<InvocationTransportPort["accept"]>[0];
      retransmit: boolean;
    }> = [];
    let resolution: InvocationCorrelationResolution<string> = { state: "unknown" };
    const runtime = new InvocationRuntime({
      transport: {
        accept: async (input) => {
          sent.push(input);
          return UNKNOWN;
        },
      },
      resources: new ManagedResourceRegistry(),
      executionDoor: {
        enqueueAction: (action) => {
          action();
          return true;
        },
      },
      onDiagnostic: () => undefined,
      correlateInvocations: true,
      resolveInvocation: async (input) => {
        recovered.push(input);
        return resolution as InvocationCorrelationResolution<never>;
      },
    });
    const invocation = {
      ownerId: "owner",
      definition: "Todo",
      declaration: "save",
      key: { chain: ["root"] },
      callableId: "save-callable",
    };
    const first = runtime.invoke<typeof args, string>(invocation, ...args);
    const second = runtime.invoke<typeof args, string>(invocation, ...args);
    await expect(first).rejects.toMatchObject({ code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN" });
    await expect(second).rejects.toMatchObject({ code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN" });
    const records = runtime.ledger.all({
      actionId: "save-callable",
      instanceKey: invocation.key,
      mode: "exact",
    });
    expect(records).toHaveLength(2);
    expect(records.map((record) => record.status === "pending" && record.resolution)).toEqual([
      "outcome-unknown",
      "outcome-unknown",
    ]);
    const [firstToken, secondToken] = sent.map((request) => request.correlationToken);
    expect(firstToken).toMatch(/^[0-9a-f]{32}$/);
    expect(secondToken).toMatch(/^[0-9a-f]{32}$/);
    expect(firstToken).not.toBe(secondToken);
    expect(runtime.ledger.recordForCorrelationToken(firstToken!)).toBe(records[0]);
    expect(runtime.ledger.recordForCorrelationToken(secondToken!)).toBe(records[1]);
    await expect(runtime.invoke<typeof args, string>(invocation, ...args)).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      repair: { params: { phase: "outcome-unknown" } },
    });
    expect(sent).toHaveLength(2);
    expect(await runtime.resolveUnknownSubmission(records[0]!.id)).toBe("unknown");
    expect(recovered[0]).toMatchObject({
      retransmit: false,
      request: { args, correlationToken: firstToken },
    });
    resolution = {
      state: "response",
      acceptance: {
        ok: true,
        invocationId: "inv:original" as InvocationId,
        settlement: Promise.resolve({
          status: "succeeded",
          invocationId: "inv:original" as InvocationId,
          result: "saved",
        }),
      } satisfies InvocationAcceptance<string>,
    };
    expect(await runtime.resolveUnknownSubmission(records[0]!.id, { retransmit: true })).toBe(
      "settling",
    );
    await Promise.resolve();
    expect(recovered[1]).toMatchObject({
      retransmit: true,
      request: { args, correlationToken: firstToken },
    });
    expect(runtime.ledger.record(records[0]!.id)).toMatchObject({
      status: "succeeded",
      result: "saved",
    });
    expect(runtime.ledger.recordForCorrelationToken(firstToken!)).toMatchObject({
      id: records[0]!.id,
      status: "succeeded",
    });
    expect(runtime.ledger.record(records[1]!.id)).toMatchObject({
      status: "pending",
      resolution: "outcome-unknown",
    });
    expect(sent).toHaveLength(2);
  });
});

const args = ["todo:1"] as const;
