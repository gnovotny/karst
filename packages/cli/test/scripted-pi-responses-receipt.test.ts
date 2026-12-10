import { describe, expect, it } from "vitest";

import { SCRIPTED_PI_RESPONSES_API_KEY } from "./helpers/scripted-pi-responses-provider.js";
import {
  ScriptedPiResponsesReceiptError,
  publicCallArguments,
  sanitizePublicJson,
  settlePending,
} from "./helpers/scripted-pi-responses-receipt.js";

describe("scripted Pi receipt sanitizer", () => {
  it.each([
    ["credentials", { seq: 1, credential: "one-use-secret" }],
    ["socket paths", { seq: 1, socketPath: "/tmp/project/agent.sock" }],
    ["attachment ids", { seq: 1, attachmentId: "attach-1" }],
    ["session ids", { seq: 1, sessionId: "session-1" }],
    ["WAL ids", { seq: 1, walEpoch: "epoch-1" }],
    ["project ids", { seq: 1, projectId: "project-1", normalizedProjectId: "npr2_b3:abcd" }],
    ["invocation ids", { seq: 1, invocationId: "ati1_b3:00" }],
    ["operation ids", { seq: 1, operationId: "ati1_b3:01" }],
    ["_meta", { seq: 1, _meta: { "io.karst/invocation": { id: "ati1_b3:02" } } }],
    ["provider secret keys", { seq: 1, OPENAI_API_KEY: SCRIPTED_PI_RESPONSES_API_KEY }],
  ] as const)("removes injected %s from otherwise public JSON", (_label, input) => {
    expect(sanitizePublicJson(input)).toEqual({ seq: 1 });
  });

  it.each([
    ["credentials", { note: "one-use-credential=secret" }],
    ["socket paths", { note: "connected unix /tmp/project/agent.sock" }],
    ["invocation ids", { note: "ati1_b3:0123456789abcdef0123456789abcdef" }],
    ["invocation meta keys", { note: "io.karst/invocation" }],
    ["provider secret strings", { note: SCRIPTED_PI_RESPONSES_API_KEY }],
    ["provider secret names", { note: "OPENAI_API_KEY" }],
    ["session stable ids", { note: "session:012345" }],
    ["epoch stable ids", { note: "epoch:012345" }],
    ["raw Pi SSE NDJSON", { dump: 'data: {"type":"response.created"}\n\n' }],
    ["raw JSON-RPC NDJSON", { dump: '{"jsonrpc":"2.0","id":1}\n{"jsonrpc":"2.0","id":2}\n' }],
    [
      "raw Pi tool-start NDJSON",
      { dump: '{"type":"tool_execution_start","toolCallId":"call_source_list"}\n' },
    ],
    [
      "raw Pi tool-end NDJSON",
      { dump: '{"type":"tool_execution_end","toolCallId":"call_source_list"}\n' },
    ],
    ["raw Pi message-end NDJSON", { dump: '{"type":"message_end","message":{}}\n' }],
  ] as const)("rejects injected %s in remaining public fields", (_label, input) => {
    expect(() => sanitizePublicJson(input)).toThrow(ScriptedPiResponsesReceiptError);
  });

  it.each([
    [
      "attachmentId",
      '"attachmentId":"paa1_abcd"',
      "attachmentId=paa1_abcd",
      "attachmentId: paa1_abcd",
    ],
    [
      "socketPath",
      '"socketPath":"/tmp/private-endpoint"',
      "socketPath=/tmp/private-endpoint",
      "socketPath: /tmp/private-endpoint",
    ],
    [
      "socketsDirectory",
      '"socketsDirectory":"/tmp/private-dir"',
      "socketsDirectory=/tmp/private-dir",
      "socketsDirectory: /tmp/private-dir",
    ],
    [
      "socket",
      '"socket":"/tmp/private-endpoint"',
      "socket=/tmp/private-endpoint",
      "socket: /tmp/private-endpoint",
    ],
    ["sessionId", '"sessionId":"session-1"', "sessionId=session-1", "sessionId: session-1"],
    ["walEpoch", '"walEpoch":"epoch-1"', "walEpoch=epoch-1", "walEpoch: epoch-1"],
    ["projectId", '"projectId":"project-1"', "projectId=project-1", "projectId: project-1"],
    [
      "normalizedProjectId",
      '"normalizedProjectId":"npr2_b3:abcd"',
      "normalizedProjectId=npr2_b3:abcd",
      "normalizedProjectId: npr2_b3:abcd",
    ],
    ["invocationId", '"invocationId":"inv-1"', "invocationId=inv-1", "invocationId: inv-1"],
    ["operationId", '"operationId":"op-1"', "operationId=op-1", "operationId: op-1"],
  ] as const)(
    "rejects embedded %s identity labels in retained strings",
    (_label, jsonish, assignment, diagnostic) => {
      expect(() => sanitizePublicJson({ note: jsonish })).toThrow(ScriptedPiResponsesReceiptError);
      expect(() => sanitizePublicJson({ note: assignment })).toThrow(
        ScriptedPiResponsesReceiptError,
      );
      expect(() => sanitizePublicJson({ note: diagnostic })).toThrow(
        ScriptedPiResponsesReceiptError,
      );
    },
  );

  it.each(["paa1_abcd", "npr2_b3:abcd"])(
    "rejects embedded private stable prefix %s without a label",
    (value) => {
      expect(() => sanitizePublicJson({ note: value })).toThrow(ScriptedPiResponsesReceiptError);
    },
  );

  it("keeps public function-call ids that are not Karst private ids", () => {
    expect(
      sanitizePublicJson({
        id: "fc_source_list",
        callId: "call_source_list",
        name: "source_list",
      }),
    ).toEqual({
      id: "fc_source_list",
      callId: "call_source_list",
      name: "source_list",
    });
  });

  it("keeps nested public type fields that are not serialized Pi event text", () => {
    expect(
      sanitizePublicJson({
        advertisedTools: [{ type: "function", name: "source_list" }],
      }),
    ).toEqual({
      advertisedTools: [{ type: "function", name: "source_list" }],
    });
  });

  it("keeps ordinary prose that mentions session or project without identity labels", () => {
    expect(
      sanitizePublicJson({
        note: "The session restored the project after a compiler refusal.",
      }),
    ).toEqual({
      note: "The session restored the project after a compiler refusal.",
    });
  });
});

