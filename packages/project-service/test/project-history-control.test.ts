import { describe, expect, test } from "vitest";
import {
  HISTORY_SOURCE_MAX_BYTES,
  parseProjectHistoryRequestV1,
} from "@karst/authoring-surface/project-history-contract";
import {
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  decodeProjectControlReply,
  decodeProjectControlRequest,
  encodeProjectControlReply,
  encodeProjectControlRequest,
  historyProjectControlReply,
} from "../src/control-protocol.js";

const encoder = new TextEncoder();

describe("project history control wire", () => {
  test("round trips the shared request and bounded result without changing its operation identity", () => {
    const request = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "history" as const,
      request: {
        kind: "update_history" as const,
        operationId: "create-1",
        operation: { kind: "create-milestone" as const, title: "Task filtering" },
      },
    };
    expect(decodeProjectControlRequest(encodeProjectControlRequest(request))).toEqual(request);
    const reply = historyProjectControlReply({
      revision: 2,
      outcome: "served",
      value: {
        changed: true,
        value: { id: "milestone-1", title: "Task filtering" },
        observationVersion: 2,
      },
    });
    expect(decodeProjectControlReply(encodeProjectControlReply(reply))).toEqual(reply);
  });

  test("rejects extra nested fields before dispatch", () => {
    const malformed = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "history",
      request: { kind: "read_history", query: { kind: "status", unexpected: true } },
    };
    expect(() =>
      decodeProjectControlRequest(encoder.encode(`${JSON.stringify(malformed)}\n`)),
    ).toThrow();
  });

  test("fits a maximum historical source chunk inside the shared control frame", () => {
    const selector = {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    };
    const request = {
      kind: "read_history",
      query: { kind: "source", selector, path: "src/App.tsx", limit: HISTORY_SOURCE_MAX_BYTES },
    };
    expect(parseProjectHistoryRequestV1(request)).toMatchObject({
      query: { offset: 0, limit: HISTORY_SOURCE_MAX_BYTES },
    });
    expect(() =>
      parseProjectHistoryRequestV1({
        ...request,
        query: { ...request.query, limit: HISTORY_SOURCE_MAX_BYTES + 1 },
      }),
    ).toThrow();
    const reply = historyProjectControlReply({
      revision: 2,
      outcome: "served",
      value: {
        basis: "retained-revision",
        selector,
        path: "src/App.tsx",
        offset: 0,
        byteLength: HISTORY_SOURCE_MAX_BYTES,
        nextOffset: null,
        bytesBase64: Buffer.alloc(HISTORY_SOURCE_MAX_BYTES, 255).toString("base64"),
      },
    });
    expect(decodeProjectControlReply(encodeProjectControlReply(reply))).toEqual(reply);
  });
});
