import { workCount } from "@karst/crypto/work";

type McpServerModule = typeof import("@karst/authoring-surface/mcp-server-for-surface");

let loading: Promise<McpServerModule> | undefined;

/**
 * The MCP SDK server module (with its JSON Schema validator), imported on the first call and held
 * for the process: the agent handshake and the warm-up item share this one result. A start
 * evaluates none of it.
 */
export function loadMcpServerModule(): Promise<McpServerModule> {
  if (loading === undefined) {
    workCount("project-service.mcp-server-module.loaded");
    loading = import("@karst/authoring-surface/mcp-server-for-surface").catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
  }
  return loading;
}
