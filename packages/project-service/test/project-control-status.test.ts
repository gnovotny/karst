import {
  compileAgentPrompt,
  digestAgentPromptBytes,
  digestAgentToolManifest,
  type CanonicalAgentToolManifest,
} from "@karst/authoring-surface/agent-prompt-compiler";
import { projectionFor } from "../../authoring-surface/src/serving";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { ProjectContentAcknowledgementV2 } from "@karst/authoring";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { describe, expect, it } from "vitest";
import { READ_HISTORY_RESULT_SCHEMA_V1 } from "../../authoring-surface/src/project-history-contract.schemas";

import {
  PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES,
  PROJECT_CONTROL_MAX_FRAME_BYTES,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  PROJECT_FOUNDATION_STATUS,
  attachmentProjectControlReply,
  confirmationProjectControlReply,
  databaseCleanupProjectControlReply,
  databaseCleanupStatusProjectControlReply,
  decodeProjectControlReply,
  decodeProjectControlRequest,
  detachProjectControlReply,
  encodeProjectControlAttachmentReply,
  encodeProjectControlRequest,
  encodeProjectControlReply,
  invalidAgentProtocolCompositionErrorProjectControlReply,
  inspectProjectControlReply,
  projectAgentWorkingDraftConfirmationStatusFrom,
  projectRootErrorProjectControlReply,
  providerSessionErrorProjectControlReply,
  providerSessionProjectControlReply,
  providerSessionSelectionErrorProjectControlReply,
  type CandidateKeyWire,
  type ProjectAgentWorkingDraftConfirmationStatus,
  karstConfigurationErrorProjectControlReply,
  unknownAgentConfigurationErrorProjectControlReply,
  type ProjectControlStatus,
  type ProjectAgentAttachmentGrant,
} from "../src/control-protocol.js";
import { canonicalDigest } from "../src/atomic-store.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { projectPromotionAuthorityFailed, projectRuntimeFailed } from "../src/diagnostics.js";
import {
  createSingleFlightProjectStatusInspection,
  inspectProjectApplicationStatus,
  inspectProjectPromotionStatus,
  nativeSynchronizationReadinessDiagnosticsV1,
} from "../src/runtime.js";
import type { ProjectPromotionRecord } from "../src/project-promotion.js";
import { stoppedAcceptedDeliveryStatus } from "../src/inspect-stopped.js";
import { buildProjectControlStatus } from "../src/status.js";
import { createProjectAgentCompositionMaterial } from "../src/agent-composition.js";
import { validateKarstConfiguration } from "../src/definition.js";
import type { ProjectLifecycleInspectResult } from "../src/project-lifecycle.js";

const HEAD = Object.freeze({
  sessionId: "status-session",
  walEpoch: "status-epoch",
  seq: 7,
  projectId: `npr2_b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
});
const ATTACHED_STATUS: ProjectControlStatus = Object.freeze({
  ...PROJECT_FOUNDATION_STATUS,
  session: Object.freeze({ kind: "accepted", head: HEAD }),
});
const CANDIDATE_KEY: CandidateKeyWire = Object.freeze({
  workspace: Object.freeze({
    attachmentId: "paa1_attachment",
    bindingIncarnation: 2,
    generation: 9,
    contentId: "b3:workspace-content",
  }),
  head: HEAD,
  derivationFingerprint: "b3:derivation-fingerprint",
});
const VERSION_ID = `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const MANIFEST_DIGEST = `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const CLIENT_IMAGE_ID = `b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const PUBLICATION_REF = `pp1_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const ACCEPTED_REVISION_ID = `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const ACCEPTED_RECORD_ID = `aprr3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const FINAL_HEAD = Object.freeze({
  sessionId: "final-status-session",
  walEpoch: "final-status-epoch",
  seq: 3,
  projectId: `npr2_b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
});
const FINAL_WORKSPACE = Object.freeze({
  attachmentId: "project-source",
  bindingIncarnation: 2,
  generation: 9,
  contentId: `b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
});
const FINAL_ACKNOWLEDGEMENT: ProjectContentAcknowledgementV2 = Object.freeze({
  revision: 2,
  attachmentId: "project-source",
  workspace: FINAL_WORKSPACE,
  head: FINAL_HEAD,
  sources: Object.freeze([
    Object.freeze({
      canonicalPath: "src/App.tsx",
      contentHash: `b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      blobRef: "source-blob",
    }),
  ]),
  assets: Object.freeze([
    Object.freeze({
      path: "public/logo.png",
      contentId: `pa1_b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      byteLength: 3,
      mimeType: "image/png",
      blobRef: "asset-blob",
    }),
  ]),
  observationProof: Object.freeze({ adapter: "test", cursor: "cursor-9" }),
});
const PATCH_HEAD = Object.freeze({
  sessionId: "patch-session",
  walEpoch: "patch-epoch",
  seq: 12,
  projectId: `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
});
const PATCH_OPERATION_ID = `ati1_b3:${"8".repeat(32)}` as const;
const WORKING_DRAFT_REASONS = Object.freeze([
  "auth-input-widening",
  "external-auth-effect-widening",
  "impact-gaps-relevant",
  "removes-authored-objects",
  "visibility-widening",
] as const);
const WORKING_DRAFT_CONFIRMATION: ProjectAgentWorkingDraftConfirmationStatus = Object.freeze({
  kind: "agent-working-draft",
  operations: Object.freeze([
    Object.freeze({
      operationId: PATCH_OPERATION_ID,
      basis: PATCH_HEAD,
      classification: Object.freeze({ reasons: WORKING_DRAFT_REASONS }),
    }),
  ]) as ProjectAgentWorkingDraftConfirmationStatus["operations"],
});
/** The working-draft confirmation with its one operation changed. */
// read_history advertises the project status inline; its served promotion is the `served` arm.
function readHistoryServedPromotionSchema(node: unknown): object | undefined {
  if (typeof node !== "object" || node === null) return undefined;
  const promotion = (node as { properties?: { promotion?: { anyOf?: unknown[] } } }).properties
    ?.promotion;
  const served = promotion?.anyOf?.find(
    (arm) =>
      (arm as { properties?: { kind?: { const?: unknown } } }).properties?.kind?.const === "served",
  );
  if (served !== undefined) return served as object;
  for (const child of Object.values(node)) {
    const found = readHistoryServedPromotionSchema(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

function workingDraftWith(
  change: Record<string, unknown>,
): ProjectAgentWorkingDraftConfirmationStatus {
  return {
    ...WORKING_DRAFT_CONFIRMATION,
    operations: [{ ...WORKING_DRAFT_CONFIRMATION.operations[0], ...change }],
  } as ProjectAgentWorkingDraftConfirmationStatus;
}
const CONFIGURATION = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "pglite" as const }) }),
  agent: Object.freeze({
    protocols: Object.freeze(["patch"]),
  }),
});
const MANIFEST: CanonicalAgentToolManifest = Object.freeze({
  tools: Object.freeze([
    Object.freeze({
      name: "apply_revision",
      description: "Apply one exact revision.",
      inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
      outputSchema: Object.freeze({
        type: "object",
        properties: Object.freeze({ kind: Object.freeze({ type: "string" }) }),
        required: Object.freeze(["kind"]),
      }),
    }),
  ]),
});

