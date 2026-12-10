import {
  digestAgentPromptBytes,
  digestAgentToolManifest,
} from "@karst/authoring-surface/agent-prompt-compiler";
import { CANONICAL_DIGEST_HEX_LENGTH, isCanonicalId } from "@karst/crypto";
import { CONVERSATION_PRESETS, type ConversationPresetId } from "./conversation-policy.js";
import {
  decodeProjectSnapshotV3,
  encodeProjectSnapshotV3,
  type ProjectSnapshotV3,
} from "@karst/authoring/project-authoring-wire";
import {
  agentAttachmentRefused,
  AUTHORING_UNAVAILABLE_REASONS,
  authoringUnavailableCode,
  controlProtocolFailed,
  type AuthoringUnavailableCode,
  type AuthoringUnavailableReason,
  type AgentConfigurationRegistry,
  type AgentAttachmentRefusalReason,
  type AgentProtocolCompositionFailureReason,
  type ControlProtocolFailureReason,
  type ProjectHostFailureReason,
  type KarstConfigurationFailureReason,
} from "./diagnostics.js";
import {
  ownProjectContentDigest,
  ownProjectPublicationRef,
  ownProjectVersionId,
  type ProjectContentDigest,
  type ProjectPublicationRef,
  type ProjectVersionId,
} from "./publication-identity.js";
import { canonicalDigest } from "./atomic-store.js";
import {
  ownDatabaseCleanupResultV1,
  ownDatabaseCleanupStatusV1,
  type DatabaseCleanupResultV1,
  type DatabaseCleanupStatusV1,
} from "@karst/authoring-surface/database-cleanup-contract";
export type { DatabaseCleanupResultV1, DatabaseCleanupStatusV1 };
import {
  ownDependencyChangeResultV2,
  type DependencyChangeResultV2,
} from "@karst/authoring-surface/dependency-change-contract";
import {
  ownReprintBatchResultV1,
  ownReprintPathsV1,
  type ReprintBatchResultV1,
  type ReprintResultV1,
} from "@karst/authoring-surface/reprint-contract";
import {
  parseHistoryShapeMisfitChoicesV1,
  parseHistoryShapeRenameAnswersV1,
  parseProjectHistoryRequestV1,
  type HistoryShapeMisfitChoiceV1,
  type HistoryShapeMisfitV1,
  type HistoryShapeRenameAnswerV1,
  type HistoryShapeRenameQuestionV1,
  type ProjectHistoryRequestV1,
  type ProjectHistoryResultV1,
} from "@karst/authoring-surface/project-history-contract";
import {
  parseHistoryShapeMisfitsV1,
  parseHistoryShapeRenameQuestionsV1,
} from "@karst/authoring-surface/project-history-browser";
import {
  parseProjectViewSelectionV1,
  type ProjectViewSelectionV1,
} from "@karst/authoring/project-history-metadata";
export type { ReprintBatchResultV1, ReprintResultV1 };

export const PROJECT_CONTROL_PROTOCOL = "project-control" as const;
export const PROJECT_CONTROL_REVISION = 12 as const;
export const PROJECT_CONTROL_STATUS_REVISION = 8 as const;
export const PROJECT_CONTROL_MAX_FRAME_BYTES = 64 * 1024;
export const PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES = 1024 * 1024;
export const PROJECT_AGENT_PROTOCOL = "project-agent" as const;
export const PROJECT_AGENT_REVISION = 1 as const;

/** Structural copies of the patch identities used by the control projection. */
export type PatchInvocationIdV1 = `ati1_b3:${string}`;
export interface ProjectPatchHeadRefV1 {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly seq: number;
  readonly projectId: string;
}

/** Exact assessment reason identifiers, in canonical UTF-8 order. */
export type PatchConfirmationReasonV1 = string;

export interface ProjectAcceptedHeadStatus {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly seq: number;
  readonly projectId: string;
}

/**
 * The candidate identity is copied onto the control wire. It deliberately
 * remains a data shape rather than exposing the project service's CandidateKey object.
 */
export interface CandidateKeyWire {
  readonly workspace: {
    readonly attachmentId: string;
    readonly bindingIncarnation: number;
    readonly generation: number;
    readonly contentId: string;
  };
  readonly head: ProjectAcceptedHeadStatus;
  readonly derivationFingerprint: string;
}

/** Named alias for callers that prefer project-prefixed wire types. */
export type ProjectCandidateKeyWire = CandidateKeyWire;

export interface ProjectSavedRevisionStatus {
  readonly attachmentId: string;
  readonly bindingIncarnation: number;
  readonly generation: number;
  readonly contentId: string;
}

export interface ProjectAcknowledgementStatus {
  readonly attachmentId: string;
  readonly generation: number;
  readonly contentId: string;
  readonly head: ProjectAcceptedHeadStatus;
  readonly sourceCount: number;
}

/** Closed inspect repair values: JSON scalars plus a frozen string list (KST_DUPLICATE_AGENT_TOOL_NAME `protocols`). */
export type ProjectInspectRepairParam = string | number | boolean | null | readonly string[];

export type ProjectInspectRepairParams = Readonly<Record<string, ProjectInspectRepairParam>>;

export interface ProjectInspectDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: {
    readonly id: string;
    readonly params: ProjectInspectRepairParams;
  };
}

export type ProjectSessionStatus =
  | { readonly kind: "none" }
  | { readonly kind: "needs-bootstrap" }
  | { readonly kind: "accepted"; readonly head: ProjectAcceptedHeadStatus };

export type ProjectSavedStatus =
  | { readonly kind: "absent" }
  | { readonly kind: "unavailable"; readonly reason: "service-stopped" | "not-observed" }
  | { readonly kind: "captured"; readonly revision: ProjectSavedRevisionStatus };

export type ProjectAcknowledgementPresence =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly acknowledgement: ProjectAcknowledgementStatus };

export type ProjectSourceSynchronizationStatus =
  | { readonly kind: "none" }
  | { readonly kind: "not-applicable" }
  | { readonly kind: "held"; readonly acceptedHead: ProjectAcceptedHeadStatus }
  | {
      readonly kind: "synchronized";
      readonly acceptedHead: ProjectAcceptedHeadStatus;
      readonly generation: number;
      readonly contentId: string;
      readonly sourceCount: number;
    };

export type ProjectCorrespondenceStatus = "unattached" | "synchronized" | "held" | "mismatch";

export type ProjectBindingMode =
  | "unattached"
  | "bootstrap"
  | "filesystem-writer"
  | "idle-hold"
  | "agent-writer";

export type ProjectBindingPhase =
  | "attaching"
  | "synced"
  | "paused"
  | "deriving"
  | "invalid"
  | "held"
  | "awaiting-confirmation"
  | "awaiting-save"
  | "promoting"
  | "observing"
  | "source-origin-unknown"
  | "ack-required"
  | "detached";

export type ProjectWorkspaceConfirmationStatus =
  | { readonly kind: "none" }
  | {
      readonly kind: "required";
      readonly patchId: string;
      readonly candidateKey: CandidateKeyWire;
    };

/**
 * One terminal `confirmation-required` working-draft operation. `misfits` lists the rows of the
 * project database the change would not fit; `reasons` is empty when only they ask.
 * Only the person answers misfits, with one choice each on the confirm request. Rename questions
 * ask before misfits and are answered with `renames` on the confirm request; `renames` here
 * repeats the answers taken, which a confirm carries again with its choices.
 */
export interface ProjectAgentWorkingDraftOperationV3 {
  readonly operationId: PatchInvocationIdV1;
  readonly basis: ProjectPatchHeadRefV1;
  readonly classification: {
    readonly reasons: readonly PatchConfirmationReasonV1[];
    readonly misfits?: readonly HistoryShapeMisfitV1[];
    readonly renameQuestions?: readonly HistoryShapeRenameQuestionV1[];
    readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
  };
}

/**
 * The confirmable working-draft operations. Nothing is parked, so there is no
 * phase, hold instant or expiry; one process serves several conversations, each
 * of which may hold its own terminal `confirmation-required`, so the
 * confirmable set is a list.
 */
export interface ProjectAgentWorkingDraftConfirmationStatus {
  readonly kind: "agent-working-draft";
  readonly operations: readonly [
    ProjectAgentWorkingDraftOperationV3,
    ...ProjectAgentWorkingDraftOperationV3[],
  ];
}

export type ProjectConfirmationStatus =
  | ProjectWorkspaceConfirmationStatus
  | ProjectAgentWorkingDraftConfirmationStatus
  | { readonly kind: "database-cleanup"; readonly operationId: string }
  | { readonly kind: "dependency-change"; readonly operationId: string };

/** Internal confirmation dispatch. Wire requests are converted to this closed union. */
export type ProjectControlConfirmation =
  | { readonly kind: "database-cleanup"; readonly operationId: string }
  | { readonly kind: "dependency-change"; readonly operationId: string }
  | {
      readonly kind: "workspace";
      readonly patchId: string;
      readonly candidateKey: CandidateKeyWire;
    }
  | {
      readonly kind: "agent";
      readonly operationId: PatchInvocationIdV1;
      /** The person's answer to each misfit the operation lists. */
      readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
      /** The answer to each rename question the operation lists. */
      readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
    };

export type ProjectControlConfirmationRequest = ProjectControlConfirmation;

export type ProjectAcceptedHeadDeliveryStage =
  | "source-synchronizing"
  | "publication-pending"
  | "lifecycle-pending"
  | "promotion-pending";

export type ProjectAcceptedHeadDeliveryStatus =
  | { readonly kind: "none" }
  | {
      readonly kind: "pending";
      readonly acceptedRevisionId: `apr2_b3:${string}`;
      readonly acceptedRecordId: `aprr3_b3:${string}`;
      readonly acceptedHead: ProjectAcceptedHeadStatus;
      readonly stage: ProjectAcceptedHeadDeliveryStage;
    }
  | {
      readonly kind: "held";
      readonly acceptedRevisionId: `apr2_b3:${string}`;
      readonly acceptedRecordId: `aprr3_b3:${string}`;
      readonly acceptedHead: ProjectAcceptedHeadStatus;
      readonly stage: ProjectAcceptedHeadDeliveryStage;
      readonly diagnostic: ProjectInspectDiagnostic;
    }
  | {
      readonly kind: "served";
      readonly acceptedRevisionId: `apr2_b3:${string}`;
      readonly acceptedRecordId: `aprr3_b3:${string}`;
      readonly acceptedHead: ProjectAcceptedHeadStatus;
    };

/**
 * `diagnostics` says why a working-draft confirmation asks again or refuses: changed misfits, a
 * choice the assessment does not offer (KST_SHAPE_ROW_RULE_INVALID), an unreadable database.
 */
export type ProjectWorkspaceConfirmationOutcome =
  | { readonly kind: "stale" }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "confirmation-required";
      readonly diagnostics?: readonly ProjectInspectDiagnostic[];
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "accepted"; readonly acceptedHead: ProjectAcceptedHeadStatus }
  | { readonly kind: "refused"; readonly diagnostics?: readonly ProjectInspectDiagnostic[] }
  | { readonly kind: "reconciling" };

export type ProjectControlConfirmationOutcome =
  | ProjectWorkspaceConfirmationOutcome
  | { readonly kind: "database-cleanup"; readonly result: DatabaseCleanupResultV1 }
  | { readonly kind: "dependency-change"; readonly result: DependencyChangeResultV2 };

export type ProjectBindingCostOutcome =
  | "success"
  | "unchanged"
  | "cancelled"
  | "obsolete"
  | "reproducible-failure"
  | "transient-failure"
  | "held"
  | "rejected"
  | "accepted"
  | "failed";

export interface ProjectBaselineCaptureCost {
  readonly kind: "capture";
  readonly fullCapture: true;
  readonly filesEnumerated: number;
  readonly bytesEnumerated: number;
  readonly filesRead: number;
  readonly bytesRead: number;
  readonly filesHashed: number;
  readonly bytesHashed: number;
  readonly operation: "capture" | "observation";
  readonly durationMs: number;
  readonly outcome: ProjectBindingCostOutcome;
}

export interface ProjectBaselineDerivationCost {
  readonly kind: "derivation";
  readonly fullDerivation: true;
  readonly filesParsed: number;
  readonly filesNormalized: number;
  readonly filesReconciled: number;
  readonly durationMs: number;
  readonly outcome: ProjectBindingCostOutcome;
}

export interface ProjectBindingBaselineCost {
  readonly revision: 1;
  readonly capture: ProjectBaselineCaptureCost | null;
  readonly derivation: ProjectBaselineDerivationCost | null;
}

export type ProjectApplicationStatus =
  | { readonly kind: "none" }
  | {
      readonly kind: "inactive";
      readonly lifecycleState: "absent" | "stopped" | "service-stopped";
      readonly lifecycleGeneration: number;
    }
  | {
      readonly kind: "active";
      readonly acceptedRevisionId: `apr2_b3:${string}`;
      readonly acceptedRecordId: `aprr3_b3:${string}`;
      readonly acceptedHead: ProjectAcceptedHeadStatus;
      readonly publicationRef: ProjectPublicationRef;
      readonly versionId: ProjectVersionId;
      readonly lifecycleGeneration: number;
      readonly manifestDigest: ProjectContentDigest;
      readonly endpoint: { readonly host: "127.0.0.1"; readonly port: number };
    }
  | { readonly kind: "unavailable"; readonly reason: "not-composed" | "authority-failed" };

export type ProjectPromotionStatus =
  | { readonly kind: "none" }
  | {
      readonly kind: "served";
      /** Active means this process reopened it; durable-prior is no longer emitted. */
      readonly availability: "active" | "durable-prior";
      readonly acceptedRevisionId: `apr2_b3:${string}`;
      readonly acceptedRecordId: `aprr3_b3:${string}`;
      readonly acceptedHead: ProjectAcceptedHeadStatus;
      readonly promotionCursor: { readonly epoch: string; readonly seq: number };
      readonly publicationRef: ProjectPublicationRef;
      readonly versionId: ProjectVersionId;
      /** The browser release's client image: with `versionId` and the cursor, the exact page basis. */
      readonly clientImageId: ProjectContentDigest;
    }
  | { readonly kind: "unavailable"; readonly reason: "not-composed" | "authority-failed" };

/** Every held attachment (terminal and service conversations); `presets` counts them by conversation preset. */
export type ProjectAgentStatus =
  | { readonly kind: "none" }
  | {
      readonly kind: "attached";
      readonly count: number;
      readonly presets: Readonly<Partial<Record<ConversationPresetId, number>>>;
      readonly attachmentIds: readonly string[];
    };

export type ProjectConfigurationStatus =
  | { readonly state: "current"; readonly activeDigest: KarstConfigurationDigest }
  | {
      readonly state: "restart-required";
      readonly activeDigest: KarstConfigurationDigest;
      readonly observedDigest: KarstConfigurationDigest;
    }
  | { readonly state: "invalid"; readonly activeDigest: KarstConfigurationDigest };

export type KarstConfigurationDigest = `b3:${string}`;

export interface ProjectViewingStatus {
  readonly selection: ProjectViewSelectionV1;
  readonly activation:
    | null
    | { readonly kind: "active" }
    | { readonly kind: "held"; readonly reason: string; readonly detail: string };
}

export interface ProjectControlStatus {
  readonly statusRevision: typeof PROJECT_CONTROL_STATUS_REVISION;
  readonly project: "ready";
  readonly data: {
    readonly cleanup: DatabaseCleanupStatusV1;
    readonly database: {
      readonly kind: "pglite" | "postgres-managed" | "sqlite";
      readonly state: "configured-not-started" | "preparing" | "running" | "stopped";
    };
  };
  readonly configuration: ProjectConfigurationStatus;
  readonly session: ProjectSessionStatus;
  readonly saved: ProjectSavedStatus;
  readonly acknowledgement: ProjectAcknowledgementPresence;
  readonly sourceSynchronization: ProjectSourceSynchronizationStatus;
  readonly correspondence: ProjectCorrespondenceStatus;
  readonly bindingMode: ProjectBindingMode;
  readonly bindingPhase: ProjectBindingPhase;
  readonly confirmation: ProjectConfirmationStatus;
  readonly delivery: ProjectAcceptedHeadDeliveryStatus;
  readonly baselineCost: ProjectBindingBaselineCost | null;
  readonly application: ProjectApplicationStatus;
  readonly promotion: ProjectPromotionStatus;
  readonly agent: ProjectAgentStatus;
  readonly diagnostics: readonly ProjectInspectDiagnostic[];
  readonly viewing?: ProjectViewingStatus;
}

