/**
 * Generic MCP stdio transport. A composition owner supplies an already
 * selected final MCP server; this module neither selects a protocol nor opens a
 * standalone project session.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

/**
 * Connect an `McpServer` to a transport and resolve once it is serving. Takes the
 * transport as a parameter so the same path is exercised by tests over an
 * in-memory pair and by an explicit composition root over stdio.
 */
export async function serveMcp(server: McpServer, transport: Transport): Promise<void> {
  await server.connect(transport);
}

/**
 * Connect the selected server to process stdio. Returns once connected; the
 * process stays alive on the transport's own handles until the client closes it.
 */
export async function serveMcpOverStdio(server: McpServer): Promise<void> {
  await serveMcp(server, new StdioServerTransport());
}
