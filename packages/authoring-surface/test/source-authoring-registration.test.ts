import { describe, expect, it } from "vitest";
import {
  createProtocolRegistry,
  type AgentProtocolDefinition,
} from "../src/agent-protocol-registry.js";
import {
  SOURCE_AUTHORING_LIFECYCLE_V2,
  type SourceMutationRegistrationV1,
} from "../src/source-authoring-contract.js";

const registration: SourceMutationRegistrationV1 = {
  toolName: "edit_fixture",
  lifecycle: SOURCE_AUTHORING_LIFECYCLE_V2,
  adapter: {
    id: "fixture-v1",
    ownRequest() {
      return {};
    },
    encodeRequest() {
      return new Uint8Array();
    },
    parseRequest() {
      throw new Error("inert registration fixture");
    },
  },
};

function definition(sourceMutation = registration): AgentProtocolDefinition {
  return {
    id: "fixture",
    toolSpecs: [{ name: "edit_fixture", description: "fixture", inputSchema: { type: "object" } }],
    sourceMutation,
    createSurface() {
      throw new Error("inert registration fixture");
    },
  };
}

describe("registered source authoring lifecycle", () => {
  it("owns the registration and advertises the tool spec unchanged", () => {
    const selected = createProtocolRegistry([definition()]).definition("fixture");
    expect(selected.sourceMutation?.adapter.parseRequest).toBe(registration.adapter.parseRequest);
    expect(selected.toolSpecs[0]!.inputSchema).toEqual({ type: "object" });
    expect(selected.toolSpecs[0]!.privateBridgeMetadata).toBeUndefined();
  });

  it("refuses unsupported lifecycle versions and incomplete format adapters", () => {
    const wrongRevision = structuredClone({ kind: "source-authoring", revision: 3 });
    expect(() =>
      createProtocolRegistry([
        {
          ...definition(),
          sourceMutation: { ...registration, lifecycle: wrongRevision },
        } as unknown as AgentProtocolDefinition,
      ]),
    ).toThrow("unsupported source authoring lifecycle");
    expect(() =>
      createProtocolRegistry([
        {
          ...definition(),
          sourceMutation: { ...registration, adapter: { id: "fixture-v1" } },
        } as unknown as AgentProtocolDefinition,
      ]),
    ).toThrow("source format adapter has missing or extra fields");
  });

  it("refuses mismatched tool ownership", () => {
    expect(() =>
      createProtocolRegistry([definition({ ...registration, toolName: "missing_tool" })]),
    ).toThrow("must name exactly one advertised tool");
  });

  it("does not classify ordinary mutations as source authoring", () => {
    const { sourceMutation: _sourceMutation, ...ordinary } = definition();
    const selected = createProtocolRegistry([ordinary]).definition("fixture");
    expect(selected.sourceMutation).toBeUndefined();
    expect(selected.toolSpecs[0]!.privateBridgeMetadata).toBeUndefined();
  });
});