const FOUNDATION_CONFIGURATION = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "pglite" as const }) }),
  agent: Object.freeze({ protocols: Object.freeze(["patch"]) }),
});
const FOUNDATION_CONFIGURATION_DIGEST = canonicalDigest(FOUNDATION_CONFIGURATION);

/** Control-only status: no Session, binding, or later authorities. */
export const PROJECT_FOUNDATION_STATUS: ProjectControlStatus = Object.freeze({
  statusRevision: PROJECT_CONTROL_STATUS_REVISION,
  project: "ready",
  data: Object.freeze({
    cleanup: Object.freeze({ plans: null, operation: null }),
    database: Object.freeze({ kind: "pglite", state: "configured-not-started" }),
  }),
  configuration: Object.freeze({
    state: "current",
    activeDigest: FOUNDATION_CONFIGURATION_DIGEST,
  }),
  session: Object.freeze({ kind: "none" }),
  saved: Object.freeze({ kind: "absent" }),
  acknowledgement: Object.freeze({ kind: "absent" }),
  sourceSynchronization: Object.freeze({ kind: "none" }),
  correspondence: "unattached",
  bindingMode: "unattached",
  bindingPhase: "detached",
  confirmation: Object.freeze({ kind: "none" }),
  delivery: Object.freeze({ kind: "none" }),
  baselineCost: null,
  application: Object.freeze({ kind: "unavailable", reason: "not-composed" }),
  promotion: Object.freeze({ kind: "unavailable", reason: "not-composed" }),
  agent: Object.freeze({ kind: "none" }),
  diagnostics: Object.freeze([]),
});

export type ProjectFoundationStatus = ProjectControlStatus;

export interface ProjectAgentAttachmentGrant {
  readonly attachmentId: string;
  readonly credential: string;
  readonly acceptedHead: ProjectAcceptedHeadStatus;
  readonly protocolIds: readonly string[];
  /** The instruction options the grant's prompt composed with, sorted; `[]` the default prompt. */
  readonly instructionSet: readonly string[];
  /** The running `agent.network`: the provider launch reads it to decide Claude's web tools. */
  readonly agentNetwork: "full" | "allowlist";
  readonly manifest: ProjectAgentToolManifest;
  readonly manifestDigest: `sha256:${string}`;
  readonly snapshot: ProjectSnapshotV3;
  readonly prompt: string;
  readonly promptDigest: `sha256:${string}`;
  /** Measurements from the same service compilation that produced `prompt`. */
  readonly promptSections: readonly {
    readonly id: string;
    readonly byteLength: number;
  }[];
}

export type ProjectProviderSessionKind = "pi" | "claude";
export type ProjectProviderSessionClaimReason =
  | "session-in-use"
  | "transition-in-use"
  | "claim-invalid";
export type ProjectProviderSessionSelectionReason =
  | "no-session"
  | "ambiguous"
  | "unsafe-transition"
  | "selection-unavailable"
  | "not-development-conversation";

/** Authenticated control input for the private provider-session claim registry. */
export type ProjectControlProviderSessionRequest =
  | {
      readonly action: "status";
      readonly attachmentId: string;
      readonly credential: string;
      readonly provider: ProjectProviderSessionKind;
      readonly sessionId: string;
    }
  | {
      readonly action: "claim";
      readonly attachmentId: string;
      readonly credential: string;
      readonly provider: ProjectProviderSessionKind;
      readonly sessionId: string;
    }
  | {
      readonly action: "bind-child";
      readonly attachmentId: string;
      readonly credential: string;
      readonly provider: ProjectProviderSessionKind;
      readonly sessionId: string;
      readonly childPid: number;
    }
  | {
      readonly action: "reserve-transition";
      readonly attachmentId: string;
      readonly credential: string;
      readonly provider: ProjectProviderSessionKind;
    }
  | {
      readonly action: "bind-transition-child";
      readonly attachmentId: string;
      readonly credential: string;
      readonly token: string;
      readonly childPid: number;
    }
  | {
      readonly action: "finish-transition";
      readonly attachmentId: string;
      readonly credential: string;
      readonly token: string;
      readonly sessionId: string;
      readonly childPid?: number;
    }
  | {
      readonly action: "release-unbound-after-exit";
      readonly attachmentId: string;
      readonly credential: string;
      readonly childPid: number;
    }
  | {
      readonly action: "abandon-unlaunched";
      readonly attachmentId: string;
      readonly credential: string;
    };

export interface ProjectControlProviderSessionResult {
  readonly kind: "provider-session";
  /** Present only for `status`; does not disclose the attachment that owns the claim. */
  readonly inUse?: boolean;
  /** Present only for `reserve-transition`; opaque and valid only for this project service. */
  readonly reservationToken?: string;
}

export interface ProjectAgentToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  readonly outputSchema?: object;
  readonly privateBridgeMetadata?: Readonly<Record<string, unknown>>;
}

export interface ProjectAgentToolManifest {
  readonly tools: readonly ProjectAgentToolSpec[];
}

export type ProjectControlAttachmentReplyEncoding =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | {
      readonly ok: false;
      readonly reason: "oversized-frame";
      readonly byteLength: number;
      readonly maxBytes: typeof PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES;
      readonly rollback: {
        readonly attachmentId: string;
        readonly credential: string;
      };
    };

/**
 * `karst eject --native` of the durable accepted head (or `selector`), its server packages
 * recorded in the lockfile. The exported `package.json` depends on `karst` through:
 *
 * - by default (Helm's and karstbox's Export, `--native`), the release's runtime-only
 *   archive, which the tree holds at `.karst-release/karst-runtime.tgz`;
 * - with `runtimeUrl` (karstbox's page config), that archive at an `https:` URL, which
 *   the export fetches once to lock and the tree does not hold;
 * - with `karstConfig` (`--karst-compatible`), the accepted `package.json`'s own `karst`
 *   specifier, a version or `file:.karst-release/karst.tgz`, whose archive the tree then
 *   includes, and the project root's `karst.config.json`, so `karst start` reopens the tree.
 *
 * `database` picks the exported app's database, `sqlite` or `postgres`; absent, the project's
 * default (its engine: `sqlite` for a SQLite project, else `postgres`).
 *
 * The control method `export` carries every form. The service process streams the export, its
 * reply frame followed, for an `exported` result only, by the archive (`control-stream.js`).
 */
export interface ProjectExportRequestV1 {
  readonly name: string;
  readonly database?: ProjectExportDatabaseV1;
  readonly selector?: Readonly<{
    readonly acceptedRevisionId: `apr2_b3:${string}`;
    readonly acceptedRecordId: `aprr3_b3:${string}`;
  }>;
  /**
   * `attachments` asks for the composed application; the first delivery refuses it
   * (KST_COMPOSED_EXPORT_UNSUPPORTED). Absent or `base` is the base-only checkpoint export.
   */
  readonly composition?: "base" | "attachments";
  readonly karstConfig?: true;
  /** The runtime-only archive's URL; see `isProjectExportRuntimeUrlV1`. Never with `karstConfig`. */
  readonly runtimeUrl?: string;
}

/** An export mode: the exported app's database. */
export type ProjectExportDatabaseV1 = "sqlite" | "postgres";

const EXPORT_RUNTIME_URL_MAX = 2048;

/**
 * An export's runtime archive URL: an `https:` URL in canonical form, at most 2048 characters,
 * without credentials or fragment. The lockfile records its integrity, which the resolver does
 * only for `https:` tarballs.
 */
export function isProjectExportRuntimeUrlV1(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > EXPORT_RUNTIME_URL_MAX)
    return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.href === value &&
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === ""
  );
}

/** One program attachment a base-only checkpoint export leaves out. */
export interface ProjectExportExcludedAttachmentV1 {
  readonly programId: string;
  readonly revisionId: string;
  readonly status: "active" | "suspended";
}

/** A coded eject refusal as the CLI constructed it; the wire keeps its code, message and repair. */
export interface ProjectExportDiagnosticV1 {
  readonly code: `KST_${string}`;
  readonly message: string;
  readonly repair: Readonly<Record<string, unknown>>;
}

export type ProjectExportResultV1 =
  | Readonly<{
      readonly outcome: "exported";
      readonly acceptedRevisionId: `apr2_b3:${string}`;
      readonly acceptedRecordId: `aprr3_b3:${string}`;
      /** Present only when the host holds attachments: they are not part of this base-only export. */
      readonly excludedAttachments?: readonly ProjectExportExcludedAttachmentV1[];
    }>
  | Readonly<{
      readonly outcome: "refused";
      readonly diagnostics: readonly [ProjectExportDiagnosticV1, ...ProjectExportDiagnosticV1[]];
    }>;

export type ProjectControlRequest =
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "history";
      readonly request: ProjectHistoryRequestV1;
    }
  | ({
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "export";
    } & ProjectExportRequestV1)
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "reprint";
      /** Absent means every module file. Any count; the service submits chunks of at most 64. */
      readonly paths?: readonly [string, ...string[]];
    }
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "database-cleanup";
      readonly cleanupId: string;
    }
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "inspect-database-cleanup";
    }
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "confirm";
      readonly cleanupOperationId: string;
    }
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "confirm";
      readonly dependencyChangeId: string;
    }
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "inspect";
    }
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "attach-agent";
      /**
       * The terminal client the grant is for; absent is Pi. A Claude client declares no
       * `update_plan`, so its prompt omits that guidance.
       */
      readonly harness?: "claude";
    }
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "detach-agent";
      readonly attachmentId: string;
      readonly credential: string;
    }
  | ({
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "provider-session";
    } & ProjectControlProviderSessionRequest)
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "confirm";
      readonly patchId: string;
      readonly candidateKey: CandidateKeyWire;
    }
  | {
      readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
      readonly revision: typeof PROJECT_CONTROL_REVISION;
      readonly method: "confirm";
      readonly operationId: PatchInvocationIdV1;
      readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
      readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
    };

export interface ProjectControlInspectResult {
  readonly kind: "inspect";
  readonly status: ProjectControlStatus;
}

/**
 * `inspect` while the service process has published its control channel but its service has not started yet:
 * no status exists until it has.
 */
export interface ProjectControlStartingResult {
  readonly kind: "starting";
}

export interface ProjectControlAttachmentResult {
  readonly kind: "attachment";
  readonly status: ProjectControlStatus;
  readonly attachment: ProjectAgentAttachmentGrant;
}

export interface ProjectControlDetachResult {
  readonly kind: "detach";
  readonly status: ProjectControlStatus;
}

export interface ProjectControlConfirmationResult {
  readonly kind: "confirmation";
  readonly outcome: ProjectControlConfirmationOutcome;
  readonly status: ProjectControlStatus;
}

export type ProjectControlSuccessResult =
  | { readonly kind: "history"; readonly result: ProjectHistoryResultV1 }
  | { readonly kind: "reprint"; readonly result: ReprintBatchResultV1 }
  | { readonly kind: "export"; readonly result: ProjectExportResultV1 }
  | { readonly kind: "database-cleanup"; readonly result: DatabaseCleanupResultV1 }
  | { readonly kind: "database-cleanup-status"; readonly status: DatabaseCleanupStatusV1 }
  | ProjectControlInspectResult
  | ProjectControlStartingResult
  | ProjectControlAttachmentResult
  | ProjectControlDetachResult
  | ProjectControlProviderSessionResult
  | ProjectControlConfirmationResult;

export interface ProjectControlSuccessReply {
  readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
  readonly revision: typeof PROJECT_CONTROL_REVISION;
  readonly ok: true;
  readonly result: ProjectControlSuccessResult;
}

export interface ProjectControlErrorReply {
  readonly protocol: typeof PROJECT_CONTROL_PROTOCOL;
  readonly revision: typeof PROJECT_CONTROL_REVISION;
  readonly ok: false;
  readonly error:
    | {
        readonly code: "KST_CONTROL_PROTOCOL_INVALID";
        readonly reason: ControlProtocolFailureReason;
      }
    | {
        readonly code: "KST_PROJECT_HOST_OPERATION_FAILED";
        readonly reason: ProjectHostFailureReason;
      }
    | {
        readonly code: "KST_AGENT_ATTACHMENT_REFUSED";
        readonly reason: AgentAttachmentRefusalReason;
      }
    | {
        readonly code: "KST_PROVIDER_SESSION_IN_USE";
        readonly provider: ProjectProviderSessionKind;
        readonly sessionId: string;
        readonly reason: ProjectProviderSessionClaimReason;
      }
    | {
        readonly code: "KST_PROVIDER_SESSION_UNSELECTABLE";
        readonly provider: ProjectProviderSessionKind;
        readonly reason: ProjectProviderSessionSelectionReason;
      }
    | { readonly code: "KST_PROJECT_ROOT_MISSING" }
    | {
        readonly code: "KST_CONFIGURATION_INVALID";
        readonly reason: KarstConfigurationFailureReason;
      }
    | {
        readonly code: "KST_UNKNOWN_AGENT_CONFIGURATION";
        readonly path: string;
        readonly registry: AgentConfigurationRegistry;
        readonly identity: string;
      }
    | {
        readonly code: "KST_DUPLICATE_AGENT_TOOL_NAME";
        readonly path: string;
        readonly reason: AgentProtocolCompositionFailureReason;
        readonly toolName: string;
        readonly protocolIds: readonly string[];
      }
    /** Authoring stopped: refused, or (KST_AUTHORING_OUTCOME_UNKNOWN) stopped while the command was in flight. */
    | { readonly code: "KST_AUTHORING_STOPPED"; readonly reason: AuthoringUnavailableReason }
    | {
        readonly code: "KST_AUTHORING_STOPPED_NOT_RESTARTED";
        readonly reason: AuthoringUnavailableReason;
      }
    | { readonly code: "KST_AUTHORING_OUTCOME_UNKNOWN"; readonly request: string };
}

export type ProjectControlReply = ProjectControlSuccessReply | ProjectControlErrorReply;

export interface ProjectAgentHandshakeRequest {
  readonly protocol: typeof PROJECT_AGENT_PROTOCOL;
  readonly revision: typeof PROJECT_AGENT_REVISION;
  readonly credential: string;
}

export interface ProjectAgentHandshakeSuccess {
  readonly protocol: typeof PROJECT_AGENT_PROTOCOL;
  readonly revision: typeof PROJECT_AGENT_REVISION;
  readonly ok: true;
}

export interface ProjectAgentHandshakeError {
  readonly protocol: typeof PROJECT_AGENT_PROTOCOL;
  readonly revision: typeof PROJECT_AGENT_REVISION;
  readonly ok: false;
  readonly error:
    | {
        readonly code: "KST_AGENT_ATTACHMENT_REFUSED";
        readonly reason: AgentAttachmentRefusalReason;
      }
    | {
        readonly code: "KST_CONTROL_PROTOCOL_INVALID";
        readonly reason: ControlProtocolFailureReason;
      };
}

