import { describe, expect, test } from "vitest";

import { PROMPT_BLOCK_SEPARATOR } from "../../authoring-surface/src/prompt-fragment";
import {
  compileAgentPrompt,
  digestAgentPromptBytes,
  REQUIRED_SOLID_SECTION,
} from "@karst/authoring-surface/agent-prompt-compiler";
import {
  projectionFor,
  type ServingProjection,
} from "@karst/authoring-surface/final-authoring-surface";

import {
  conversationComposedPrompt,
  createProjectAgentCompositionMaterial,
  terminalAttachmentBinding,
} from "../src/agent-composition.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { conversationPolicyV1 } from "../src/conversation-policy.js";

const CONFIGURATION = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "pglite" as const }) }),
  style: Object.freeze({ nfCandidateDiscovery: false }),
  agent: Object.freeze({
    protocols: Object.freeze(["patch"]),
  }),
});

const SNAPSHOT = {
  revision: 3 as const,
  accepted: {
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}` as const,
  },
  head: {
    sessionId: "guidance",
    walEpoch: "epoch",
    seq: 1,
    projectId: `npr2_b3:${"3".repeat(32)}` as const,
  },
  derivationContextId: `dc1_b3:${"4".repeat(32)}` as const,
};

function compose(servingProjection: ServingProjection, clientEnabled = true) {
  return createProjectAgentCompositionMaterial({
    admissionRuntime: "native",
    configuration: CONFIGURATION,
    configurationPath: "/project/karst.config.json",
    clientEnabled,
    servingProjection,
  });
}

/**
 * Whether the prompt points at a topic, or at one of its sections: `topic <name>` and the section
 * name in double quotes, the convention the prompt generator checks against the served guidance.
 */
function pointsAt(prompt: string, topic: string, section?: string): boolean {
  return (
    new RegExp(`\\b[Tt]opic ${topic}\\b`, "u").test(prompt) &&
    (section === undefined || prompt.includes(JSON.stringify(section)))
  );
}

describe("guidance pointers in the base prompt", () => {
  test("the required reads stay short", () => {
    const { guidanceServing } = createProjectCatalogServing();
    const text = (topic: string, section?: string): string => {
      const served = guidanceServing.serve(topic, section);
      if ("diagnostic" in served) throw new Error(`${topic} ${section ?? ""} is not served`);
      return served.text;
    };
    const required = [
      text("solid", REQUIRED_SOLID_SECTION),
      text("gaps-and-restrictions"),
      text("catalog", "directory"),
    ];
    expect(text("catalog", "directory")).toContain("# karst/catalog");
    expect(text("catalog", "directory")).toContain("Catalog usage:");
    expect(required.join("").length).toBeLessThan(20_000);
  });

  test("with auth enabled the attachment points at served auth sections, and with it disabled at none", () => {
    const deployment = { authEnabled: true, storageEnabled: true, authSignup: "invite" } as const;
    const { guidanceServing, servingProjection } = createProjectCatalogServing({ deployment });
    const prompt = compileAgentPrompt(compose(servingProjection).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: servingProjection,
    }).prompt;
    expect(pointsAt(prompt, "auth")).toBe(true);
    expect(guidanceServing.serve("auth")).toHaveProperty("text");
    const closed = createProjectCatalogServing({
      deployment: { ...deployment, authEnabled: false },
    });
    expect(closed.guidanceServing.serve("auth")).toHaveProperty("diagnostic");
    const closedPrompt = compileAgentPrompt(compose(closed.servingProjection).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: closed.servingProjection,
    }).prompt;
    expect(pointsAt(closedPrompt, "auth")).toBe(false);
  });

  test("a client composition requires the reads and carries no guidance body", () => {
    const projection = projectionFor(undefined);
    const compiled = compileAgentPrompt(compose(projection).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: projection,
    });
    expect(pointsAt(compiled.prompt, "solid", REQUIRED_SOLID_SECTION)).toBe(true);
    expect(pointsAt(compiled.prompt, "gaps-and-restrictions")).toBe(true);
    expect(compiled.prompt).not.toContain("# solid — Solid 2 application guidance");
    expect(compiled.prompt).not.toContain("# gaps-and-restrictions —");
    const sections = compiled.sections.map((section) => section.id);
    expect(sections).not.toContain("solid-guidance");
    expect(sections.indexOf("guidance:client")).toBeLessThan(sections.indexOf("outcomes:targets"));
    expect(compiled.sections.reduce((total, section) => total + section.byteLength, 0)).toBe(
      Buffer.byteLength(compiled.prompt, "utf8"),
    );
    expect(compiled.digest).toBe(digestAgentPromptBytes(compiled.prompt));
  });

  test("the catalog read is required where the deployment serves the catalog", () => {
    const projection = projectionFor(undefined);
    const withCatalog = { ...projection, topicNames: [...projection.topicNames, "catalog"] };
    const render = (deployment: ServingProjection) =>
      compileAgentPrompt(compose(projection).composedPrompt, {
        snapshot: SNAPSHOT,
        deployment,
      }).prompt;
    expect(pointsAt(render(withCatalog), "catalog", "directory")).toBe(true);
    expect(pointsAt(render(projection), "catalog")).toBe(false);
  });

  test("a client-disabled composition requires no client reads", () => {
    const projection = projectionFor(undefined);
    const compiled = compileAgentPrompt(compose(projection, false).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: projection,
    });
    expect(compiled.prompt).not.toContain(REQUIRED_SOLID_SECTION);
  });

  test("a pointer to a topic the deployment does not serve is left out", () => {
    const projection = projectionFor(undefined);
    const topics = new Map(projection.topics);
    topics.delete("solid");
    const missing = {
      ...projection,
      topics,
      topicNames: projection.topicNames.filter((topic) => topic !== "solid"),
    };
    const compiled = compileAgentPrompt(compose(missing).composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: missing,
    });
    expect(pointsAt(compiled.prompt, "solid")).toBe(false);
    expect(pointsAt(compiled.prompt, "gaps-and-restrictions")).toBe(true);
  });

  test("only a program conversation is pointed at its program sections", () => {
    const projection = projectionFor(undefined);
    const material = compose(projection);
    const route = "Discover what to import";
    const render = (composed: Parameters<typeof compileAgentPrompt>[0]) =>
      compileAgentPrompt(composed, { snapshot: SNAPSHOT, deployment: projection }).prompt;
    const program = render(
      conversationComposedPrompt(material, {
        boundProgram: "orders",
        policy: conversationPolicyV1("program"),
      }),
    );
    expect(pointsAt(program, "programs", route)).toBe(true);
    expect(program).not.toContain("# programs —");
    expect(pointsAt(render(material.composedPrompt), "programs", route)).toBe(false);
  });

  test("combined Patch and Source Edit carry shared draft rules once before both grammars", () => {
    const projection = projectionFor(undefined);
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: {
        ...CONFIGURATION,
        agent: { ...CONFIGURATION.agent, protocols: ["patch", "source-edit"] },
      },
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: projection,
    });
    const compiled = compileAgentPrompt(material.composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: projection,
    });
    const [rules] = material.composedPrompt.staticMaterial.outcomeSections;
    expect(compiled.prompt.split(rules!.text)).toHaveLength(2);
    expect(compiled.sections.find((section) => section.id === rules!.id)?.byteLength).toBe(
      Buffer.byteLength(rules!.text, "utf8") + PROMPT_BLOCK_SEPARATOR.length,
    );
    const sections = compiled.sections.map((section) => section.id);
    expect(sections.indexOf(rules!.id)).toBeLessThan(sections.indexOf("protocols:patch"));
    expect(sections.indexOf(rules!.id)).toBeLessThan(sections.indexOf("protocols:source-edit"));
  });
});

describe("terminal attachments", () => {
  test("a Pi attach is taught update_plan; a Claude attach, whose client lacks it, is not", () => {
    const projection = projectionFor(undefined);
    const material = compose(projection);
    // The runtime's attach-agent maps the declared harness through `terminalAttachmentBinding`.
    const prompt = (harness: "claude" | undefined) =>
      compileAgentPrompt(conversationComposedPrompt(material, terminalAttachmentBinding(harness)), {
        snapshot: SNAPSHOT,
        deployment: projection,
      }).prompt;
    expect(prompt(undefined)).toContain("update_plan");
    expect(prompt("claude")).not.toContain("update_plan");
  });
});
