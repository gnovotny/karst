import { listedToolSpecsV1 } from "@karst/authoring-surface/diagnostic-guide";
import { describe, expect, it, vi } from "vitest";
import { PATCH_TOOL_SPEC_V1 } from "@karst/authoring-surface/agent-protocol-patch";
import { SOURCE_OBSERVATION_TOOL_SPECS_V3 } from "@karst/authoring-surface/source-observation-tools-v3";
import { parsePatchEnvelopeV1 } from "@karst/authoring-surface/patch-envelope-v1";
import {
  composeAgentPrompt,
  digestAgentToolManifest,
  INSTRUCTION_SETS,
} from "@karst/authoring-surface/agent-prompt-compiler";
import { createProtocolRegistry } from "@karst/authoring-surface/agent-protocol-registry";
import { patchProtocolDefinition } from "@karst/authoring-surface/agent-protocol-patch-definition";
import { modelToolParametersV1 } from "@karst/authoring-surface/final-authoring-surface";
import { FINAL_PATCH_AGENT_TOOL_SPECS } from "./final-agent-tool-fixture.js";
import {
  AGENT_PI_MCP_BRIDGE_SCHEMA,
  createAgentPiMcpExtension,
  type PiExtensionApi,
  type PiMcpBridgeToolSpec,
  type PiRegisteredTool,
} from "../src/project/pi-mcp-extension.js";

const PATCH =
  "*** Begin Patch\n*** Add File: src/new.ts\n+export const value = 1;\n*** End Patch\n";

async function register(tools: readonly PiMcpBridgeToolSpec[]) {
  const registered = new Map<string, PiRegisteredTool>();
  let start: (() => void | Promise<void>) | undefined;
  const callTool = vi.fn(async (_input: { name: string; arguments: Record<string, unknown> }) => ({
    content: [{ type: "text", text: "captured" }],
  }));
  const pi: PiExtensionApi = {
    registerCommand() {},
    registerTool(tool) {
      registered.set(tool.name, tool);
    },
    getActiveTools: () => [],
    setActiveTools() {},
    registerMessageRenderer() {},
    on(event, handler) {
      if (event === "session_start") start = handler as () => void | Promise<void>;
    },
  };
  createAgentPiMcpExtension({
    loadConfig: async () => ({
      schema: AGENT_PI_MCP_BRIDGE_SCHEMA,
      server: { command: "unused", args: [], env: {} },
      expectedTools: [...tools].sort((a, b) => a.name.localeCompare(b.name)),
    }),
    connect: async () => ({
      // MCP lists only public fields; the attachment owns private grammar evidence.
      listTools: async () => ({
        tools: listedToolSpecsV1(
          tools.map(({ name, description, inputSchema, outputSchema }) => ({
            name,
            description,
            inputSchema,
            ...(outputSchema === undefined ? {} : { outputSchema }),
          })),
        ),
      }),
      callTool,
      close: async () => {},
    }),
  })(pi);
  await start!();
  return { registered, callTool };
}

describe("Pi Patch generation grammar", () => {
  it("preserves grammar through registered protocol composition and binds it to the manifest digest", async () => {
    const composed = composeAgentPrompt({
      coreToolSpecs: FINAL_PATCH_AGENT_TOOL_SPECS.filter((spec) => spec.name !== "apply_patch"),
      protocols: createProtocolRegistry([patchProtocolDefinition]).resolve(["patch"]).definitions,
      instructionSet: INSTRUCTION_SETS.default!,
    });
    const { registered } = await register(composed.manifest.tools);
    const patch = composed.manifest.tools.find((spec) => spec.name === "apply_patch")!;
    expect(registered.get("apply_patch")?.constrainedSampling?.variants.openai_lark).toBe(
      patch.privateBridgeMetadata?.["io.karst/tool-input-lark"],
    );
    expect(
      digestAgentToolManifest({
        ...composed.manifest,
        tools: composed.manifest.tools.map((spec) => ({
          ...spec,
          privateBridgeMetadata: {
            ...spec.privateBridgeMetadata,
            "io.karst/tool-input-lark": "changed",
          },
        })),
      }),
    ).not.toBe(composed.manifestDigest);
  });

  it.each(["apply_patch", "edit_project"])(
    "registers the manifest grammar for %s and forwards exact patch bytes",
    async (name) => {
      const specs = [{ ...PATCH_TOOL_SPEC_V1, name }, ...SOURCE_OBSERVATION_TOOL_SPECS_V3];
      const { registered, callTool } = await register(specs);
      const tool = registered.get(name)!;
      expect(tool).toHaveProperty("constrainedSampling.type", "grammar");
      const grammar = tool.constrainedSampling!.variants.openai_lark;
      expect(grammar).toContain('begin_patch: "*** Begin Patch" LF');
      expect(grammar).toContain('mode: "*** Mode: " ("ordered" | "original") LF');
      expect(
        specs.find((spec) => spec.name === name)?.privateBridgeMetadata?.[
          "io.karst/tool-input-lark"
        ],
      ).toBe(grammar);
      expect(tool.parameters).toEqual(modelToolParametersV1(PATCH_TOOL_SPEC_V1.inputSchema));
      // The model reads the lighter schema; arguments still validate against the whole one.
      expect(tool.parameters).not.toHaveProperty("additionalProperties");
      expect(() => tool.prepareArguments!({ patch: "x", undeclared: 1 })).toThrow(
        "KST_SOURCE_REQUEST_INVALID",
      );
      expect(registered.get("source_read")).not.toHaveProperty("constrainedSampling");

      await tool.execute("first-call", { patch: PATCH }, undefined);
      expect(callTool.mock.calls[0]?.[0]).toMatchObject({ name, arguments: { patch: PATCH } });
      expect(parsePatchEnvelopeV1(PATCH).ok).toBe(true);
      // Generation constraints must not become an input-repair path.
      const duplicate = "*** Begin Patch\n" + PATCH;
      await tool.execute("malformed-call", { patch: duplicate }, undefined);
      expect(callTool.mock.calls[1]?.[0]).toMatchObject({ name, arguments: { patch: duplicate } });
      expect(parsePatchEnvelopeV1(duplicate)).toMatchObject({
        ok: false,
        failure: { diagnostic: { code: "KST_PATCH_REQUEST_INVALID" } },
      });
    },
  );
});