export type ProjectAgentHandshakeReply = ProjectAgentHandshakeSuccess | ProjectAgentHandshakeError;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const PROTOCOL_FAILURE_REASONS: ReadonlySet<ControlProtocolFailureReason> = new Set([
  "empty-frame",
  "oversized-frame",
  "invalid-utf8",
  "invalid-json",
  "invalid-shape",
  "unknown-method",
  "incompatible-revision",
  "incomplete-stream",
]);
const ATTACHMENT_FAILURE_REASONS: ReadonlySet<AgentAttachmentRefusalReason> = new Set([
  "held",
  "no-accepted-head",
  "invalid-credential",
  "no-live-attachment",
  "unknown-attachment",
]);
const PROJECT_HOST_FAILURE_REASONS: ReadonlySet<ProjectHostFailureReason> = new Set([
  "root-canonicalization-failed",
  "control-directory-failed",
  "control-bind-failed",
  "control-publication-check-failed",
  "control-publication-mismatch",
  "control-cleanup-failed",
  "session-state-failed",
  "invalid-entropy",
]);
const CONFIGURATION_FAILURE_REASONS: ReadonlySet<KarstConfigurationFailureReason> = new Set([
  "configuration-not-file",
  "configuration-symlink",
  "unreadable",
  "malformed-json",
  "not-object",
  "unknown-key",
  "missing-key",
  "unsupported-data-kind",
  "unsupported-catalog-prompt",
  "candidate-discovery-mismatch",
  "empty-protocol-population",
  "duplicate-protocol",
  "malformed-identity",
  "ssr-image-requires-bootstrap",
  "conflicting-authoring-settings",
  "unsupported-executor-pair",
  "unsupported-type-checker",
  "unsupported-entry-module",
  "entry-outside-source",
  "entry-in-route-directory",
  "unsupported-agent-network",
  "malformed-network-allow",
  "malformed-network-prefix",
  "malformed-network-relay",
  "duplicate-oidc-provider",
  "reserved-role-name",
  "duplicate-role",
]);

function exactKeys(
  row: Record<string, unknown>,
  expected: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const actual = Object.keys(row);
  const allowed = new Set([...expected, ...optional]);
  return (
    actual.every((key) => allowed.has(key)) && expected.every((key) => Object.hasOwn(row, key))
  );
}

function ownAcceptedRevisionId(value: unknown, at: string): `apr2_b3:${string}` | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !isCanonicalId("apr2_b3:", value)) {
    throw controlProtocolFailed("invalid-shape", `${at} is invalid`);
  }
  return value as `apr2_b3:${string}`;
}

function ownAcceptedRecordId(value: unknown, at: string): `aprr3_b3:${string}` {
  if (typeof value !== "string" || !isCanonicalId("aprr3_b3:", value)) {
    throw controlProtocolFailed("invalid-shape", `${at} is invalid`);
  }
  return value as `aprr3_b3:${string}`;
}

function ownInspectRepairParam(
  value: unknown,
): { readonly ok: true; readonly value: ProjectInspectRepairParam } | { readonly ok: false } {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return { ok: true, value };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return { ok: true, value };
  }
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
    return { ok: true, value: Object.freeze(value.slice()) };
  }
  return { ok: false };
}

function projectInspectRepairParams(params: object): ProjectInspectRepairParams {
  const owned: Record<string, ProjectInspectRepairParam> = {};
  for (const [key, value] of Object.entries(params)) {
    const projected = ownInspectRepairParam(value);
    if (projected.ok) owned[key] = projected.value;
  }
  return Object.freeze(owned);
}

/** Project a coded diagnostic onto the inspect/status wire without accepting nested repair objects. */
export function projectInspectDiagnosticFrom(error: {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: unknown;
}): ProjectInspectDiagnostic {
  let repair: ProjectInspectDiagnostic["repair"];
  if (
    typeof error.repair === "object" &&
    error.repair !== null &&
    !Array.isArray(error.repair) &&
    "id" in error.repair &&
    typeof error.repair.id === "string" &&
    error.repair.id.length > 0 &&
    "params" in error.repair &&
    typeof error.repair.params === "object" &&
    error.repair.params !== null &&
    !Array.isArray(error.repair.params)
  ) {
    repair = Object.freeze({
      id: error.repair.id,
      params: projectInspectRepairParams(error.repair.params),
    });
  }
  return Object.freeze({
    code: error.code,
    fault: error.fault,
    message: error.message,
    ...(repair === undefined ? {} : { repair }),
  });
}

function decodeJsonFrame(bytes: Uint8Array, maxBytes = PROJECT_CONTROL_MAX_FRAME_BYTES): unknown {
  if (bytes.byteLength === 0) throw controlProtocolFailed("empty-frame", "frame is empty");
  if (bytes.byteLength > maxBytes) {
    throw controlProtocolFailed("oversized-frame", `frame exceeds ${maxBytes} bytes`);
  }
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch (error) {
    throw controlProtocolFailed("invalid-utf8", "frame is not valid UTF-8", error);
  }
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n")) {
    throw controlProtocolFailed(
      "invalid-shape",
      "frame must contain one newline-terminated JSON value",
    );
  }
  try {
    return JSON.parse(text.slice(0, -1)) as unknown;
  } catch (error) {
    throw controlProtocolFailed("invalid-json", "frame is not valid JSON", error);
  }
}

function encodeFrame(value: unknown): Uint8Array {
  return encoder.encode(`${JSON.stringify(value)}\n`);
}

function encodeOrdinaryFrame(value: unknown): Uint8Array {
  const bytes = encodeFrame(value);
  if (bytes.byteLength > PROJECT_CONTROL_MAX_FRAME_BYTES) {
    throw controlProtocolFailed("oversized-frame", "frame exceeds 64 KiB");
  }
  return bytes;
}

function asRow(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw controlProtocolFailed("invalid-shape", "frame must be an object");
  }
  return value as Record<string, unknown>;
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertIdentity(row: Record<string, unknown>): void {
  if (row.protocol !== PROJECT_CONTROL_PROTOCOL) {
    throw controlProtocolFailed("invalid-shape", "protocol name is invalid");
  }
  if (row.revision !== PROJECT_CONTROL_REVISION) {
    throw controlProtocolFailed("incompatible-revision", "protocol revision is not supported");
  }
}

function ownSnapshot(value: unknown, label: string): ProjectSnapshotV3 {
  try {
    return decodeProjectSnapshotV3(encodeProjectSnapshotV3(value as ProjectSnapshotV3));
  } catch {
    throw controlProtocolFailed("invalid-shape", `${label} is invalid`);
  }
}

function ownHead(value: unknown, label: string): ProjectAcceptedHeadStatus {
  const row = asRow(value);
  if (
    !exactKeys(row, ["projectId", "seq", "sessionId", "walEpoch"]) ||
    typeof row.sessionId !== "string" ||
    row.sessionId.length === 0 ||
    typeof row.walEpoch !== "string" ||
    row.walEpoch.length === 0 ||
    typeof row.seq !== "number" ||
    !Number.isSafeInteger(row.seq) ||
    row.seq < 0 ||
    typeof row.projectId !== "string" ||
    row.projectId.length === 0
  ) {
    throw controlProtocolFailed("invalid-shape", `${label} is invalid`);
  }
  return Object.freeze({
    sessionId: row.sessionId,
    walEpoch: row.walEpoch,
    seq: row.seq,
    projectId: row.projectId,
  });
}

function ownCandidateKey(value: unknown, label: string): CandidateKeyWire {
  const row = asRow(value);
  if (
    !exactKeys(row, ["derivationFingerprint", "head", "workspace"]) ||
    typeof row.derivationFingerprint !== "string" ||
    row.derivationFingerprint.length === 0
  ) {
    throw controlProtocolFailed("invalid-shape", `${label} is invalid`);
  }
  const workspace = asRow(row.workspace);
  if (
    !exactKeys(workspace, ["attachmentId", "bindingIncarnation", "contentId", "generation"]) ||
    typeof workspace.attachmentId !== "string" ||
    workspace.attachmentId.length === 0 ||
    typeof workspace.bindingIncarnation !== "number" ||
    !Number.isSafeInteger(workspace.bindingIncarnation) ||
    workspace.bindingIncarnation < 0 ||
    typeof workspace.generation !== "number" ||
    !Number.isSafeInteger(workspace.generation) ||
    workspace.generation < 0 ||
    typeof workspace.contentId !== "string" ||
    workspace.contentId.length === 0
  ) {
    throw controlProtocolFailed("invalid-shape", `${label}.workspace is invalid`);
  }
  return Object.freeze({
    workspace: Object.freeze({
      attachmentId: workspace.attachmentId,
      bindingIncarnation: workspace.bindingIncarnation,
      generation: workspace.generation,
      contentId: workspace.contentId,
    }),
    head: ownHead(row.head, `${label}.head`),
    derivationFingerprint: row.derivationFingerprint,
  });
}

/** Copy a candidate identity before it enters a control reply or request. */
export function projectCandidateKeyWireFrom(value: CandidateKeyWire): CandidateKeyWire {
  return ownCandidateKey(value, "candidate key");
}

function ownBindingPhase(value: unknown): ProjectBindingPhase {
  if (
    value === "attaching" ||
    value === "synced" ||
    value === "paused" ||
    value === "deriving" ||
    value === "invalid" ||
    value === "held" ||
    value === "awaiting-confirmation" ||
    value === "awaiting-save" ||
    value === "promoting" ||
    value === "observing" ||
    value === "source-origin-unknown" ||
    value === "ack-required" ||
    value === "detached"
  ) {
    return value;
  }
  throw controlProtocolFailed("invalid-shape", "binding phase is invalid");
}

const DELIVERY_STAGES: ReadonlySet<ProjectAcceptedHeadDeliveryStage> = new Set([
  "source-synchronizing",
  "publication-pending",
  "lifecycle-pending",
  "promotion-pending",
]);

