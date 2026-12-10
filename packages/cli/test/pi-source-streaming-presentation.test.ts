import { listedToolSpecsV1 } from "@karst/authoring-surface/diagnostic-guide";
import { describe, expect, it, vi } from "vitest";
import { sourceTargetToolSpecsV1 } from "@karst/authoring-surface/source-target-tools";
import {
  AGENT_PI_MCP_BRIDGE_SCHEMA,
  createAgentPiMcpExtension,
  type PiExtensionApi,
  type PiMcpBridgeToolSpec,
  type PiRegisteredTool,
} from "../src/project/pi-mcp-extension.js";

async function sourceTool() {
  const specs: readonly PiMcpBridgeToolSpec[] = sourceTargetToolSpecsV1({
    protocols: ["source-edit"],
  })
    .filter((tool) => ["source_edit", "recover_write"].includes(tool.name))
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const handlers = new Map<string, unknown>();
  const tools = new Map<string, PiRegisteredTool>();
  const api: PiExtensionApi = {
    registerCommand() {},
    registerMessageRenderer() {},
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
    getActiveTools: () => [],
    setActiveTools() {},
    on(event, handler) {
      handlers.set(event, handler);
    },
  };
  const diagnostic = {
    code: "KST_SOURCE_EDIT_REQUEST_INVALID",
    fault: "user",
    message: "Source Edit protocol request is malformed.",
    repair: { id: "fix-source-edit-request", params: { reason: "request-shape" } },
  };
  const callTool = vi.fn(async (_input: { name: string; arguments: Record<string, unknown> }) => ({
    content: [
      {
        type: "text",
        text: JSON.stringify({
          revision: 1,
          status: "refused",
          diagnostics: { items: [diagnostic], omittedCount: 0 },
        }),
      },
    ],
  }));
  createAgentPiMcpExtension({
    loadConfig: async () => ({
      schema: AGENT_PI_MCP_BRIDGE_SCHEMA,
      server: { command: "unused-test-command", args: [], env: {} },
      expectedTools: specs,
    }),
    presentationProfile: () => "direct",
    connect: async () => ({
      listTools: async () => ({ tools: listedToolSpecsV1(specs) }),
      callTool,
      close: async () => {},
    }),
  })(api);
  const start = handlers.get("session_start");
  if (typeof start !== "function") throw new Error("session_start was not registered");
  await start(undefined, { sessionManager: { getSessionId: () => "source-presentation-test" } });
  const tool = tools.get("source_edit");
  if (tool?.renderCall === undefined) {
    throw new Error("source renderers were not registered");
  }
  return { tool, callTool };
}

describe("Pi source argument streaming presentation", () => {
  it("labels the actual target catalog without traversing partial arguments", async () => {
    const { tool, callTool } = await sourceTool();
    expect(tool.parameters).toHaveProperty("properties.target");
    const partial = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("partial arguments were traversed");
        },
      },
    );
    for (const expanded of [false, true]) {
      expect(
        tool.renderCall!(partial, undefined, {
          expanded,
          argsComplete: false,
          executionStarted: false,
        })
          .render(100)
          .join("\n"),
      ).toBe("source_edit: generating arguments (not submitted)");
    }
    expect(callTool).not.toHaveBeenCalled();
  });

  it("keeps complete target arguments exact and submits malformed arguments for authoritative refusal", async () => {
    const { tool, callTool } = await sourceTool();
    const complete = {
      target: { kind: "program", programId: "source-preview" },
      basis: { kind: "program", intent: "create", head: null },
      files: [
        {
          kind: "write",
          path: "src/App.tsx",
          source: "export default function App() { return <div/>; }",
        },
      ],
    };
    for (const executionStarted of [false, true]) {
      const rendered = tool.renderCall!(complete, undefined, {
        expanded: false,
        argsComplete: true,
        executionStarted,
      })
        .render(1000)
        .join("\n");
      expect(rendered).toBe(`source_edit\n\n${JSON.stringify(complete, null, 2)}`);
    }
    expect(tool.renderResult).toBeUndefined();
    const request = { target: { kind: "project" }, files: ["malformed-finished-file"] };
    const result = await tool.execute("target-finished-call", request, undefined);
    expect(callTool).toHaveBeenCalledOnce();
    expect(callTool.mock.calls[0]?.[0]).toMatchObject({ name: "source_edit", arguments: request });
    expect(result.content).toEqual([
      { type: "text", text: expect.stringContaining('"status":"refused"') },
    ]);
  });
});
