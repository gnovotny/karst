// Source-tree Pi entry for Helm's service-owned Pi in a checkout service started without a
// prepared runtime (`product-vertical.ts` `startDev`, the real-Pi assistant test). The Pi Worker
// loads the TypeScript extension under tsx; the extension runs the agent MCP proxy in process.
// `tools/karst-source.mjs` uses the prepared runtime's bundled `dist/` entries instead.
// `karst agent` keeps its stdio proxy: `sourceTreeAgentMcpProxyLaunch` runs the source proxy under tsx.

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import type { AgentMcpProxyLaunch } from "../../src/agent-provider-command.js";
import type { HelmLaunchDependencies } from "../../src/helm-session.js";

const require = createRequire(import.meta.url);

export const SOURCE_PI_EXTENSION_PATH = fileURLToPath(
  new URL("../../../cli/src/project/pi-mcp-extension.ts", import.meta.url),
);

export const SOURCE_AGENT_MCP_PROXY_MAIN = fileURLToPath(
  new URL("../../../cli/src/project/agent-mcp-proxy-main.ts", import.meta.url),
);

export function sourceTreeAgentMcpProxyLaunch(): AgentMcpProxyLaunch {
  return Object.freeze({
    command: process.execPath,
    args: Object.freeze(["--import", require.resolve("tsx"), SOURCE_AGENT_MCP_PROXY_MAIN]),
  });
}

export function sourceTreeHelmLaunch(): Pick<HelmLaunchDependencies, "piExtensionPath"> {
  return Object.freeze({ piExtensionPath: () => SOURCE_PI_EXTENSION_PATH });
}