const PATCH_INVOCATION_ID = /^ati1_b3:[0-9a-f]{32}$/u;
const PATCH_UTF8_ENCODER = new TextEncoder();
const PATCH_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const PATCH_HEAD_STRING_UTF8_BYTES = 256;
const PATCH_PROJECT_ID = new RegExp(`^npr2_b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u");

function patchUtf8Bytes(value: string, label: string): number {
  const bytes = PATCH_UTF8_ENCODER.encode(value);
  try {
    if (PATCH_UTF8_DECODER.decode(bytes) !== value) {
      throw new TypeError(`${label} is not exact Unicode scalar text`);
    }
  } catch (error) {
    throw controlProtocolFailed("invalid-shape", `${label} is invalid`, error);
  }
  return bytes.byteLength;
}

function ownPatchHead(value: unknown, label: string): ProjectPatchHeadRefV1 {
  const row = asRow(value);
  if (
    !exactKeys(row, ["sessionId", "walEpoch", "seq", "projectId"]) ||
    typeof row.sessionId !== "string" ||
    row.sessionId.length === 0 ||
    typeof row.walEpoch !== "string" ||
    row.walEpoch.length === 0 ||
    !Number.isSafeInteger(row.seq) ||
    (row.seq as number) < 0 ||
    typeof row.projectId !== "string" ||
    !PATCH_PROJECT_ID.test(row.projectId)
  ) {
    throw controlProtocolFailed("invalid-shape", `${label} is invalid`);
  }
  for (const [field, text] of [
    ["sessionId", row.sessionId],
    ["walEpoch", row.walEpoch],
    ["projectId", row.projectId],
  ] as const) {
    if (patchUtf8Bytes(text, `${label}.${field}`) > PATCH_HEAD_STRING_UTF8_BYTES) {
      throw controlProtocolFailed(
        "invalid-shape",
        `${label}.${field} exceeds its UTF-8 byte bound`,
      );
    }
  }
  return Object.freeze({
    sessionId: row.sessionId,
    walEpoch: row.walEpoch,
    seq: row.seq as number,
    projectId: row.projectId,
  });
}

function ownPatchConfirmationReasons(
  value: unknown,
  label: string,
): readonly [PatchConfirmationReasonV1, ...PatchConfirmationReasonV1[]] {
  if (!Array.isArray(value) || value.length === 0) {
    throw controlProtocolFailed("invalid-shape", `${label} must be non-empty`);
  }
  let previous: Uint8Array | undefined;
  let totalBytes = 2;
  const reasons = Array.from(value, (reason, index): PatchConfirmationReasonV1 => {
    const reasonLabel = `${label}[${index}]`;
    if (typeof reason !== "string" || reason.length === 0) {
      throw controlProtocolFailed("invalid-shape", `${reasonLabel} is invalid`);
    }
    patchUtf8Bytes(reason, reasonLabel);
    const bytes = PATCH_UTF8_ENCODER.encode(reason);
    if (previous !== undefined) {
      let offset = 0;
      while (
        offset < previous.length &&
        offset < bytes.length &&
        previous[offset] === bytes[offset]
      )
        offset++;
      const order =
        offset === Math.min(previous.length, bytes.length)
          ? previous.length - bytes.length
          : previous[offset]! - bytes[offset]!;
      if (order >= 0) {
        throw controlProtocolFailed("invalid-shape", `${label} must be sorted and unique`);
      }
    }
    previous = bytes;
    totalBytes +=
      PATCH_UTF8_ENCODER.encode(JSON.stringify(reason)).byteLength + (index === 0 ? 0 : 1);
    if (totalBytes > PROJECT_CONTROL_MAX_FRAME_BYTES) {
      throw controlProtocolFailed("invalid-shape", `${label} exceeds the control frame byte bound`);
    }
    return reason;
  });
  return Object.freeze(reasons) as unknown as readonly [
    PatchConfirmationReasonV1,
    ...PatchConfirmationReasonV1[],
  ];
}

/** Copy and validate a working-draft confirmation before projecting it on status. */
export function projectAgentWorkingDraftConfirmationStatusFrom(
  value: ProjectAgentWorkingDraftConfirmationStatus,
): ProjectAgentWorkingDraftConfirmationStatus {
  return ownAgentWorkingDraftConfirmationStatus(value);
}

function ownAgentWorkingDraftConfirmationStatus(
  value: unknown,
): ProjectAgentWorkingDraftConfirmationStatus {
  const row = asRow(value);
  if (
    !exactKeys(row, ["kind", "operations"]) ||
    row.kind !== "agent-working-draft" ||
    !Array.isArray(row.operations) ||
    row.operations.length === 0
  ) {
    throw controlProtocolFailed("invalid-shape", "working-draft confirmation status is invalid");
  }
  const operations = row.operations.map((entry) => {
    const operation = asRow(entry);
    if (
      !exactKeys(operation, ["basis", "classification", "operationId"]) ||
      typeof operation.operationId !== "string" ||
      !PATCH_INVOCATION_ID.test(operation.operationId)
    ) {
      throw controlProtocolFailed(
        "invalid-shape",
        "working-draft confirmation operation is invalid",
      );
    }
    const classification = asRow(operation.classification);
    if (!exactKeys(classification, ["reasons"], ["misfits", "renameQuestions", "renames"])) {
      throw controlProtocolFailed(
        "invalid-shape",
        "working-draft confirmation classification is invalid",
      );
    }
    let misfits: readonly HistoryShapeMisfitV1[] | undefined;
    let renameQuestions: readonly HistoryShapeRenameQuestionV1[] | undefined;
    let renames: Readonly<Record<string, HistoryShapeRenameAnswerV1>> | undefined;
    try {
      misfits =
        classification.misfits === undefined
          ? undefined
          : parseHistoryShapeMisfitsV1(classification.misfits);
      renameQuestions =
        classification.renameQuestions === undefined
          ? undefined
          : parseHistoryShapeRenameQuestionsV1(classification.renameQuestions);
      renames =
        classification.renames === undefined
          ? undefined
          : parseHistoryShapeRenameAnswersV1(classification.renames);
    } catch (error) {
      throw controlProtocolFailed(
        "invalid-shape",
        `working-draft confirmation misfits are invalid: ${String(error)}`,
      );
    }
    // Only misfits and rename questions may ask without policy reasons.
    const reasons =
      (misfits !== undefined || renameQuestions !== undefined) &&
      Array.isArray(classification.reasons) &&
      classification.reasons.length === 0
        ? (Object.freeze([]) as readonly PatchConfirmationReasonV1[])
        : ownPatchConfirmationReasons(
            classification.reasons,
            "working-draft confirmation classification.reasons",
          );
    return Object.freeze({
      operationId: operation.operationId as PatchInvocationIdV1,
      basis: ownPatchHead(operation.basis, "working-draft confirmation basis"),
      classification: Object.freeze({
        reasons,
        ...(misfits === undefined ? {} : { misfits }),
        ...(renameQuestions === undefined ? {} : { renameQuestions }),
        ...(renames === undefined ? {} : { renames }),
      }),
    });
  });
  const ids = operations.map((operation) => operation.operationId);
  if (new Set(ids).size !== ids.length) {
    throw controlProtocolFailed("invalid-shape", "working-draft confirmation repeats an operation");
  }
  return Object.freeze({
    kind: "agent-working-draft",
    operations: Object.freeze(
      operations,
    ) as ProjectAgentWorkingDraftConfirmationStatus["operations"],
  });
}

function ownConfirmationStatus(value: unknown): ProjectConfirmationStatus {
  const row = asRow(value);
  if (row.kind === "none" && exactKeys(row, ["kind"])) {
    return Object.freeze({ kind: "none" });
  }
  if (
    row.kind === "required" &&
    exactKeys(row, ["candidateKey", "kind", "patchId"]) &&
    typeof row.patchId === "string" &&
    row.patchId.length > 0
  ) {
    return Object.freeze({
      kind: "required",
      patchId: row.patchId,
      candidateKey: ownCandidateKey(row.candidateKey, "confirmation candidate key"),
    });
  }
  if (row.kind === "agent-working-draft") return ownAgentWorkingDraftConfirmationStatus(row);
  if (row.kind === "database-cleanup" && exactKeys(row, ["kind", "operationId"])) {
    return Object.freeze({
      kind: "database-cleanup",
      operationId: ownCleanupOperationId(row.operationId),
    });
  }
  if (row.kind === "dependency-change" && exactKeys(row, ["kind", "operationId"])) {
    return Object.freeze({
      kind: "dependency-change",
      operationId: ownDependencyChangeId(row.operationId),
    });
  }
  throw controlProtocolFailed("invalid-shape", "confirmation status is invalid");
}

function ownDeliveryStatus(value: unknown): ProjectAcceptedHeadDeliveryStatus {
  const row = asRow(value);
  if (row.kind === "none" && exactKeys(row, ["kind"])) {
    return Object.freeze({ kind: "none" });
  }
  if (
    (row.kind === "pending" || row.kind === "held") &&
    typeof row.stage === "string" &&
    DELIVERY_STAGES.has(row.stage as ProjectAcceptedHeadDeliveryStage)
  ) {
    const acceptedHead = ownHead(row.acceptedHead, "delivery accepted head");
    if (
      row.kind === "pending" &&
      exactKeys(row, ["acceptedHead", "acceptedRecordId", "acceptedRevisionId", "kind", "stage"])
    ) {
      const acceptedRevisionId = ownAcceptedRevisionId(
        row.acceptedRevisionId,
        "delivery acceptedRevisionId",
      );
      if (acceptedRevisionId === undefined)
        throw controlProtocolFailed("invalid-shape", "delivery acceptedRevisionId is required");
      return Object.freeze({
        kind: "pending",
        acceptedRevisionId,
        acceptedRecordId: ownAcceptedRecordId(row.acceptedRecordId, "delivery acceptedRecordId"),
        acceptedHead,
        stage: row.stage as ProjectAcceptedHeadDeliveryStage,
      });
    }
    if (
      row.kind === "held" &&
      exactKeys(row, [
        "acceptedHead",
        "acceptedRecordId",
        "acceptedRevisionId",
        "diagnostic",
        "kind",
        "stage",
      ])
    ) {
      const acceptedRevisionId = ownAcceptedRevisionId(
        row.acceptedRevisionId,
        "delivery acceptedRevisionId",
      );
      if (acceptedRevisionId === undefined)
        throw controlProtocolFailed("invalid-shape", "delivery acceptedRevisionId is required");
      return Object.freeze({
        kind: "held",
        acceptedRevisionId,
        acceptedRecordId: ownAcceptedRecordId(row.acceptedRecordId, "delivery acceptedRecordId"),
        acceptedHead,
        stage: row.stage as ProjectAcceptedHeadDeliveryStage,
        diagnostic: ownDiagnostic(row.diagnostic, "delivery diagnostic"),
      });
    }
  }
  if (
    row.kind === "served" &&
    exactKeys(row, ["acceptedHead", "acceptedRecordId", "acceptedRevisionId", "kind"])
  ) {
    const acceptedRevisionId = ownAcceptedRevisionId(
      row.acceptedRevisionId,
      "delivery acceptedRevisionId",
    );
    if (acceptedRevisionId === undefined)
      throw controlProtocolFailed("invalid-shape", "delivery acceptedRevisionId is required");
    return Object.freeze({
      kind: "served",
      acceptedRevisionId,
      acceptedRecordId: ownAcceptedRecordId(row.acceptedRecordId, "delivery acceptedRecordId"),
      acceptedHead: ownHead(row.acceptedHead, "delivery accepted head"),
    });
  }
  throw controlProtocolFailed("invalid-shape", "delivery status is invalid");
}

function ownConfirmationOutcome(value: unknown): ProjectControlConfirmationOutcome {
  const row = asRow(value);
  if (row.kind === "database-cleanup" && exactKeys(row, ["kind", "result"])) {
    return Object.freeze({
      kind: "database-cleanup",
      result: ownCleanupWire(ownDatabaseCleanupResultV1, row.result),
    });
  }
  if (row.kind === "dependency-change" && exactKeys(row, ["kind", "result"])) {
    return Object.freeze({
      kind: "dependency-change",
      result: ownDependencyChangeWire(row.result),
    });
  }
  if (
    (row.kind === "stale" ||
      row.kind === "unavailable" ||
      row.kind === "confirmation-required" ||
      row.kind === "rejected" ||
      row.kind === "refused" ||
      row.kind === "reconciling") &&
    exactKeys(row, ["kind"])
  ) {
    return Object.freeze({ kind: row.kind });
  }
  if (
    (row.kind === "confirmation-required" || row.kind === "refused") &&
    exactKeys(row, ["diagnostics", "kind"]) &&
    Array.isArray(row.diagnostics) &&
    row.diagnostics.length > 0 &&
    row.diagnostics.length <= 8
  ) {
    return Object.freeze({
      kind: row.kind,
      diagnostics: Object.freeze(
        row.diagnostics.map((diagnostic, index) =>
          ownDiagnostic(diagnostic, `confirmation outcome diagnostics[${index}]`),
        ),
      ),
    });
  }
  if (row.kind === "accepted" && exactKeys(row, ["acceptedHead", "kind"])) {
    return Object.freeze({
      kind: "accepted",
      acceptedHead: ownHead(row.acceptedHead, "confirmation accepted head"),
    });
  }
  throw controlProtocolFailed("invalid-shape", "confirmation outcome is invalid");
}

function ownDiagnostic(value: unknown, label: string): ProjectInspectDiagnostic {
  const row = asRow(value);
  if (
    (!exactKeys(row, ["code", "fault", "message"]) &&
      !exactKeys(row, ["code", "fault", "message", "repair"])) ||
    typeof row.code !== "string" ||
    row.code.length === 0 ||
    (row.fault !== "user" && row.fault !== "system") ||
    typeof row.message !== "string"
  ) {
    throw controlProtocolFailed("invalid-shape", `${label} is invalid`);
  }
  let repair: ProjectInspectDiagnostic["repair"];
  if (row.repair !== undefined) {
    const candidate = asRow(row.repair);
    if (
      !exactKeys(candidate, ["id", "params"]) ||
      typeof candidate.id !== "string" ||
      candidate.id.length === 0
    ) {
      throw controlProtocolFailed("invalid-shape", `${label} repair is invalid`);
    }
    const params = asRow(candidate.params);
    const owned: Record<string, ProjectInspectRepairParam> = {};
    for (const [key, entry] of Object.entries(params)) {
      const projected = ownInspectRepairParam(entry);
      if (!projected.ok) {
        throw controlProtocolFailed("invalid-shape", `${label} repair params are invalid`);
      }
      owned[key] = projected.value;
    }
    repair = Object.freeze({ id: candidate.id, params: Object.freeze(owned) });
  }
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    message: row.message,
    ...(repair === undefined ? {} : { repair }),
  });
}

function ownSessionStatus(value: unknown): ProjectSessionStatus {
  const row = asRow(value);
  if (row.kind === "none" && exactKeys(row, ["kind"])) return Object.freeze({ kind: "none" });
  if (row.kind === "needs-bootstrap" && exactKeys(row, ["kind"])) {
    return Object.freeze({ kind: "needs-bootstrap" });
  }
  if (row.kind === "accepted" && exactKeys(row, ["head", "kind"])) {
    return Object.freeze({ kind: "accepted", head: ownHead(row.head, "accepted head") });
  }
  throw controlProtocolFailed("invalid-shape", "session status is invalid");
}

function ownSavedStatus(value: unknown): ProjectSavedStatus {
  const row = asRow(value);
  if (row.kind === "absent" && exactKeys(row, ["kind"])) return Object.freeze({ kind: "absent" });
  if (
    row.kind === "unavailable" &&
    exactKeys(row, ["kind", "reason"]) &&
    (row.reason === "service-stopped" || row.reason === "not-observed")
  ) {
    return Object.freeze({ kind: "unavailable", reason: row.reason });
  }
  if (row.kind === "captured" && exactKeys(row, ["kind", "revision"])) {
    const revision = asRow(row.revision);
    if (
      !exactKeys(revision, ["attachmentId", "bindingIncarnation", "contentId", "generation"]) ||
      typeof revision.attachmentId !== "string" ||
      revision.attachmentId.length === 0 ||
      typeof revision.bindingIncarnation !== "number" ||
      !Number.isSafeInteger(revision.bindingIncarnation) ||
      revision.bindingIncarnation < 0 ||
      typeof revision.generation !== "number" ||
      !Number.isSafeInteger(revision.generation) ||
      revision.generation < 0 ||
      typeof revision.contentId !== "string" ||
      revision.contentId.length === 0
    ) {
      throw controlProtocolFailed("invalid-shape", "saved revision is invalid");
    }
    return Object.freeze({
      kind: "captured",
      revision: Object.freeze({
        attachmentId: revision.attachmentId,
        bindingIncarnation: revision.bindingIncarnation,
        generation: revision.generation,
        contentId: revision.contentId,
      }),
    });
  }
  throw controlProtocolFailed("invalid-shape", "saved status is invalid");
}

function ownAcknowledgement(value: unknown): ProjectAcknowledgementPresence {
  const row = asRow(value);
  if (row.kind === "absent" && exactKeys(row, ["kind"])) return Object.freeze({ kind: "absent" });
  if (row.kind === "present" && exactKeys(row, ["acknowledgement", "kind"])) {
    const acknowledgement = asRow(row.acknowledgement);
    if (
      !exactKeys(acknowledgement, [
        "attachmentId",
        "contentId",
        "generation",
        "head",
        "sourceCount",
      ]) ||
      typeof acknowledgement.attachmentId !== "string" ||
      acknowledgement.attachmentId.length === 0 ||
      typeof acknowledgement.generation !== "number" ||
      !Number.isSafeInteger(acknowledgement.generation) ||
      acknowledgement.generation < 0 ||
      typeof acknowledgement.contentId !== "string" ||
      acknowledgement.contentId.length === 0 ||
      typeof acknowledgement.sourceCount !== "number" ||
      !Number.isSafeInteger(acknowledgement.sourceCount) ||
      acknowledgement.sourceCount < 0
    ) {
      throw controlProtocolFailed("invalid-shape", "acknowledgement status is invalid");
    }
    return Object.freeze({
      kind: "present",
      acknowledgement: Object.freeze({
        attachmentId: acknowledgement.attachmentId,
        generation: acknowledgement.generation,
        contentId: acknowledgement.contentId,
        head: ownHead(acknowledgement.head, "acknowledgement head"),
        sourceCount: acknowledgement.sourceCount,
      }),
    });
  }
  throw controlProtocolFailed("invalid-shape", "acknowledgement status is invalid");
}

function ownSourceSynchronization(value: unknown): ProjectSourceSynchronizationStatus {
  const row = asRow(value);
  if (row.kind === "none" && exactKeys(row, ["kind"])) return Object.freeze({ kind: "none" });
  if (row.kind === "not-applicable" && exactKeys(row, ["kind"]))
    return Object.freeze({ kind: "not-applicable" });
  if (row.kind === "held" && exactKeys(row, ["acceptedHead", "kind"])) {
    return Object.freeze({
      kind: "held",
      acceptedHead: ownHead(row.acceptedHead, "source accepted head"),
    });
  }
  if (
    row.kind === "synchronized" &&
    exactKeys(row, ["acceptedHead", "contentId", "generation", "kind", "sourceCount"]) &&
    typeof row.generation === "number" &&
    Number.isSafeInteger(row.generation) &&
    row.generation >= 0 &&
    typeof row.contentId === "string" &&
    row.contentId.length > 0 &&
    typeof row.sourceCount === "number" &&
    Number.isSafeInteger(row.sourceCount) &&
    row.sourceCount >= 0
  ) {
    return Object.freeze({
      kind: "synchronized",
      acceptedHead: ownHead(row.acceptedHead, "source accepted head"),
      generation: row.generation,
      contentId: row.contentId,
      sourceCount: row.sourceCount,
    });
  }
  throw controlProtocolFailed("invalid-shape", "source synchronization status is invalid");
}

function ownApplicationStatus(value: unknown): ProjectApplicationStatus {
  const row = asRow(value);
  if (row.kind === "none" && exactKeys(row, ["kind"])) return Object.freeze({ kind: "none" });
  if (
    row.kind === "unavailable" &&
    exactKeys(row, ["kind", "reason"]) &&
    (row.reason === "not-composed" || row.reason === "authority-failed")
  ) {
    return Object.freeze({ kind: "unavailable", reason: row.reason });
  }
  if (
    row.kind === "inactive" &&
    exactKeys(row, ["kind", "lifecycleGeneration", "lifecycleState"]) &&
    (row.lifecycleState === "absent" ||
      row.lifecycleState === "stopped" ||
      row.lifecycleState === "service-stopped") &&
    typeof row.lifecycleGeneration === "number" &&
    Number.isSafeInteger(row.lifecycleGeneration) &&
    row.lifecycleGeneration >= 0
  ) {
    return Object.freeze({
      kind: "inactive",
      lifecycleState: row.lifecycleState,
      lifecycleGeneration: row.lifecycleGeneration,
    });
  }
  if (
    row.kind === "active" &&
    exactKeys(row, [
      "acceptedHead",
      "acceptedRecordId",
      "acceptedRevisionId",
      "endpoint",
      "kind",
      "lifecycleGeneration",
      "manifestDigest",
      "publicationRef",
      "versionId",
    ])
  ) {
    const acceptedRevisionId = ownAcceptedRevisionId(
      row.acceptedRevisionId,
      "application acceptedRevisionId",
    );
    const acceptedRecordId = ownAcceptedRecordId(
      row.acceptedRecordId,
      "application acceptedRecordId",
    );
    const endpoint = asRow(row.endpoint);
    if (
      !exactKeys(endpoint, ["host", "port"]) ||
      endpoint.host !== "127.0.0.1" ||
      typeof endpoint.port !== "number" ||
      !Number.isInteger(endpoint.port) ||
      endpoint.port < 1 ||
      endpoint.port > 65_535 ||
      typeof row.lifecycleGeneration !== "number" ||
      !Number.isSafeInteger(row.lifecycleGeneration) ||
      row.lifecycleGeneration < 1 ||
      acceptedRevisionId === undefined ||
      acceptedRecordId === undefined ||
      typeof row.publicationRef !== "string" ||
      typeof row.versionId !== "string" ||
      typeof row.manifestDigest !== "string"
    ) {
      throw controlProtocolFailed("invalid-shape", "active application identity is invalid");
    }
    let publicationRef: ProjectPublicationRef;
    let versionId: ProjectVersionId;
    let manifestDigest: ProjectContentDigest;
    try {
      publicationRef = ownProjectPublicationRef(row.publicationRef);
      versionId = ownProjectVersionId(row.versionId);
      manifestDigest = ownProjectContentDigest(row.manifestDigest, "manifestDigest");
    } catch {
      throw controlProtocolFailed("invalid-shape", "active application identity is invalid");
    }
    return Object.freeze({
      kind: "active",
      acceptedRevisionId,
      acceptedRecordId,
      acceptedHead: ownHead(row.acceptedHead, "application accepted head"),
      publicationRef,
      versionId,
      lifecycleGeneration: row.lifecycleGeneration,
      manifestDigest,
      endpoint: Object.freeze({ host: "127.0.0.1" as const, port: endpoint.port }),
    });
  }
  throw controlProtocolFailed("invalid-shape", "application status is invalid");
}

function ownPromotionStatus(value: unknown): ProjectPromotionStatus {
  const row = asRow(value);
  if (row.kind === "none" && exactKeys(row, ["kind"])) return Object.freeze({ kind: "none" });
  if (
    row.kind === "unavailable" &&
    exactKeys(row, ["kind", "reason"]) &&
    (row.reason === "not-composed" || row.reason === "authority-failed")
  ) {
    return Object.freeze({ kind: "unavailable", reason: row.reason });
  }
  if (
    row.kind === "served" &&
    exactKeys(row, [
      "acceptedHead",
      "acceptedRecordId",
      "acceptedRevisionId",
      "availability",
      "clientImageId",
      "kind",
      "promotionCursor",
      "publicationRef",
      "versionId",
    ])
  ) {
    const acceptedRevisionId = ownAcceptedRevisionId(
      row.acceptedRevisionId,
      "promotion acceptedRevisionId",
    );
    const acceptedRecordId = ownAcceptedRecordId(
      row.acceptedRecordId,
      "promotion acceptedRecordId",
    );
    const cursor = asRow(row.promotionCursor);
    if (
      (row.availability !== "active" && row.availability !== "durable-prior") ||
      !exactKeys(cursor, ["epoch", "seq"]) ||
      typeof cursor.epoch !== "string" ||
      cursor.epoch.length === 0 ||
      typeof cursor.seq !== "number" ||
      !Number.isSafeInteger(cursor.seq) ||
      cursor.seq < 0 ||
      acceptedRevisionId === undefined ||
      acceptedRecordId === undefined ||
      typeof row.publicationRef !== "string" ||
      typeof row.versionId !== "string"
    ) {
      throw controlProtocolFailed("invalid-shape", "served promotion identity is invalid");
    }
    let publicationRef: ProjectPublicationRef;
    let versionId: ProjectVersionId;
    let clientImageId: ProjectContentDigest;
    try {
      publicationRef = ownProjectPublicationRef(row.publicationRef);
      versionId = ownProjectVersionId(row.versionId);
      clientImageId = ownProjectContentDigest(row.clientImageId);
    } catch {
      throw controlProtocolFailed("invalid-shape", "served promotion identity is invalid");
    }
    return Object.freeze({
      kind: "served",
      availability: row.availability,
      acceptedRevisionId,
      acceptedRecordId,
      acceptedHead: ownHead(row.acceptedHead, "promotion accepted head"),
      promotionCursor: Object.freeze({ epoch: cursor.epoch, seq: cursor.seq }),
      publicationRef,
      versionId,
      clientImageId,
    });
  }
  throw controlProtocolFailed("invalid-shape", "promotion status is invalid");
}

function ownAgentStatus(value: unknown): ProjectAgentStatus {
  const row = asRow(value);
  if (row.kind === "none" && exactKeys(row, ["kind"])) return Object.freeze({ kind: "none" });
  const presets = row.kind === "attached" ? asRow(row.presets) : undefined;
  const presetCounts = presets === undefined ? [] : Object.entries(presets);
  if (
    row.kind === "attached" &&
    exactKeys(row, ["attachmentIds", "count", "kind", "presets"]) &&
    Number.isSafeInteger(row.count) &&
    Number(row.count) > 0 &&
    presetCounts.every(
      ([preset, count]) =>
        (CONVERSATION_PRESETS as readonly string[]).includes(preset) &&
        Number.isSafeInteger(count) &&
        Number(count) > 0,
    ) &&
    presetCounts.reduce((sum, [, count]) => sum + Number(count), 0) === row.count &&
    Array.isArray(row.attachmentIds) &&
    row.attachmentIds.length > 0 &&
    row.attachmentIds.length <= 32 &&
    row.attachmentIds.length <= Number(row.count) &&
    row.attachmentIds.every(
      (id: unknown) => typeof id === "string" && /^paa1_[0-9a-f]{32}$/.test(id),
    ) &&
    new Set(row.attachmentIds).size === row.attachmentIds.length
  ) {
    return Object.freeze({
      kind: "attached",
      count: Number(row.count),
      presets: Object.freeze(Object.fromEntries(presetCounts)) as Partial<
        Record<ConversationPresetId, number>
      >,
      attachmentIds: Object.freeze([...row.attachmentIds]) as readonly string[],
    });
  }
  throw controlProtocolFailed("invalid-shape", "agent status is invalid");
}

function ownConfigurationStatus(value: unknown): ProjectConfigurationStatus {
  const row = asRow(value);
  if (
    (row.state === "current" || row.state === "invalid") &&
    exactKeys(row, ["activeDigest", "state"]) &&
    typeof row.activeDigest === "string"
  ) {
    try {
      return Object.freeze({
        state: row.state,
        activeDigest: ownConfigurationDigest(row.activeDigest),
      });
    } catch {
      throw controlProtocolFailed("invalid-shape", "configuration status digest is invalid");
    }
  }
  if (
    row.state === "restart-required" &&
    exactKeys(row, ["activeDigest", "observedDigest", "state"]) &&
    typeof row.activeDigest === "string" &&
    typeof row.observedDigest === "string"
  ) {
    let activeDigest: KarstConfigurationDigest;
    let observedDigest: KarstConfigurationDigest;
    try {
      activeDigest = ownConfigurationDigest(row.activeDigest);
      observedDigest = ownConfigurationDigest(row.observedDigest);
    } catch {
      throw controlProtocolFailed("invalid-shape", "configuration status digest is invalid");
    }
    if (activeDigest === observedDigest) {
      throw controlProtocolFailed(
        "invalid-shape",
        "restart-required configuration digests must differ",
      );
    }
    return Object.freeze({ state: "restart-required", activeDigest, observedDigest });
  }
  throw controlProtocolFailed("invalid-shape", "configuration status is invalid");
}

const COST_OUTCOMES: ReadonlySet<ProjectBindingCostOutcome> = new Set([
  "success",
  "unchanged",
  "cancelled",
  "obsolete",
  "reproducible-failure",
  "transient-failure",
  "held",
  "rejected",
  "accepted",
  "failed",
]);

function nonnegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function finiteDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function ownBaselineCost(value: unknown): ProjectBindingBaselineCost | null {
  if (value === null) return null;
  const row = asRow(value);
  if (!exactKeys(row, ["capture", "derivation", "revision"]) || row.revision !== 1) {
    throw controlProtocolFailed("invalid-shape", "baseline cost is invalid");
  }
  const capture =
    row.capture === null
      ? null
      : (() => {
          const candidate = asRow(row.capture);
          if (
            !exactKeys(candidate, [
              "bytesEnumerated",
              "bytesHashed",
              "bytesRead",
              "durationMs",
              "filesEnumerated",
              "filesHashed",
              "filesRead",
              "fullCapture",
              "kind",
              "operation",
              "outcome",
            ]) ||
            candidate.kind !== "capture" ||
            candidate.fullCapture !== true ||
            (candidate.operation !== "capture" && candidate.operation !== "observation") ||
            typeof candidate.outcome !== "string" ||
            !COST_OUTCOMES.has(candidate.outcome as ProjectBindingCostOutcome) ||
            !nonnegativeSafeInteger(candidate.filesEnumerated) ||
            !nonnegativeSafeInteger(candidate.bytesEnumerated) ||
            !nonnegativeSafeInteger(candidate.filesRead) ||
            !nonnegativeSafeInteger(candidate.bytesRead) ||
            !nonnegativeSafeInteger(candidate.filesHashed) ||
            !nonnegativeSafeInteger(candidate.bytesHashed) ||
            !finiteDuration(candidate.durationMs)
          ) {
            throw controlProtocolFailed("invalid-shape", "baseline capture cost is invalid");
          }
          return Object.freeze({
            kind: "capture" as const,
            fullCapture: true as const,
            filesEnumerated: candidate.filesEnumerated,
            bytesEnumerated: candidate.bytesEnumerated,
            filesRead: candidate.filesRead,
            bytesRead: candidate.bytesRead,
            filesHashed: candidate.filesHashed,
            bytesHashed: candidate.bytesHashed,
            operation: candidate.operation,
            durationMs: candidate.durationMs,
            outcome: candidate.outcome as ProjectBindingCostOutcome,
          });
        })();
  const derivation =
    row.derivation === null
      ? null
      : (() => {
          const candidate = asRow(row.derivation);
          if (
            !exactKeys(candidate, [
              "durationMs",
              "filesNormalized",
              "filesParsed",
              "filesReconciled",
              "fullDerivation",
              "kind",
              "outcome",
            ]) ||
            candidate.kind !== "derivation" ||
            candidate.fullDerivation !== true ||
            typeof candidate.outcome !== "string" ||
            !COST_OUTCOMES.has(candidate.outcome as ProjectBindingCostOutcome) ||
            !nonnegativeSafeInteger(candidate.filesParsed) ||
            !nonnegativeSafeInteger(candidate.filesNormalized) ||
            !nonnegativeSafeInteger(candidate.filesReconciled) ||
            !finiteDuration(candidate.durationMs)
          ) {
            throw controlProtocolFailed("invalid-shape", "baseline derivation cost is invalid");
          }
          return Object.freeze({
            kind: "derivation" as const,
            fullDerivation: true as const,
            filesParsed: candidate.filesParsed,
            filesNormalized: candidate.filesNormalized,
            filesReconciled: candidate.filesReconciled,
            durationMs: candidate.durationMs,
            outcome: candidate.outcome as ProjectBindingCostOutcome,
          });
        })();
  return Object.freeze({ revision: 1, capture, derivation });
}

function ownDiagnostics(value: unknown): readonly ProjectInspectDiagnostic[] {
  if (!Array.isArray(value))
    throw controlProtocolFailed("invalid-shape", "diagnostics must be an array");
  return Object.freeze(
    value.map((entry, index) => {
      const row = asRow(entry);
      if (
        (!exactKeys(row, ["code", "fault", "message"]) &&
          !exactKeys(row, ["code", "fault", "message", "repair"])) ||
        typeof row.code !== "string" ||
        row.code.length === 0 ||
        (row.fault !== "user" && row.fault !== "system") ||
        typeof row.message !== "string"
      ) {
        throw controlProtocolFailed("invalid-shape", `diagnostic ${index} is invalid`);
      }
      let repair: ProjectInspectDiagnostic["repair"];
      if (row.repair !== undefined) {
        const candidate = asRow(row.repair);
        if (
          !exactKeys(candidate, ["id", "params"]) ||
          typeof candidate.id !== "string" ||
          candidate.id.length === 0
        ) {
          throw controlProtocolFailed("invalid-shape", `diagnostic ${index} repair is invalid`);
        }
        const params = asRow(candidate.params);
        const owned: Record<string, ProjectInspectRepairParam> = {};
        for (const [key, entry] of Object.entries(params)) {
          const projected = ownInspectRepairParam(entry);
          if (!projected.ok) {
            throw controlProtocolFailed(
              "invalid-shape",
              `diagnostic ${index} repair params are invalid`,
            );
          }
          owned[key] = projected.value;
        }
        repair = Object.freeze({
          id: candidate.id,
          params: Object.freeze(owned),
        });
      }
      return Object.freeze({
        code: row.code,
        fault: row.fault,
        message: row.message,
        ...(repair === undefined ? {} : { repair }),
      });
    }),
  );
}

function ownStatus(value: unknown): ProjectControlStatus {
  const row = asRow(value);
  if (
    !exactKeys(
      row,
      [
        "acknowledgement",
        "agent",
        "application",
        "baselineCost",
        "bindingPhase",
        "bindingMode",
        "confirmation",
        "configuration",
        "correspondence",
        "data",
        "delivery",
        "diagnostics",
        "project",
        "promotion",
        "saved",
        "session",
        "sourceSynchronization",
        "statusRevision",
      ],
      ["viewing"],
    )
  ) {
    throw controlProtocolFailed("invalid-shape", "control status keys are invalid");
  }
  if (
    row.statusRevision !== PROJECT_CONTROL_STATUS_REVISION ||
    row.project !== "ready" ||
    (row.correspondence !== "unattached" &&
      row.correspondence !== "synchronized" &&
      row.correspondence !== "held" &&
      row.correspondence !== "mismatch") ||
    (row.bindingMode !== "unattached" &&
      row.bindingMode !== "bootstrap" &&
      row.bindingMode !== "filesystem-writer" &&
      row.bindingMode !== "idle-hold" &&
      row.bindingMode !== "agent-writer")
  ) {
    throw controlProtocolFailed("invalid-shape", "control status is invalid");
  }
  const data = asRow(row.data);
  const database = asRow(data.database);
  if (
    !exactKeys(data, ["database", "cleanup"]) ||
    !exactKeys(database, ["kind", "state"]) ||
    (database.kind !== "pglite" &&
      database.kind !== "postgres-managed" &&
      database.kind !== "sqlite") ||
    (database.state !== "configured-not-started" &&
      database.state !== "preparing" &&
      database.state !== "running" &&
      database.state !== "stopped")
  ) {
    throw controlProtocolFailed("invalid-shape", "database status is invalid");
  }
  return Object.freeze({
    statusRevision: PROJECT_CONTROL_STATUS_REVISION,
    project: "ready",
    data: Object.freeze({
      cleanup: ownCleanupWire(ownDatabaseCleanupStatusV1, data.cleanup),
      database: Object.freeze({
        kind: database.kind as "pglite" | "postgres-managed" | "sqlite",
        state: database.state as "configured-not-started" | "preparing" | "running" | "stopped",
      }),
    }),
    configuration: ownConfigurationStatus(row.configuration),
    session: ownSessionStatus(row.session),
    saved: ownSavedStatus(row.saved),
    acknowledgement: ownAcknowledgement(row.acknowledgement),
    sourceSynchronization: ownSourceSynchronization(row.sourceSynchronization),
    correspondence: row.correspondence,
    bindingMode: row.bindingMode,
    bindingPhase: ownBindingPhase(row.bindingPhase),
    confirmation: ownConfirmationStatus(row.confirmation),
    delivery: ownDeliveryStatus(row.delivery),
    baselineCost: ownBaselineCost(row.baselineCost),
    application: ownApplicationStatus(row.application),
    promotion: ownPromotionStatus(row.promotion),
    agent: ownAgentStatus(row.agent),
    diagnostics: ownDiagnostics(row.diagnostics),
    ...(row.viewing === undefined ? {} : { viewing: ownViewingStatus(row.viewing) }),
  });
}

function ownViewingStatus(value: unknown): ProjectViewingStatus {
  const row = asRow(value);
  if (!exactKeys(row, ["selection", "activation"])) {
    throw controlProtocolFailed("invalid-shape", "viewing status is invalid");
  }
  let selection: ProjectViewSelectionV1;
  try {
    selection = parseProjectViewSelectionV1(row.selection);
  } catch (error) {
    throw controlProtocolFailed("invalid-shape", "viewing selection is invalid", error);
  }
  if (row.activation === null) return Object.freeze({ selection, activation: null });
  const activation = asRow(row.activation);
  if (activation.kind === "active" && exactKeys(activation, ["kind"])) {
    return Object.freeze({ selection, activation: Object.freeze({ kind: "active" }) });
  }
  if (
    activation.kind === "held" &&
    exactKeys(activation, ["kind", "reason", "detail"]) &&
    typeof activation.reason === "string" &&
    typeof activation.detail === "string"
  ) {
    return Object.freeze({
      selection,
      activation: Object.freeze({
        kind: "held",
        reason: activation.reason,
        detail: activation.detail,
      }),
    });
  }
  throw controlProtocolFailed("invalid-shape", "viewing activation is invalid");
}

const SHA256_DIGEST = /^sha256:[0-9a-f]{64}$/u;
const CONFIGURATION_DIGEST = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`, "u");
const CONFIGURATION_IDENTITY = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

