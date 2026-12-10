import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, test } from "vitest";

import { createCoreAuthoringSurfaceDefinition } from "../src/agent-protocol-core.js";
import { createMcpServerForSurface } from "../src/mcp-server-for-surface.js";
import { projectionFor } from "../src/serving.js";
import { serveMcp } from "../src/stdio-transport.js";

const METADATA = Object.freeze({
  "io.karst/invocation": Object.freeze({
    revision: 1 as const,
    id: "ati1_b3:0123456789abcdef0123456789abcdef" as const,
  }),
});

function toolText(result: unknown): string {
  return (result as { readonly content: readonly { readonly text: string }[] }).content[0]!.text;
}

describe("generic MCP transport over the final surface", () => {
  test("connects the SDK server and dispatches its exact retained roster", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface(
      {},
    );
    const server = createMcpServerForSurface(surface);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "transport-test", version: "0.0.0" });
    await serveMcp(server, serverTransport);
    await client.connect(clientTransport);
    try {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([
        "cleanup_database",
        "data_aggregate",
        "data_count",
        "data_create",
        "data_distinct",
        "data_find",
        "data_remove",
        "data_schema",
        "data_update",
        "dependency_add",
        "dependency_remove",
        "dependency_update",
        "explain_diagnostic",
        "get_guidance",
        "read_history",
        "read_programs",
        "reprint",
        "restore_program",
        "restore_revision",
        "save_program",
        "update_history",
        "view_revision",
      ]);
      const result = await client.callTool({
        name: "explain_diagnostic",
        arguments: { code: "KST_ACCEPTED_HEAD_CHANGED" },
        _meta: METADATA,
      });
      expect(JSON.parse(toolText(result))).toMatchObject({
        revision: 1,
        outcome: "served",
        value: { code: "KST_ACCEPTED_HEAD_CHANGED" },
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("keeps an unadvertised name on the transport error path", async () => {
    const server = createMcpServerForSurface(
      createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({}),
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "transport-miss-test", version: "0.0.0" });
    await serveMcp(server, serverTransport);
    await client.connect(clientTransport);
    try {
      const result = await client.callTool({
        name: "apply_revision",
        arguments: {},
        _meta: METADATA,
      });
      expect(result.isError).toBe(true);
      expect(JSON.parse(toolText(result))).toEqual({
        reason: "unknown-tool",
        message: expect.stringContaining("apply_revision"),
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});