describe("scripted Pi receipt arguments", () => {
  it("bounds whole-source writes and literal replacements without retaining their text", () => {
    const source = "é".repeat(300);
    const argumentsValue = publicCallArguments("source_edit", {
      mode: "original",
      files: [
        { kind: "write", path: "src/App.tsx", source },
        {
          kind: "replace",
          path: "src/other.ts",
          replacements: [
            { oldText: "before", newText: "after" },
            { oldText: "second", newText: "replacement" },
          ],
        },
        { kind: "delete", path: "src/removed.ts" },
      ],
    });
    expect(argumentsValue).toEqual({
      hash: expect.stringMatching(/^sha256-[a-f0-9]{64}$/u),
      utf8Bytes: expect.any(Number),
      summary: {
        mode: "original",
        files: [
          { kind: "write", path: "src/App.tsx", sourceUtf8Bytes: 600 },
          { kind: "replace", path: "src/other.ts", replacementCount: 2 },
          { kind: "delete", path: "src/removed.ts" },
        ],
      },
    });
    expect(JSON.stringify(argumentsValue)).not.toContain(source);
    expect(JSON.stringify(argumentsValue)).not.toContain("oldText");
  });
});

describe("scripted Pi pending settlement", () => {
  it("settles the completion flag on fulfillment and rejection", async () => {
    const fulfilled = settlePending(Promise.resolve("ok"));
    expect(fulfilled.isSettled()).toBe(false);
    await expect(fulfilled.promise).resolves.toBe("ok");
    expect(fulfilled.isSettled()).toBe(true);

    const failed = settlePending(Promise.reject(new Error("mcp rejected")));
    expect(failed.isSettled()).toBe(false);
    await expect(failed.promise).rejects.toThrow("mcp rejected");
    expect(failed.isSettled()).toBe(true);
  });

  it("attaches rejection handling immediately so a rejected call is not unhandled", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const tracked = settlePending(Promise.reject(new Error("socket closed")));
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
      expect(tracked.isSettled()).toBe(true);
      await expect(tracked.promise).rejects.toThrow("socket closed");
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
