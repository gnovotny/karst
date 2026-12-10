/**
 * `set_program_attachment` (and `attach_program`, which places what it declares) is offered exactly
 * when the project compiles attachment hooks, whatever source protocol it selects.
 */
import { describe, expect, it } from "vitest";
import { compileAgentPrompt } from "@karst/authoring-surface/agent-prompt-compiler";
import type { ProtocolHost } from "@karst/authoring-surface/final-protocol-host";
import { PROMPT_FRAGMENTS } from "../../authoring-surface/src/prompt-fragments.gen.js";
import { projectionFor } from "../../authoring-surface/src/serving.js";
import {
  bindProjectAgentComposition,
  createProjectAgentCompositionMaterial,
} from "../src/agent-composition.js";
import { validateKarstConfiguration } from "../src/definition.js";

function material(protocols: readonly string[], attachmentHooks: boolean) {
  return createProjectAgentCompositionMaterial({
    admissionRuntime: "native",
    configuration: validateKarstConfiguration({
      data: { database: { kind: "pglite" } },
      ...(attachmentHooks ? { execution: { attachmentHooks: true } } : {}),
      agent: { protocols },
    }),
    configurationPath: "/project/karst.config.json",
    clientEnabled: true,
    servingProjection: projectionFor(undefined),
  });
}

const host: ProtocolHost = {
  sourceTargetHost: {
    observe: async () => {
      throw new Error("unused");
    },
    mutate: async () => {
      throw new Error("unused");
    },
    recover: async () => null,
  },
  acceptedSource: async () => null,
};

describe("attachment tools follow attachment hooks", () => {
  it.each([["patch"], ["source-edit"], ["patch", "source-edit"]])(
    "%s alone offers both with hooks on, and neither with hooks off",
    (...protocols) => {
      const on = material(protocols, true);
      const names = on.manifest.tools.map((tool) => tool.name);
      expect(names).toContain("set_program_attachment");
      expect(names).toContain("attach_program");
      const bound = bindProjectAgentComposition(on, host);
      expect(bound.surface.has("set_program_attachment")).toBe(true);
      expect(bound.surface.has("attach_program")).toBe(true);

      const offNames = material(protocols, false).manifest.tools.map((tool) => tool.name);
      expect(offNames).not.toContain("set_program_attachment");
      expect(offNames).not.toContain("attach_program");
      expect(
        bindProjectAgentComposition(material(protocols, false), host).surface.has(
          "set_program_attachment",
        ),
      ).toBe(false);
    },
  );

  it("teaches the anchor read by application_read", () => {
    const snapshot = {
      revision: 3 as const,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"1".repeat(32)}` as const,
        acceptedRecordId: `aprr3_b3:${"2".repeat(32)}` as const,
      },
      head: {
        sessionId: "attach",
        walEpoch: "epoch",
        seq: 1,
        projectId: `npr2_b3:${"3".repeat(32)}` as const,
      },
      derivationContextId: `dc1_b3:${"4".repeat(32)}` as const,
    };
    const prompt = (hooks: boolean) =>
      compileAgentPrompt(material(["patch", "source-edit"], hooks).composedPrompt, {
        snapshot,
        deployment: projectionFor(undefined),
      }).prompt;
    // The compiler owns the wording; this proves only that the fragment follows the hooks.
    const attachedRules = PROMPT_FRAGMENTS["core:work-routing"]
      .filter((paragraph) =>
        paragraph.when.some(
          (condition) => "tool" in condition && condition.tool === "attach_program",
        ),
      )
      .map((paragraph) => paragraph.text)
      .join("\n");
    expect(attachedRules).not.toBe("");
    expect(prompt(true)).toContain(attachedRules);
    expect(prompt(false)).not.toContain(attachedRules);
  });
});