function ownConfigurationDigest(value: unknown): KarstConfigurationDigest {
  if (typeof value !== "string" || !CONFIGURATION_DIGEST.test(value)) {
    throw new TypeError("configuration digest is invalid");
  }
  return value as KarstConfigurationDigest;
}

function ownJsonValue(value: unknown, label: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry) => ownJsonValue(entry, label)));
  }
  if (typeof value === "object") {
    const owned: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      owned[key] = ownJsonValue(entry, label);
    }
    return Object.freeze(owned);
  }
  throw controlProtocolFailed("invalid-shape", `${label} is not JSON data`);
}

/**
 * The attachment manifest on the wire: each distinct output schema once and each tool naming
 * its schema by index (`outputSchemaRef`). Most mutation tools share one result schema; written
 * out per tool, the semantic composition's grant reached the 1 MiB attachment reply bound.
 */
function wireManifest(manifest: ProjectAgentToolManifest): object {
  const outputSchemas: object[] = [];
  const indexByJson = new Map<string, number>();
  const tools = manifest.tools.map(({ outputSchema, ...tool }) => {
    if (outputSchema === undefined) return tool;
    const json = JSON.stringify(outputSchema);
    let index = indexByJson.get(json);
    if (index === undefined) {
      index = outputSchemas.push(outputSchema) - 1;
      indexByJson.set(json, index);
    }
    return { ...tool, outputSchemaRef: index };
  });
  return { tools, outputSchemas };
}

