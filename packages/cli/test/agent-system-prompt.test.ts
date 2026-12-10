import {
  digestAgentPromptBytes,
  digestAgentToolManifest,
} from "@karst/authoring-surface/agent-prompt-compiler";
import type { ProjectAgentAttachmentGrant } from "@karst/project-service";
import { describe, expect, it } from "vitest";

import { verifyAttachedAgentGrant } from "../src/project/agent-system-prompt.js";
import { FINAL_PATCH_AGENT_TOOL_SPECS } from "./final-agent-tool-fixture.js";

const TEST_PROMPT = "compiled prompt bytes\nwith unicode café";
const PATCH_TEST_PROMPT = "compiled patch prompt bytes";

const SNAPSHOT = Object.freeze<ProjectAgentAttachmentGrant["snapshot"]>({
  revision: 3,
  accepted: Object.freeze({
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
  }),
  head: Object.freeze({
    sessionId: "session-1",
    walEpoch: "epoch-1",
    seq: 4,
    projectId: `npr2_b3:${"3".repeat(32)}`,
  }),
  derivationContextId: `dc1_b3:${"4".repeat(32)}`,
});

function grant(overrides: Partial<ProjectAgentAttachmentGrant> = {}): ProjectAgentAttachmentGrant {
  const manifest = Object.freeze({ tools: FINAL_PATCH_AGENT_TOOL_SPECS });
  const prompt = overrides.prompt ?? TEST_PROMPT;
  const promptSections =
    overrides.promptSections ??
    Object.freeze([Object.freeze({ id: "prompt", byteLength: Buffer.byteLength(prompt, "utf8") })]);
  return Object.freeze({
    attachmentId: "paa1_attachment",
    credential: "credential",
    acceptedHead: Object.freeze({
      sessionId: SNAPSHOT.head.sessionId,
      walEpoch: SNAPSHOT.head.walEpoch,
      seq: SNAPSHOT.head.seq,
      projectId: SNAPSHOT.head.projectId,
    }),
    protocolIds: Object.freeze(["patch"]),
    instructionSet: [],
    agentNetwork: "full",
    manifest,
    manifestDigest: digestAgentToolManifest(manifest),
    snapshot: SNAPSHOT,
    prompt,
    promptDigest: digestAgentPromptBytes(prompt),
    promptSections,
    ...overrides,
  });
}