function attachment(
  prompt = "exact prompt",
  manifest: CanonicalAgentToolManifest = MANIFEST,
): ProjectAgentAttachmentGrant {
  return Object.freeze({
    attachmentId: "paa1_attachment",
    credential: "credential",
    acceptedHead: HEAD,
    protocolIds: Object.freeze(["patch"]),
    instructionSet: [],
    agentNetwork: "full",
    manifest,
    manifestDigest: digestAgentToolManifest(manifest),
    snapshot: Object.freeze({
      revision: 3,
      accepted: Object.freeze({
        acceptedRevisionId: ACCEPTED_REVISION_ID,
        acceptedRecordId: ACCEPTED_RECORD_ID,
      }),
      head: HEAD,
      derivationContextId: `dc1_b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
    }),
    prompt,
    promptDigest: digestAgentPromptBytes(prompt),
    promptSections: Object.freeze([
      Object.freeze({
        id: "test",
        byteLength: new TextEncoder().encode(prompt).byteLength,
      }),
    ]),
  });
}

function promptAtAttachmentReplyBytes(target: number): string {
  let prompt = "";
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const encoded = encodeProjectControlAttachmentReply(ATTACHED_STATUS, attachment(prompt));
    const size = encoded.ok ? encoded.bytes.byteLength : encoded.byteLength;
    if (size === target) return prompt;
    const delta = target - size;
    prompt = delta > 0 ? `${prompt}${"x".repeat(delta)}` : prompt.slice(0, delta);
  }
  throw new Error("could not construct exact attachment reply size");
}

function roundTrip(status: ProjectControlStatus): ProjectControlStatus {
  const reply = decodeProjectControlReply(
    encodeProjectControlReply(inspectProjectControlReply(status)),
  );
  if (!reply.ok || reply.result.kind !== "inspect")
    throw new Error("expected status success reply");
  return reply.result.status;
}

function tamperedStatus(mutator: (status: Record<string, unknown>) => void): Uint8Array {
  const reply = JSON.parse(
    new TextDecoder().decode(
      encodeProjectControlReply(inspectProjectControlReply(PROJECT_FOUNDATION_STATUS)),
    ),
  ) as { result: { status: Record<string, unknown> } };
  mutator(reply.result.status);
  return new TextEncoder().encode(`${JSON.stringify(reply)}\n`);
}

describe("project control status revision 8 and method result artifacts", () => {
  it("shares one live inspection across concurrent status callers", async () => {
    let inspections = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const status = createSingleFlightProjectStatusInspection(async () => {
      inspections += 1;
      await held;
      return PROJECT_FOUNDATION_STATUS;
    });

    const pending = [status(), status(), status(), status()];
    expect(inspections).toBe(1);
    release();
    expect(await Promise.all(pending)).toEqual(Array(4).fill(PROJECT_FOUNDATION_STATUS));
    expect(await status()).toBe(PROJECT_FOUNDATION_STATUS);
    expect(inspections).toBe(2);
  });

  it("round-trips the exact foundation status", () => {
    expect(roundTrip(PROJECT_FOUNDATION_STATUS)).toEqual(PROJECT_FOUNDATION_STATUS);
  });

  it("round-trips exact cleanup requests and rejects agent-supplied consent or mixed confirmations", () => {
    const base = { protocol: PROJECT_CONTROL_PROTOCOL, revision: PROJECT_CONTROL_REVISION };
    const operationId = `dbc1_b3:${"a".repeat(32)}`;
    for (const request of [
      { ...base, method: "database-cleanup" as const, cleanupId: "delete-note" },
      { ...base, method: "inspect-database-cleanup" as const },
      { ...base, method: "confirm" as const, cleanupOperationId: operationId },
    ])
      expect(decodeProjectControlRequest(encodeProjectControlRequest(request))).toEqual(request);
    for (const request of [
      { ...base, method: "database-cleanup", cleanupId: "delete-note", confirmed: true },
      {
        ...base,
        method: "confirm",
        cleanupOperationId: operationId,
        operationId: PATCH_OPERATION_ID,
      },
      { ...base, method: "confirm", cleanupOperationId: "dbc1_b3:short" },
    ]) {
      expect(() =>
        decodeProjectControlRequest(new TextEncoder().encode(`${JSON.stringify(request)}\n`)),
      ).toThrow(/invalid/u);
    }
  });

  it("round-trips dependency change confirmation across request, status and outcome", () => {
    const base = { protocol: PROJECT_CONTROL_PROTOCOL, revision: PROJECT_CONTROL_REVISION };
    const changeId = `dep1_b3:${"b".repeat(32)}`;
    const request = { ...base, method: "confirm" as const, dependencyChangeId: changeId };
    expect(decodeProjectControlRequest(encodeProjectControlRequest(request))).toEqual(request);
    for (const bad of [
      { ...base, method: "confirm", dependencyChangeId: "dep1_b3:short" },
      {
        ...base,
        method: "confirm",
        dependencyChangeId: changeId,
        cleanupOperationId: `dbc1_b3:${"a".repeat(32)}`,
      },
      { ...base, method: "confirm", dependencyChangeId: changeId, extra: true },
    ]) {
      expect(() =>
        decodeProjectControlRequest(new TextEncoder().encode(`${JSON.stringify(bad)}\n`)),
      ).toThrow(/invalid/u);
    }
    const result = {
      revision: 2 as const,
      outcome: "declined" as const,
      changeId,
      origin: "add" as const,
      dependencyIdentity: null,
      acceptedRevisionId: null,
      changed: [],
      newPackages: [],
      warnings: [],
      diagnostics: [
        { code: "KST_RELEASE_PATCH_NOT_APPLICABLE", fault: "user" as const, message: "declined" },
      ],
    };
    const reply = confirmationProjectControlReply(
      { kind: "dependency-change", result },
      PROJECT_FOUNDATION_STATUS,
    );
    expect(decodeProjectControlReply(encodeProjectControlReply(reply))).toEqual(reply);
    expect(() =>
      decodeProjectControlReply(
        encodeProjectControlReply(
          confirmationProjectControlReply(
            { kind: "dependency-change", result: { ...result, diagnostics: [] } },
            PROJECT_FOUNDATION_STATUS,
          ),
        ),
      ),
    ).toThrow(/invalid/u);
    const confirmation = { kind: "dependency-change" as const, operationId: changeId };
    expect(roundTrip({ ...PROJECT_FOUNDATION_STATUS, confirmation }).confirmation).toEqual(
      confirmation,
    );
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((row) => {
          row.confirmation = { kind: "dependency-change", operationId: "dep1_b3:short" };
        }),
      ),
    ).toThrow(/invalid/u);
    const input = {
      configuration: PROJECT_FOUNDATION_STATUS.configuration,
      dependencyChange: { pending: { changeId } },
    };
    expect(buildProjectControlStatus(input).confirmation).toEqual(confirmation);
    expect(
      buildProjectControlStatus({ ...input, dependencyChange: { pending: null } }).confirmation,
    ).toEqual({ kind: "none" });
    expect(
      buildProjectControlStatus({ ...input, confirmation: WORKING_DRAFT_CONFIRMATION })
        .confirmation,
    ).toEqual(WORKING_DRAFT_CONFIRMATION);
  });

  it("round-trips the authenticated provider-session control actions without returning claim ownership", () => {
    const base = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "provider-session" as const,
      attachmentId: `paa1_${"a".repeat(32)}`,
      credential: "private-credential",
    };
    const requests = [
      { ...base, action: "status" as const, provider: "pi" as const, sessionId: "conversation-1" },
      {
        ...base,
        action: "claim" as const,
        provider: "claude" as const,
        sessionId: "conversation-2",
      },
      {
        ...base,
        action: "bind-child" as const,
        provider: "pi" as const,
        sessionId: "conversation-1",
        childPid: 1234,
      },
      { ...base, action: "reserve-transition" as const, provider: "pi" as const },
      { ...base, action: "bind-transition-child" as const, token: "b".repeat(32), childPid: 1234 },
      {
        ...base,
        action: "finish-transition" as const,
        token: "b".repeat(32),
        sessionId: "conversation-3",
        childPid: 1234,
      },
      { ...base, action: "release-unbound-after-exit" as const, childPid: 1234 },
      { ...base, action: "abandon-unlaunched" as const },
    ];
    for (const request of requests) {
      expect(decodeProjectControlRequest(encodeProjectControlRequest(request))).toEqual(request);
    }
    for (const result of [
      { kind: "provider-session" as const },
      { kind: "provider-session" as const, inUse: false },
      { kind: "provider-session" as const, inUse: true },
      { kind: "provider-session" as const, reservationToken: "c".repeat(32) },
    ]) {
      expect(
        decodeProjectControlReply(
          encodeProjectControlReply(providerSessionProjectControlReply(result)),
        ),
      ).toEqual({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        ok: true,
        result,
      });
    }
    expect(
      decodeProjectControlReply(
        encodeProjectControlReply(
          providerSessionErrorProjectControlReply({
            provider: "pi",
            sessionId: "conversation-1",
            reason: "session-in-use",
          }),
        ),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "KST_PROVIDER_SESSION_IN_USE", reason: "session-in-use" },
    });
    expect(
      decodeProjectControlReply(
        encodeProjectControlReply(
          providerSessionSelectionErrorProjectControlReply({
            provider: "pi",
            reason: "ambiguous",
          }),
        ),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "KST_PROVIDER_SESSION_UNSELECTABLE", reason: "ambiguous" },
    });
    for (const raw of [
      {
        ...base,
        action: "status",
        provider: "pi",
        sessionId: "conversation-1",
        owner: "paa1_secret",
      },
      { ...base, action: "finish-transition", token: "short", sessionId: "conversation-3" },
      { ...base, action: "bind-transition-child", token: "b".repeat(32), childPid: 0 },
      { ...base, action: "unknown" },
    ]) {
      expect(() =>
        decodeProjectControlRequest(new TextEncoder().encode(`${JSON.stringify(raw)}\n`)),
      ).toThrow(/invalid/u);
    }
    const exposedOwner = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      ok: true,
      result: { kind: "provider-session", inUse: true, owner: base.attachmentId },
    };
    expect(() =>
      decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(exposedOwner)}\n`)),
    ).toThrow(/invalid/u);
  });

  it("owns cleanup progress independently of full application status", () => {
    const result = {
      revision: 1 as const,
      outcome: "waiting" as const,
      operationId: `dbc1_b3:${"a".repeat(32)}`,
      preview: {
        projectRoot: "/project",
        database: { kind: "pglite" as const, identity: "db" },
        acceptedRevisionId: ACCEPTED_REVISION_ID,
        acceptedRecordId: ACCEPTED_RECORD_ID,
        activeVersionId: VERSION_ID,
        activeManifestDigest: MANIFEST_DIGEST,
        workspaceRevision: "workspace",
        plan: {
          revision: 1 as const,
          cleanupId: "delete-note",
          entity: "Task",
          scope: "columns" as const,
          columns: [{ field: "note", physical: "note" }],
        },
        blockingRevisions: [],
        dataLossWarning: "Permanently deletes note and its values.",
      },
      diagnostics: [],
    };
    for (const reply of [
      databaseCleanupProjectControlReply(result),
      databaseCleanupStatusProjectControlReply({ plans: null, operation: result }),
      confirmationProjectControlReply(
        { kind: "database-cleanup", result },
        PROJECT_FOUNDATION_STATUS,
      ),
    ])
      expect(decodeProjectControlReply(encodeProjectControlReply(reply))).toEqual(reply);
    const status = roundTrip({
      ...PROJECT_FOUNDATION_STATUS,
      confirmation: { kind: "database-cleanup", operationId: result.operationId },
      data: { ...PROJECT_FOUNDATION_STATUS.data, cleanup: { plans: null, operation: result } },
    });
    expect(status.data.cleanup.operation).toEqual(result);
    expect(Object.isFrozen(status.data.cleanup.operation?.preview?.plan.columns)).toBe(true);
    const pending = { ...result, outcome: "confirmation-required" as const };
    const input = {
      configuration: PROJECT_FOUNDATION_STATUS.configuration,
      databaseCleanup: { plans: null, operation: pending },
    };
    expect(buildProjectControlStatus(input).confirmation).toEqual({
      kind: "database-cleanup",
      operationId: result.operationId,
    });
    expect(
      buildProjectControlStatus({
        ...input,
        dependencyChange: { pending: { changeId: `dep1_b3:${"b".repeat(32)}` } },
      }).confirmation.kind,
    ).toBe("database-cleanup");
    expect(
      buildProjectControlStatus({ ...input, confirmation: WORKING_DRAFT_CONFIRMATION })
        .confirmation,
    ).toEqual(WORKING_DRAFT_CONFIRMATION);
    expect(
      buildProjectControlStatus({ ...input, databaseCleanup: { plans: null, operation: result } })
        .confirmation,
    ).toEqual({ kind: "none" });
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((row) => {
          row.data = {
            ...PROJECT_FOUNDATION_STATUS.data,
            cleanup: { plans: [], operation: { ...result, diagnostics: [{}] } },
          };
        }),
      ),
    ).toThrow(/invalid/u);
  });

  it("counts every held attachment by preset and round-trips the counts", () => {
    const input = { configuration: PROJECT_FOUNDATION_STATUS.configuration };
    expect(buildProjectControlStatus({ ...input, attachments: [] }).agent).toEqual({
      kind: "none",
    });
    const ids = ["a", "b", "c"].map((letter) => `paa1_${letter.repeat(32)}`);
    const agent = buildProjectControlStatus({
      ...input,
      attachments: [
        { attachmentId: ids[0]!, preset: "standard" },
        { attachmentId: ids[1]!, preset: "program" },
        { attachmentId: ids[2]!, preset: "standard" },
      ],
    }).agent;
    expect(agent).toEqual({
      kind: "attached",
      count: 3,
      presets: { standard: 2, program: 1 },
      attachmentIds: ids,
    });
    expect(roundTrip({ ...PROJECT_FOUNDATION_STATUS, agent }).agent).toEqual(agent);
    // Counts that do not add up to the attachment count are refused.
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((row) => {
          row.agent = { ...agent, presets: { standard: 1, program: 1 } };
        }),
      ),
    ).toThrow(/invalid/u);
  });

  it("round-trips restart-required drift only with a distinct observed digest", () => {
    const activeDigest = canonicalDigest(CONFIGURATION);
    const observedDigest = canonicalDigest({
      ...CONFIGURATION,
      agent: { protocols: ["patch"], instructionSet: ["changed"] },
    });
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      configuration: Object.freeze({ state: "restart-required", activeDigest, observedDigest }),
    });
    expect(roundTrip(status).configuration).toEqual(status.configuration);
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((row) => {
          row.configuration = {
            state: "restart-required",
            activeDigest,
            observedDigest: activeDigest,
          };
        }),
      ),
    ).toThrow(/restart-required configuration digests must differ/u);
  });

  it("round-trips and owns the complete corresponding attachment artifacts", () => {
    const reply = decodeProjectControlReply(
      encodeProjectControlReply(attachmentProjectControlReply(ATTACHED_STATUS, attachment())),
    );
    if (!reply.ok || reply.result.kind !== "attachment")
      throw new Error("expected attachment reply");
    expect(reply.result.attachment).toEqual(attachment());
    expect(reply.result.attachment.snapshot.head).toEqual(reply.result.attachment.acceptedHead);
    expect(reply.result.attachment.snapshot.accepted).toEqual({
      acceptedRevisionId: ACCEPTED_REVISION_ID,
      acceptedRecordId: ACCEPTED_RECORD_ID,
    });
    expect(Object.isFrozen(reply.result.attachment)).toBe(true);
    expect(Object.isFrozen(reply.result.attachment.manifest.tools[0]?.inputSchema)).toBe(true);
    expect(Object.isFrozen(reply.result.attachment.promptSections)).toBe(true);
  });

  it("owns the attached agent network and refuses a missing or unknown one", () => {
    const encode = (mutator: (grant: Record<string, unknown>) => void) => {
      const line = JSON.parse(
        new TextDecoder().decode(
          encodeProjectControlReply(attachmentProjectControlReply(ATTACHED_STATUS, attachment())),
        ),
      ) as { result: { attachment: Record<string, unknown> } };
      mutator(line.result.attachment);
      return new TextEncoder().encode(`${JSON.stringify(line)}\n`);
    };
    const allowlisted = decodeProjectControlReply(
      encodeProjectControlReply(
        attachmentProjectControlReply(ATTACHED_STATUS, {
          ...attachment(),
          agentNetwork: "allowlist",
        }),
      ),
    );
    if (!allowlisted.ok || allowlisted.result.kind !== "attachment")
      throw new Error("expected attachment reply");
    expect(allowlisted.result.attachment.agentNetwork).toBe("allowlist");
    for (const set of [
      (grant: Record<string, unknown>) => {
        delete grant.agentNetwork;
      },
      (grant: Record<string, unknown>) => {
        grant.agentNetwork = "open";
      },
      (grant: Record<string, unknown>) => {
        grant.agentNetwork = null;
      },
    ]) {
      expect(() => decodeProjectControlReply(encode(set))).toThrow(/attachment grant is invalid/u);
    }
  });

  it("writes an output schema shared by several tools once and restores it to each", () => {
    const shared = MANIFEST.tools[0]!.outputSchema!;
    const manifest: CanonicalAgentToolManifest = Object.freeze({
      tools: Object.freeze([
        MANIFEST.tools[0]!,
        Object.freeze({ ...MANIFEST.tools[0]!, name: "apply_second" }),
        Object.freeze({
          name: "read_only",
          description: "Read.",
          inputSchema: Object.freeze({ type: "object" }),
        }),
      ]),
    });
    const bytes = encodeProjectControlReply(
      attachmentProjectControlReply(ATTACHED_STATUS, attachment("exact prompt", manifest)),
    );
    expect(new TextDecoder().decode(bytes).split(JSON.stringify(shared))).toHaveLength(2);
    const reply = decodeProjectControlReply(bytes);
    if (!reply.ok || reply.result.kind !== "attachment")
      throw new Error("expected attachment reply");
    expect(reply.result.attachment).toEqual(attachment("exact prompt", manifest));
    const [first, second, third] = reply.result.attachment.manifest.tools;
    expect(first!.outputSchema).toBe(second!.outputSchema);
    expect(Object.isFrozen(first!.outputSchema)).toBe(true);
    expect(third).not.toHaveProperty("outputSchema");
  });

  it.each([
    [
      "an output schema reference outside the list",
      (manifest: { tools: Record<string, unknown>[] }) => {
        manifest.tools[0]!.outputSchemaRef = 1;
      },
    ],
    [
      "an unreferenced output schema",
      (manifest: { outputSchemas: unknown[] }) => {
        manifest.outputSchemas.push({ type: "object" });
      },
    ],
  ])("refuses an attachment manifest with %s", (_label, mutate) => {
    const reply = JSON.parse(
      new TextDecoder().decode(
        encodeProjectControlReply(attachmentProjectControlReply(ATTACHED_STATUS, attachment())),
      ),
    ) as {
      result: {
        attachment: { manifest: { tools: Record<string, unknown>[]; outputSchemas: unknown[] } };
      };
    };
    mutate(reply.result.attachment.manifest);
    expect(() =>
      decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(reply)}\n`)),
    ).toThrow(/attachment manifest/u);
  });

  // The largest composition (Patch and Source Edit with working drafts) keeps a quarter of
  // the attachment reply bound free, so tool and guidance growth fails here before it refuses
  // every attach (about 714 KiB with shared output schemas; 1001 KiB written per tool).
  it("keeps the largest real attachment grant under three quarters of the reply bound", () => {
    const deployment = projectionFor({
      authEnabled: false,
      storageEnabled: false,
      authSignup: "invite",
    });
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch", "source-edit"] },
      }),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: deployment,
    });
    const grant = attachment("exact prompt", material.manifest);
    const compiled = compileAgentPrompt(material.composedPrompt, {
      snapshot: grant.snapshot,
      deployment,
    });
    const encoded = encodeProjectControlAttachmentReply(
      ATTACHED_STATUS,
      Object.freeze({
        ...grant,
        prompt: compiled.prompt,
        promptDigest: compiled.digest,
        promptSections: compiled.sections,
      }),
    );
    if (!encoded.ok) throw new Error(`attachment reply is ${encoded.byteLength} bytes`);
    expect(encoded.bytes.byteLength).toBeLessThan(
      (PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES * 3) / 4,
    );
  });

  it.each([
    ["missing", undefined],
    [
      "duplicate ids",
      [
        { id: "test", byteLength: 6 },
        { id: "test", byteLength: 6 },
      ],
    ],
    ["negative length", [{ id: "test", byteLength: -1 }]],
    ["wrong total", [{ id: "test", byteLength: 1 }]],
  ])("refuses %s attachment prompt-section receipts", (_label, promptSections) => {
    const reply = JSON.parse(
      new TextDecoder().decode(
        encodeProjectControlReply(attachmentProjectControlReply(ATTACHED_STATUS, attachment())),
      ),
    ) as { result: { attachment: Record<string, unknown> } };
    if (promptSections === undefined) delete reply.result.attachment.promptSections;
    else reply.result.attachment.promptSections = promptSections;
    expect(() =>
      decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(reply)}\n`)),
    ).toThrow(/attachment (grant|prompt sections)/u);
  });

  it.each([
    ["session", { sessionId: `${HEAD.sessionId}-other` }],
    ["epoch", { walEpoch: `${HEAD.walEpoch}-other` }],
    ["sequence", { seq: HEAD.seq + 1 }],
    ["canonical project", { projectId: `${HEAD.projectId}-other` }],
  ])(
    "refuses an attachment whose accepted head differs from status by %s",
    (_label, replacement) => {
      const reply = JSON.parse(
        new TextDecoder().decode(
          encodeProjectControlReply(attachmentProjectControlReply(ATTACHED_STATUS, attachment())),
        ),
      ) as { result: { status: { session: { head: Record<string, unknown> } } } };
      reply.result.status.session.head = {
        ...reply.result.status.session.head,
        ...replacement,
      };
      expect(() =>
        decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(reply)}\n`)),
      ).toThrow(/attachment accepted head does not correspond to status session/u);
    },
  );

  it.each([
    [
      "manifest digest",
      (row: Record<string, unknown>) => {
        row.manifestDigest = `sha256:${"0".repeat(64)}`;
      },
    ],
    [
      "prompt digest",
      (row: Record<string, unknown>) => {
        row.promptDigest = `sha256:${"0".repeat(64)}`;
      },
    ],
    [
      "snapshot/session",
      (row: Record<string, unknown>) => {
        const snapshot = row.snapshot as { head: Record<string, unknown> };
        row.snapshot = {
          ...snapshot,
          head: { ...snapshot.head, sessionId: `${HEAD.sessionId}-other` },
        };
      },
    ],
    [
      "snapshot/epoch",
      (row: Record<string, unknown>) => {
        const snapshot = row.snapshot as { head: Record<string, unknown> };
        row.snapshot = {
          ...snapshot,
          head: { ...snapshot.head, walEpoch: `${HEAD.walEpoch}-other` },
        };
      },
    ],
    [
      "snapshot/sequence",
      (row: Record<string, unknown>) => {
        const snapshot = row.snapshot as { head: Record<string, unknown> };
        row.snapshot = { ...snapshot, head: { ...snapshot.head, seq: HEAD.seq + 1 } };
      },
    ],
  ])("refuses attachment %s mismatch", (_label, mutate) => {
    const reply = JSON.parse(
      new TextDecoder().decode(
        encodeProjectControlReply(attachmentProjectControlReply(ATTACHED_STATUS, attachment())),
      ),
    ) as { result: { attachment: Record<string, unknown> } };
    mutate(reply.result.attachment);
    expect(() =>
      decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(reply)}\n`)),
    ).toThrow(/attachment artifact correspondence is invalid/u);
  });

  it("admits an attachment reply through exactly 1 MiB including envelope and newline", () => {
    const exactPrompt = promptAtAttachmentReplyBytes(PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES);
    const exact = encodeProjectControlAttachmentReply(ATTACHED_STATUS, attachment(exactPrompt));
    expect(exact.ok).toBe(true);
    if (!exact.ok) throw new Error("exact-limit attachment must fit");
    expect(exact.bytes.byteLength).toBe(PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES);
    expect(exact.bytes.at(-1)).toBe(0x0a);
    expect(decodeProjectControlReply(exact.bytes)).toMatchObject({
      ok: true,
      result: { kind: "attachment", attachment: { prompt: exactPrompt } },
    });
  });

  it("refuses a one-byte oversized attachment with exact rollback identity", () => {
    const prompt = `${promptAtAttachmentReplyBytes(PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES)}x`;
    expect(encodeProjectControlAttachmentReply(ATTACHED_STATUS, attachment(prompt))).toEqual({
      ok: false,
      reason: "oversized-frame",
      byteLength: PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES + 1,
      maxBytes: PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES,
      rollback: { attachmentId: "paa1_attachment", credential: "credential" },
    });
  });

  it("keeps oversized ordinary replies on the 64 KiB bound", () => {
    const oversized: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      diagnostics: Object.freeze([
        {
          code: "KST_TEST_UNKNOWN",
          fault: "system" as const,
          message: "x".repeat(PROJECT_CONTROL_MAX_FRAME_BYTES),
        },
      ]),
    });
    expect(() => encodeProjectControlReply(inspectProjectControlReply(oversized))).toThrow(
      /oversized-frame/u,
    );
    const raw = new TextEncoder().encode(
      `${JSON.stringify(inspectProjectControlReply(oversized))}\n`,
    );
    expect(raw.byteLength).toBeGreaterThan(PROJECT_CONTROL_MAX_FRAME_BYTES);
    expect(() => decodeProjectControlReply(raw)).toThrow(/ordinary control reply exceeds 64 KiB/u);
  });

  it("retains no prior control-revision decoder alias", () => {
    expect(() =>
      decodeProjectControlRequest(
        new TextEncoder().encode(
          `${JSON.stringify({
            protocol: PROJECT_CONTROL_PROTOCOL,
            revision: PROJECT_CONTROL_REVISION - 1,
            method: "inspect",
          })}\n`,
        ),
      ),
    ).toThrow(/incompatible-revision/u);
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          status.statusRevision = 5;
        }),
      ),
    ).toThrow(/control status is invalid/u);
  });

  it("round-trips only the closed root and syntax configuration error arms", () => {
    expect(
      decodeProjectControlReply(encodeProjectControlReply(projectRootErrorProjectControlReply())),
    ).toEqual(projectRootErrorProjectControlReply());
    expect(
      decodeProjectControlReply(
        encodeProjectControlReply(karstConfigurationErrorProjectControlReply("malformed-json")),
      ),
    ).toEqual(karstConfigurationErrorProjectControlReply("malformed-json"));
    expect(
      decodeProjectControlReply(
        encodeProjectControlReply(
          karstConfigurationErrorProjectControlReply("candidate-discovery-mismatch"),
        ),
      ),
    ).toEqual(karstConfigurationErrorProjectControlReply("candidate-discovery-mismatch"));
    expect(
      decodeProjectControlReply(
        encodeProjectControlReply(
          karstConfigurationErrorProjectControlReply("conflicting-authoring-settings"),
        ),
      ),
    ).toEqual(karstConfigurationErrorProjectControlReply("conflicting-authoring-settings"));
    expect(
      decodeProjectControlReply(
        encodeProjectControlReply(
          karstConfigurationErrorProjectControlReply("unsupported-executor-pair"),
        ),
      ),
    ).toEqual(karstConfigurationErrorProjectControlReply("unsupported-executor-pair"));
    for (const reason of [
      "unsupported-entry-module",
      "entry-outside-source",
      "entry-in-route-directory",
      "ssr-image-requires-bootstrap",
    ] as const) {
      expect(
        decodeProjectControlReply(
          encodeProjectControlReply(karstConfigurationErrorProjectControlReply(reason)),
        ),
      ).toEqual(karstConfigurationErrorProjectControlReply(reason));
    }
    const widened = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      ok: false,
      error: { code: "KST_CONFIGURATION_INVALID", reason: "unknown-registry-identity" },
    };
    expect(() =>
      decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(widened)}\n`)),
    ).toThrow(/error reply is invalid/u);
  });

  it("round-trips the distinct closed registry and composition error arms", () => {
    const unknown = unknownAgentConfigurationErrorProjectControlReply({
      path: "/project/karst.config.json",
      registry: "instruction-set",
      identity: "concise",
    });
    expect(decodeProjectControlReply(encodeProjectControlReply(unknown))).toEqual(unknown);

    const composition = invalidAgentProtocolCompositionErrorProjectControlReply({
      path: "/project/karst.config.json",
      reason: "duplicate-tool-name",
      toolName: "read_authored_object",
      protocolIds: ["files", "patch"],
    });
    expect(decodeProjectControlReply(encodeProjectControlReply(composition))).toEqual(composition);
    expect(
      Object.isFrozen(
        (composition.error as { readonly protocolIds: readonly string[] }).protocolIds,
      ),
    ).toBe(true);
  });

  it("refuses widened or non-canonical registry-resolution error arms", () => {
    const rows = [
      {
        code: "KST_UNKNOWN_AGENT_CONFIGURATION",
        path: "/project/karst.config.json",
        registry: "protocol",
        identity: "objects",
        reason: "unknown",
      },
      {
        code: "KST_DUPLICATE_AGENT_TOOL_NAME",
        path: "/project/karst.config.json",
        reason: "duplicate-tool-name",
        toolName: "shared",
        protocolIds: ["objects", "files"],
      },
    ];
    for (const error of rows) {
      const bytes = new TextEncoder().encode(
        `${JSON.stringify({
          protocol: PROJECT_CONTROL_PROTOCOL,
          revision: PROJECT_CONTROL_REVISION,
          ok: false,
          error,
        })}\n`,
      );
      expect(() => decodeProjectControlReply(bytes)).toThrow(/invalid/u);
    }
  });

  it("round-trips one exact source-synchronized identity", () => {
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      session: Object.freeze({ kind: "accepted", head: HEAD }),
      sourceSynchronization: Object.freeze({
        kind: "synchronized",
        acceptedHead: HEAD,
        generation: 4,
        contentId: "b3:source",
        sourceCount: 2,
      }),
    });
    expect(roundTrip(status).sourceSynchronization).toEqual(status.sourceSynchronization);
  });

  it("round-trips the no-source-folder synchronization status with exact keys", () => {
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      sourceSynchronization: Object.freeze({ kind: "not-applicable" }),
    });
    expect(roundTrip(status).sourceSynchronization).toEqual({ kind: "not-applicable" });
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((raw) => {
          raw.sourceSynchronization = { kind: "not-applicable", acceptedHead: HEAD };
        }),
      ),
    ).toThrow(/source synchronization status is invalid/u);
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((raw) => {
          raw.sourceSynchronization = { kind: "elsewhere" };
        }),
      ),
    ).toThrow(/source synchronization status is invalid/u);
  });

  it("projects final source synchronization only from a fresh exact query", () => {
    const binding = {
      mode: "filesystem-writer" as const,
      diagnostics: Object.freeze([]),
      status: () =>
        Object.freeze({
          phase: "synchronized" as const,
          workspace: FINAL_WORKSPACE,
          accepted: Object.freeze({
            acceptedRevisionId: ACCEPTED_REVISION_ID,
            acceptedRecordId: ACCEPTED_RECORD_ID,
            head: FINAL_HEAD,
          }),
          acknowledgement: FINAL_ACKNOWLEDGEMENT,
          candidateKey: null,
          confirmation: null,
        }),
    };
    const synchronized = buildProjectControlStatus({
      acceptedHead: FINAL_HEAD,
      binding,
      synchronization: { outcome: "synchronized" },
      configuration: PROJECT_FOUNDATION_STATUS.configuration,
    });
    expect(synchronized).toMatchObject({
      saved: { kind: "captured", revision: FINAL_WORKSPACE },
      acknowledgement: {
        kind: "present",
        acknowledgement: {
          attachmentId: "project-source",
          generation: 9,
          contentId: FINAL_WORKSPACE.contentId,
          head: FINAL_HEAD,
          sourceCount: 1,
        },
      },
      sourceSynchronization: {
        kind: "synchronized",
        acceptedHead: FINAL_HEAD,
        generation: 9,
        contentId: FINAL_WORKSPACE.contentId,
        sourceCount: 1,
      },
      correspondence: "synchronized",
      bindingMode: "filesystem-writer",
      bindingPhase: "synced",
    });

    const successorHead = Object.freeze({ ...FINAL_HEAD, seq: FINAL_HEAD.seq + 1 });
    const stale = buildProjectControlStatus({
      acceptedHead: successorHead,
      binding,
      configuration: PROJECT_FOUNDATION_STATUS.configuration,
    });
    expect(stale.correspondence).toBe("mismatch");
    expect(stale.sourceSynchronization).toEqual({
      kind: "held",
      acceptedHead: successorHead,
    });

    const terminal = buildProjectControlStatus({
      acceptedHead: FINAL_HEAD,
      binding: {
        ...binding,
        status: () => Object.freeze({ ...binding.status(), phase: "stale" as const }),
      },
      synchronization: { outcome: "not-synchronized" },
      configuration: PROJECT_FOUNDATION_STATUS.configuration,
    });
    expect(terminal.bindingPhase).toBe("held");
    expect(terminal.sourceSynchronization).toEqual({ kind: "held", acceptedHead: FINAL_HEAD });

    const changedWhilePaused = buildProjectControlStatus({
      acceptedHead: FINAL_HEAD,
      binding: {
        ...binding,
        mode: "agent-writer" as const,
        status: () => Object.freeze({ ...binding.status(), phase: "paused" as const }),
      },
      synchronization: { outcome: "not-synchronized" },
      configuration: PROJECT_FOUNDATION_STATUS.configuration,
    });
    expect(changedWhilePaused).toMatchObject({
      saved: { kind: "captured", revision: FINAL_WORKSPACE },
      acknowledgement: { kind: "present", acknowledgement: { head: FINAL_HEAD } },
      sourceSynchronization: { kind: "held", acceptedHead: FINAL_HEAD },
      correspondence: "held",
      bindingMode: "agent-writer",
      bindingPhase: "paused",
    });
  });

  it("names the native binding, not promotion, for an uncoded synchronization hold", () => {
    const evidence = "native workspace changed during synchronization verification";
    const held = nativeSynchronizationReadinessDiagnosticsV1({
      outcome: "held",
      diagnostics: [new TypeError(evidence)],
    });
    expect(held).toEqual([
      {
        code: "KST_RUNTIME_OPERATION_FAILED",
        fault: "system",
        message: `KST_RUNTIME_OPERATION_FAILED: project runtime operation failed (native-binding): ${evidence}`,
        repair: { id: "report-system-fault", params: { component: "native-binding", evidence } },
      },
    ]);
    expect(
      nativeSynchronizationReadinessDiagnosticsV1({ outcome: "cancelled", diagnostics: [] }),
    ).toMatchObject([
      { code: "KST_RUNTIME_OPERATION_FAILED", repair: { params: { component: "native-binding" } } },
    ]);
    expect(
      nativeSynchronizationReadinessDiagnosticsV1({
        outcome: "synchronized",
        diagnostics: [new TypeError(evidence)],
      }),
    ).toEqual([]);
    const coded = projectPromotionAuthorityFailed("state-write-failed", "write uncertain");
    expect(
      nativeSynchronizationReadinessDiagnosticsV1({ outcome: "held", diagnostics: [coded] }),
    ).toMatchObject([
      { code: "KST_PROMOTION_STATE_FAILED", repair: { params: { reason: "state-write-failed" } } },
    ]);
    expect(isProjectDiagnosticError(projectRuntimeFailed("native-binding", evidence))).toBe(true);
  });

  it("reports the exact durable stopped-delivery acknowledgement", () => {
    expect(
      stoppedAcceptedDeliveryStatus(
        Object.freeze({
          acceptedRevisionId: ACCEPTED_REVISION_ID,
          acceptedRecordId: ACCEPTED_RECORD_ID,
          head: FINAL_HEAD,
          deliveryIntentId: `pdi4_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
        }),
      ),
    ).toEqual({
      kind: "pending",
      acceptedRevisionId: ACCEPTED_REVISION_ID,
      acceptedRecordId: ACCEPTED_RECORD_ID,
      acceptedHead: FINAL_HEAD,
      stage: "source-synchronizing",
    });
    expect(
      stoppedAcceptedDeliveryStatus(
        Object.freeze({
          acceptedRevisionId: ACCEPTED_REVISION_ID,
          acceptedRecordId: ACCEPTED_RECORD_ID,
          head: FINAL_HEAD,
          deliveryIntentId: `pdi4_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
        }),
        true,
      ),
    ).toEqual({
      kind: "served",
      acceptedRevisionId: ACCEPTED_REVISION_ID,
      acceptedRecordId: ACCEPTED_RECORD_ID,
      acceptedHead: FINAL_HEAD,
    });
    expect(
      stoppedAcceptedDeliveryStatus(
        Object.freeze({
          acceptedRevisionId: ACCEPTED_REVISION_ID,
          acceptedRecordId: ACCEPTED_RECORD_ID,
          head: FINAL_HEAD,
        }),
      ),
    ).toEqual({ kind: "none" });
  });

  it("round-trips strict method result arms and candidate-bound confirmation", () => {
    const confirmationStatus: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      session: Object.freeze({ kind: "accepted", head: HEAD }),
      bindingMode: "filesystem-writer",
      bindingPhase: "awaiting-confirmation",
      confirmation: Object.freeze({
        kind: "required",
        patchId: "patch-1",
        candidateKey: CANDIDATE_KEY,
      }),
    });
    const reply = confirmationProjectControlReply(
      Object.freeze({ kind: "accepted", acceptedHead: HEAD }),
      confirmationStatus,
    );
    const wire = JSON.parse(new TextDecoder().decode(encodeProjectControlReply(reply))) as Record<
      string,
      unknown
    >;
    expect(wire).toEqual({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      ok: true,
      result: {
        kind: "confirmation",
        outcome: { kind: "accepted", acceptedHead: HEAD },
        status: confirmationStatus,
      },
    });
    const decoded = decodeProjectControlReply(
      new TextEncoder().encode(`${JSON.stringify(wire)}\n`),
    );
    if (!decoded.ok || decoded.result.kind !== "confirmation")
      throw new Error("expected confirmation result");
    expect(decoded.result.outcome).toEqual({ kind: "accepted", acceptedHead: HEAD });
    expect(decoded.result.status.confirmation).toEqual(confirmationStatus.confirmation);
    expect(Object.isFrozen(decoded.result.status.confirmation)).toBe(true);

    const request = decodeProjectControlRequest(
      encodeProjectControlRequest({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "confirm",
        patchId: "patch-1",
        candidateKey: CANDIDATE_KEY,
      }),
    );
    expect(request).toEqual({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm",
      patchId: "patch-1",
      candidateKey: CANDIDATE_KEY,
    });

    const inspect = decodeProjectControlReply(
      encodeProjectControlReply(inspectProjectControlReply(PROJECT_FOUNDATION_STATUS)),
    );
    const detach = decodeProjectControlReply(
      encodeProjectControlReply(detachProjectControlReply(PROJECT_FOUNDATION_STATUS)),
    );
    if (!inspect.ok || !detach.ok) throw new Error("expected success result arms");
    expect(inspect.result.kind).toBe("inspect");
    expect(detach.result.kind).toBe("detach");
  });

  it.each([
    ["empty", []],
    ["duplicate", ["a", "a"]],
    ["unsorted", ["b", "a"]],
    ["empty identifier", [""]],
    ["invalid Unicode", ["\ud800"]],
    ["legacy rich reason", [{ reason: "removes-authored-objects", count: 1 }]],
  ])("refuses %s assessment reason lists", (_label, reasons) => {
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          status.confirmation = workingDraftWith({ classification: { reasons } });
        }),
      ),
    ).toThrow(/invalid-shape/u);
  });

  it("preserves new reason identifiers and canonical UTF-8 ordering without a legacy roster cap", () => {
    const reasons = ["a", "b", "c", "d", "e", "future-policy", "\ue000", "\u{10000}"] as const;
    const projected = projectAgentWorkingDraftConfirmationStatusFrom(
      workingDraftWith({ classification: { reasons } }),
    );
    expect(projected.operations[0].classification.reasons).toEqual(reasons);
    expect(projected.operations[0].classification.reasons).not.toBe(reasons);
    expect(
      roundTrip({ ...PROJECT_FOUNDATION_STATUS, confirmation: projected }).confirmation,
    ).toEqual(projected);
  });

  it("refuses predecessor project identity in a final agent confirmation basis", () => {
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          status.confirmation = workingDraftWith({
            basis: { ...PATCH_HEAD, projectId: `prj_${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` },
          });
        }),
      ),
    ).toThrow(/working-draft confirmation basis is invalid/u);
  });

  it("round-trips operation-id confirmation and refuses mixed or widened forms", () => {
    const request = decodeProjectControlRequest(
      encodeProjectControlRequest({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "confirm",
        operationId: PATCH_OPERATION_ID,
      }),
    );
    expect(request).toEqual({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm",
      operationId: PATCH_OPERATION_ID,
    });
    for (const value of [
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "confirm",
        operationId: PATCH_OPERATION_ID,
        patchId: "patch-1",
      },
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "confirm",
        operationId: PATCH_OPERATION_ID,
        extra: true,
      },
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "confirm",
        operationId: "ati1_b3:short",
      },
    ]) {
      expect(() =>
        decodeProjectControlRequest(new TextEncoder().encode(`${JSON.stringify(value)}\n`)),
      ).toThrow(/agent confirm request is invalid/u);
    }
  });

  it("keeps public reason order and rejects malformed agent status facts", () => {
    const reply = JSON.parse(
      new TextDecoder().decode(
        encodeProjectControlReply(
          inspectProjectControlReply(
            Object.freeze({
              ...PROJECT_FOUNDATION_STATUS,
              confirmation: WORKING_DRAFT_CONFIRMATION,
            }),
          ),
        ),
      ),
    ) as { result: { status: Record<string, unknown> } };
    const confirmation = reply.result.status.confirmation as {
      operations: Record<string, unknown>[];
    };
    (confirmation.operations[0]!.basis as Record<string, unknown>).sessionId = "x".repeat(257);
    expect(() =>
      decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(reply)}\n`)),
    ).toThrow(/UTF-8 byte bound/u);
    const third = JSON.parse(
      new TextDecoder().decode(
        encodeProjectControlReply(
          inspectProjectControlReply(
            Object.freeze({
              ...PROJECT_FOUNDATION_STATUS,
              confirmation: WORKING_DRAFT_CONFIRMATION,
            }),
          ),
        ),
      ),
    ) as { result: { status: Record<string, unknown> } };
    const thirdConfirmation = third.result.status.confirmation as {
      operations: Record<string, unknown>[];
    };
    (thirdConfirmation.operations[0]!.basis as Record<string, unknown>).sources = [];
    expect(() =>
      decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(third)}\n`)),
    ).toThrow(/working-draft confirmation basis is invalid/u);
  });

  it.each([
    ["stale", Object.freeze({ kind: "stale" as const })],
    ["unavailable", Object.freeze({ kind: "unavailable" as const })],
    ["confirmation-required", Object.freeze({ kind: "confirmation-required" as const })],
    ["rejected", Object.freeze({ kind: "rejected" as const })],
    ["refused", Object.freeze({ kind: "refused" as const })],
    ["reconciling", Object.freeze({ kind: "reconciling" as const })],
    ["accepted", Object.freeze({ kind: "accepted" as const, acceptedHead: HEAD })],
  ] as const)("round-trips the %s confirmation outcome", (_label, outcome) => {
    const reply = confirmationProjectControlReply(outcome, PROJECT_FOUNDATION_STATUS);
    const decoded = decodeProjectControlReply(encodeProjectControlReply(reply));
    if (!decoded.ok || decoded.result.kind !== "confirmation")
      throw new Error("expected confirmation result");
    expect(decoded.result.outcome).toEqual(outcome);
  });

  it("keeps delivery stages and N1A baseline cost separate from acceptance facts", () => {
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      session: Object.freeze({ kind: "accepted", head: HEAD }),
      sourceSynchronization: Object.freeze({
        kind: "synchronized",
        acceptedHead: HEAD,
        generation: 9,
        contentId: "b3:workspace-content",
        sourceCount: 3,
      }),
      bindingPhase: "promoting",
      confirmation: Object.freeze({ kind: "none" }),
      delivery: Object.freeze({
        kind: "held",
        acceptedRevisionId: ACCEPTED_REVISION_ID,
        acceptedRecordId: ACCEPTED_RECORD_ID,
        acceptedHead: HEAD,
        stage: "promotion-pending",
        diagnostic: Object.freeze({
          code: "KST_PROMOTION_STATE_FAILED",
          fault: "system" as const,
          message: "promotion is held",
        }),
      }),
      baselineCost: Object.freeze({
        revision: 1 as const,
        capture: Object.freeze({
          kind: "capture" as const,
          fullCapture: true as const,
          filesEnumerated: 3,
          bytesEnumerated: 300,
          filesRead: 3,
          bytesRead: 300,
          filesHashed: 3,
          bytesHashed: 300,
          operation: "observation" as const,
          durationMs: 12.5,
          outcome: "success" as const,
        }),
        derivation: Object.freeze({
          kind: "derivation" as const,
          fullDerivation: true as const,
          filesParsed: 2,
          filesNormalized: 2,
          filesReconciled: 3,
          durationMs: 31,
          outcome: "accepted" as const,
        }),
      }),
    });
    const decoded = roundTrip(status);
    expect(decoded.bindingPhase).toBe("promoting");
    expect(decoded.delivery).toEqual(status.delivery);
    expect(decoded.baselineCost).toEqual(status.baselineCost);
    expect(decoded.sourceSynchronization).toEqual(status.sourceSynchronization);
  });

  it("refuses a malformed candidate key and widened method result", () => {
    const raw = JSON.parse(
      new TextDecoder().decode(
        encodeProjectControlReply(
          confirmationProjectControlReply({ kind: "stale" }, PROJECT_FOUNDATION_STATUS),
        ),
      ),
    ) as { result: { outcome: Record<string, unknown> } };
    raw.result.outcome = { kind: "accepted", acceptedHead: HEAD, extra: true };
    expect(() =>
      decodeProjectControlReply(new TextEncoder().encode(`${JSON.stringify(raw)}\n`)),
    ).toThrow(/confirmation outcome is invalid/u);

    const request = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm",
      patchId: "patch-1",
      candidateKey: {
        ...CANDIDATE_KEY,
        workspace: { ...CANDIDATE_KEY.workspace, generation: -1 },
      },
    };
    expect(() =>
      decodeProjectControlRequest(new TextEncoder().encode(`${JSON.stringify(request)}\n`)),
    ).toThrow(/confirm candidate key\.workspace is invalid/u);
  });

  it("requires the complete accepted selector in delivery status", () => {
    const base = {
      kind: "served",
      acceptedRevisionId: ACCEPTED_REVISION_ID,
      acceptedRecordId: ACCEPTED_RECORD_ID,
      acceptedHead: HEAD,
    };
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          status.delivery = { ...base, acceptedRecordId: "aprr1_b3:forged" };
        }),
      ),
    ).toThrow(/delivery acceptedRecordId is invalid/u);
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          const { acceptedRecordId: _omitted, ...incomplete } = base;
          status.delivery = incomplete;
        }),
      ),
    ).toThrow(/delivery status is invalid/u);
  });

  it("round-trips the minimum exact active application identity", () => {
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      application: Object.freeze({
        kind: "active",
        acceptedRevisionId: ACCEPTED_REVISION_ID,
        acceptedRecordId: ACCEPTED_RECORD_ID,
        acceptedHead: HEAD,
        publicationRef: PUBLICATION_REF,
        versionId: VERSION_ID,
        lifecycleGeneration: 3,
        manifestDigest: MANIFEST_DIGEST,
        endpoint: Object.freeze({ host: "127.0.0.1", port: 50_001 }),
      }),
    });
    expect(roundTrip(status).application).toEqual(status.application);
  });

  it("round-trips the minimum exact served promotion identity", () => {
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      promotion: Object.freeze({
        kind: "served",
        acceptedRevisionId: ACCEPTED_REVISION_ID,
        acceptedRecordId: ACCEPTED_RECORD_ID,
        availability: "active",
        acceptedHead: HEAD,
        promotionCursor: Object.freeze({ epoch: "promotion-epoch", seq: 11 }),
        publicationRef: PUBLICATION_REF,
        versionId: VERSION_ID,
        clientImageId: CLIENT_IMAGE_ID,
      }),
    });
    expect(roundTrip(status).promotion).toEqual(status.promotion);
    // The read_history tool advertises this status; its output schema must admit the exact arm.
    const schema = readHistoryServedPromotionSchema(READ_HISTORY_RESULT_SCHEMA_V1)!;
    expect(
      new AjvJsonSchemaValidator().getValidator(schema as never)(status.promotion),
    ).toMatchObject({
      valid: true,
    });
  });

  it("preserves typed diagnostic repair metadata exactly", () => {
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      diagnostics: Object.freeze([
        Object.freeze({
          code: "KST_PROMOTION_STATE_FAILED",
          fault: "system",
          message: "recovery held",
          repair: Object.freeze({
            id: "report-system-fault",
            params: Object.freeze({
              component: "project-promotion",
              reason: "state-corrupt",
              evidence: "checksum mismatch",
            }),
          }),
        }),
      ]),
    });
    expect(roundTrip(status).diagnostics).toEqual(status.diagnostics);
  });

  it("round-trips KST_DUPLICATE_AGENT_TOOL_NAME inspect repair including the protocols list", () => {
    const status: ProjectControlStatus = Object.freeze({
      ...PROJECT_FOUNDATION_STATUS,
      configuration: Object.freeze({
        state: "invalid" as const,
        activeDigest: canonicalDigest(CONFIGURATION),
      }),
      diagnostics: Object.freeze([
        Object.freeze({
          code: "KST_DUPLICATE_AGENT_TOOL_NAME",
          fault: "user" as const,
          message: "composition refused",
          repair: Object.freeze({
            id: "select-compatible-agent-protocols",
            params: Object.freeze({
              path: "/project/karst.config.json",
              reason: "duplicate-tool-name",
              toolName: "shared_tool",
              protocols: Object.freeze(["files", "patch"]),
            }),
          }),
        }),
      ]),
    });
    const roundTripped = roundTrip(status);
    expect(roundTripped.configuration).toEqual(status.configuration);
    expect(roundTripped.diagnostics).toEqual(status.diagnostics);
    const protocols = roundTripped.diagnostics[0]?.repair?.params.protocols;
    expect(protocols).toEqual(["files", "patch"]);
    expect(Object.isFrozen(protocols)).toBe(true);
  });

  it("refuses a missing source-synchronization field", () => {
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          delete status.sourceSynchronization;
        }),
      ),
    ).toThrow(/control status keys are invalid/u);
  });

  it("refuses widened active application and diagnostic repair shapes", () => {
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          status.application = {
            kind: "active",
            acceptedHead: HEAD,
            publicationRef: PUBLICATION_REF,
            versionId: VERSION_ID,
            lifecycleGeneration: 1,
            manifestDigest: MANIFEST_DIGEST,
            endpoint: { host: "127.0.0.1", port: 50_001 },
            browserClaim: true,
          };
        }),
      ),
    ).toThrow(/application status is invalid/u);
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          status.diagnostics = [
            {
              code: "KST_PROMOTION_STATE_FAILED",
              fault: "system",
              message: "bad repair",
              repair: { id: "report-system-fault", params: { nested: { refused: true } } },
            },
          ];
        }),
      ),
    ).toThrow(/repair params are invalid/u);
  });

  it.each([
    ["active publication", "application", { publicationRef: "pp1_b3:forged" }],
    ["active version", "application", { versionId: "b3:forged" }],
    ["active manifest", "application", { manifestDigest: "b3:forged" }],
    ["served publication", "promotion", { publicationRef: "pp1_b3:forged" }],
    ["served version", "promotion", { versionId: "b3:forged" }],
    ["served client image", "promotion", { clientImageId: "b3:forged" }],
  ] as const)("refuses a forged %s identity", (_label, field, replacement) => {
    const application = {
      kind: "active",
      acceptedRevisionId: ACCEPTED_REVISION_ID,
      acceptedRecordId: ACCEPTED_RECORD_ID,
      acceptedHead: HEAD,
      publicationRef: PUBLICATION_REF,
      versionId: VERSION_ID,
      lifecycleGeneration: 1,
      manifestDigest: MANIFEST_DIGEST,
      endpoint: { host: "127.0.0.1", port: 50_001 },
    };
    const promotion = {
      kind: "served",
      acceptedRevisionId: ACCEPTED_REVISION_ID,
      acceptedRecordId: ACCEPTED_RECORD_ID,
      availability: "active",
      acceptedHead: HEAD,
      promotionCursor: { epoch: "promotion-epoch", seq: 11 },
      publicationRef: PUBLICATION_REF,
      versionId: VERSION_ID,
      clientImageId: CLIENT_IMAGE_ID,
    };
    expect(() =>
      decodeProjectControlReply(
        tamperedStatus((status) => {
          status[field] = {
            ...(field === "application" ? application : promotion),
            ...replacement,
          };
        }),
      ),
    ).toThrow(/(?:application|promotion) identity is invalid/u);
  });

  it("classifies omitted active lifecycle evidence as a lifecycle authority failure", async () => {
    const inspected: ProjectLifecycleInspectResult = Object.freeze({
      ok: true,
      status: "active",
      generation: 4,
    });
    const result = await inspectProjectApplicationStatus({
      inspect: () => Promise.resolve(inspected),
    });
    expect(result).toEqual({
      status: { kind: "unavailable", reason: "authority-failed" },
      diagnostic: {
        code: "KST_PROMOTION_STATE_FAILED",
        fault: "system",
        message:
          "KST_PROMOTION_STATE_FAILED: project promotion authority failed (lifecycle-authority-failed): " +
          "active lifecycle inspection omitted active evidence",
        repair: {
          id: "report-system-fault",
          params: {
            component: "project-promotion",
            reason: "lifecycle-authority-failed",
            evidence: "active lifecycle inspection omitted active evidence",
          },
        },
      },
    });
  });

  it("reports the served release's record as active promotion, and none while no release is active", async () => {
    const record = Object.freeze({
      acceptedRevisionId: ACCEPTED_REVISION_ID,
      acceptedRecordId: ACCEPTED_RECORD_ID,
      acceptedHead: FINAL_HEAD,
      promotionCursor: Object.freeze({ epoch: "promotion-epoch", seq: 11 }),
      browserRelease: Object.freeze({
        publicationRef: PUBLICATION_REF,
        versionId: VERSION_ID,
        clientImageId: CLIENT_IMAGE_ID,
      }),
    }) as unknown as ProjectPromotionRecord;
    expect(await inspectProjectPromotionStatus({ phase: "active", activeRecord: record })).toEqual({
      status: {
        kind: "served",
        acceptedRevisionId: ACCEPTED_REVISION_ID,
        acceptedRecordId: ACCEPTED_RECORD_ID,
        availability: "active",
        acceptedHead: FINAL_HEAD,
        promotionCursor: { epoch: "promotion-epoch", seq: 11 },
        publicationRef: PUBLICATION_REF,
        versionId: VERSION_ID,
        clientImageId: CLIENT_IMAGE_ID,
      },
    });
    for (const phase of ["waiting", "activating", "reconciling"] as const) {
      expect(await inspectProjectPromotionStatus({ phase, activeRecord: null })).toEqual({
        status: { kind: "none" },
      });
    }
    expect(await inspectProjectPromotionStatus({ phase: "active", activeRecord: null })).toEqual({
      status: { kind: "unavailable", reason: "authority-failed" },
      diagnostic: expect.objectContaining({ code: "KST_PROMOTION_STATE_FAILED" }),
    });
  });
});