/** An attachment reply with its manifest in {@link wireManifest} form; other replies unchanged. */
function wireReply(reply: ProjectControlReply): unknown {
  if (!reply.ok || reply.result.kind !== "attachment") return reply;
  const { attachment } = reply.result;
  return {
    ...reply,
    result: {
      ...reply.result,
      attachment: { ...attachment, manifest: wireManifest(attachment.manifest) },
    },
  };
}

/** Decodes {@link wireManifest}: every reference names a listed schema and every schema is named. */
function ownManifest(value: unknown): ProjectAgentToolManifest {
  const row = asRow(value);
  if (
    !exactKeys(row, ["outputSchemas", "tools"]) ||
    !Array.isArray(row.tools) ||
    row.tools.length === 0 ||
    !Array.isArray(row.outputSchemas)
  ) {
    throw controlProtocolFailed("invalid-shape", "attachment manifest is invalid");
  }
  const outputSchemas = row.outputSchemas.map((schema: unknown, index) => {
    if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
      throw controlProtocolFailed(
        "invalid-shape",
        `attachment manifest output schema ${index} is invalid`,
      );
    }
    return ownJsonValue(schema, "attachment manifest output schema") as object;
  });
  const referenced = new Set<number>();
  let previousName: string | undefined;
  const tools = row.tools.map((value, index): ProjectAgentToolSpec => {
    const tool = asRow(value);
    if (
      !exactKeys(
        tool,
        Object.hasOwn(tool, "privateBridgeMetadata")
          ? [
              "description",
              "inputSchema",
              "name",
              "privateBridgeMetadata",
              ...(Object.hasOwn(tool, "outputSchemaRef") ? ["outputSchemaRef"] : []),
            ]
          : [
              "description",
              "inputSchema",
              "name",
              ...(Object.hasOwn(tool, "outputSchemaRef") ? ["outputSchemaRef"] : []),
            ],
      ) ||
      typeof tool.name !== "string" ||
      tool.name.length === 0 ||
      typeof tool.description !== "string" ||
      tool.description.length === 0 ||
      tool.inputSchema === null ||
      typeof tool.inputSchema !== "object" ||
      Array.isArray(tool.inputSchema) ||
      (tool.outputSchemaRef !== undefined &&
        (!Number.isSafeInteger(tool.outputSchemaRef) ||
          (tool.outputSchemaRef as number) < 0 ||
          (tool.outputSchemaRef as number) >= outputSchemas.length)) ||
      (tool.privateBridgeMetadata !== undefined &&
        (tool.privateBridgeMetadata === null ||
          typeof tool.privateBridgeMetadata !== "object" ||
          Array.isArray(tool.privateBridgeMetadata))) ||
      (previousName !== undefined && previousName >= tool.name)
    ) {
      throw controlProtocolFailed("invalid-shape", `attachment manifest tool ${index} is invalid`);
    }
    previousName = tool.name;
    if (tool.outputSchemaRef !== undefined) referenced.add(tool.outputSchemaRef as number);
    return Object.freeze({
      name: tool.name,
      description: tool.description,
      inputSchema: ownJsonValue(tool.inputSchema, "attachment manifest input schema") as object,
      ...(tool.outputSchemaRef === undefined
        ? {}
        : {
            outputSchema: outputSchemas[tool.outputSchemaRef as number]!,
          }),
      ...(tool.privateBridgeMetadata === undefined
        ? {}
        : {
            privateBridgeMetadata: ownJsonValue(
              tool.privateBridgeMetadata,
              "attachment manifest private bridge metadata",
            ) as Readonly<Record<string, unknown>>,
          }),
    });
  });
  if (referenced.size !== outputSchemas.length) {
    throw controlProtocolFailed(
      "invalid-shape",
      "attachment manifest lists an unreferenced output schema",
    );
  }
  return Object.freeze({ tools: Object.freeze(tools) });
}

function ownProtocolIds(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw controlProtocolFailed("invalid-shape", "attachment protocolIds are invalid");
  }
  let previous: string | undefined;
  const ids = value.map((id) => {
    if (
      typeof id !== "string" ||
      !CONFIGURATION_IDENTITY.test(id) ||
      (previous !== undefined && previous >= id)
    ) {
      throw controlProtocolFailed("invalid-shape", "attachment protocolIds are not canonical");
    }
    previous = id;
    return id;
  });
  return Object.freeze(ids);
}

function ownPromptSections(
  value: unknown,
  prompt: string,
): ProjectAgentAttachmentGrant["promptSections"] {
  if (!Array.isArray(value) || value.length === 0) {
    throw controlProtocolFailed("invalid-shape", "attachment prompt sections are invalid");
  }
  const ids = new Set<string>();
  let total = 0;
  const sections = value.map((item) => {
    const row = asRow(item);
    if (
      !exactKeys(row, ["byteLength", "id"]) ||
      typeof row.id !== "string" ||
      row.id.length === 0 ||
      ids.has(row.id) ||
      typeof row.byteLength !== "number" ||
      !Number.isSafeInteger(row.byteLength) ||
      row.byteLength < 0
    ) {
      throw controlProtocolFailed("invalid-shape", "attachment prompt sections are invalid");
    }
    ids.add(row.id);
    total += row.byteLength;
    if (!Number.isSafeInteger(total)) {
      throw controlProtocolFailed("invalid-shape", "attachment prompt section total is invalid");
    }
    return Object.freeze({ id: row.id, byteLength: row.byteLength });
  });
  if (total !== encoder.encode(prompt).byteLength) {
    throw controlProtocolFailed(
      "invalid-shape",
      "attachment prompt sections do not measure the prompt",
    );
  }
  return Object.freeze(sections);
}

function ownAttachment(value: unknown): ProjectAgentAttachmentGrant {
  const row = asRow(value);
  if (
    !exactKeys(row, [
      "acceptedHead",
      "agentNetwork",
      "attachmentId",
      "credential",
      "instructionSet",
      "manifest",
      "manifestDigest",
      "prompt",
      "promptDigest",
      "promptSections",
      "protocolIds",
      "snapshot",
    ]) ||
    typeof row.attachmentId !== "string" ||
    row.attachmentId.length === 0 ||
    typeof row.credential !== "string" ||
    row.credential.length === 0 ||
    !Array.isArray(row.instructionSet) ||
    !row.instructionSet.every(
      (id: unknown) => typeof id === "string" && CONFIGURATION_IDENTITY.test(id),
    ) ||
    (row.agentNetwork !== "full" && row.agentNetwork !== "allowlist") ||
    typeof row.manifestDigest !== "string" ||
    !SHA256_DIGEST.test(row.manifestDigest) ||
    typeof row.prompt !== "string" ||
    row.prompt.length === 0 ||
    typeof row.promptDigest !== "string" ||
    !SHA256_DIGEST.test(row.promptDigest)
  ) {
    throw controlProtocolFailed("invalid-shape", "attachment grant is invalid");
  }
  const acceptedHead = ownHead(row.acceptedHead, "attachment accepted head");
  const protocolIds = ownProtocolIds(row.protocolIds);
  const manifest = ownManifest(row.manifest);
  const snapshot = ownSnapshot(row.snapshot, "attachment snapshot");
  const promptSections = ownPromptSections(row.promptSections, row.prompt as string);
  if (
    snapshot.head.sessionId !== acceptedHead.sessionId ||
    snapshot.head.walEpoch !== acceptedHead.walEpoch ||
    snapshot.head.seq !== acceptedHead.seq ||
    digestAgentToolManifest(manifest) !== row.manifestDigest ||
    digestAgentPromptBytes(row.prompt) !== row.promptDigest
  ) {
    throw controlProtocolFailed("invalid-shape", "attachment artifact correspondence is invalid");
  }
  return Object.freeze({
    attachmentId: row.attachmentId,
    credential: row.credential,
    acceptedHead,
    protocolIds,
    instructionSet: Object.freeze([...(row.instructionSet as string[])]),
    agentNetwork: row.agentNetwork,
    manifest,
    manifestDigest: row.manifestDigest as `sha256:${string}`,
    snapshot,
    prompt: row.prompt,
    promptDigest: row.promptDigest as `sha256:${string}`,
    promptSections,
  });
}

export function encodeProjectControlRequest(
  request: ProjectControlRequest = {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "inspect",
  },
): Uint8Array {
  return encodeOrdinaryFrame(request);
}

export function decodeProjectControlRequest(bytes: Uint8Array): ProjectControlRequest {
  const row = asRow(decodeJsonFrame(bytes));
  assertIdentity(row);
  if (row.method === "history") {
    if (!exactKeys(row, ["method", "protocol", "revision", "request"])) {
      throw controlProtocolFailed("invalid-shape", "history request is invalid");
    }
    try {
      return Object.freeze({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "history",
        request: parseProjectHistoryRequestV1(row.request),
      });
    } catch (error) {
      throw controlProtocolFailed("invalid-shape", "history request is invalid", error);
    }
  }
  if (row.method === "reprint") {
    if (!exactKeys(row, ["method", "protocol", "revision"], ["paths"])) {
      throw controlProtocolFailed("invalid-shape", "reprint request is invalid");
    }
    let paths: readonly [string, ...string[]] | undefined;
    try {
      paths =
        row.paths === undefined
          ? undefined
          : ownReprintPathsV1(row.paths, Number.POSITIVE_INFINITY);
    } catch (error) {
      throw controlProtocolFailed("invalid-shape", "reprint paths are invalid", error);
    }
    return Object.freeze({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "reprint",
      ...(paths === undefined ? {} : { paths }),
    });
  }
  if (row.method === "export") {
    if (
      !exactKeys(
        row,
        ["method", "name", "protocol", "revision"],
        ["composition", "database", "karstConfig", "runtimeUrl", "selector"],
      ) ||
      (row.database !== undefined && row.database !== "sqlite" && row.database !== "postgres") ||
      (row.composition !== undefined &&
        row.composition !== "base" &&
        row.composition !== "attachments") ||
      typeof row.name !== "string" ||
      row.name.includes("\0") ||
      row.name.length > 1024 ||
      (row.karstConfig !== undefined && row.karstConfig !== true) ||
      (row.runtimeUrl !== undefined &&
        (row.karstConfig !== undefined || !isProjectExportRuntimeUrlV1(row.runtimeUrl)))
    ) {
      throw controlProtocolFailed("invalid-shape", "export request is invalid");
    }
    let selector: ProjectExportRequestV1["selector"];
    if (row.selector !== undefined) {
      const selected = asRow(row.selector);
      const acceptedRevisionId = exactKeys(selected, ["acceptedRecordId", "acceptedRevisionId"])
        ? ownAcceptedRevisionId(selected.acceptedRevisionId, "export revision")
        : undefined;
      if (acceptedRevisionId === undefined) {
        throw controlProtocolFailed("invalid-shape", "export selector is invalid");
      }
      selector = Object.freeze({
        acceptedRevisionId,
        acceptedRecordId: ownAcceptedRecordId(selected.acceptedRecordId, "export record"),
      });
    }
    return Object.freeze({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "export",
      name: row.name,
      ...(row.database === undefined ? {} : { database: row.database }),
      ...(row.composition === undefined ? {} : { composition: row.composition }),
      ...(selector === undefined ? {} : { selector }),
      ...(row.karstConfig === true ? { karstConfig: true as const } : {}),
      ...(row.runtimeUrl === undefined ? {} : { runtimeUrl: row.runtimeUrl as string }),
    });
  }
  if (row.method === "database-cleanup") {
    if (
      !exactKeys(row, ["method", "protocol", "revision", "cleanupId"]) ||
      typeof row.cleanupId !== "string" ||
      row.cleanupId.length === 0 ||
      row.cleanupId.includes("\0")
    ) {
      throw controlProtocolFailed("invalid-shape", "database cleanup request is invalid");
    }
    return Object.freeze({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "database-cleanup",
      cleanupId: row.cleanupId,
    });
  }
  if (row.method === "inspect-database-cleanup") {
    if (!exactKeys(row, ["method", "protocol", "revision"])) {
      throw controlProtocolFailed("invalid-shape", "database cleanup inspection is invalid");
    }
    return Object.freeze({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "inspect-database-cleanup",
    });
  }
  if (row.method === "inspect") {
    if (!exactKeys(row, ["method", "protocol", "revision"])) {
      throw controlProtocolFailed("invalid-shape", "request keys are invalid");
    }
    return Object.freeze({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "inspect",
    });
  }
  if (row.method === "attach-agent") {
    if (
      !exactKeys(row, ["method", "protocol", "revision"], ["harness"]) ||
      (row.harness !== undefined && row.harness !== "claude")
    ) {
      throw controlProtocolFailed("invalid-shape", "request keys are invalid");
    }
    return Object.freeze({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "attach-agent",
      ...(row.harness === "claude" ? { harness: "claude" as const } : {}),
    });
  }
  if (row.method === "detach-agent") {
    if (
      !exactKeys(row, ["attachmentId", "credential", "method", "protocol", "revision"]) ||
      typeof row.attachmentId !== "string" ||
      row.attachmentId.length === 0 ||
      typeof row.credential !== "string" ||
      row.credential.length === 0
    ) {
      throw controlProtocolFailed("invalid-shape", "detach request is invalid");
    }
    return Object.freeze({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "detach-agent",
      attachmentId: row.attachmentId,
      credential: row.credential,
    });
  }
  if (row.method === "provider-session") {
    const base = ["action", "attachmentId", "credential", "method", "protocol", "revision"];
    const action = row.action;
    const provider = row.provider;
    const sessionId = row.sessionId;
    const attachmentId = row.attachmentId;
    const credential = row.credential;
    if (
      typeof attachmentId !== "string" ||
      !/^paa1_[0-9a-f]{32}$/u.test(attachmentId) ||
      typeof credential !== "string" ||
      credential.length === 0 ||
      credential.length > 512
    ) {
      throw controlProtocolFailed("invalid-shape", "provider session attachment grant is invalid");
    }
    const ownProvider = (): ProjectProviderSessionKind => {
      if (provider !== "pi" && provider !== "claude")
        throw controlProtocolFailed("invalid-shape", "provider session provider is invalid");
      return provider;
    };
    const ownSessionId = (): string => {
      if (
        typeof sessionId !== "string" ||
        sessionId.length === 0 ||
        sessionId.length > 512 ||
        sessionId.includes("\0")
      ) {
        throw controlProtocolFailed("invalid-shape", "provider session id is invalid");
      }
      return sessionId;
    };
    const input = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "provider-session" as const,
    };
    if (action === "status" || action === "claim") {
      if (!exactKeys(row, [...base, "provider", "sessionId"]))
        throw controlProtocolFailed("invalid-shape", "provider session request is invalid");
      return Object.freeze({
        ...input,
        action,
        attachmentId,
        credential,
        provider: ownProvider(),
        sessionId: ownSessionId(),
      });
    }
    if (action === "bind-child") {
      if (
        !exactKeys(row, [...base, "provider", "sessionId", "childPid"]) ||
        !Number.isSafeInteger(row.childPid) ||
        Number(row.childPid) <= 0
      ) {
        throw controlProtocolFailed("invalid-shape", "provider child binding request is invalid");
      }
      return Object.freeze({
        ...input,
        action,
        attachmentId,
        credential,
        provider: ownProvider(),
        sessionId: ownSessionId(),
        childPid: Number(row.childPid),
      });
    }
    if (action === "reserve-transition") {
      if (!exactKeys(row, [...base, "provider"]))
        throw controlProtocolFailed(
          "invalid-shape",
          "provider transition reservation request is invalid",
        );
      return Object.freeze({ ...input, action, attachmentId, credential, provider: ownProvider() });
    }
    if (action === "bind-transition-child") {
      if (
        !exactKeys(row, [...base, "token", "childPid"]) ||
        typeof row.token !== "string" ||
        !/^[0-9a-f]{32}$/u.test(row.token) ||
        !Number.isSafeInteger(row.childPid) ||
        Number(row.childPid) <= 0
      ) {
        throw controlProtocolFailed(
          "invalid-shape",
          "provider transition child binding request is invalid",
        );
      }
      return Object.freeze({
        ...input,
        action,
        attachmentId,
        credential,
        token: row.token,
        childPid: Number(row.childPid),
      });
    }
    if (action === "finish-transition") {
      if (
        !exactKeys(row, [...base, "token", "sessionId"], ["childPid"]) ||
        typeof row.token !== "string" ||
        !/^[0-9a-f]{32}$/u.test(row.token) ||
        (Object.hasOwn(row, "childPid") &&
          (!Number.isSafeInteger(row.childPid) || Number(row.childPid) <= 0))
      ) {
        throw controlProtocolFailed(
          "invalid-shape",
          "provider transition completion request is invalid",
        );
      }
      return Object.freeze({
        ...input,
        action,
        attachmentId,
        credential,
        token: row.token,
        sessionId: ownSessionId(),
        ...(Object.hasOwn(row, "childPid") ? { childPid: Number(row.childPid) } : {}),
      });
    }
    if (action === "abandon-unlaunched") {
      if (!exactKeys(row, base))
        throw controlProtocolFailed(
          "invalid-shape",
          "provider launch abandonment request is invalid",
        );
      return Object.freeze({ ...input, action, attachmentId, credential });
    }
    if (action === "release-unbound-after-exit") {
      if (
        !exactKeys(row, [...base, "childPid"]) ||
        !Number.isSafeInteger(row.childPid) ||
        Number(row.childPid) <= 0
      ) {
        throw controlProtocolFailed("invalid-shape", "provider child release request is invalid");
      }
      return Object.freeze({
        ...input,
        action,
        attachmentId,
        credential,
        childPid: Number(row.childPid),
      });
    }
    throw controlProtocolFailed("invalid-shape", "provider session action is invalid");
  }
  if (row.method === "confirm") {
    if (Object.hasOwn(row, "cleanupOperationId")) {
      if (!exactKeys(row, ["method", "protocol", "revision", "cleanupOperationId"])) {
        throw controlProtocolFailed("invalid-shape", "database cleanup confirmation is invalid");
      }
      return Object.freeze({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "confirm",
        cleanupOperationId: ownCleanupOperationId(row.cleanupOperationId),
      });
    }
    if (Object.hasOwn(row, "dependencyChangeId")) {
      if (!exactKeys(row, ["method", "protocol", "revision", "dependencyChangeId"])) {
        throw controlProtocolFailed("invalid-shape", "dependency change confirmation is invalid");
      }
      return Object.freeze({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "confirm",
        dependencyChangeId: ownDependencyChangeId(row.dependencyChangeId),
      });
    }
    if (Object.hasOwn(row, "operationId")) {
      if (
        !exactKeys(
          row,
          ["method", "operationId", "protocol", "revision"],
          ["choices", "renames"],
        ) ||
        typeof row.operationId !== "string" ||
        !PATCH_INVOCATION_ID.test(row.operationId)
      ) {
        throw controlProtocolFailed("invalid-shape", "agent confirm request is invalid");
      }
      let choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>> | undefined;
      try {
        choices =
          row.choices === undefined ? undefined : parseHistoryShapeMisfitChoicesV1(row.choices);
      } catch (error) {
        throw controlProtocolFailed(
          "invalid-shape",
          `agent confirm choices are invalid: ${String(error)}`,
        );
      }
      let renames: Readonly<Record<string, HistoryShapeRenameAnswerV1>> | undefined;
      try {
        renames =
          row.renames === undefined ? undefined : parseHistoryShapeRenameAnswersV1(row.renames);
      } catch (error) {
        throw controlProtocolFailed(
          "invalid-shape",
          `agent confirm renames are invalid: ${String(error)}`,
        );
      }
      return Object.freeze({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "confirm",
        operationId: row.operationId as PatchInvocationIdV1,
        ...(choices === undefined ? {} : { choices }),
        ...(renames === undefined ? {} : { renames }),
      });
    }
    if (
      !exactKeys(row, ["candidateKey", "method", "patchId", "protocol", "revision"]) ||
      typeof row.patchId !== "string" ||
      row.patchId.length === 0
    ) {
      throw controlProtocolFailed("invalid-shape", "confirm request is invalid");
    }
    return Object.freeze({
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm",
      patchId: row.patchId,
      candidateKey: ownCandidateKey(row.candidateKey, "confirm candidate key"),
    });
  }
  throw controlProtocolFailed("unknown-method", "method is not supported");
}

