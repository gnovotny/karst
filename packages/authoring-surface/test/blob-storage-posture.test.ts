import { describe, expect, test } from "vitest";

import { createCoreAuthoringSurfaceDefinition } from "../src/agent-protocol-core";
import {
  compileAgentPrompt,
  composeAgentPrompt,
  digestAgentPromptBytes,
} from "../src/agent-prompt-compiler";
import { patchProtocolDefinition } from "../src/agent-protocol-patch-definition";
import { INSTRUCTION_SETS } from "../src/prompt-fragments.gen";
import {
  composeGuidanceServing,
  generatedGuidanceProjectionAdapter,
} from "../src/guidance-serving";
import { projectionFor } from "../src/serving";

const POSTURES = [
  { authEnabled: false, storageEnabled: false, authSignup: "invite" },
  { authEnabled: true, storageEnabled: false, authSignup: "open" },
  { authEnabled: true, storageEnabled: true, authSignup: "invite" },
] as const;

describe("public blob storage posture", () => {
  test.each([false, true])(
    "guidance reports blob capability in composed=%s serving",
    async (composed) => {
      for (const posture of POSTURES) {
        const projection = projectionFor(posture);
        const guidance = composed
          ? composeGuidanceServing([generatedGuidanceProjectionAdapter(projection)])
          : undefined;
        const definition = createCoreAuthoringSurfaceDefinition(projection, guidance);
        const outputSchema = definition.toolSpecs.find(
          (tool) => tool.name === "get_guidance",
        )!.outputSchema;
        expect(JSON.stringify(outputSchema)).toContain('"blobStorageEnabled"');
        expect(JSON.stringify(outputSchema)).not.toContain('"storageEnabled"');
        const surface = definition.createSurface({});
        const result = await surface.call(
          "get_guidance",
          { topic: "server-operations" },
          {
            revision: 1,
            invocationId: "ati1_b3:11111111111111111111111111111111",
            transport: "mcp",
          },
        );
        expect(result).toMatchObject({
          outcome: "served",
          value: {
            posture: {
              authEnabled: posture.authEnabled,
              blobStorageEnabled: posture.storageEnabled,
              authSignup: posture.authSignup,
            },
            text: expect.stringContaining("Persist application data through server functions"),
          },
        });
        expect(JSON.stringify(result)).not.toContain('"storageEnabled"');
        const blob = await surface.call(
          "get_guidance",
          { topic: "storage" },
          {
            revision: 1,
            invocationId: "ati1_b3:22222222222222222222222222222222",
            transport: "mcp",
          },
        );
        expect(blob).toMatchObject(
          posture.storageEnabled
            ? { value: { text: expect.any(String) } }
            : { outcome: "refused", diagnostics: [{ code: "KST_GUIDANCE_TOPIC_NOT_FOUND" }] },
        );
      }
    },
  );

  test("compiled prompt states the blob flag does not disable database persistence", () => {
    const deployment = projectionFor(POSTURES[0]);
    const composed = composeAgentPrompt({
      coreToolSpecs: createCoreAuthoringSurfaceDefinition(deployment).toolSpecs,
      protocols: [patchProtocolDefinition],
      instructionSet: INSTRUCTION_SETS.default!,
    });
    const compiled = compileAgentPrompt(composed, {
      deployment,
      snapshot: {
        revision: 3,
        accepted: {
          acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
          acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
        },
        head: {
          sessionId: "session-1",
          walEpoch: "epoch-1",
          seq: 0,
          projectId: `npr2_b3:${"3".repeat(32)}`,
        },
        derivationContextId: `dc1_b3:${"4".repeat(32)}`,
      },
    });
    expect(compiled.prompt).toContain("- blobStorageEnabled=false");
    expect(compiled.prompt).not.toContain("- storageEnabled=");
    expect(compiled.digest).toBe(digestAgentPromptBytes(compiled.prompt));
  });
});