describe("attached agent grant verification", () => {
  it("returns the attached prompt bytes unchanged", () => {
    const attached = grant();
    const verified = verifyAttachedAgentGrant(attached);
    expect(verified.acceptedHead.projectId).toBe(verified.snapshot.head.projectId);
    expect(Object.is(verified.prompt, attached.prompt)).toBe(true);
    expect(verified.prompt).toBe(TEST_PROMPT);
    expect(verified.promptDigest).toBe(digestAgentPromptBytes(TEST_PROMPT));
    expect(verified.promptSections).toEqual([
      {
        id: "prompt",
        byteLength: Buffer.byteLength(TEST_PROMPT, "utf8"),
      },
    ]);
    expect(Object.isFrozen(verified.promptSections)).toBe(true);
    expect(Object.isFrozen(verified.promptSections[0])).toBe(true);
  });

  it("refuses duplicate prompt section ids", () => {
    const byteLength = Buffer.byteLength(TEST_PROMPT, "utf8");
    expect(() =>
      verifyAttachedAgentGrant(
        grant({
          promptSections: Object.freeze([
            Object.freeze({ id: "prompt", byteLength: 0 }),
            Object.freeze({ id: "prompt", byteLength }),
          ]),
        }),
      ),
    ).toThrow(/prompt section 1 is duplicate or invalid/u);
  });

  it("refuses unsafe or negative prompt section sizes", () => {
    for (const byteLength of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        verifyAttachedAgentGrant(
          grant({
            promptSections: Object.freeze([Object.freeze({ id: "prompt", byteLength })]),
          }),
        ),
      ).toThrow(/prompt section 0 is duplicate or invalid/u);
    }
  });

  it("refuses prompt section totals that do not match the prompt bytes", () => {
    expect(() =>
      verifyAttachedAgentGrant(
        grant({
          promptSections: Object.freeze([Object.freeze({ id: "prompt", byteLength: 0 })]),
        }),
      ),
    ).toThrow(/prompt section sizes .* do not correspond to prompt bytes/u);
  });

  it("does not reconstruct a prompt or fixed live roster", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("../src/project/agent-system-prompt.ts", import.meta.url), "utf8"),
    );
    expect(source).not.toMatch(/buildAgentSystemPrompt|LIVE_TOOL_NAMES/u);
    expect(source).not.toContain("You are the Karst product agent");
  });

  it("preserves output schemas", () => {
    const tools = grant().manifest.tools.map((tool) => ({
      ...tool,
      outputSchema: {
        type: "object",
        properties: { outcome: { type: "string" } },
        required: ["outcome"],
      },
    }));
    const manifest = { tools };
    const verified = verifyAttachedAgentGrant(
      grant({ manifest, manifestDigest: digestAgentToolManifest(manifest) }),
    );
    expect(verified.manifest.tools[0]?.outputSchema).toEqual(tools[0]?.outputSchema);
  });

  it("refuses a duplicate or noncanonical attached roster", () => {
    const tools = FINAL_PATCH_AGENT_TOOL_SPECS;
    const duplicate = Object.freeze({ tools: Object.freeze([tools[0]!, tools[0]!]) });
    const reversed = Object.freeze({ tools: Object.freeze([...tools].reverse()) });
    expect(() =>
      verifyAttachedAgentGrant(
        grant({
          manifest: duplicate,
          manifestDigest: digestAgentToolManifest(duplicate),
        }),
      ),
    ).toThrow(/duplicate, noncanonical, or invalid/u);
    expect(() =>
      verifyAttachedAgentGrant(
        grant({
          manifest: reversed,
          manifestDigest: digestAgentToolManifest(reversed),
        }),
      ),
    ).toThrow(/duplicate, noncanonical, or invalid/u);
  });

  it("accepts a dynamic canonical roster that differs from the current roster", () => {
    const manifest = Object.freeze({
      tools: Object.freeze([
        Object.freeze({
          name: "apply_revision",
          description: "Apply one exact revision.",
          inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
        }),
        Object.freeze({
          name: "get_guidance",
          description: "Explain a topic.",
          inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
        }),
      ]),
    });
    const attached = grant({
      manifest,
      manifestDigest: digestAgentToolManifest(manifest),
    });
    expect(verifyAttachedAgentGrant(attached).manifest.tools.map(({ name }) => name)).toEqual([
      "apply_revision",
      "get_guidance",
    ]);
  });

  it("keeps the attached agent network and refuses a missing or unknown one", () => {
    expect(verifyAttachedAgentGrant(grant({ agentNetwork: "allowlist" })).agentNetwork).toBe(
      "allowlist",
    );
    expect(verifyAttachedAgentGrant(grant()).agentNetwork).toBe("full");
    for (const agentNetwork of [undefined, "open", null]) {
      expect(
        () =>
          verifyAttachedAgentGrant(
            grant({ agentNetwork } as unknown as Partial<ProjectAgentAttachmentGrant>),
          ),
        String(agentNetwork),
      ).toThrow(/agent network/u);
    }
  });

  it("verifies a patch manifest and its compiled prompt bytes", () => {
    const manifest = Object.freeze({
      tools: FINAL_PATCH_AGENT_TOOL_SPECS,
    });
    const attached = grant({
      protocolIds: Object.freeze(["patch"]),
      manifest,
      manifestDigest: digestAgentToolManifest(manifest),
      prompt: PATCH_TEST_PROMPT,
      promptDigest: digestAgentPromptBytes(PATCH_TEST_PROMPT),
    });
    const verified = verifyAttachedAgentGrant(attached);
    expect(verified.protocolIds).toEqual(["patch"]);
    expect(verified.manifest.tools.map(({ name }) => name)).toEqual([
      "apply_patch",
      "attach_program",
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
      "source_list",
      "source_read",
      "source_search",
      "update_history",
      "view_revision",
    ]);
    expect(verified.prompt).toBe(PATCH_TEST_PROMPT);
  });

  it("refuses a snapshot that does not correspond to the accepted head", () => {
    const mismatchedHeads: readonly ProjectAgentAttachmentGrant["snapshot"]["head"][] = [
      { ...SNAPSHOT.head, sessionId: "another-session" },
      { ...SNAPSHOT.head, walEpoch: "another-epoch" },
      { ...SNAPSHOT.head, seq: SNAPSHOT.head.seq + 1 },
      { ...SNAPSHOT.head, projectId: `npr2_b3:${"5".repeat(32)}` },
    ];
    for (const head of mismatchedHeads) {
      expect(() =>
        verifyAttachedAgentGrant(
          grant({
            snapshot: Object.freeze({ ...SNAPSHOT, head: Object.freeze(head) }),
          }),
        ),
      ).toThrow(/attached snapshot does not correspond/u);
    }
  });
});