export function encodeProjectControlReply(reply: ProjectControlReply): Uint8Array {
  const bytes = encodeFrame(wireReply(reply));
  const maxBytes =
    reply.ok && reply.result.kind === "attachment"
      ? PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES
      : PROJECT_CONTROL_MAX_FRAME_BYTES;
  if (bytes.byteLength > maxBytes) {
    throw controlProtocolFailed("oversized-frame", `frame exceeds ${maxBytes} bytes`);
  }
  return bytes;
}

export function encodeProjectControlAttachmentReply(
  status: ProjectControlStatus,
  attachment: ProjectAgentAttachmentGrant,
): ProjectControlAttachmentReplyEncoding {
  const bytes = encodeFrame(wireReply(attachmentProjectControlReply(status, attachment)));
  if (bytes.byteLength <= PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES) {
    return Object.freeze({ ok: true, bytes });
  }
  return Object.freeze({
    ok: false,
    reason: "oversized-frame",
    byteLength: bytes.byteLength,
    maxBytes: PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES,
    rollback: Object.freeze({
      attachmentId: attachment.attachmentId,
      credential: attachment.credential,
    }),
  });
}

function successReply(result: ProjectControlSuccessResult): ProjectControlSuccessReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: true as const,
    result,
  });
}

function ownCleanupOperationId(value: unknown): string {
  if (typeof value !== "string" || !/^dbc1_b3:[0-9a-f]{32}$/u.test(value)) {
    throw controlProtocolFailed("invalid-shape", "database cleanup operation identity is invalid");
  }
  return value;
}

function ownDependencyChangeId(value: unknown): string {
  if (typeof value !== "string" || !/^dep1_b3:[0-9a-f]{32}$/u.test(value)) {
    throw controlProtocolFailed("invalid-shape", "dependency change identity is invalid");
  }
  return value;
}

function ownDependencyChangeWire(value: unknown): DependencyChangeResultV2 {
  try {
    return ownDependencyChangeResultV2(value);
  } catch (error) {
    throw controlProtocolFailed("invalid-shape", "dependency change result is invalid", error);
  }
}

function ownCleanupWire<T>(own: (value: unknown) => T, value: unknown): T {
  try {
    return own(value);
  } catch (error) {
    throw controlProtocolFailed("invalid-shape", "database cleanup result is invalid", error);
  }
}

function ownReprintWire(value: unknown): ReprintBatchResultV1 {
  try {
    return ownReprintBatchResultV1(value);
  } catch (error) {
    throw controlProtocolFailed("invalid-shape", "reprint result is invalid", error);
  }
}

export function reprintProjectControlReply(
  result: ReprintBatchResultV1,
): ProjectControlSuccessReply {
  return successReply(Object.freeze({ kind: "reprint", result: ownReprintWire(result) }));
}

function ownExportResult(value: unknown): ProjectExportResultV1 {
  const row = asRow(value);
  if (
    row.outcome === "exported" &&
    exactKeys(row, ["acceptedRecordId", "acceptedRevisionId", "outcome"], ["excludedAttachments"])
  ) {
    const acceptedRevisionId = ownAcceptedRevisionId(row.acceptedRevisionId, "exported revision");
    if (acceptedRevisionId === undefined) {
      throw controlProtocolFailed("invalid-shape", "export result is invalid");
    }
    let excluded: readonly ProjectExportExcludedAttachmentV1[] | undefined;
    if (row.excludedAttachments !== undefined) {
      if (!Array.isArray(row.excludedAttachments) || row.excludedAttachments.length === 0) {
        throw controlProtocolFailed("invalid-shape", "export excluded attachments are invalid");
      }
      excluded = Object.freeze(
        row.excludedAttachments.map((entry) => {
          const item = asRow(entry);
          if (
            !exactKeys(item, ["programId", "revisionId", "status"]) ||
            typeof item.programId !== "string" ||
            typeof item.revisionId !== "string" ||
            (item.status !== "active" && item.status !== "suspended")
          ) {
            throw controlProtocolFailed("invalid-shape", "export excluded attachment is invalid");
          }
          return Object.freeze({
            programId: item.programId,
            revisionId: item.revisionId,
            status: item.status,
          });
        }),
      );
    }
    return Object.freeze({
      outcome: "exported",
      acceptedRevisionId,
      acceptedRecordId: ownAcceptedRecordId(row.acceptedRecordId, "exported record"),
      ...(excluded === undefined ? {} : { excludedAttachments: excluded }),
    });
  }
  if (
    row.outcome === "refused" &&
    exactKeys(row, ["diagnostics", "outcome"]) &&
    Array.isArray(row.diagnostics) &&
    row.diagnostics.length > 0
  ) {
    const diagnostics = row.diagnostics.map((entry) => {
      const diagnostic = asRow(entry);
      if (
        !exactKeys(diagnostic, ["code", "message", "repair"]) ||
        typeof diagnostic.code !== "string" ||
        !/^KST_[A-Z0-9_]+$/u.test(diagnostic.code) ||
        typeof diagnostic.message !== "string" ||
        !isRecordValue(diagnostic.repair)
      ) {
        throw controlProtocolFailed("invalid-shape", "export refusal is invalid");
      }
      return Object.freeze({
        code: diagnostic.code as `KST_${string}`,
        message: diagnostic.message,
        repair: Object.freeze({ ...diagnostic.repair }),
      });
    });
    return Object.freeze({
      outcome: "refused",
      diagnostics: Object.freeze(diagnostics) as unknown as readonly [
        ProjectExportDiagnosticV1,
        ...ProjectExportDiagnosticV1[],
      ],
    });
  }
  throw controlProtocolFailed("invalid-shape", "export result is invalid");
}

/**
 * The `export` reply frame. The wire keeps each refusal's code, message and repair; other
 * diagnostic fields stay local. An `exported` frame is followed by the archive.
 */
export function exportProjectControlReply(
  result: ProjectExportResultV1,
): ProjectControlSuccessReply {
  const wire =
    result.outcome === "exported"
      ? result
      : {
          outcome: result.outcome,
          diagnostics: result.diagnostics.map(({ code, message, repair }) => ({
            code,
            message,
            repair,
          })),
        };
  return successReply(Object.freeze({ kind: "export", result: ownExportResult(wire) }));
}

function ownHistoryResult(value: unknown): ProjectHistoryResultV1 {
  const row = asRow(value);
  if (row.revision !== 2 || (row.outcome !== "served" && row.outcome !== "refused")) {
    throw controlProtocolFailed("invalid-shape", "history result is invalid");
  }
  if (row.outcome === "served" && exactKeys(row, ["revision", "outcome", "value"])) {
    return { revision: 2, outcome: "served", value: row.value };
  }
  if (
    row.outcome === "refused" &&
    exactKeys(row, ["revision", "outcome", "diagnostics"]) &&
    Array.isArray(row.diagnostics) &&
    row.diagnostics.length > 0 &&
    row.diagnostics.every((entry) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
      const d = entry as Record<string, unknown>;
      return (
        exactKeys(d, ["code", "fault", "message", "repair"]) &&
        typeof d.code === "string" &&
        (d.fault === "user" || d.fault === "system") &&
        typeof d.message === "string" &&
        d.repair !== null &&
        typeof d.repair === "object" &&
        !Array.isArray(d.repair) &&
        exactKeys(d.repair as Record<string, unknown>, ["id", "params"]) &&
        typeof (d.repair as Record<string, unknown>).id === "string"
      );
    })
  ) {
    return value as ProjectHistoryResultV1;
  }
  throw controlProtocolFailed("invalid-shape", "history result is invalid");
}

export function historyProjectControlReply(
  result: ProjectHistoryResultV1,
): ProjectControlSuccessReply {
  return successReply(Object.freeze({ kind: "history", result: ownHistoryResult(result) }));
}

export function databaseCleanupProjectControlReply(
  result: DatabaseCleanupResultV1,
): ProjectControlSuccessReply {
  return successReply(
    Object.freeze({
      kind: "database-cleanup",
      result: ownCleanupWire(ownDatabaseCleanupResultV1, result),
    }),
  );
}

export function databaseCleanupStatusProjectControlReply(
  status: DatabaseCleanupStatusV1,
): ProjectControlSuccessReply {
  return successReply(
    Object.freeze({
      kind: "database-cleanup-status",
      status: ownCleanupWire(ownDatabaseCleanupStatusV1, status),
    }),
  );
}

export function inspectProjectControlReply(
  status: ProjectControlStatus = PROJECT_FOUNDATION_STATUS,
): ProjectControlSuccessReply {
  return successReply(Object.freeze({ kind: "inspect", status }));
}

export function startingProjectControlReply(): ProjectControlSuccessReply {
  return successReply(Object.freeze({ kind: "starting" }));
}

export function attachmentProjectControlReply(
  status: ProjectControlStatus,
  attachment: ProjectAgentAttachmentGrant,
): ProjectControlSuccessReply {
  return successReply(Object.freeze({ kind: "attachment", status, attachment }));
}

export function detachProjectControlReply(
  status: ProjectControlStatus,
): ProjectControlSuccessReply {
  return successReply(Object.freeze({ kind: "detach", status }));
}

export function providerSessionProjectControlReply(
  result: ProjectControlProviderSessionResult,
): ProjectControlSuccessReply {
  return successReply(result);
}

export function providerSessionErrorProjectControlReply(input: {
  readonly provider: ProjectProviderSessionKind;
  readonly sessionId: string;
  readonly reason: ProjectProviderSessionClaimReason;
}): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_PROVIDER_SESSION_IN_USE", ...input }),
  });
}

export function providerSessionSelectionErrorProjectControlReply(input: {
  readonly provider: ProjectProviderSessionKind;
  readonly reason: ProjectProviderSessionSelectionReason;
}): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_PROVIDER_SESSION_UNSELECTABLE", ...input }),
  });
}

export function authoringStoppedErrorProjectControlReply(
  error:
    | { readonly code: AuthoringUnavailableCode; readonly reason: AuthoringUnavailableReason }
    | { readonly code: "KST_AUTHORING_OUTCOME_UNKNOWN"; readonly request: string },
): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze(error),
  });
}

