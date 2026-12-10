import { expect, it } from "vitest";
import {
  decodeTransportTupleJson,
  encodeTransportJson,
  TRANSPORT_CODEC_HEADER,
} from "@karst/server-operation";
import { createHttpInvocationTransport } from "../src/invocation-transport";

it("preserves the exact optional saveTask record through native action/query HTTP and response hooks", async () => {
  const input = {
    id: undefined,
    projectId: "project",
    title: "Task",
    notes: "Notes",
    priority: "High",
    dueDate: new Date("2026-10-24T00:00:00.000Z"),
  };
  let captured: unknown;
  const methods: string[] = [];
  const port = createHttpInvocationTransport({
    fetch: async (url, init) => {
      methods.push(init.method!);
      const headers = new Headers(init.headers);
      expect(headers.get(TRANSPORT_CODEC_HEADER)).toBe("canonical-v1");
      const body =
        init.method === "GET"
          ? new URL(url, "http://localhost").searchParams.get("args")!
          : (init.body as string);
      const args = decodeTransportTupleJson(body, headers.get(TRANSPORT_CODEC_HEADER));
      if (!args.ok || !Array.isArray(args.value))
        throw Error("record HTTP argument decode refused");
      expect(args.value[0]).toEqual(input);
      expect(Object.hasOwn(args.value[0], "id")).toBe(true);
      const result = { task: args.value[0], returned: undefined };
      const payload = init.method === "GET" ? result : { value: result, data: { tasks: [input] } };
      const encoded = encodeTransportJson(payload);
      if (!encoded.ok) throw Error("record HTTP response encode refused");
      return new Response(encoded.body, {
        headers: {
          "x-server-function-format": "8",
          "x-karst-invocation-id": "inv:optional-record",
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
    const accepted = await port.acceptServerReference!({
      serverReferenceId: "saveTask",
      transport,
      args: [input],
      signal: new AbortController().signal,
    });
    if (!accepted.ok) throw Error("optional record preflight refused");
    const settled = await accepted.settlement;
    if (settled.status !== "succeeded") throw Error("optional record settlement failed");
    expect(settled.result).toEqual({ task: input, returned: undefined });
    expect(Object.hasOwn(settled.result as object, "returned")).toBe(true);
    const envelope = captured as {
      value: { task: typeof input };
      data: { tasks: (typeof input)[] };
    };
    if (transport === "operation") {
      expect(Object.hasOwn(envelope.data.tasks[0]!, "id")).toBe(true);
      expect(envelope.data.tasks[0]!.dueDate).toBeInstanceOf(Date);
    }
  }
  expect(methods).toEqual(["POST", "GET"]);
});