export function confirmationProjectControlReply(
  outcome: ProjectControlConfirmationOutcome,
  status: ProjectControlStatus,
): ProjectControlSuccessReply {
  return successReply(Object.freeze({ kind: "confirmation", outcome, status }));
}

export function errorProjectControlReply(
  reason: ControlProtocolFailureReason,
): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_CONTROL_PROTOCOL_INVALID", reason }),
  });
}

export function projectHostErrorProjectControlReply(
  reason: ProjectHostFailureReason,
): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_PROJECT_HOST_OPERATION_FAILED", reason }),
  });
}

export function attachmentErrorProjectControlReply(
  reason: AgentAttachmentRefusalReason,
): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_AGENT_ATTACHMENT_REFUSED", reason }),
  });
}

export function projectRootErrorProjectControlReply(): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_PROJECT_ROOT_MISSING" }),
  });
}

export function karstConfigurationErrorProjectControlReply(
  reason: KarstConfigurationFailureReason,
): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_CONFIGURATION_INVALID", reason }),
  });
}

export function unknownAgentConfigurationErrorProjectControlReply(input: {
  readonly path: string;
  readonly registry: AgentConfigurationRegistry;
  readonly identity: string;
}): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_UNKNOWN_AGENT_CONFIGURATION", ...input }),
  });
}

export function invalidAgentProtocolCompositionErrorProjectControlReply(input: {
  readonly path: string;
  readonly reason: AgentProtocolCompositionFailureReason;
  readonly toolName: string;
  readonly protocolIds: readonly string[];
}): ProjectControlErrorReply {
  return Object.freeze({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    ok: false,
    error: Object.freeze({
      code: "KST_DUPLICATE_AGENT_TOOL_NAME",
      path: input.path,
      reason: input.reason,
      toolName: input.toolName,
      protocolIds: Object.freeze([...input.protocolIds]),
    }),
  });
}

function ownSuccessResult(value: unknown): ProjectControlSuccessResult {
  const row = asRow(value);
  if (
    row.kind === "provider-session" &&
    exactKeys(row, ["kind"], ["inUse", "reservationToken"]) &&
    (row.inUse === undefined || typeof row.inUse === "boolean") &&
    (row.reservationToken === undefined ||
      (typeof row.reservationToken === "string" && /^[0-9a-f]{32}$/u.test(row.reservationToken))) &&
    !(row.inUse !== undefined && row.reservationToken !== undefined)
  ) {
    return Object.freeze({
      kind: "provider-session",
      ...(row.inUse === undefined ? {} : { inUse: row.inUse }),
      ...(row.reservationToken === undefined ? {} : { reservationToken: row.reservationToken }),
    });
  }
  if (row.kind === "history" && exactKeys(row, ["kind", "result"])) {
    return Object.freeze({ kind: "history", result: ownHistoryResult(row.result) });
  }
  if (row.kind === "reprint" && exactKeys(row, ["kind", "result"])) {
    return Object.freeze({ kind: "reprint", result: ownReprintWire(row.result) });
  }
  if (row.kind === "export" && exactKeys(row, ["kind", "result"])) {
    return Object.freeze({ kind: "export", result: ownExportResult(row.result) });
  }
  if (row.kind === "database-cleanup" && exactKeys(row, ["kind", "result"])) {
    return Object.freeze({
      kind: "database-cleanup",
      result: ownCleanupWire(ownDatabaseCleanupResultV1, row.result),
    });
  }
  if (row.kind === "database-cleanup-status" && exactKeys(row, ["kind", "status"])) {
    return Object.freeze({
      kind: "database-cleanup-status",
      status: ownCleanupWire(ownDatabaseCleanupStatusV1, row.status),
    });
  }
  if (row.kind === "inspect" && exactKeys(row, ["kind", "status"])) {
    return Object.freeze({ kind: "inspect", status: ownStatus(row.status) });
  }
  if (row.kind === "starting" && exactKeys(row, ["kind"])) {
    return Object.freeze({ kind: "starting" });
  }
  if (row.kind === "attachment" && exactKeys(row, ["attachment", "kind", "status"])) {
    const status = ownStatus(row.status);
    const attachment = ownAttachment(row.attachment);
    const session = status.session;
    const acceptedHead = attachment.acceptedHead;
    if (
      session.kind !== "accepted" ||
      session.head.sessionId !== acceptedHead.sessionId ||
      session.head.walEpoch !== acceptedHead.walEpoch ||
      session.head.seq !== acceptedHead.seq ||
      session.head.projectId !== acceptedHead.projectId
    ) {
      throw controlProtocolFailed(
        "invalid-shape",
        "attachment accepted head does not correspond to status session",
      );
    }
    return Object.freeze({
      kind: "attachment",
      status,
      attachment,
    });
  }
  if (row.kind === "detach" && exactKeys(row, ["kind", "status"])) {
    return Object.freeze({ kind: "detach", status: ownStatus(row.status) });
  }
  if (row.kind === "confirmation" && exactKeys(row, ["kind", "outcome", "status"])) {
    return Object.freeze({
      kind: "confirmation",
      outcome: ownConfirmationOutcome(row.outcome),
      status: ownStatus(row.status),
    });
  }
  throw controlProtocolFailed("invalid-shape", "success result is invalid");
}

export function decodeProjectControlReply(bytes: Uint8Array): ProjectControlReply {
  const row = asRow(decodeJsonFrame(bytes, PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES));
  if (
    bytes.byteLength > PROJECT_CONTROL_MAX_FRAME_BYTES &&
    !(row.ok === true && isRecordValue(row.result) && row.result.kind === "attachment")
  ) {
    throw controlProtocolFailed("oversized-frame", "ordinary control reply exceeds 64 KiB");
  }
  assertIdentity(row);
  if (row.ok === true) {
    if (!exactKeys(row, ["ok", "protocol", "result", "revision"])) {
      throw controlProtocolFailed("invalid-shape", "success reply keys are invalid");
    }
    return successReply(ownSuccessResult(row.result));
  }
  if (row.ok === false) {
    if (!exactKeys(row, ["error", "ok", "protocol", "revision"])) {
      throw controlProtocolFailed("invalid-shape", "error reply keys are invalid");
    }
    const error = asRow(row.error);
    if (error.code === "KST_PROJECT_ROOT_MISSING" && exactKeys(error, ["code"])) {
      return projectRootErrorProjectControlReply();
    }
    if (
      error.code === "KST_CONFIGURATION_INVALID" &&
      exactKeys(error, ["code", "reason"]) &&
      typeof error.reason === "string" &&
      CONFIGURATION_FAILURE_REASONS.has(error.reason as KarstConfigurationFailureReason)
    ) {
      return karstConfigurationErrorProjectControlReply(
        error.reason as KarstConfigurationFailureReason,
      );
    }
    if (
      error.code === "KST_UNKNOWN_AGENT_CONFIGURATION" &&
      exactKeys(error, ["code", "identity", "path", "registry"]) &&
      typeof error.path === "string" &&
      error.path.length > 0 &&
      (error.registry === "protocol" || error.registry === "instruction-set") &&
      typeof error.identity === "string" &&
      CONFIGURATION_IDENTITY.test(error.identity)
    ) {
      return unknownAgentConfigurationErrorProjectControlReply({
        path: error.path,
        registry: error.registry,
        identity: error.identity,
      });
    }
    if (
      error.code === "KST_DUPLICATE_AGENT_TOOL_NAME" &&
      exactKeys(error, ["code", "path", "protocolIds", "reason", "toolName"]) &&
      typeof error.path === "string" &&
      error.path.length > 0 &&
      error.reason === "duplicate-tool-name" &&
      typeof error.toolName === "string" &&
      error.toolName.length > 0
    ) {
      const protocolIds = ownProtocolIds(error.protocolIds);
      if (protocolIds.length < 2) {
        throw controlProtocolFailed("invalid-shape", "composition error protocolIds are invalid");
      }
      return invalidAgentProtocolCompositionErrorProjectControlReply({
        path: error.path,
        reason: error.reason,
        toolName: error.toolName,
        protocolIds,
      });
    }
    if (
      error.code === "KST_PROVIDER_SESSION_IN_USE" &&
      exactKeys(error, ["code", "provider", "reason", "sessionId"]) &&
      (error.provider === "pi" || error.provider === "claude") &&
      typeof error.sessionId === "string" &&
      error.sessionId.length > 0 &&
      error.sessionId.length <= 512 &&
      !error.sessionId.includes("\0") &&
      (error.reason === "session-in-use" ||
        error.reason === "transition-in-use" ||
        error.reason === "claim-invalid")
    ) {
      return providerSessionErrorProjectControlReply({
        provider: error.provider,
        sessionId: error.sessionId,
        reason: error.reason,
      });
    }
    if (
      error.code === "KST_PROVIDER_SESSION_UNSELECTABLE" &&
      exactKeys(error, ["code", "provider", "reason"]) &&
      (error.provider === "pi" || error.provider === "claude") &&
      (error.reason === "no-session" ||
        error.reason === "ambiguous" ||
        error.reason === "unsafe-transition" ||
        error.reason === "selection-unavailable" ||
        error.reason === "not-development-conversation")
    ) {
      return providerSessionSelectionErrorProjectControlReply({
        provider: error.provider,
        reason: error.reason,
      });
    }
    if (
      error.code === "KST_AUTHORING_OUTCOME_UNKNOWN" &&
      exactKeys(error, ["code", "request"]) &&
      typeof error.request === "string" &&
      error.request.length <= 128
    ) {
      return authoringStoppedErrorProjectControlReply({
        code: "KST_AUTHORING_OUTCOME_UNKNOWN",
        request: error.request,
      });
    }
    if (!exactKeys(error, ["code", "reason"]) || typeof error.reason !== "string") {
      throw controlProtocolFailed("invalid-shape", "error reply is invalid");
    }
    if (
      AUTHORING_UNAVAILABLE_REASONS.includes(error.reason as AuthoringUnavailableReason) &&
      error.code === authoringUnavailableCode(error.reason as AuthoringUnavailableReason)
    ) {
      return authoringStoppedErrorProjectControlReply({
        code: authoringUnavailableCode(error.reason as AuthoringUnavailableReason),
        reason: error.reason as AuthoringUnavailableReason,
      });
    }
    if (
      error.code === "KST_CONTROL_PROTOCOL_INVALID" &&
      PROTOCOL_FAILURE_REASONS.has(error.reason as ControlProtocolFailureReason)
    ) {
      return Object.freeze({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        ok: false,
        error: Object.freeze({
          code: "KST_CONTROL_PROTOCOL_INVALID",
          reason: error.reason as ControlProtocolFailureReason,
        }),
      });
    }
    if (
      error.code === "KST_PROJECT_HOST_OPERATION_FAILED" &&
      PROJECT_HOST_FAILURE_REASONS.has(error.reason as ProjectHostFailureReason)
    ) {
      return projectHostErrorProjectControlReply(error.reason as ProjectHostFailureReason);
    }
    if (
      error.code === "KST_AGENT_ATTACHMENT_REFUSED" &&
      ATTACHMENT_FAILURE_REASONS.has(error.reason as AgentAttachmentRefusalReason)
    ) {
      return Object.freeze({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        ok: false,
        error: Object.freeze({
          code: "KST_AGENT_ATTACHMENT_REFUSED",
          reason: error.reason as AgentAttachmentRefusalReason,
        }),
      });
    }
    throw controlProtocolFailed("invalid-shape", "error reply is invalid");
  }
  throw controlProtocolFailed("invalid-shape", "reply verdict is invalid");
}

export function encodeProjectAgentHandshake(credential: string): Uint8Array {
  return encodeOrdinaryFrame({
    protocol: PROJECT_AGENT_PROTOCOL,
    revision: PROJECT_AGENT_REVISION,
    credential,
  });
}

export function decodeProjectAgentHandshake(bytes: Uint8Array): ProjectAgentHandshakeRequest {
  const row = asRow(decodeJsonFrame(bytes));
  if (!exactKeys(row, ["credential", "protocol", "revision"])) {
    throw agentAttachmentRefused("agent.sock", "invalid-credential", "handshake keys are invalid");
  }
  if (row.protocol !== PROJECT_AGENT_PROTOCOL) {
    throw agentAttachmentRefused(
      "agent.sock",
      "invalid-credential",
      "agent protocol name is invalid",
    );
  }
  if (row.revision !== PROJECT_AGENT_REVISION) {
    throw controlProtocolFailed(
      "incompatible-revision",
      "agent protocol revision is not supported",
    );
  }
  if (typeof row.credential !== "string" || row.credential.length === 0) {
    throw agentAttachmentRefused(
      "agent.sock",
      "invalid-credential",
      "handshake credential is invalid",
    );
  }
  return Object.freeze({
    protocol: PROJECT_AGENT_PROTOCOL,
    revision: PROJECT_AGENT_REVISION,
    credential: row.credential,
  });
}

export function encodeProjectAgentHandshakeReply(reply: ProjectAgentHandshakeReply): Uint8Array {
  return encodeOrdinaryFrame(reply);
}

export function successProjectAgentHandshake(): ProjectAgentHandshakeSuccess {
  return Object.freeze({
    protocol: PROJECT_AGENT_PROTOCOL,
    revision: PROJECT_AGENT_REVISION,
    ok: true,
  });
}

export function errorProjectAgentHandshake(
  reason: AgentAttachmentRefusalReason,
): ProjectAgentHandshakeError {
  return Object.freeze({
    protocol: PROJECT_AGENT_PROTOCOL,
    revision: PROJECT_AGENT_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_AGENT_ATTACHMENT_REFUSED", reason }),
  });
}

export function protocolErrorProjectAgentHandshake(
  reason: ControlProtocolFailureReason,
): ProjectAgentHandshakeError {
  return Object.freeze({
    protocol: PROJECT_AGENT_PROTOCOL,
    revision: PROJECT_AGENT_REVISION,
    ok: false,
    error: Object.freeze({ code: "KST_CONTROL_PROTOCOL_INVALID", reason }),
  });
}

export function decodeProjectAgentHandshakeReply(bytes: Uint8Array): ProjectAgentHandshakeReply {
  const row = asRow(decodeJsonFrame(bytes));
  if (row.protocol !== PROJECT_AGENT_PROTOCOL) {
    throw agentAttachmentRefused(
      "agent.sock",
      "invalid-credential",
      "agent protocol name is invalid",
    );
  }
  if (row.revision !== PROJECT_AGENT_REVISION) {
    throw controlProtocolFailed(
      "incompatible-revision",
      "agent protocol revision is not supported",
    );
  }
  if (row.ok === true) {
    if (!exactKeys(row, ["ok", "protocol", "revision"])) {
      throw agentAttachmentRefused(
        "agent.sock",
        "invalid-credential",
        "handshake reply keys are invalid",
      );
    }
    return successProjectAgentHandshake();
  }
  if (row.ok === false) {
    if (!exactKeys(row, ["error", "ok", "protocol", "revision"])) {
      throw agentAttachmentRefused(
        "agent.sock",
        "invalid-credential",
        "handshake error keys are invalid",
      );
    }
    const error = asRow(row.error);
    if (!exactKeys(error, ["code", "reason"]) || typeof error.reason !== "string") {
      throw agentAttachmentRefused(
        "agent.sock",
        "invalid-credential",
        "handshake error is invalid",
      );
    }
    if (
      error.code === "KST_AGENT_ATTACHMENT_REFUSED" &&
      ATTACHMENT_FAILURE_REASONS.has(error.reason as AgentAttachmentRefusalReason)
    ) {
      return errorProjectAgentHandshake(error.reason as AgentAttachmentRefusalReason);
    }
    if (
      error.code === "KST_CONTROL_PROTOCOL_INVALID" &&
      PROTOCOL_FAILURE_REASONS.has(error.reason as ControlProtocolFailureReason)
    ) {
      return protocolErrorProjectAgentHandshake(error.reason as ControlProtocolFailureReason);
    }
    throw agentAttachmentRefused("agent.sock", "invalid-credential", "handshake error is invalid");
  }
  throw agentAttachmentRefused(
    "agent.sock",
    "invalid-credential",
    "handshake reply verdict is invalid",
  );
}
