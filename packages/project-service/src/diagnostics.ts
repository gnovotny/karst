import {
  REPLAY_LOAD_FAILED_STEPS,
  REPLAY_LOAD_REFUSAL_REASONS,
  type ReplayLoadFailedStepV1,
  type ReplayLoadRefusalReasonV1,
} from "@karst/chat/replay";
import type { HelmConfigurationCode } from "./helm-configuration.js";
import type { ProgramEndedReason } from "./program-lifetimes.js";
import { CONVERSATION_PRESETS, type ConversationPresetId } from "./conversation-policy.js";
import { isProjectContentDigest } from "./publication-identity.js";
import {
  isProjectDiagnosticError,
  ProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";

export type ProjectDiagnosticCode =
  | "KST_ACCOUNT_STORE_UNAVAILABLE"
  | "KST_ROLE_REQUIRED"
  | "KST_AUTH_CREDENTIAL_MISSING"
  | "KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED"
  | "KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED"
  | "KST_RESET_AUTH_CONFIGURATION_UNREADABLE"
  | "KST_HISTORY_LOCATION_NOT_EMPTY"
  | "KST_STARTUP_UPGRADE_HELD"
  | "KST_PROJECT_ROOT_MISSING"
  | "KST_PROJECT_PATH_UNSUPPORTED"
  | "KST_CONFIGURATION_INVALID"
  | "KST_CONTROL_SOCKET_UNAVAILABLE"
  | "KST_CONTROL_CONNECTION_FAILED"
  | "KST_CONTROL_PROTOCOL_INVALID"
  | "KST_PROJECT_HOST_OPERATION_FAILED"
  | "KST_MUTATION_LEASE_UNAVAILABLE"
  | "KST_MUTATION_LEASE_HOST_FAILED"
  | "KST_AGENT_ATTACHMENT_REFUSED"
  | "KST_PROJECT_BOOTSTRAP_REFUSED"
  | "KST_PUBLICATION_HELD"
  | "KST_BROWSER_PORT_UNAVAILABLE"
  | "KST_BROWSER_ENDPOINT_HOST_FAILED"
  | "KST_PROMOTION_HELD"
  | "KST_PROMOTION_STATE_FAILED"
  | "KST_PROJECT_SERVICE_NOT_RUNNING"
  | "KST_AGENT_REQUEST_RECONCILING"
  | "KST_UNKNOWN_AGENT_CONFIGURATION"
  | "KST_DUPLICATE_AGENT_TOOL_NAME"
  | "KST_AGENT_CLIENT_UNAVAILABLE"
  | "KST_RUNTIME_OPERATION_FAILED"
  | "KST_HELM_CLIENT_UNAVAILABLE"
  | "KST_HELM_COMMAND_REFUSED"
  | "KST_HELM_SESSION_ENDED"
  | "KST_SSR_ACTIVATION_PENDING"
  | "KST_HELM_SETTINGS_FAILED"
  | "KST_HELM_SETTINGS_STORE_FAILED"
  | "KST_PROVIDER_SESSION_IN_USE"
  | "KST_HELM_TURN_INTERRUPTED"
  | "KST_PROVIDER_SESSION_UNSELECTABLE"
  | "KST_SOURCE_MODE_MISMATCH"
  | "KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT"
  | "KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT"
  | "KST_SOURCE_FOLDER_REQUIRED"
  | "KST_SOURCE_SYNC_NOT_APPLICABLE"
  | "KST_PROJECT_OPENING_UNUSABLE"
  | "KST_BROWSER_STORAGE_QUOTA_EXCEEDED"
  | "KST_STORAGE_FOLDER_UNAVAILABLE"
  | "KST_MODEL_ROUTE_NOT_FOUND"
  | "KST_MODEL_ROUTE_CREDENTIAL_REFUSED"
  | "KST_MODEL_PROVIDER_UNREACHABLE"
  | "KST_AUTHORING_STOPPED"
  | "KST_AUTHORING_STOPPED_NOT_RESTARTED"
  | "KST_PROGRAM_GENERATION_REFUSED"
  | "KST_PROGRAM_ENDED"
  | "KST_CLASSIFIER_UNAVAILABLE"
  | "KST_CLASSIFIER_ROUTE_REFUSED"
  | "KST_CLASSIFIER_TURN_BUSY"
  | "KST_CLASSIFIER_TURN_NOT_RECORDED"
  | "KST_CLASSIFIER_ANSWER_REFUSED"
  | "KST_CLASSIFIER_SESSION_ROUTE_NOT_SAVED"
  | "KST_CLASSIFIER_SETTINGS_UNREADABLE"
  | "KST_CONTEXT_SELECTION_CANCELLED"
  | "KST_APP_CONVERSATION_NOT_FOUND"
  | "KST_CONVERSATION_COMMAND_REFUSED"
  | "KST_CONVERSATION_INSTRUCTION_SET_GONE"
  | "KST_SEND_CANCELLED"
  | "KST_REPLAY_IN_PLACE_REFUSED"
  | "KST_REPLAY_IN_PLACE_FAILED"
  | "KST_PAGE_SELECTION_STALE"
  | "KST_PAGE_SELECTION_OUTSIDE_CHAT"
  | "KST_RUNTIME_TRACKING_MISMATCH"
  | "KST_PAGE_SNAPSHOT_UNAVAILABLE"
  | "KST_PAGE_CONTEXT_NOT_RECORDED"
  | "KST_HELM_ATTACHMENT_REFUSED"
  | "KST_HELM_ATTACHMENT_UNREADABLE"
  | "KST_DEPENDENCY_NOT_INSTALLED"
  | "KST_DEPENDENCY_FILE_UNUSABLE"
  | "KST_RELEASE_ARCHIVE_MISMATCH"
  | "KST_INSTALL_SCRIPT_SKIPPED"
  | "KST_DEPENDENCY_CHANGE_ADMISSION_FAILED"
  | "KST_DEPENDENCY_CHANGE_NOT_APPROVED"
  | "KST_DEPENDENCY_REQUEST_INVALID"
  | "KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED"
  | "KST_CONFIGURATION_CHANGED_ON_DISK"
  | "KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY"
  | "KST_RESTART_CONFIGURATION_INVALID"
  | "KST_AGENT_RUNS_ACTIVE"
  | "KST_STARTER_RECORD_UNUSABLE"
  | "KST_RESET_INCOMPLETE"
  | "KST_NO_RESET_PENDING"
  | "KST_RESET_MANAGED_DATABASE"
  | "KST_ENV_FILE_LINE_INVALID"
  | "KST_ENV_FILE_CHANGED_ON_DISK"
  | "KST_SECRET_CHANGE_INVALID"
  | "KST_AUTHORING_OUTCOME_UNKNOWN";

/** KST_SECRET_CHANGE_INVALID: why Helm's Secrets section could not apply a change to the project `.env`. */
export type ProjectSecretChangeFault =
  | "invalid-name"
  | "reserved-name"
  | "unrepresentable-value"
  | "duplicate-name"
  | "unknown-name"
  | "not-regular-file";
const PROJECT_SECRET_CHANGE_FAULTS: ReadonlySet<string> = new Set<ProjectSecretChangeFault>([
  "invalid-name",
  "reserved-name",
  "unrepresentable-value",
  "duplicate-name",
  "unknown-name",
  "not-regular-file",
]);

/**
 * KST_ACCOUNT_STORE_UNAVAILABLE at start: `load-failed` is the auth module not loading, and `store-fault` an admin link
 * that could not be written; the rest are `@karst/auth`'s own refusal reasons.
 */
export type ProjectAuthStartFaultReason =
  | "load-failed"
  | "store-fault"
  | "open-failed"
  | "secret-unreadable"
  | "format-version"
  | "pending-migrations"
  | "own-table-changed";

const PROJECT_AUTH_START_FAULT_REASONS: ReadonlySet<ProjectAuthStartFaultReason> = new Set([
  "load-failed",
  "store-fault",
  "open-failed",
  "secret-unreadable",
  "format-version",
  "pending-migrations",
  "own-table-changed",
]);

/** KST_ENV_FILE_LINE_INVALID: why a project `.env` line is not `NAME=value`, a comment or blank. */
export type ProjectEnvLineFault =
  | "no-equals"
  | "invalid-name"
  | "reserved-name"
  | "unterminated-quote"
  | "nul-character"
  | "invalid-utf8"
  | "duplicate-name";
const PROJECT_ENV_LINE_FAULTS: ReadonlySet<string> = new Set<ProjectEnvLineFault>([
  "no-equals",
  "invalid-name",
  "reserved-name",
  "unterminated-quote",
  "nul-character",
  "invalid-utf8",
  "duplicate-name",
]);

/**
 * KST_PAGE_CONTEXT_NOT_RECORDED: why a message's page context, or its attached files, were not kept
 * with its conversation.
 */
export type PageRecordFailureReason = "oversize" | "not-acknowledged" | "timeout" | "not-running";
const PAGE_RECORD_FAILURE_REASONS: ReadonlySet<string> = new Set<PageRecordFailureReason>([
  "oversize",
  "not-acknowledged",
  "timeout",
  "not-running",
]);

/** The record KST_PAGE_CONTEXT_NOT_RECORDED names: a message's page context or its attached files. */
export type MessageRecordComponent = "page-context-record" | "attachments-record";

/** KST_HELM_ATTACHMENT_REFUSED: why a message's images or files cannot be sent. */
export type HelmAttachmentRefusalReason =
  | "owned-conversation"
  | "slash-command"
  | "no-vision"
  | "images-blocked"
  | "conversation-images"
  | "chat-question";
const HELM_ATTACHMENT_REFUSAL_REASONS: ReadonlySet<string> = new Set<HelmAttachmentRefusalReason>([
  "owned-conversation",
  "slash-command",
  "no-vision",
  "images-blocked",
  "conversation-images",
  "chat-question",
]);

/** KST_HELM_ATTACHMENT_UNREADABLE: why a conversation's attachment was not read back. */
export type HelmAttachmentUnreadableReason = "count-mismatch" | "duplicate-session";

/** KST_CLASSIFIER_UNAVAILABLE: why the classifier gave no answer (the client's closed reasons). */
export type ClassifierUnavailableDiagnosticReason =
  | "missing-key"
  | "rejected-key"
  | "egress-unavailable"
  | "timeout"
  | "aborted"
  | "http-error"
  | "invalid-response"
  | "over-limit";
/** KST_CLASSIFIER_ROUTE_REFUSED: a classifier route cannot run for this request. */
export type ClassifierRouteRefusalReason =
  | "no-target"
  | "controller-unavailable"
  | "application-nodes-route"
  | "references-route"
  | "attachments-route";
/** KST_CLASSIFIER_TURN_NOT_RECORDED: a classifier turn's record did not land in the conversation, or the turn was abandoned. */
export type ClassifierRecordFailureReason =
  | "oversize"
  | "invalid-outcome"
  | "not-acknowledged"
  | "timeout"
  | "not-running"
  | "conversation-changed"
  | "abort-timeout";
/** KST_CLASSIFIER_ANSWER_REFUSED: a `classifier_answer` (or a message's form values) names no answerable question. */
export type ClassifierAnswerRefusalReason =
  | "no-pending"
  | "stale-turn"
  | "unknown-option"
  | "not-classifier-route"
  | "run-ended"
  | "wrong-answer-kind"
  | "form-values"
  | "application-nodes-question"
  | "references-question"
  | "attachments-question";
/**
 * KST_CLASSIFIER_SESSION_ROUTE_NOT_SAVED: a session route override could not be set. A failed write is the
 * system fault KST_PROJECT_HOST_OPERATION_FAILED.
 */
export type ClassifierSessionRouteFailureReason = "no-session" | "too-many-session-routes";

/** The browser store whose durable write the browser refused for quota. */
export type BrowserStorageQuotaComponent =
  | "accepted-history"
  | "browser-pglite"
  | "browser-pglite-registry"
  | "browser-sqlite"
  | "browser-sqlite-registry"
  | "storage-folder";
/**
 * Why a storage-backed folder refused a write other than for quota (KST_STORAGE_FOLDER_UNAVAILABLE).
 * `held` (another runtime holds the folder) comes only from the karstbox page.
 */
export type StorageFolderFailureReason = "unavailable" | "held" | "commit-failed";

/** The karstbox model bridge's provider routes (KST_MODEL_ROUTE_CREDENTIAL_REFUSED, KST_MODEL_PROVIDER_UNREACHABLE). */
export type BrowserModelRouteProvider = "anthropic" | "google" | "openrouter" | "xai";
/**
 * Why the karstbox model bridge refused or could not deliver a model request (KST_MODEL_ROUTE_NOT_FOUND,
 * KST_MODEL_ROUTE_CREDENTIAL_REFUSED, KST_MODEL_PROVIDER_UNREACHABLE).
 */
export type BrowserModelRouteRefusalReason =
  | "unknown-route"
  | "no-replay"
  | "no-replay-result"
  | "model-needs-guest-network"
  | "credential-shape"
  | "provider-unreachable"
  | "guest-network-unavailable";

/** Why an empty history-sourced project has no usable opening file. */
export type ProjectOpeningRefusalReason = "opening-missing" | "opening-invalid";

export type AgentConfigurationRegistry = "protocol" | "instruction-set";
export type AgentProtocolCompositionFailureReason = "duplicate-tool-name";

export const PROJECT_PROMOTION_HOLD_REASONS = Object.freeze([
  "stale-accepted-head",
  "accepted-head-conflict",
  "nonterminal-promotion",
  "publication-mismatch",
  "lifecycle-mismatch",
  "browser-reopen-refused",
  "browser-reopen-mismatch",
  "retention-limit",
  "cursor-invalid",
  "gateway-release-mismatch",
  "worker-quiescing",
] as const);
export type ProjectPromotionHoldReason = (typeof PROJECT_PROMOTION_HOLD_REASONS)[number];

export const PROJECT_PROMOTION_AUTHORITY_FAILURE_REASONS = Object.freeze([
  "state-corrupt",
  "receipt-archive-absent",
  "state-write-failed",
  "publication-authority-failed",
  "lifecycle-authority-failed",
  "browser-reopen-failed",
] as const);
export type ProjectPromotionAuthorityFailureReason =
  (typeof PROJECT_PROMOTION_AUTHORITY_FAILURE_REASONS)[number];

/** Runtime owners, other than promotion authority, that can report an uncoded failure. */
export const PROJECT_RUNTIME_FAILURE_COMPONENTS = Object.freeze([
  "native-binding",
  "session-opening",
  "authoring-recovery",
  "helm-session",
  "history-browser",
  "browser-pglite-registry",
  "browser-pglite",
  "browser-sqlite-registry",
  "browser-sqlite",
  "program-end",
  "dependency-transaction",
  "configuration-commands",
  "secrets-commands",
  "boundary-channel",
  "authoring-worker",
  "boundary-mode",
] as const);
export type ProjectRuntimeFailureComponent = (typeof PROJECT_RUNTIME_FAILURE_COMPONENTS)[number];

export const PROJECT_AGENT_REQUEST_HOLD_REASONS = Object.freeze([
  "conflict",
  "reconciling",
  "stale-pre-apply-head",
  "acceptance-receipt-conflict",
  "acceptance-receipt-missing",
] as const);
export type ProjectAgentRequestHoldReason = (typeof PROJECT_AGENT_REQUEST_HOLD_REASONS)[number];

export type KarstConfigurationFailureReason =
  | "configuration-not-file"
  | "configuration-symlink"
  | "unreadable"
  | "malformed-json"
  | "not-object"
  | "unknown-key"
  | "missing-key"
  | "unsupported-data-kind"
  | "unsupported-catalog-prompt"
  | "unsupported-agent-network"
  | "malformed-network-allow"
  | "malformed-network-prefix"
  | "malformed-network-relay"
  | "candidate-discovery-mismatch"
  | "empty-protocol-population"
  | "duplicate-protocol"
  | "malformed-identity"
  | "ssr-image-requires-bootstrap"
  | "conflicting-authoring-settings"
  | "unsupported-executor-pair"
  | "unsupported-type-checker"
  | "unsupported-entry-module"
  | "entry-outside-source"
  | "entry-in-route-directory"
  | "duplicate-oidc-provider"
  | "reserved-role-name"
  | "duplicate-role";

export type ControlPublicationFailureReason =
  | "path-too-long"
  | "address-in-use"
  | "occupied-path"
  | "directory-unavailable";

/** `uncoded-failure`: an uncoded error a project command reports through this code (`reportProjectError`). */
export type ControlConnectionFailureReason =
  | "connect-failed"
  | "read-failed"
  | "write-failed"
  | "uncoded-failure";

export type ProjectHostFailureReason =
  | "activity-log-read-failed"
  | "root-canonicalization-failed"
  | "control-directory-failed"
  | "control-bind-failed"
  | "control-publication-check-failed"
  | "control-publication-mismatch"
  | "control-cleanup-failed"
  | "session-state-failed"
  | "invalid-entropy"
  // An uncoded error `start` or the bin boundary reports through this code.
  | "uncoded-failure";

export type ControlProtocolFailureReason =
  | "empty-frame"
  | "oversized-frame"
  | "invalid-utf8"
  | "invalid-json"
  | "invalid-shape"
  | "unknown-method"
  | "incompatible-revision"
  /** A streamed reply (the `export` archive) was cut or does not match its terminal line. */
  | "incomplete-stream";

export const AGENT_PROVIDER_CLIENT_FAILURE_REASONS = Object.freeze([
  "client-missing",
  "client-unusable",
  "invalid-selection",
] as const);
export type AgentProviderClientFailureReason =
  (typeof AGENT_PROVIDER_CLIENT_FAILURE_REASONS)[number];

/** Why Helm cannot start `pi --mode rpc`. */
export const HELM_CLIENT_FAILURE_REASONS = Object.freeze(["client-missing"] as const);
export type HelmClientFailureReason = (typeof HELM_CLIENT_FAILURE_REASONS)[number];

/** Closed Pi settings/configuration failure reasons. */
const HELM_SETTINGS_FAILURE_REASON_REGISTRY = Object.freeze({
  "invalid-input": true,
  "unknown-provider": true,
  "unsupported-login": true,
  "store-unavailable": true,
  "settings-overridden": true,
  "settings-conflict": true,
  "credential-conflict": true,
  "credential-committed": true,
  "operation-failed": true,
  "guest-network-unavailable": true,
  "karst-key-refused": true,
  "karst-key-wrong-workspace": true,
  "karst-key-management": true,
  "karst-key-unchecked": true,
  "karst-key-list-full": true,
  "karst-key-login": true,
  "karst-balance-empty": true,
  "karst-retry-failed": true,
} satisfies Readonly<Record<HelmConfigurationCode, true>>);
export const HELM_SETTINGS_FAILURE_REASONS = Object.freeze(
  Object.keys(HELM_SETTINGS_FAILURE_REASON_REGISTRY) as HelmConfigurationCode[],
);
export type HelmSettingsFailureReason = HelmConfigurationCode;
/** The reasons no settings choice repairs: Pi's stores or its configuration call failed. */
export type HelmSettingsStoreFailureReason = Extract<
  HelmSettingsFailureReason,
  "store-unavailable" | "operation-failed"
>;
const HELM_SETTINGS_STORE_FAILURE_REASONS: ReadonlySet<HelmSettingsFailureReason> = new Set([
  "store-unavailable",
  "operation-failed",
]);

/** Why a browser command was refused or its transition was unconfirmed. */
export const HELM_COMMAND_REFUSAL_REASONS = Object.freeze([
  "not-allowlisted",
  "malformed",
  "oversize",
  "context-stale",
  "transition-busy",
  "hydration-failed",
  "session-not-found",
  "navigation-failed",
] as const);
export type HelmCommandRefusalReason = (typeof HELM_COMMAND_REFUSAL_REASONS)[number];
export type ProviderSessionConflictReason =
  | "session-in-use"
  | "transition-in-use"
  | "claim-invalid";
export type ProviderSessionSelectionReason =
  | "no-session"
  | "ambiguous"
  | "unsafe-transition"
  | "selection-unavailable"
  | "not-development-conversation";

export type AgentAttachmentRefusalReason =
  | "held"
  | "no-accepted-head"
  | "invalid-credential"
  | "no-live-attachment"
  | "unknown-attachment";

export type BootstrapFailureReason =
  | "capture-unstable"
  | "capture-failed"
  | "entry-module-missing"
  | "gate-refused";

export type MutationLeaseRefusalReason =
  | "path-too-long"
  | "held"
  | "occupied-path"
  | "identity-changed";

export type MutationLeaseHostFailureReason =
  | "directory-failed"
  | "bind-failed"
  | "probe-failed"
  | "recovery-failed"
  | "publication-check-failed"
  | "publication-mismatch"
  | "cleanup-failed"
  | "invalid-entropy";

export type ProjectEndpointFailureReason = "invalid-port" | "address-in-use";

export type ProjectEndpointHostFailureReason = "bind-failed" | "cleanup-failed";

export type InvalidProjectEndpointPortClassification =
  | "non-finite"
  | "non-integer"
  | "zero"
  | "below-range"
  | "above-range";

export type ProjectEndpointPortEvidence =
  | {
      readonly kind: "requested";
      readonly value: number;
    }
  | {
      readonly kind: "invalid";
      readonly classification: InvalidProjectEndpointPortClassification;
    };

/**
 * KST_DEPENDENCY_NOT_INSTALLED: why a dependency change was not installed, or why a source-mode start refused the
 * project's own packages (`not-installed`, `release-package`).
 */
export type DependencyInstallFailureReason =
  | "no-lockfile"
  | "install-failed"
  | "files-changed"
  | "not-installed"
  | "release-package";
/** KST_DEPENDENCY_FILE_UNUSABLE: why a dependency file cannot be read or recorded. */
export type DependencyFileFailureReason =
  | "not-regular"
  | "unreadable"
  | "not-utf8"
  | "too-large"
  | "too-many-files"
  | "total-too-large"
  | "write-back-failed";
const DEPENDENCY_FILE_FAILURE_REASONS: ReadonlySet<string> = new Set<DependencyFileFailureReason>([
  "not-regular",
  "unreadable",
  "not-utf8",
  "too-large",
  "too-many-files",
  "total-too-large",
  "write-back-failed",
]);
/** What started a dependency change. */
export type DependencyChangeOrigin =
  | "add"
  | "remove"
  | "update"
  | "observed"
  | "restore"
  | "vendor";
const DEPENDENCY_CHANGE_ORIGINS: ReadonlySet<string> = new Set<DependencyChangeOrigin>([
  "add",
  "remove",
  "update",
  "observed",
  "restore",
  "vendor",
]);
/** KST_DEPENDENCY_REQUEST_INVALID: why a dependency operation was refused before it changed anything. */
export type DependencyRequestRefusalReason =
  | "release-package"
  | "not-declared"
  | "no-dependencies"
  | "unavailable";
const DEPENDENCY_REQUEST_REFUSAL_REASONS: ReadonlySet<string> =
  new Set<DependencyRequestRefusalReason>([
    "release-package",
    "not-declared",
    "no-dependencies",
    "unavailable",
  ]);

type ProjectRepair =
  | {
      readonly id: "reinstall-dependencies";
      readonly params: {
        readonly manager: "pnpm" | "npm" | null;
        readonly reason: DependencyInstallFailureReason;
        readonly command: string;
      };
    }
  | {
      readonly id: "fix-dependency-file";
      readonly params: { readonly file: string; readonly reason: DependencyFileFailureReason };
    }
  | {
      readonly id: "upgrade-project-release";
      readonly params: {
        readonly file: "package-lock.json" | "pnpm-lock.yaml";
        readonly reason: "integrity" | "missing";
        readonly recorded: string;
        readonly archive: string | null;
      };
    }
  | {
      readonly id: "replace-dependency";
      readonly params: { readonly package: string; readonly version: string };
    }
  | {
      readonly id: "revise-dependency-change";
      readonly params: { readonly changeId: string; readonly origin: DependencyChangeOrigin };
    }
  | {
      readonly id: "request-dependency-approval";
      readonly params: { readonly changeId: string; readonly reason: "declined" | "superseded" };
    }
  | {
      readonly id: "fix-dependency-request";
      readonly params: {
        readonly operation: "add" | "remove" | "update";
        readonly package: string;
        readonly reason: DependencyRequestRefusalReason;
      };
    }
  | {
      readonly id: "convert-to-package-lock";
      readonly params: { readonly phase: "launch" | "change" };
    }
  | { readonly id: "reload-karst-configuration"; readonly params: { readonly path: string } }
  | { readonly id: "use-browser-runtime-template"; readonly params: { readonly path: string } }
  | { readonly id: "fix-karst-configuration-file"; readonly params: { readonly path: string } }
  | {
      readonly id: "report-system-fault";
      readonly params: { readonly reason: ProjectAuthStartFaultReason };
    }
  | { readonly id: "request-platform-role"; readonly params: { readonly role: "admin" } }
  | {
      readonly id: "set-auth-credential";
      readonly params: { readonly path: string; readonly name: string };
    }
  | { readonly id: "end-agent-runs"; readonly params: { readonly action: ProjectLifecycleAction } }
  | { readonly id: "recreate-project"; readonly params: { readonly path: string } }
  | {
      readonly id: "reset-project-again";
      readonly params: { readonly path: string; readonly command: string };
    }
  | { readonly id: "reset-from-helm"; readonly params: { readonly path: string } }
  | { readonly id: "reset-database-by-hand"; readonly params: { readonly kind: string } }
  | {
      readonly id: "fix-project-env-file";
      readonly params: {
        readonly path: string;
        readonly line: string;
        readonly reason: ProjectEnvLineFault;
      };
    }
  | { readonly id: "reload-project-env"; readonly params: { readonly path: string } }
  | {
      readonly id: "revise-secret-change";
      readonly params: {
        readonly path: string;
        readonly reason: ProjectSecretChangeFault;
        readonly change?: string;
      };
    }
  | {
      readonly id: "configure-classifier";
      readonly params: { readonly reason: ClassifierUnavailableDiagnosticReason };
    }
  | {
      readonly id: "choose-classifier-route";
      readonly params: { readonly reason: ClassifierRouteRefusalReason };
    }
  | {
      readonly id: "repair-classifier-file";
      readonly params: { readonly file: "settings" | "route" };
    }
  | { readonly id: "resend-prompt"; readonly params: Record<string, never> }
  | {
      readonly id: "replace-project-for-replay";
      readonly params: { readonly reason: ReplayLoadRefusalReasonV1 };
    }
  | {
      readonly id: "report-system-fault";
      readonly params: { readonly step: ReplayLoadFailedStepV1 };
    }
  | { readonly id: "wait-for-classifier-turn"; readonly params: { readonly command: string } }
  | { readonly id: "open-app-conversation"; readonly params: { readonly id: string } }
  | {
      readonly id: "use-supported-conversation-command";
      readonly params: { readonly command: string; readonly preset: ConversationPresetId };
    }
  | {
      readonly id: "start-new-conversation";
      readonly params: {
        readonly conversationId: string;
        readonly instructionSet: readonly string[];
      };
    }
  | {
      readonly id: "report-system-fault";
      readonly params: {
        readonly component: "classifier-record";
        readonly reason: ClassifierRecordFailureReason;
      };
    }
  | {
      readonly id: "report-system-fault";
      readonly params: {
        readonly component: MessageRecordComponent;
        readonly reason: PageRecordFailureReason;
      };
    }
  | {
      readonly id: "review-message-attachments";
      readonly params: { readonly reason: HelmAttachmentRefusalReason };
    }
  | {
      readonly id: "review-attachment-read";
      readonly params: { readonly reason: HelmAttachmentUnreadableReason };
    }
  | { readonly id: "use-page-snapshot"; readonly params: { readonly snapshotId: string } }
  | {
      readonly id: "refresh-classifier-answer";
      readonly params: { readonly reason: ClassifierAnswerRefusalReason; readonly turnId: string };
    }
  | {
      readonly id: "review-classifier-session-route";
      readonly params: { readonly reason: ClassifierSessionRouteFailureReason };
    }
  | {
      readonly id: "reselect-page-element";
      readonly params: { readonly selections: readonly number[] };
    }
  | {
      readonly id: "open-program-chat";
      readonly params:
        | { readonly owner: "project" }
        | { readonly owner: "program"; readonly programId: string };
    }
  | {
      readonly id: "reload-current-release";
      readonly params: {
        readonly setting: "execution.runtimeTracking";
        readonly page: boolean;
        readonly running: boolean;
      };
    }
  | {
      readonly id: "repair-held-source";
      readonly params: {
        readonly reason: StartupUpgradeHeldReasonV1;
        readonly sourceMode: "folder" | "history";
      };
    }
  | {
      /** KST_PROGRAM_GENERATION_REFUSED `busy`; the generation run's other refusals are program diagnostics. */
      readonly id: "retry-after";
      readonly params: {
        readonly reason: "busy";
        readonly programId: string;
        readonly runId: string;
      };
    }
  | {
      /**
       * KST_AUTHORING_STOPPED `retry-after` when the service comes back by itself (`stopped`, `restarting`),
       * KST_AUTHORING_STOPPED_NOT_RESTARTED `restart-service` when nothing restarts it (`crash-loop`, `no-supervisor`).
       */
      readonly id: "retry-after" | "restart-service";
      readonly params: { readonly reason: AuthoringUnavailableReason };
    }
  | {
      /** KST_AUTHORING_OUTCOME_UNKNOWN: a request in flight when the authoring side stopped. */
      readonly id: "retry-with-same-request-id";
      readonly params: { readonly request: string };
    }
  | {
      /** KST_PROGRAM_ENDED: a new turn in an ended program's conversation. */
      readonly id: "generate-fresh-program";
      readonly params: {
        readonly reason: ProgramEndedReason;
        readonly programId: string;
      };
    }
  | {
      readonly id: "select-empty-project-history";
      readonly params: {
        readonly requiredSchema: "source-complete-incremental-basis+authored-sites/6";
        readonly action: "select-absent-or-empty-location";
        /** Present when a header format marker differs: the value found and the one this runtime reads. */
        readonly reason?: "application-id" | "user-version" | "journal-mode";
        readonly found?: number;
        readonly expected?: number;
      };
    }
  | {
      readonly id: "install-or-select-agent-client";
      readonly params: {
        readonly component: "agent-provider-client";
        readonly reason: AgentProviderClientFailureReason;
        readonly harnesses: readonly string[];
      };
    }
  | {
      readonly id: "reinstall-karst";
      readonly params: {
        readonly component: "helm-agent-client";
        readonly reason: HelmClientFailureReason;
      };
    }
  | {
      readonly id: "send-allowlisted-helm-command" | "settle-helm-context";
      readonly params: {
        readonly component: "helm-commands";
        readonly reason: HelmCommandRefusalReason;
        readonly command?: string;
      };
    }
  | {
      readonly id: "restart-helm-session";
      readonly params: {
        readonly component: "helm-session";
        readonly exitCode: number | null;
        readonly signal: string | null;
      };
    }
  | {
      readonly id: "choose-idle-provider-session";
      readonly params: {
        readonly provider: "pi" | "claude";
        readonly sessionId: string;
        readonly reason: ProviderSessionConflictReason;
      };
    }
  | {
      readonly id: "resume-interrupted-helm-session";
      readonly params: { readonly sessionId: string };
    }
  | {
      readonly id: "choose-or-start-provider-session";
      readonly params: {
        readonly provider: "pi" | "claude";
        readonly reason: ProviderSessionSelectionReason;
      };
    }
  | {
      readonly id: "review-helm-settings";
      readonly params: {
        readonly component: "helm-settings";
        readonly reason: HelmSettingsFailureReason;
      };
    }
  | {
      readonly id: "report-system-fault";
      readonly params: {
        readonly component: "helm-settings";
        readonly reason: HelmSettingsStoreFailureReason;
      };
    }
  | {
      readonly id: "run-from-project-root";
      readonly params: { readonly cwd: string; readonly marker: "karst.config.json" };
    }
  | {
      readonly id: "move-project-path";
      readonly params: { readonly path: string; readonly reason: "whitespace-on-macos" };
    }
  | {
      readonly id: "fix-karst-configuration";
      readonly params: {
        readonly path: string;
        readonly reason: KarstConfigurationFailureReason;
      };
    }
  | {
      readonly id: "set-native-filesystem";
      readonly params: { readonly path: string; readonly nativeFilesystem: boolean };
    }
  | {
      readonly id: "remove-project-source-folder";
      readonly params: { readonly path: string; readonly folder: "src" | "public" };
    }
  | {
      readonly id: "eject-project-sources";
      readonly params: { readonly command: "karst eject"; readonly reason: "folder-required" };
    }
  | {
      readonly id: "write-project-opening";
      readonly params: {
        readonly path: string;
        readonly reason: ProjectOpeningRefusalReason;
      };
    }
  | {
      readonly id: "report-system-fault";
      readonly params: { readonly component: "source-synchronization" };
    }
  | {
      readonly id: "resolve-project-control-socket";
      readonly params: {
        readonly path: string;
        readonly reason: ControlPublicationFailureReason;
        readonly limit?: number;
        readonly actual?: number;
      };
    }
  | {
      readonly id: "resolve-project-mutation-lease";
      readonly params: {
        readonly path: string;
        readonly reason: MutationLeaseRefusalReason;
        readonly limit?: number;
        readonly actual?: number;
      };
    }
  | {
      readonly id: "report-system-fault";
      readonly params: {
        readonly component:
          | "project-control"
          | "project-foundation"
          | "project-mutation-lease"
          | "project-endpoint";
        readonly reason:
          | ControlConnectionFailureReason
          | ControlProtocolFailureReason
          | ProjectHostFailureReason
          | MutationLeaseHostFailureReason
          | ProjectEndpointHostFailureReason;
      };
    }
  | {
      readonly id: "report-system-fault";
      readonly params: {
        readonly component: "project-promotion";
        readonly reason: ProjectPromotionAuthorityFailureReason;
        readonly evidence: string;
      };
    }
  | {
      readonly id: "report-system-fault";
      readonly params: {
        readonly component: ProjectRuntimeFailureComponent;
        readonly evidence: string;
      };
    }
  | {
      readonly id: "release-or-wait-for-agent-attachment";
      readonly params: {
        readonly path: string;
        readonly reason: AgentAttachmentRefusalReason;
      };
    }
  | {
      readonly id: "fix-project-bootstrap";
      readonly params: {
        readonly path: string;
        readonly reason: BootstrapFailureReason;
      };
    }
  | {
      readonly id: "retain-prior-project-application";
      readonly params: {
        readonly reason: "accepted-frozen-input-invalid" | "crossing-mismatch";
      };
    }
  | {
      readonly id: "retain-prior-project-application";
      readonly params: {
        readonly reason: ProjectPromotionHoldReason;
        readonly evidence: string;
      };
    }
  | {
      readonly id: "resolve-project-browser-endpoint";
      readonly params: {
        readonly host: "127.0.0.1";
        readonly port: ProjectEndpointPortEvidence;
        readonly reason: ProjectEndpointFailureReason;
      };
    }
  | {
      readonly id: "run-pnpm-start";
      readonly params: { readonly cwd: string };
    }
  | {
      readonly id: "retry-exact-agent-request";
      readonly params: {
        readonly requestKey: string;
        readonly reason: ProjectAgentRequestHoldReason;
      };
    }
  | {
      readonly id: "select-registered-agent-configuration";
      readonly params: {
        readonly path: string;
        readonly registry: AgentConfigurationRegistry;
        readonly identity: string;
      };
    }
  | {
      readonly id: "select-compatible-agent-protocols";
      readonly params: {
        readonly path: string;
        readonly reason: AgentProtocolCompositionFailureReason;
        readonly toolName: string;
        readonly protocols: readonly string[];
      };
    }
  | {
      readonly id: "await-ssr-activation-revision";
      readonly params: Record<string, never>;
    }
  | {
      readonly id: "free-browser-storage";
      readonly params: { readonly component: BrowserStorageQuotaComponent };
    }
  | {
      readonly id: "restore-storage-folder";
      readonly params: {
        readonly component: "storage-folder";
        readonly mount: string;
        readonly reason: StorageFolderFailureReason;
      };
    }
  | {
      readonly id: "choose-supported-model-provider";
      readonly params:
        | { readonly reason: "unknown-route" | "no-replay" | "no-replay-result" }
        | { readonly provider: "openrouter"; readonly reason: "model-needs-guest-network" };
    }
  | {
      readonly id: "log-in-with-api-key";
      readonly params: {
        readonly provider: BrowserModelRouteProvider;
        readonly reason: "credential-shape" | "guest-network-unavailable";
      };
    }
  | {
      readonly id: "retry-or-choose-model-provider";
      readonly params: {
        readonly provider: BrowserModelRouteProvider;
        readonly reason: "provider-unreachable";
      };
    };

const PROJECT_DIAGNOSTIC_CODE_LIST = [
  "KST_ACCOUNT_STORE_UNAVAILABLE",
  "KST_ROLE_REQUIRED",
  "KST_AUTH_CREDENTIAL_MISSING",
  "KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED",
  "KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED",
  "KST_RESET_AUTH_CONFIGURATION_UNREADABLE",
  "KST_HISTORY_LOCATION_NOT_EMPTY",
  "KST_STARTUP_UPGRADE_HELD",
  "KST_PROJECT_ROOT_MISSING",
  "KST_PROJECT_PATH_UNSUPPORTED",
  "KST_CONFIGURATION_INVALID",
  "KST_CONTROL_SOCKET_UNAVAILABLE",
  "KST_CONTROL_CONNECTION_FAILED",
  "KST_CONTROL_PROTOCOL_INVALID",
  "KST_PROJECT_HOST_OPERATION_FAILED",
  "KST_MUTATION_LEASE_UNAVAILABLE",
  "KST_MUTATION_LEASE_HOST_FAILED",
  "KST_AGENT_ATTACHMENT_REFUSED",
  "KST_PROJECT_BOOTSTRAP_REFUSED",
  "KST_PUBLICATION_HELD",
  "KST_BROWSER_PORT_UNAVAILABLE",
  "KST_BROWSER_ENDPOINT_HOST_FAILED",
  "KST_PROMOTION_HELD",
  "KST_PROMOTION_STATE_FAILED",
  "KST_PROJECT_SERVICE_NOT_RUNNING",
  "KST_AGENT_REQUEST_RECONCILING",
  "KST_UNKNOWN_AGENT_CONFIGURATION",
  "KST_DUPLICATE_AGENT_TOOL_NAME",
  "KST_AGENT_CLIENT_UNAVAILABLE",
  "KST_RUNTIME_OPERATION_FAILED",
  "KST_HELM_CLIENT_UNAVAILABLE",
  "KST_HELM_COMMAND_REFUSED",
  "KST_HELM_SESSION_ENDED",
  "KST_SSR_ACTIVATION_PENDING",
  "KST_HELM_SETTINGS_FAILED",
  "KST_HELM_SETTINGS_STORE_FAILED",
  "KST_PROVIDER_SESSION_IN_USE",
  "KST_HELM_TURN_INTERRUPTED",
  "KST_PROVIDER_SESSION_UNSELECTABLE",
  "KST_SOURCE_MODE_MISMATCH",
  "KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT",
  "KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT",
  "KST_SOURCE_FOLDER_REQUIRED",
  "KST_SOURCE_SYNC_NOT_APPLICABLE",
  "KST_PROJECT_OPENING_UNUSABLE",
  "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
  "KST_STORAGE_FOLDER_UNAVAILABLE",
  "KST_MODEL_ROUTE_NOT_FOUND",
  "KST_MODEL_ROUTE_CREDENTIAL_REFUSED",
  "KST_MODEL_PROVIDER_UNREACHABLE",
  "KST_AUTHORING_STOPPED",
  "KST_AUTHORING_STOPPED_NOT_RESTARTED",
  "KST_CLASSIFIER_UNAVAILABLE",
  "KST_CLASSIFIER_ROUTE_REFUSED",
  "KST_CLASSIFIER_TURN_BUSY",
  "KST_CLASSIFIER_TURN_NOT_RECORDED",
  "KST_CLASSIFIER_ANSWER_REFUSED",
  "KST_CLASSIFIER_SESSION_ROUTE_NOT_SAVED",
  "KST_CLASSIFIER_SETTINGS_UNREADABLE",
  "KST_CONTEXT_SELECTION_CANCELLED",
  "KST_APP_CONVERSATION_NOT_FOUND",
  "KST_CONVERSATION_COMMAND_REFUSED",
  "KST_CONVERSATION_INSTRUCTION_SET_GONE",
  "KST_SEND_CANCELLED",
  "KST_REPLAY_IN_PLACE_REFUSED",
  "KST_REPLAY_IN_PLACE_FAILED",
  "KST_PAGE_SELECTION_STALE",
  "KST_PAGE_SELECTION_OUTSIDE_CHAT",
  "KST_RUNTIME_TRACKING_MISMATCH",
  "KST_PAGE_SNAPSHOT_UNAVAILABLE",
  "KST_PAGE_CONTEXT_NOT_RECORDED",
  "KST_HELM_ATTACHMENT_REFUSED",
  "KST_HELM_ATTACHMENT_UNREADABLE",
  "KST_DEPENDENCY_NOT_INSTALLED",
  "KST_DEPENDENCY_FILE_UNUSABLE",
  "KST_RELEASE_ARCHIVE_MISMATCH",
  "KST_INSTALL_SCRIPT_SKIPPED",
  "KST_DEPENDENCY_CHANGE_ADMISSION_FAILED",
  "KST_DEPENDENCY_CHANGE_NOT_APPROVED",
  "KST_DEPENDENCY_REQUEST_INVALID",
  "KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED",
  "KST_CONFIGURATION_CHANGED_ON_DISK",
  "KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY",
  "KST_RESTART_CONFIGURATION_INVALID",
  "KST_AGENT_RUNS_ACTIVE",
  "KST_STARTER_RECORD_UNUSABLE",
  "KST_RESET_INCOMPLETE",
  "KST_NO_RESET_PENDING",
  "KST_RESET_MANAGED_DATABASE",
  "KST_ENV_FILE_LINE_INVALID",
  "KST_ENV_FILE_CHANGED_ON_DISK",
  "KST_SECRET_CHANGE_INVALID",
  "KST_AUTHORING_OUTCOME_UNKNOWN",
  "KST_PROGRAM_GENERATION_REFUSED",
  "KST_PROGRAM_ENDED",
] as const satisfies readonly ProjectDiagnosticCode[];
type MissingProjectDiagnosticCode = Exclude<
  ProjectDiagnosticCode,
  (typeof PROJECT_DIAGNOSTIC_CODE_LIST)[number]
>;
/** A code of the union missing from the list fails to compile here, named in the error. */
const PROJECT_DIAGNOSTIC_CODES: ReadonlySet<ProjectDiagnosticCode> &
  Record<MissingProjectDiagnosticCode, never> = new Set(PROJECT_DIAGNOSTIC_CODE_LIST);
const CLASSIFIER_UNAVAILABLE_REASONS: ReadonlySet<string> =
  new Set<ClassifierUnavailableDiagnosticReason>([
    "missing-key",
    "rejected-key",
    "egress-unavailable",
    "timeout",
    "aborted",
    "http-error",
    "invalid-response",
    "over-limit",
  ]);
const CLASSIFIER_ROUTE_REFUSAL_REASONS: ReadonlySet<string> = new Set<ClassifierRouteRefusalReason>(
  [
    "no-target",
    "controller-unavailable",
    "application-nodes-route",
    "references-route",
    "attachments-route",
  ],
);
const CLASSIFIER_RECORD_FAILURE_REASONS: ReadonlySet<string> =
  new Set<ClassifierRecordFailureReason>([
    "oversize",
    "invalid-outcome",
    "not-acknowledged",
    "timeout",
    "not-running",
    "conversation-changed",
    "abort-timeout",
  ]);
const CLASSIFIER_ANSWER_REFUSAL_REASONS: ReadonlySet<string> =
  new Set<ClassifierAnswerRefusalReason>([
    "no-pending",
    "stale-turn",
    "unknown-option",
    "not-classifier-route",
    "run-ended",
    "wrong-answer-kind",
    "form-values",
    "application-nodes-question",
    "references-question",
    "attachments-question",
  ]);
const CLASSIFIER_SESSION_ROUTE_FAILURE_REASONS: ReadonlySet<string> =
  new Set<ClassifierSessionRouteFailureReason>(["no-session", "too-many-session-routes"]);

const KARST_CONFIGURATION_REASONS: ReadonlySet<KarstConfigurationFailureReason> = new Set([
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
const CONTROL_PUBLICATION_REASONS: ReadonlySet<ControlPublicationFailureReason> = new Set([
  "path-too-long",
  "address-in-use",
  "occupied-path",
  "directory-unavailable",
]);
const CONTROL_CONNECTION_REASONS: ReadonlySet<ControlConnectionFailureReason> = new Set([
  "connect-failed",
  "read-failed",
  "write-failed",
  "uncoded-failure",
]);
const CONTROL_PROTOCOL_REASONS: ReadonlySet<ControlProtocolFailureReason> = new Set([
  "empty-frame",
  "oversized-frame",
  "invalid-utf8",
  "invalid-json",
  "invalid-shape",
  "unknown-method",
  "incompatible-revision",
  "incomplete-stream",
]);
const PROJECT_HOST_REASONS: ReadonlySet<ProjectHostFailureReason> = new Set([
  "activity-log-read-failed",
  "root-canonicalization-failed",
  "control-directory-failed",
  "control-bind-failed",
  "control-publication-check-failed",
  "control-publication-mismatch",
  "control-cleanup-failed",
  "session-state-failed",
  "invalid-entropy",
  "uncoded-failure",
]);
const MUTATION_REFUSAL_REASONS: ReadonlySet<MutationLeaseRefusalReason> = new Set([
  "path-too-long",
  "held",
  "occupied-path",
  "identity-changed",
]);
const MUTATION_HOST_REASONS: ReadonlySet<MutationLeaseHostFailureReason> = new Set([
  "directory-failed",
  "bind-failed",
  "probe-failed",
  "recovery-failed",
  "publication-check-failed",
  "publication-mismatch",
  "cleanup-failed",
  "invalid-entropy",
]);
const AGENT_PROVIDER_CLIENT_REASON_SET: ReadonlySet<AgentProviderClientFailureReason> = new Set(
  AGENT_PROVIDER_CLIENT_FAILURE_REASONS,
);
const HELM_CLIENT_REASON_SET: ReadonlySet<HelmClientFailureReason> = new Set(
  HELM_CLIENT_FAILURE_REASONS,
);
const HELM_SETTINGS_FAILURE_REASON_SET: ReadonlySet<HelmSettingsFailureReason> = new Set(
  HELM_SETTINGS_FAILURE_REASONS,
);
const HELM_COMMAND_REASON_SET: ReadonlySet<HelmCommandRefusalReason> = new Set(
  HELM_COMMAND_REFUSAL_REASONS,
);
function helmCommandRepairId(
  reason: HelmCommandRefusalReason,
): "send-allowlisted-helm-command" | "settle-helm-context" {
  return reason === "not-allowlisted" || reason === "malformed" || reason === "oversize"
    ? "send-allowlisted-helm-command"
    : "settle-helm-context";
}
/** Bound for the refused command type echoed in KST_HELM_COMMAND_REFUSED params. */
const HELM_REFUSED_COMMAND_MAX_CHARS = 128;
const AGENT_ATTACHMENT_REASONS: ReadonlySet<AgentAttachmentRefusalReason> = new Set([
  "held",
  "no-accepted-head",
  "invalid-credential",
  "no-live-attachment",
  "unknown-attachment",
]);
const BOOTSTRAP_REASONS: ReadonlySet<BootstrapFailureReason> = new Set([
  "capture-unstable",
  "capture-failed",
  "entry-module-missing",
  "gate-refused",
]);
const ENDPOINT_REFUSAL_REASONS: ReadonlySet<ProjectEndpointFailureReason> = new Set([
  "invalid-port",
  "address-in-use",
]);
const ENDPOINT_HOST_REASONS: ReadonlySet<ProjectEndpointHostFailureReason> = new Set([
  "bind-failed",
  "cleanup-failed",
]);
const INVALID_ENDPOINT_PORT_CLASSIFICATIONS: ReadonlySet<InvalidProjectEndpointPortClassification> =
  new Set(["non-finite", "non-integer", "zero", "below-range", "above-range"]);
const PROJECT_PROMOTION_HOLD_REASON_SET: ReadonlySet<ProjectPromotionHoldReason> = new Set(
  PROJECT_PROMOTION_HOLD_REASONS,
);
const PROJECT_PROMOTION_AUTHORITY_FAILURE_REASON_SET: ReadonlySet<ProjectPromotionAuthorityFailureReason> =
  new Set(PROJECT_PROMOTION_AUTHORITY_FAILURE_REASONS);
const PROJECT_RUNTIME_FAILURE_COMPONENT_SET: ReadonlySet<ProjectRuntimeFailureComponent> = new Set(
  PROJECT_RUNTIME_FAILURE_COMPONENTS,
);
const PROJECT_AGENT_REQUEST_HOLD_REASON_SET: ReadonlySet<ProjectAgentRequestHoldReason> = new Set(
  PROJECT_AGENT_REQUEST_HOLD_REASONS,
);
const isAgentRequestKey = (value: unknown): value is string =>
  typeof value === "string" &&
  value.startsWith("ar1_") &&
  isProjectContentDigest(value.slice("ar1_".length));
const diagnosticRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const exactDiagnosticKeys = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean => {
  const keys = Object.keys(value);
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((key) => Object.hasOwn(value, key)) && keys.every((key) => allowed.has(key))
  );
};
const optionalNumber = (value: unknown): boolean =>
  value === undefined || (typeof value === "number" && Number.isSafeInteger(value));

function recognizedEndpointPortEvidence(
  value: unknown,
  reason: ProjectEndpointFailureReason,
): boolean {
  if (!diagnosticRecord(value) || !Object.isFrozen(value)) return false;
  if (reason === "address-in-use") {
    return (
      exactDiagnosticKeys(value, ["kind", "value"]) &&
      value.kind === "requested" &&
      typeof value.value === "number" &&
      Number.isInteger(value.value) &&
      value.value >= 1 &&
      value.value <= 65_535
    );
  }
  return (
    exactDiagnosticKeys(value, ["kind", "classification"]) &&
    value.kind === "invalid" &&
    INVALID_ENDPOINT_PORT_CLASSIFICATIONS.has(
      value.classification as InvalidProjectEndpointPortClassification,
    )
  );
}

function recognizedRepair(error: {
  readonly code: ProjectDiagnosticCode;
  readonly fault: unknown;
  readonly repair: unknown;
}): boolean {
  const repair = error.repair as unknown;
  if (!diagnosticRecord(repair) || !exactDiagnosticKeys(repair, ["id", "params"])) return false;
  const params = repair.params;
  if (!diagnosticRecord(params)) return false;
  switch (error.code) {
    case "KST_STARTUP_UPGRADE_HELD":
      return (
        error.fault === "user" &&
        repair.id === "repair-held-source" &&
        exactDiagnosticKeys(params, ["reason", "sourceMode"]) &&
        (params.reason === "installed-dependencies" ||
          params.reason === "type-checker" ||
          params.reason === "admission-configuration") &&
        (params.sourceMode === "folder" || params.sourceMode === "history")
      );
    case "KST_HISTORY_LOCATION_NOT_EMPTY":
      return (
        error.fault === "system" &&
        repair.id === "select-empty-project-history" &&
        params.requiredSchema === "source-complete-incremental-basis+authored-sites/6" &&
        params.action === "select-absent-or-empty-location" &&
        (exactDiagnosticKeys(params, ["requiredSchema", "action"]) ||
          (exactDiagnosticKeys(params, [
            "requiredSchema",
            "action",
            "reason",
            "found",
            "expected",
          ]) &&
            (params.reason === "application-id" ||
              params.reason === "user-version" ||
              params.reason === "journal-mode") &&
            Number.isSafeInteger(params.found) &&
            Number.isSafeInteger(params.expected)))
      );
    case "KST_PROJECT_ROOT_MISSING":
      return (
        error.fault === "user" &&
        repair.id === "run-from-project-root" &&
        exactDiagnosticKeys(params, ["cwd", "marker"]) &&
        typeof params.cwd === "string" &&
        params.marker === "karst.config.json"
      );
    case "KST_PROJECT_PATH_UNSUPPORTED":
      return (
        error.fault === "user" &&
        repair.id === "move-project-path" &&
        exactDiagnosticKeys(params, ["path", "reason"]) &&
        typeof params.path === "string" &&
        params.reason === "whitespace-on-macos"
      );
    case "KST_ACCOUNT_STORE_UNAVAILABLE":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        PROJECT_AUTH_START_FAULT_REASONS.has(params.reason as ProjectAuthStartFaultReason)
      );
    case "KST_ROLE_REQUIRED":
      return (
        error.fault === "user" &&
        repair.id === "request-platform-role" &&
        exactDiagnosticKeys(params, ["role"]) &&
        params.role === "admin"
      );
    case "KST_AUTH_CREDENTIAL_MISSING":
      return (
        error.fault === "user" &&
        repair.id === "set-auth-credential" &&
        exactDiagnosticKeys(params, ["path", "name"]) &&
        typeof params.path === "string" &&
        typeof params.name === "string"
      );
    case "KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED":
    case "KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED":
    case "KST_RESET_AUTH_CONFIGURATION_UNREADABLE":
      return (
        error.fault === "user" &&
        repair.id === "fix-karst-configuration-file" &&
        exactDiagnosticKeys(params, ["path"]) &&
        typeof params.path === "string"
      );
    case "KST_CONFIGURATION_INVALID":
      return (
        error.fault === "user" &&
        repair.id === "fix-karst-configuration" &&
        exactDiagnosticKeys(params, ["path", "reason"]) &&
        typeof params.path === "string" &&
        KARST_CONFIGURATION_REASONS.has(params.reason as KarstConfigurationFailureReason)
      );
    case "KST_CONTROL_SOCKET_UNAVAILABLE":
      return (
        error.fault === "user" &&
        repair.id === "resolve-project-control-socket" &&
        exactDiagnosticKeys(params, ["path", "reason"], ["limit", "actual"]) &&
        typeof params.path === "string" &&
        CONTROL_PUBLICATION_REASONS.has(params.reason as ControlPublicationFailureReason) &&
        optionalNumber(params.limit) &&
        optionalNumber(params.actual)
      );
    case "KST_CONTROL_CONNECTION_FAILED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "project-control" &&
        CONTROL_CONNECTION_REASONS.has(params.reason as ControlConnectionFailureReason)
      );
    case "KST_CONTROL_PROTOCOL_INVALID":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "project-control" &&
        CONTROL_PROTOCOL_REASONS.has(params.reason as ControlProtocolFailureReason)
      );
    case "KST_PROJECT_HOST_OPERATION_FAILED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "project-foundation" &&
        PROJECT_HOST_REASONS.has(params.reason as ProjectHostFailureReason)
      );
    case "KST_MUTATION_LEASE_UNAVAILABLE":
      return (
        error.fault === "user" &&
        repair.id === "resolve-project-mutation-lease" &&
        exactDiagnosticKeys(params, ["path", "reason"], ["limit", "actual"]) &&
        typeof params.path === "string" &&
        MUTATION_REFUSAL_REASONS.has(params.reason as MutationLeaseRefusalReason) &&
        optionalNumber(params.limit) &&
        optionalNumber(params.actual)
      );
    case "KST_MUTATION_LEASE_HOST_FAILED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "project-mutation-lease" &&
        MUTATION_HOST_REASONS.has(params.reason as MutationLeaseHostFailureReason)
      );
    case "KST_AGENT_ATTACHMENT_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === "release-or-wait-for-agent-attachment" &&
        exactDiagnosticKeys(params, ["path", "reason"]) &&
        typeof params.path === "string" &&
        AGENT_ATTACHMENT_REASONS.has(params.reason as AgentAttachmentRefusalReason)
      );
    case "KST_PROJECT_BOOTSTRAP_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === "fix-project-bootstrap" &&
        exactDiagnosticKeys(params, ["path", "reason"]) &&
        typeof params.path === "string" &&
        BOOTSTRAP_REASONS.has(params.reason as BootstrapFailureReason)
      );
    case "KST_PUBLICATION_HELD":
      return (
        error.fault === "system" &&
        repair.id === "retain-prior-project-application" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        (params.reason === "accepted-frozen-input-invalid" || params.reason === "crossing-mismatch")
      );
    case "KST_BROWSER_PORT_UNAVAILABLE":
      return (
        error.fault === "user" &&
        repair.id === "resolve-project-browser-endpoint" &&
        exactDiagnosticKeys(params, ["host", "port", "reason"]) &&
        params.host === "127.0.0.1" &&
        ENDPOINT_REFUSAL_REASONS.has(params.reason as ProjectEndpointFailureReason) &&
        recognizedEndpointPortEvidence(params.port, params.reason as ProjectEndpointFailureReason)
      );
    case "KST_BROWSER_ENDPOINT_HOST_FAILED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "project-endpoint" &&
        ENDPOINT_HOST_REASONS.has(params.reason as ProjectEndpointHostFailureReason)
      );
    case "KST_PROMOTION_HELD":
      return (
        error.fault === "system" &&
        repair.id === "retain-prior-project-application" &&
        exactDiagnosticKeys(params, ["reason", "evidence"]) &&
        PROJECT_PROMOTION_HOLD_REASON_SET.has(params.reason as ProjectPromotionHoldReason) &&
        typeof params.evidence === "string" &&
        params.evidence.length <= 512
      );
    case "KST_PROMOTION_STATE_FAILED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason", "evidence"]) &&
        params.component === "project-promotion" &&
        PROJECT_PROMOTION_AUTHORITY_FAILURE_REASON_SET.has(
          params.reason as ProjectPromotionAuthorityFailureReason,
        ) &&
        typeof params.evidence === "string" &&
        params.evidence.length <= 512
      );
    case "KST_RUNTIME_OPERATION_FAILED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "evidence"]) &&
        PROJECT_RUNTIME_FAILURE_COMPONENT_SET.has(
          params.component as ProjectRuntimeFailureComponent,
        ) &&
        typeof params.evidence === "string" &&
        params.evidence.length <= 512
      );
    case "KST_SSR_ACTIVATION_PENDING":
      return (
        error.fault === "user" &&
        repair.id === "await-ssr-activation-revision" &&
        exactDiagnosticKeys(params, [])
      );
    case "KST_HELM_SETTINGS_FAILED":
      return (
        error.fault === "user" &&
        repair.id === "review-helm-settings" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "helm-settings" &&
        HELM_SETTINGS_FAILURE_REASON_SET.has(params.reason as HelmSettingsFailureReason) &&
        !HELM_SETTINGS_STORE_FAILURE_REASONS.has(params.reason as HelmSettingsFailureReason)
      );
    case "KST_HELM_SETTINGS_STORE_FAILED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "helm-settings" &&
        HELM_SETTINGS_STORE_FAILURE_REASONS.has(params.reason as HelmSettingsFailureReason)
      );
    case "KST_PROJECT_SERVICE_NOT_RUNNING":
      return (
        error.fault === "user" &&
        repair.id === "run-pnpm-start" &&
        exactDiagnosticKeys(params, ["cwd"]) &&
        typeof params.cwd === "string" &&
        params.cwd.length > 0
      );
    case "KST_AGENT_CLIENT_UNAVAILABLE":
      return (
        error.fault === "user" &&
        repair.id === "install-or-select-agent-client" &&
        exactDiagnosticKeys(params, ["component", "reason", "harnesses"]) &&
        params.component === "agent-provider-client" &&
        AGENT_PROVIDER_CLIENT_REASON_SET.has(params.reason as AgentProviderClientFailureReason) &&
        Array.isArray(params.harnesses) &&
        Object.isFrozen(params.harnesses) &&
        params.harnesses.length > 0 &&
        params.harnesses.length <= 8 &&
        params.harnesses.every(
          (harness, index, harnesses) =>
            typeof harness === "string" &&
            harness.length > 0 &&
            harnesses.indexOf(harness) === index,
        )
      );
    case "KST_HELM_CLIENT_UNAVAILABLE":
      return (
        error.fault === "user" &&
        repair.id === "reinstall-karst" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "helm-agent-client" &&
        HELM_CLIENT_REASON_SET.has(params.reason as HelmClientFailureReason)
      );
    case "KST_HELM_COMMAND_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === helmCommandRepairId(params.reason as HelmCommandRefusalReason) &&
        exactDiagnosticKeys(params, ["component", "reason"], ["command"]) &&
        params.component === "helm-commands" &&
        HELM_COMMAND_REASON_SET.has(params.reason as HelmCommandRefusalReason) &&
        (params.command === undefined ||
          (typeof params.command === "string" &&
            params.command.length > 0 &&
            params.command.length <= HELM_REFUSED_COMMAND_MAX_CHARS))
      );
    case "KST_HELM_SESSION_ENDED":
      return (
        error.fault === "user" &&
        repair.id === "restart-helm-session" &&
        exactDiagnosticKeys(params, ["component", "exitCode", "signal"]) &&
        params.component === "helm-session" &&
        (params.exitCode === null || Number.isSafeInteger(params.exitCode)) &&
        (params.signal === null || (typeof params.signal === "string" && params.signal.length > 0))
      );
    case "KST_PROVIDER_SESSION_IN_USE":
      return (
        error.fault === "user" &&
        repair.id === "choose-idle-provider-session" &&
        exactDiagnosticKeys(params, ["provider", "sessionId", "reason"]) &&
        (params.provider === "pi" || params.provider === "claude") &&
        typeof params.sessionId === "string" &&
        params.sessionId.length > 0 &&
        params.sessionId.length <= 256 &&
        (params.reason === "session-in-use" ||
          params.reason === "transition-in-use" ||
          params.reason === "claim-invalid")
      );
    case "KST_HELM_TURN_INTERRUPTED":
      return (
        error.fault === "user" &&
        repair.id === "resume-interrupted-helm-session" &&
        exactDiagnosticKeys(params, ["sessionId"]) &&
        typeof params.sessionId === "string" &&
        params.sessionId.length > 0 &&
        params.sessionId.length <= 256
      );
    case "KST_PROVIDER_SESSION_UNSELECTABLE":
      return (
        error.fault === "user" &&
        repair.id === "choose-or-start-provider-session" &&
        exactDiagnosticKeys(params, ["provider", "reason"]) &&
        (params.provider === "pi" || params.provider === "claude") &&
        (params.reason === "no-session" ||
          params.reason === "ambiguous" ||
          params.reason === "unsafe-transition" ||
          params.reason === "selection-unavailable" ||
          params.reason === "not-development-conversation")
      );
    case "KST_SOURCE_MODE_MISMATCH":
      return (
        error.fault === "user" &&
        repair.id === "set-native-filesystem" &&
        exactDiagnosticKeys(params, ["path", "nativeFilesystem"]) &&
        typeof params.path === "string" &&
        typeof params.nativeFilesystem === "boolean"
      );
    case "KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT":
      // Before any history exists the repair selects folder sourcing.
      return (
        error.fault === "user" &&
        repair.id === "set-native-filesystem" &&
        exactDiagnosticKeys(params, ["path", "nativeFilesystem"]) &&
        typeof params.path === "string" &&
        params.nativeFilesystem === true
      );
    case "KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT":
      // Once the history records history sourcing the repair removes the folder.
      return (
        error.fault === "user" &&
        repair.id === "remove-project-source-folder" &&
        exactDiagnosticKeys(params, ["path", "folder"]) &&
        typeof params.path === "string" &&
        (params.folder === "src" || params.folder === "public")
      );
    case "KST_SOURCE_FOLDER_REQUIRED":
      return (
        error.fault === "user" &&
        repair.id === "eject-project-sources" &&
        exactDiagnosticKeys(params, ["command", "reason"]) &&
        params.command === "karst eject" &&
        params.reason === "folder-required"
      );
    case "KST_PROJECT_OPENING_UNUSABLE":
      return (
        error.fault === "user" &&
        repair.id === "write-project-opening" &&
        exactDiagnosticKeys(params, ["path", "reason"]) &&
        typeof params.path === "string" &&
        (params.reason === "opening-missing" || params.reason === "opening-invalid")
      );
    case "KST_BROWSER_STORAGE_QUOTA_EXCEEDED":
      return (
        error.fault === "user" &&
        repair.id === "free-browser-storage" &&
        exactDiagnosticKeys(params, ["component"]) &&
        (params.component === "accepted-history" ||
          params.component === "browser-pglite" ||
          params.component === "browser-pglite-registry" ||
          params.component === "browser-sqlite" ||
          params.component === "browser-sqlite-registry" ||
          params.component === "storage-folder")
      );
    case "KST_STORAGE_FOLDER_UNAVAILABLE":
      return (
        error.fault === "user" &&
        repair.id === "restore-storage-folder" &&
        exactDiagnosticKeys(params, ["component", "mount", "reason"]) &&
        params.component === "storage-folder" &&
        typeof params.mount === "string" &&
        (params.reason === "unavailable" ||
          params.reason === "held" ||
          params.reason === "commit-failed")
      );
    case "KST_MODEL_ROUTE_NOT_FOUND":
      return (
        error.fault === "user" &&
        repair.id === "choose-supported-model-provider" &&
        ((exactDiagnosticKeys(params, ["reason"]) &&
          (params.reason === "unknown-route" ||
            params.reason === "no-replay" ||
            params.reason === "no-replay-result")) ||
          (exactDiagnosticKeys(params, ["provider", "reason"]) &&
            params.provider === "openrouter" &&
            params.reason === "model-needs-guest-network"))
      );
    case "KST_MODEL_ROUTE_CREDENTIAL_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === "log-in-with-api-key" &&
        exactDiagnosticKeys(params, ["provider", "reason"]) &&
        BROWSER_MODEL_ROUTE_PROVIDER_SET.has(params.provider as BrowserModelRouteProvider) &&
        (params.reason === "credential-shape" || params.reason === "guest-network-unavailable")
      );
    case "KST_MODEL_PROVIDER_UNREACHABLE":
      return (
        error.fault === "user" &&
        repair.id === "retry-or-choose-model-provider" &&
        exactDiagnosticKeys(params, ["provider", "reason"]) &&
        BROWSER_MODEL_ROUTE_PROVIDER_SET.has(params.provider as BrowserModelRouteProvider) &&
        params.reason === "provider-unreachable"
      );
    case "KST_AUTHORING_STOPPED":
    case "KST_AUTHORING_STOPPED_NOT_RESTARTED":
      return (
        error.fault === "system" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        AUTHORING_UNAVAILABLE_REASONS.includes(params.reason as AuthoringUnavailableReason) &&
        error.code === authoringUnavailableCode(params.reason as AuthoringUnavailableReason) &&
        repair.id === authoringUnavailableRepairId(params.reason as AuthoringUnavailableReason)
      );
    case "KST_AUTHORING_OUTCOME_UNKNOWN":
      return (
        error.fault === "system" &&
        repair.id === "retry-with-same-request-id" &&
        exactDiagnosticKeys(params, ["request"]) &&
        typeof params.request === "string" &&
        params.request.length <= 128
      );
    case "KST_PROGRAM_GENERATION_REFUSED":
      // Only the session set raises it as a project diagnostic: a browser command on a program
      // conversation whose generation run is running.
      return (
        error.fault === "user" &&
        repair.id === "retry-after" &&
        exactDiagnosticKeys(params, ["reason", "programId", "runId"]) &&
        params.reason === "busy" &&
        typeof params.programId === "string" &&
        params.programId.length > 0 &&
        typeof params.runId === "string" &&
        params.runId.length > 0
      );
    case "KST_PROGRAM_ENDED":
      // Only the session set raises it as a project diagnostic: a new turn in the conversation of
      // an ephemeral program that ended; every other surface's is program.
      return (
        error.fault === "user" &&
        repair.id === "generate-fresh-program" &&
        exactDiagnosticKeys(params, ["reason", "programId"]) &&
        (params.reason === "discarded" ||
          params.reason === "released" ||
          params.reason === "closed" ||
          params.reason === "restart") &&
        typeof params.programId === "string" &&
        params.programId.length > 0
      );
    case "KST_CLASSIFIER_SETTINGS_UNREADABLE":
      return (
        error.fault === "user" &&
        repair.id === "repair-classifier-file" &&
        exactDiagnosticKeys(params, ["file"]) &&
        (params.file === "settings" || params.file === "route")
      );
    case "KST_REPLAY_IN_PLACE_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === "replace-project-for-replay" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        (REPLAY_LOAD_REFUSAL_REASONS as readonly unknown[]).includes(params.reason)
      );
    case "KST_REPLAY_IN_PLACE_FAILED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["step"]) &&
        (REPLAY_LOAD_FAILED_STEPS as readonly unknown[]).includes(params.step)
      );
    case "KST_CONTEXT_SELECTION_CANCELLED":
    case "KST_SEND_CANCELLED":
      return (
        error.fault === "user" && repair.id === "resend-prompt" && exactDiagnosticKeys(params, [])
      );
    case "KST_PAGE_SELECTION_STALE":
      return (
        error.fault === "user" &&
        repair.id === "reselect-page-element" &&
        exactDiagnosticKeys(params, ["selections"]) &&
        Array.isArray(params.selections) &&
        params.selections.length > 0 &&
        params.selections.every(
          (position) => Number.isSafeInteger(position) && (position as number) >= 0,
        )
      );
    case "KST_PAGE_SELECTION_OUTSIDE_CHAT":
      return (
        error.fault === "user" &&
        repair.id === "open-program-chat" &&
        (params.owner === "project"
          ? exactDiagnosticKeys(params, ["owner"])
          : params.owner === "program" &&
            exactDiagnosticKeys(params, ["owner", "programId"]) &&
            typeof params.programId === "string" &&
            params.programId.length > 0)
      );
    case "KST_RUNTIME_TRACKING_MISMATCH":
      return (
        error.fault === "user" &&
        repair.id === "reload-current-release" &&
        exactDiagnosticKeys(params, ["setting", "page", "running"]) &&
        params.setting === "execution.runtimeTracking" &&
        typeof params.page === "boolean" &&
        typeof params.running === "boolean" &&
        params.page !== params.running
      );
    case "KST_CLASSIFIER_UNAVAILABLE":
      return (
        error.fault === "user" &&
        repair.id === "configure-classifier" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        CLASSIFIER_UNAVAILABLE_REASONS.has(params.reason as string)
      );
    case "KST_CLASSIFIER_ROUTE_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === "choose-classifier-route" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        CLASSIFIER_ROUTE_REFUSAL_REASONS.has(params.reason as string)
      );
    case "KST_APP_CONVERSATION_NOT_FOUND":
      return (
        error.fault === "user" &&
        repair.id === "open-app-conversation" &&
        exactDiagnosticKeys(params, ["id"]) &&
        typeof params.id === "string" &&
        params.id.length > 0 &&
        params.id.length <= 256
      );
    case "KST_CONVERSATION_COMMAND_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === "use-supported-conversation-command" &&
        exactDiagnosticKeys(params, ["command", "preset"]) &&
        CONVERSATION_PRESETS.includes(params.preset as ConversationPresetId) &&
        typeof params.command === "string" &&
        params.command.length > 0 &&
        params.command.length <= 128
      );
    case "KST_CONVERSATION_INSTRUCTION_SET_GONE":
      return (
        error.fault === "user" &&
        repair.id === "start-new-conversation" &&
        exactDiagnosticKeys(params, ["conversationId", "instructionSet"]) &&
        typeof params.conversationId === "string" &&
        params.conversationId.length > 0 &&
        params.conversationId.length <= 256 &&
        Array.isArray(params.instructionSet) &&
        params.instructionSet.length <= 32 &&
        params.instructionSet.every(
          (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 128,
        )
      );
    case "KST_CLASSIFIER_TURN_BUSY":
      return (
        error.fault === "user" &&
        repair.id === "wait-for-classifier-turn" &&
        exactDiagnosticKeys(params, ["command"]) &&
        typeof params.command === "string" &&
        params.command.length > 0 &&
        params.command.length <= 128
      );
    case "KST_PAGE_SNAPSHOT_UNAVAILABLE":
      return (
        error.fault === "user" &&
        repair.id === "use-page-snapshot" &&
        exactDiagnosticKeys(params, ["snapshotId"]) &&
        typeof params.snapshotId === "string" &&
        params.snapshotId.length > 0
      );
    case "KST_DEPENDENCY_NOT_INSTALLED":
      return (
        error.fault === "user" &&
        repair.id === "reinstall-dependencies" &&
        exactDiagnosticKeys(params, ["manager", "reason", "command"]) &&
        (params.manager === "pnpm" || params.manager === "npm" || params.manager === null) &&
        (params.reason === "no-lockfile" ||
          params.reason === "install-failed" ||
          params.reason === "files-changed" ||
          params.reason === "not-installed" ||
          params.reason === "release-package") &&
        typeof params.command === "string"
      );
    case "KST_DEPENDENCY_FILE_UNUSABLE":
      return (
        error.fault === "user" &&
        repair.id === "fix-dependency-file" &&
        exactDiagnosticKeys(params, ["file", "reason"]) &&
        typeof params.file === "string" &&
        params.file.length > 0 &&
        DEPENDENCY_FILE_FAILURE_REASONS.has(params.reason as string)
      );
    case "KST_RELEASE_ARCHIVE_MISMATCH":
      return (
        error.fault === "user" &&
        repair.id === "upgrade-project-release" &&
        exactDiagnosticKeys(params, ["file", "reason", "recorded", "archive"]) &&
        (params.file === "package-lock.json" || params.file === "pnpm-lock.yaml") &&
        (params.reason === "integrity" || params.reason === "missing") &&
        typeof params.recorded === "string" &&
        (params.reason === "missing" ? params.archive === null : typeof params.archive === "string")
      );
    case "KST_INSTALL_SCRIPT_SKIPPED":
      return (
        error.fault === "user" &&
        repair.id === "replace-dependency" &&
        exactDiagnosticKeys(params, ["package", "version"]) &&
        typeof params.package === "string" &&
        typeof params.version === "string"
      );
    case "KST_DEPENDENCY_CHANGE_ADMISSION_FAILED":
      return (
        error.fault === "user" &&
        repair.id === "revise-dependency-change" &&
        exactDiagnosticKeys(params, ["changeId", "origin"]) &&
        typeof params.changeId === "string" &&
        DEPENDENCY_CHANGE_ORIGINS.has(params.origin as string)
      );
    case "KST_DEPENDENCY_CHANGE_NOT_APPROVED":
      return (
        error.fault === "user" &&
        repair.id === "request-dependency-approval" &&
        exactDiagnosticKeys(params, ["changeId", "reason"]) &&
        typeof params.changeId === "string" &&
        (params.reason === "declined" || params.reason === "superseded")
      );
    case "KST_DEPENDENCY_REQUEST_INVALID":
      return (
        error.fault === "user" &&
        repair.id === "fix-dependency-request" &&
        exactDiagnosticKeys(params, ["operation", "package", "reason"]) &&
        (params.operation === "add" ||
          params.operation === "remove" ||
          params.operation === "update") &&
        typeof params.package === "string" &&
        DEPENDENCY_REQUEST_REFUSAL_REASONS.has(params.reason as string)
      );
    case "KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED":
      return (
        error.fault === "user" &&
        repair.id === "convert-to-package-lock" &&
        exactDiagnosticKeys(params, ["phase"]) &&
        (params.phase === "launch" || params.phase === "change")
      );
    case "KST_CONFIGURATION_CHANGED_ON_DISK":
      return (
        error.fault === "user" &&
        repair.id === "reload-karst-configuration" &&
        exactDiagnosticKeys(params, ["path"]) &&
        typeof params.path === "string"
      );
    case "KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY":
      return (
        error.fault === "user" &&
        repair.id === "use-browser-runtime-template" &&
        exactDiagnosticKeys(params, ["path"]) &&
        typeof params.path === "string"
      );
    case "KST_RESTART_CONFIGURATION_INVALID":
      return (
        error.fault === "user" &&
        repair.id === "fix-karst-configuration-file" &&
        exactDiagnosticKeys(params, ["path"]) &&
        typeof params.path === "string"
      );
    case "KST_AGENT_RUNS_ACTIVE":
      return (
        error.fault === "user" &&
        repair.id === "end-agent-runs" &&
        exactDiagnosticKeys(params, ["action"]) &&
        (params.action === "restart" || params.action === "reset")
      );
    case "KST_STARTER_RECORD_UNUSABLE":
      return (
        error.fault === "user" &&
        repair.id === "recreate-project" &&
        exactDiagnosticKeys(params, ["path"]) &&
        typeof params.path === "string"
      );
    case "KST_RESET_INCOMPLETE":
      return (
        error.fault === "user" &&
        repair.id === "reset-project-again" &&
        exactDiagnosticKeys(params, ["path", "command"]) &&
        typeof params.path === "string" &&
        typeof params.command === "string"
      );
    case "KST_NO_RESET_PENDING":
      return (
        error.fault === "user" &&
        repair.id === "reset-from-helm" &&
        exactDiagnosticKeys(params, ["path"]) &&
        typeof params.path === "string"
      );
    case "KST_RESET_MANAGED_DATABASE":
      return (
        error.fault === "user" &&
        repair.id === "reset-database-by-hand" &&
        exactDiagnosticKeys(params, ["kind"]) &&
        typeof params.kind === "string"
      );
    case "KST_ENV_FILE_LINE_INVALID":
      return (
        error.fault === "user" &&
        repair.id === "fix-project-env-file" &&
        exactDiagnosticKeys(params, ["path", "line", "reason"]) &&
        typeof params.path === "string" &&
        typeof params.line === "string" &&
        /^[1-9]\d*$/u.test(params.line) &&
        PROJECT_ENV_LINE_FAULTS.has(params.reason as string)
      );
    case "KST_ENV_FILE_CHANGED_ON_DISK":
      return (
        error.fault === "user" &&
        repair.id === "reload-project-env" &&
        exactDiagnosticKeys(params, ["path"]) &&
        typeof params.path === "string"
      );
    case "KST_SECRET_CHANGE_INVALID":
      return (
        error.fault === "user" &&
        repair.id === "revise-secret-change" &&
        exactDiagnosticKeys(params, ["path", "reason"], ["change"]) &&
        typeof params.path === "string" &&
        PROJECT_SECRET_CHANGE_FAULTS.has(params.reason as string) &&
        (params.change === undefined ||
          (typeof params.change === "string" && /^(?:0|[1-9]\d*)$/u.test(params.change)))
      );
    case "KST_PAGE_CONTEXT_NOT_RECORDED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        (params.component === "page-context-record" || params.component === "attachments-record") &&
        PAGE_RECORD_FAILURE_REASONS.has(params.reason as string)
      );
    case "KST_HELM_ATTACHMENT_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === "review-message-attachments" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        HELM_ATTACHMENT_REFUSAL_REASONS.has(params.reason as string)
      );
    case "KST_HELM_ATTACHMENT_UNREADABLE":
      return (
        error.fault === "user" &&
        repair.id === "review-attachment-read" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        (params.reason === "count-mismatch" || params.reason === "duplicate-session")
      );
    case "KST_CLASSIFIER_TURN_NOT_RECORDED":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component", "reason"]) &&
        params.component === "classifier-record" &&
        CLASSIFIER_RECORD_FAILURE_REASONS.has(params.reason as string)
      );
    case "KST_CLASSIFIER_ANSWER_REFUSED":
      return (
        error.fault === "user" &&
        repair.id === "refresh-classifier-answer" &&
        exactDiagnosticKeys(params, ["reason", "turnId"]) &&
        CLASSIFIER_ANSWER_REFUSAL_REASONS.has(params.reason as string) &&
        typeof params.turnId === "string" &&
        params.turnId.length <= 128
      );
    case "KST_CLASSIFIER_SESSION_ROUTE_NOT_SAVED":
      return (
        error.fault === "user" &&
        repair.id === "review-classifier-session-route" &&
        exactDiagnosticKeys(params, ["reason"]) &&
        CLASSIFIER_SESSION_ROUTE_FAILURE_REASONS.has(params.reason as string)
      );
    case "KST_SOURCE_SYNC_NOT_APPLICABLE":
      return (
        error.fault === "system" &&
        repair.id === "report-system-fault" &&
        exactDiagnosticKeys(params, ["component"]) &&
        params.component === "source-synchronization"
      );
    case "KST_AGENT_REQUEST_RECONCILING":
      return (
        error.fault === "system" &&
        repair.id === "retry-exact-agent-request" &&
        exactDiagnosticKeys(params, ["requestKey", "reason"]) &&
        isAgentRequestKey(params.requestKey) &&
        PROJECT_AGENT_REQUEST_HOLD_REASON_SET.has(params.reason as ProjectAgentRequestHoldReason)
      );
    case "KST_UNKNOWN_AGENT_CONFIGURATION":
      return (
        error.fault === "user" &&
        repair.id === "select-registered-agent-configuration" &&
        exactDiagnosticKeys(params, ["path", "registry", "identity"]) &&
        typeof params.path === "string" &&
        (params.registry === "protocol" || params.registry === "instruction-set") &&
        typeof params.identity === "string" &&
        params.identity.length > 0
      );
    case "KST_DUPLICATE_AGENT_TOOL_NAME":
      return (
        error.fault === "user" &&
        repair.id === "select-compatible-agent-protocols" &&
        exactDiagnosticKeys(params, ["path", "reason", "toolName", "protocols"]) &&
        typeof params.path === "string" &&
        params.reason === "duplicate-tool-name" &&
        typeof params.toolName === "string" &&
        params.toolName.length > 0 &&
        Array.isArray(params.protocols) &&
        Object.isFrozen(params.protocols) &&
        params.protocols.length > 1 &&
        params.protocols.every(
          (protocol, index, protocols) =>
            typeof protocol === "string" &&
            protocol.length > 0 &&
            (index === 0 || (protocols[index - 1] as string) < protocol),
        )
      );
    default:
      return false;
  }
}

/** A project diagnostic of this service's codes and repairs. */
export type ProjectServiceDiagnosticError = ProjectDiagnosticError<
  ProjectDiagnosticCode,
  ProjectRepair
>;

/**
 * `isProjectDiagnosticError` narrowed to this service's codes, for a site that reads a typed
 * `repair.params` field. It does not check the repair again: the typed constructor built it.
 */
export function isProjectServiceDiagnosticError(
  error: unknown,
): error is ProjectServiceDiagnosticError {
  return (
    isProjectDiagnosticError(error) &&
    PROJECT_DIAGNOSTIC_CODES.has(error.code as ProjectDiagnosticCode)
  );
}

/**
 * Whether error data from a Worker names one of this service's codes, a fault and a repair its
 * code offers. `decodeBoundaryError` rebuilds a project diagnostic only from data that passes;
 * other data arrives as a plain coded `Error`, which `isProjectDiagnosticError` refuses.
 */
export function isRecognizedProjectDiagnostic(data: {
  readonly code?: unknown;
  readonly fault?: unknown;
  readonly repair?: unknown;
}): data is {
  readonly code: ProjectDiagnosticCode;
  readonly fault: "user" | "system";
  readonly repair: ProjectRepair;
} {
  return (
    PROJECT_DIAGNOSTIC_CODES.has(data.code as ProjectDiagnosticCode) &&
    (data.fault === "user" || data.fault === "system") &&
    recognizedRepair(
      data as {
        readonly code: ProjectDiagnosticCode;
        readonly fault: unknown;
        readonly repair: unknown;
      },
    )
  );
}

export function projectRootMissing(cwd: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROJECT_ROOT_MISSING",
    "user",
    `current directory is not a Karst project root; expected ${cwd}/karst.config.json`,
    { id: "run-from-project-root", params: { cwd, marker: "karst.config.json" } },
  );
}

/**
 * macOS reads a child's command line through `ps`, which joins argv with spaces, so Karst's
 * launch checks cannot split a path that contains whitespace.
 */
export function projectPathUnsupported(path: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROJECT_PATH_UNSUPPORTED",
    "user",
    `on macOS a Karst project path cannot contain whitespace; move the project to a path without spaces: ${path}`,
    { id: "move-project-path", params: { path, reason: "whitespace-on-macos" } },
  );
}

/**
 * What a non-empty history location holds that this start cannot open or initialize: the
 * accepted-history format probe's refusal, a browser pool journal without its database, or
 * entries where a new project's opening history would be written.
 */
export type ProjectHistoryLocationCause =
  | { readonly reason: "absent" | "header-invalid" | "journal-without-database" }
  | { readonly reason: "opening-location-not-empty"; readonly entries: readonly string[] }
  | {
      readonly reason: "application-id" | "user-version" | "journal-mode";
      readonly found: number;
      readonly expected: number;
    };

const RESET_STARTS_FRESH = "Reset starts a fresh project.";

function historyLocationMessage(path: string, cause: ProjectHistoryLocationCause): string {
  const at = `project history at ${path}`;
  switch (cause.reason) {
    case "absent":
      return `${at} holds files but no history.sqlite. ${RESET_STARTS_FRESH}`;
    case "header-invalid":
      return `${at} holds a history.sqlite whose SQLite header is invalid. ${RESET_STARTS_FRESH}`;
    case "journal-without-database":
      return `${at} holds SQLite journal files but no history.sqlite. ${RESET_STARTS_FRESH}`;
    case "opening-location-not-empty":
      return `a new project's history location ${path} is not empty (it holds ${cause.entries.join(", ")}). ${RESET_STARTS_FRESH}`;
    case "user-version":
      return `${at} is format ${cause.found}; this release reads format ${cause.expected}. Only a release that reads format ${cause.found} opens it; back it up, then Reset starts a fresh project.`;
    case "application-id":
      return `${at} is not Karst history (SQLite application_id 0x${cause.found.toString(16)}; expected 0x${cause.expected.toString(16)}). ${RESET_STARTS_FRESH}`;
    case "journal-mode":
      return `${at} was written in SQLite journal mode ${journalMode(cause.found)}; this runtime reads ${journalMode(cause.expected)}. ${RESET_STARTS_FRESH}`;
  }
}

/** SQLite header bytes 18-19: 1 is the rollback journal, 2 is WAL. */
const journalMode = (byte: number): string =>
  byte === 2 ? "2 (WAL)" : byte === 1 ? "1 (rollback)" : String(byte);

export function projectHistoryLocationNotEmpty(
  path: string,
  cause: ProjectHistoryLocationCause,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_HISTORY_LOCATION_NOT_EMPTY",
    "system",
    historyLocationMessage(path, cause),
    {
      id: "select-empty-project-history",
      params: {
        requiredSchema: "source-complete-incremental-basis+authored-sites/6",
        action: "select-absent-or-empty-location",
        ...("found" in cause
          ? { reason: cause.reason, found: cause.found, expected: cause.expected }
          : {}),
      },
    },
  );
}

/**
 * The browser refused a durable write for quota. The
 * write is not acknowledged; an uncommitted transaction rolls back.
 */
export function browserStorageQuotaExceeded(
  component: BrowserStorageQuotaComponent,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
    "user",
    `durable write refused (${component}): the browser storage quota is exhausted; ` +
      "free browser storage, or export the project and reset",
    { id: "free-browser-storage", params: { component } },
    cause === undefined ? undefined : { cause },
  );
}

const BROWSER_MODEL_ROUTE_PROVIDER_SET: ReadonlySet<BrowserModelRouteProvider> = new Set([
  "anthropic",
  "google",
  "openrouter",
  "xai",
]);

/**
 * The karstbox model bridge refused a model request, or the browser or guest network
 * could not deliver it. `detail` names the request (method and upstream URL, never a header).
 */
export function browserModelRouteRefused(
  refusal:
    | Readonly<{ reason: "unknown-route" }>
    | Readonly<{ reason: "no-replay" }>
    | Readonly<{ reason: "no-replay-result" }>
    | Readonly<{ reason: "model-needs-guest-network"; provider: "openrouter" }>
    | Readonly<{
        reason: Exclude<
          BrowserModelRouteRefusalReason,
          "unknown-route" | "no-replay" | "no-replay-result" | "model-needs-guest-network"
        >;
        provider: BrowserModelRouteProvider;
      }>,
  detail: string,
): ProjectServiceDiagnosticError {
  const message = `browser model route refused (${refusal.reason}): ${detail}`;
  // `no-replay`: a `karst-replay` request while the service serves no replay. `no-replay-result`:
  // a replayed photo call's result request the served replay cannot answer.
  if (
    refusal.reason === "unknown-route" ||
    refusal.reason === "no-replay" ||
    refusal.reason === "no-replay-result"
  ) {
    return new ProjectDiagnosticError("KST_MODEL_ROUTE_NOT_FOUND", "user", message, {
      id: "choose-supported-model-provider",
      params: { reason: refusal.reason },
    });
  }
  // OpenRouter's Anthropic-format endpoint is reachable only over the guest network: no credential
  // repairs it, another model does.
  if (refusal.reason === "model-needs-guest-network") {
    return new ProjectDiagnosticError("KST_MODEL_ROUTE_NOT_FOUND", "user", message, {
      id: "choose-supported-model-provider",
      params: { provider: refusal.provider, reason: refusal.reason },
    });
  }
  if (refusal.reason === "credential-shape" || refusal.reason === "guest-network-unavailable") {
    return new ProjectDiagnosticError("KST_MODEL_ROUTE_CREDENTIAL_REFUSED", "user", message, {
      id: "log-in-with-api-key",
      params: { provider: refusal.provider, reason: refusal.reason },
    });
  }
  return new ProjectDiagnosticError("KST_MODEL_PROVIDER_UNREACHABLE", "user", message, {
    id: "retry-or-choose-model-provider",
    params: { provider: refusal.provider, reason: "provider-unreachable" },
  });
}

const STORAGE_FOLDER_FAILURES: Readonly<Record<StorageFolderFailureReason, string>> = {
  "commit-failed": "could not commit a write",
  unavailable: "is unavailable",
  held: "is held by another runtime",
};

/**
 * A storage-backed folder refused a write with EIO. `commit-failed`: the
 * write did not complete; `unavailable`: the folder could not be opened or its handler failed;
 * `held`: another runtime holds it. The write is not acknowledged.
 */
export function storageFolderFailed(
  mount: string,
  reason: StorageFolderFailureReason,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_STORAGE_FOLDER_UNAVAILABLE",
    "user",
    `storage-backed folder ${mount} ${STORAGE_FOLDER_FAILURES[reason]}; ` +
      "reload the page; if it persists, download a backup, then start fresh",
    { id: "restore-storage-folder", params: { component: "storage-folder", mount, reason } },
    cause === undefined ? undefined : { cause },
  );
}

export function karstConfigurationInvalid(
  path: string,
  reason: KarstConfigurationFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CONFIGURATION_INVALID",
    "user",
    `Karst configuration refused (${reason}) at ${path}: ${detail}`,
    { id: "fix-karst-configuration", params: { path, reason } },
    cause === undefined ? undefined : { cause },
  );
}

/**
 * KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED (`auth.mail` over SMTP) and KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED (`auth.oidc`) with auth enabled on the
 * browser-runtime profile, which signs in by password: its guest reaches no mail server and no
 * identity provider.
 */
export function authMethodUnsupportedOnBrowserRuntime(
  method: "mail" | "oidc",
  path: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    method === "mail"
      ? "KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED"
      : "KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED",
    "user",
    method === "mail"
      ? `auth.mail over SMTP is not supported on the browser-runtime profile at ${path}; ` +
          'the browser runtime reaches no mail server. Set auth.mail to "console" or remove it'
      : `auth.oidc is not supported on the browser-runtime profile at ${path}; ` +
          "the browser runtime reaches no identity provider. Remove auth.oidc",
    { id: "fix-karst-configuration-file", params: { path } },
    cause === undefined ? undefined : { cause },
  );
}

/** KST_ACCOUNT_STORE_UNAVAILABLE from `karst start`: auth could not open, and the browser port never listened. */
export function projectAuthStartRefused(
  reason: ProjectAuthStartFaultReason,
  message: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_ACCOUNT_STORE_UNAVAILABLE",
    "system",
    message,
    { id: "report-system-fault", params: { reason } },
    cause === undefined ? undefined : { cause },
  );
}

/** KST_AUTH_CREDENTIAL_MISSING: `.env` lacks a credential the `auth` block needs. Names the variable, never a value. */
export function projectAuthCredentialMissing(
  path: string,
  name: string,
  why: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_AUTH_CREDENTIAL_MISSING",
    "user",
    `${name} is not set in ${path}, and ${why}, so the project service did not start. ` +
      "Set it there and start again",
    { id: "set-auth-credential", params: { path, name } },
  );
}

export function controlPublicationFailed(
  path: string,
  reason: ControlPublicationFailureReason,
  detail: string,
  options: { readonly limit?: number; readonly actual?: number; readonly cause?: unknown } = {},
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CONTROL_SOCKET_UNAVAILABLE",
    "user",
    `project control socket publication refused (${reason}) at ${path}: ${detail}`,
    {
      id: "resolve-project-control-socket",
      params: {
        path,
        reason,
        ...(options.limit === undefined ? {} : { limit: options.limit }),
        ...(options.actual === undefined ? {} : { actual: options.actual }),
      },
    },
    options.cause === undefined ? undefined : { cause: options.cause },
  );
}

export function controlConnectionFailed(
  path: string,
  reason: ControlConnectionFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CONTROL_CONNECTION_FAILED",
    "system",
    `project control connection failed (${reason}) at ${path}: ${detail}`,
    { id: "report-system-fault", params: { component: "project-control", reason } },
    cause === undefined ? undefined : { cause },
  );
}

export function controlProtocolFailed(
  reason: ControlProtocolFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CONTROL_PROTOCOL_INVALID",
    "system",
    `project control protocol refused (${reason}): ${detail}`,
    { id: "report-system-fault", params: { component: "project-control", reason } },
    cause === undefined ? undefined : { cause },
  );
}

export function projectHostFailed(
  path: string,
  reason: ProjectHostFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROJECT_HOST_OPERATION_FAILED",
    "system",
    `project foundation host operation failed (${reason}) at ${path}: ${detail}`,
    { id: "report-system-fault", params: { component: "project-foundation", reason } },
    cause === undefined ? undefined : { cause },
  );
}

export function mutationLeaseRefused(
  path: string,
  reason: MutationLeaseRefusalReason,
  detail: string,
  options: { readonly limit?: number; readonly actual?: number; readonly cause?: unknown } = {},
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_MUTATION_LEASE_UNAVAILABLE",
    "user",
    "project mutation lease refused (" + reason + ") at " + path + ": " + detail,
    {
      id: "resolve-project-mutation-lease",
      params: {
        path,
        reason,
        ...(options.limit === undefined ? {} : { limit: options.limit }),
        ...(options.actual === undefined ? {} : { actual: options.actual }),
      },
    },
    options.cause === undefined ? undefined : { cause: options.cause },
  );
}

export function mutationLeaseHostFailed(
  path: string,
  reason: MutationLeaseHostFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_MUTATION_LEASE_HOST_FAILED",
    "system",
    "project mutation lease host operation failed (" + reason + ") at " + path + ": " + detail,
    { id: "report-system-fault", params: { component: "project-mutation-lease", reason } },
    cause === undefined ? undefined : { cause },
  );
}

export function projectServiceRequired(cwd: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROJECT_SERVICE_NOT_RUNNING",
    "user",
    "project service is not running; run pnpm start",
    { id: "run-pnpm-start", params: { cwd } },
  );
}

/**
 * An agent client the operator can install or choose. Neither an absent client
 * nor an incompatible one is a Karst system fault, so neither may be reported
 * as one.
 */
export function agentProviderClientUnavailable(
  harnesses: readonly string[],
  reason: AgentProviderClientFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_AGENT_CLIENT_UNAVAILABLE",
    "user",
    `agent client unavailable (${reason}): ${detail}`,
    {
      id: "install-or-select-agent-client",
      params: {
        component: "agent-provider-client",
        reason,
        harnesses: Object.freeze([...harnesses]),
      },
    },
    cause === undefined ? undefined : { cause },
  );
}

/**
 * Helm cannot start `pi --mode rpc`: the pinned Pi is missing from the install. Pi is the only
 * Helm backend, so the repair is reinstalling Karst, never selecting a harness.
 */
export function helmClientUnavailable(
  reason: HelmClientFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_HELM_CLIENT_UNAVAILABLE",
    "user",
    `helm agent client unavailable (${reason}): ${detail}`,
    { id: "reinstall-karst", params: { component: "helm-agent-client", reason } },
    cause === undefined ? undefined : { cause },
  );
}

/**
 * A browser command refused or a transition whose completion is unconfirmed.
 * `command` is the refused command type when it was readable; it is truncated to its bound.
 */
export function helmCommandRefused(
  reason: HelmCommandRefusalReason,
  command: string | null,
  detail: string,
): ProjectServiceDiagnosticError {
  const echoed =
    command === null || command.length === 0
      ? undefined
      : command.slice(0, HELM_REFUSED_COMMAND_MAX_CHARS);
  return new ProjectDiagnosticError(
    "KST_HELM_COMMAND_REFUSED",
    "user",
    `helm command refused (${reason}): ${detail}`,
    {
      id: helmCommandRepairId(reason),
      params: {
        component: "helm-commands",
        reason,
        ...(echoed === undefined ? {} : { command: echoed }),
      },
    },
  );
}

/**
 * A browser command on a program conversation while its generation run is running:
 * the run owns the conversation; nothing reaches Pi. Cancel the run or wait for it to settle.
 */
export function programGenerationBusy(
  programId: string,
  runId: string,
  command: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROGRAM_GENERATION_REFUSED",
    "user",
    `A generation run is writing program ${programId}; ${command} is refused until it settles`,
    { id: "retry-after", params: { reason: "busy", programId, runId } },
  );
}

/**
 * KST_PROGRAM_ENDED: the conversation's ephemeral program ended; the conversation
 * and its transcript remain, and only reading it is allowed.
 */
export function programEndedTurn(
  programId: string,
  reason: ProgramEndedReason,
  command: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROGRAM_ENDED",
    "user",
    `Program ${programId} has ended; ${command} is refused in its conversation; generate a fresh program`,
    { id: "generate-fresh-program", params: { reason, programId } },
  );
}

/** KST_CLASSIFIER_SETTINGS_UNREADABLE: the saved route (`route.json`) or classifier settings (`classifier.json`) file cannot be read. Never carries file content. */
export function classifierFileUnreadable(
  file: "settings" | "route",
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CLASSIFIER_SETTINGS_UNREADABLE",
    "user",
    file === "route"
      ? "The saved route file (route.json) is malformed or unreadable; fix or delete it"
      : "The saved classifier settings file (classifier.json) is malformed or unreadable; fix or delete it",
    { id: "repair-classifier-file", params: { file } },
  );
}

/** KST_CLASSIFIER_UNAVAILABLE: the classifier gave no answer, so nothing was built from it. Never carries the key. */
export function classifierUnavailable(
  reason: ClassifierUnavailableDiagnosticReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CLASSIFIER_UNAVAILABLE",
    "user",
    `Classifier unavailable (${reason}): ${detail}`,
    { id: "configure-classifier", params: { reason } },
  );
}

/** KST_CLASSIFIER_ROUTE_REFUSED: the selected classifier route cannot run this request; nothing was sent to the classifier or Pi. */
export function classifierRouteRefused(
  reason: ClassifierRouteRefusalReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CLASSIFIER_ROUTE_REFUSED",
    "user",
    `Classifier route refused (${reason}): ${detail}`,
    { id: "choose-classifier-route", params: { reason } },
  );
}

/** KST_CLASSIFIER_TURN_BUSY: a classifier turn owns this conversation; the command is refused until it ends. */
export function classifierTurnBusy(command: string): ProjectServiceDiagnosticError {
  const echoed = command.length === 0 ? "unknown" : command.slice(0, 128);
  return new ProjectDiagnosticError(
    "KST_CLASSIFIER_TURN_BUSY",
    "user",
    `a classifier turn is running; ${echoed} is refused until it ends or is stopped`,
    { id: "wait-for-classifier-turn", params: { command: echoed } },
  );
}

/** KST_APP_CONVERSATION_NOT_FOUND: an application caller named a conversation that is unknown or not an application chat. */
export function applicationConversationRefused(id: string): ProjectServiceDiagnosticError {
  const named = id.slice(0, 256);
  return new ProjectDiagnosticError(
    "KST_APP_CONVERSATION_NOT_FOUND",
    "user",
    `conversation ${named} is not an application chat of this project`,
    { id: "open-app-conversation", params: { id: named } },
  );
}

/** KST_CONVERSATION_COMMAND_REFUSED: a browser command the conversation's policy refuses; `preset` names the conversation's preset. */
export function unsupportedConversationCommand(
  command: string,
  preset: ConversationPresetId,
): ProjectServiceDiagnosticError {
  const echoed = command.length === 0 ? "unknown" : command.slice(0, 128);
  // `classifier_route` is refused only where the application fixed the route, under any preset.
  const message =
    echoed === "classifier_route"
      ? "the application fixed this conversation's route; classifier_route cannot change it"
      : `${echoed} is not supported on a ${preset} conversation`;
  return new ProjectDiagnosticError("KST_CONVERSATION_COMMAND_REFUSED", "user", message, {
    id: "use-supported-conversation-command",
    params: { command: echoed, preset },
  });
}

/**
 * KST_CONVERSATION_INSTRUCTION_SET_GONE: this build cannot compose the conversation's stored
 * instruction options (`reason`, the registry's refusal: an option removed, or two now in one group).
 */
export function conversationInstructionSetGone(
  conversationId: string,
  instructionSet: readonly string[],
  reason: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CONVERSATION_INSTRUCTION_SET_GONE",
    "user",
    `this Studio chat used instruction options ${JSON.stringify(instructionSet)}, which this build cannot compose (${reason}); start a new chat`,
    {
      id: "start-new-conversation",
      params: { conversationId, instructionSet: Object.freeze([...instructionSet]) },
    },
  );
}

const REPLAY_REFUSALS: Readonly<Record<ReplayLoadRefusalReasonV1, string>> = Object.freeze({
  edited: "more than replays touched the project and the replace was not confirmed",
  busy: "a conversation is working, or the served replay's turn did not end",
  program: "the project has a program or application conversation",
  draft: "a conversation's working draft has unsaved edits",
  "confirmation-held": "a source or data change waits for its confirmation",
  configuration: "karst.config.json is not the opening's",
  accounts: "the project has app accounts",
  "env-restart": ".env holds a name only a restart applies",
  "database-kind": "the project keeps an app database that is not SQLite",
});

/**
 * KST_REPLAY_IN_PLACE_REFUSED: an in-place replay load's check refused (`reason`) and changed nothing but
 * stopping the served replay; the page replaces the project and reboots instead, or asks first (`edited`).
 */
export function replayInPlaceRefused(
  reason: ReplayLoadRefusalReasonV1,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_REPLAY_IN_PLACE_REFUSED",
    "user",
    `the replay was not loaded in place: ${REPLAY_REFUSALS[reason]}`,
    { id: "replace-project-for-replay", params: { reason } },
  );
}

/**
 * KST_REPLAY_IN_PLACE_FAILED: an in-place replay load's `step` failed after its check passed; the steps
 * before it stay done, and the page's replace and reboot clears them.
 */
export function replayInPlaceFailed(
  step: ReplayLoadFailedStepV1,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_REPLAY_IN_PLACE_FAILED",
    "system",
    `the in-place replay load failed at its ${step} step: ${detail}`,
    { id: "report-system-fault", params: { step } },
  );
}

/** KST_SEND_CANCELLED: a `cancel` overtook this application API send before it reached Pi or the classifier; nothing was sent. */
export function conversationSendCancelled(): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_SEND_CANCELLED",
    "user",
    "the message was cancelled before it reached Pi or the classifier, so nothing was sent; send it again if it is still wanted",
    { id: "resend-prompt", params: {} },
  );
}

/**
 * A message whose page context stops it on receipt: KST_PAGE_SELECTION_STALE or KST_RUNTIME_TRACKING_MISMATCH, a
 * pick must be selected again; KST_PAGE_SELECTION_OUTSIDE_CHAT, a pick belongs to another basis than the chat writes.
 * Nothing was sent to Pi or the classifier.
 */
export function pageContextRefused(diagnostic: {
  readonly code: string;
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params: unknown };
}): ProjectServiceDiagnosticError {
  if (
    (diagnostic.code !== "KST_PAGE_SELECTION_STALE" &&
      diagnostic.code !== "KST_PAGE_SELECTION_OUTSIDE_CHAT" &&
      diagnostic.code !== "KST_RUNTIME_TRACKING_MISMATCH") ||
    diagnostic.repair === undefined
  ) {
    throw new TypeError(`${diagnostic.code} does not refuse a message`);
  }
  return new ProjectDiagnosticError(
    diagnostic.code,
    "user",
    diagnostic.message.replace(/^KST_[A-Z0-9_]+: /u, ""),
    diagnostic.repair as ProjectRepair,
  );
}

/** KST_CLASSIFIER_TURN_NOT_RECORDED: the classifier turn's record did not land, so the turn's next step was not taken. */
export function classifierRecordFailed(
  reason: ClassifierRecordFailureReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CLASSIFIER_TURN_NOT_RECORDED",
    "system",
    `Classifier turn not recorded (${reason}): ${detail}`,
    { id: "report-system-fault", params: { component: "classifier-record", reason } },
  );
}

/** KST_PAGE_SNAPSHOT_UNAVAILABLE: the open classifier question was asked with a page context its conversation no longer keeps. */
export function pageSnapshotMissing(snapshotId: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PAGE_SNAPSHOT_UNAVAILABLE",
    "user",
    `This conversation keeps no page context ${JSON.stringify(snapshotId.slice(0, 128))}; send the request again from the page.`,
    { id: "use-page-snapshot", params: { snapshotId: snapshotId.slice(0, 128) } },
  );
}

/**
 * KST_DEPENDENCY_NOT_INSTALLED: a dependency change was not installed because the project has no
 * lockfile, the manager failed, or the files kept changing under the install.
 */
export function dependencyInstallFailed(
  manager: "pnpm" | "npm" | null,
  reason: DependencyInstallFailureReason,
  command: string,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_DEPENDENCY_NOT_INSTALLED",
    "user",
    `Dependency change not installed (${reason}): ${detail}`,
    { id: "reinstall-dependencies", params: { manager, reason, command } },
  );
}

/**
 * KST_DEPENDENCY_NOT_INSTALLED: a source-mode start refused the project's own packages (`source-project-packages.mjs`).
 * `not-installed`: packages the project's `package-lock.json` records are absent or installed at
 * another version. `release-package`: the project locks or installs `karst` or a release package,
 * which the source runtime serves. `entries` name them; `command` installs the lock.
 */
export function sourceProjectPackagesRefused(
  reason: "not-installed" | "release-package",
  entries: readonly string[],
  command: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_DEPENDENCY_NOT_INSTALLED",
    "user",
    reason === "not-installed"
      ? `Packages the project's package-lock.json records are not installed as locked: ${entries.join(", ")}; install them with \`${command}\``
      : `The project holds its own copy of packages the source runtime serves: ${entries.join(", ")}; remove them from package.json, package-lock.json and node_modules, then install with \`${command}\``,
    { id: "reinstall-dependencies", params: { manager: null, reason, command } },
  );
}

/** KST_DEPENDENCY_FILE_UNUSABLE: a dependency file cannot be read or recorded as an accepted dependency file. */
export function dependencyFilesUnreadable(
  file: string,
  reason: DependencyFileFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_DEPENDENCY_FILE_UNUSABLE",
    "user",
    `Dependency file ${file} cannot be used (${reason}): ${detail}`,
    { id: "fix-dependency-file", params: { file, reason } },
    cause === undefined ? undefined : { cause },
  );
}

/**
 * KST_RELEASE_ARCHIVE_MISMATCH: the lockfile's `karst` entry for `.karst-release/karst.tgz` names
 * another build than the project's archive (`integrity`), or one the project has no archive for
 * (`missing`); `archive` is the archive's integrity.
 */
export function releaseArchiveMismatch(
  file: "package-lock.json" | "pnpm-lock.yaml",
  recorded: string,
  archive: string | null,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_RELEASE_ARCHIVE_MISMATCH",
    "user",
    archive === null
      ? `The ${file} entry for karst names the release archive .karst-release/karst.tgz (${recorded}), which the project does not have; run karst upgrade`
      : `The ${file} entry for karst names another build (${recorded}) than the project's .karst-release/karst.tgz (${archive}), so an install would run that build; run karst upgrade`,
    {
      id: "upgrade-project-release",
      params: { file, reason: archive === null ? "missing" : "integrity", recorded, archive },
    },
  );
}

/** KST_INSTALL_SCRIPT_SKIPPED: a warning; the manager skipped a new package's install script. */
export function dependencyInstallScriptSkipped(
  name: string,
  version: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_INSTALL_SCRIPT_SKIPPED",
    "user",
    `${name}@${version} has an install script, which was not run; the package is installed without it`,
    { id: "replace-dependency", params: { package: name, version } },
  );
}

/** KST_DEPENDENCY_CHANGE_ADMISSION_FAILED: the candidate dependency state failed admission; the kept files were written back. */
export function dependencyChangeRefused(
  changeId: string,
  origin: DependencyChangeOrigin,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_DEPENDENCY_CHANGE_ADMISSION_FAILED",
    "user",
    `Dependency change refused; the previous dependency files were written back and installed: ${detail}`,
    { id: "revise-dependency-change", params: { changeId, origin } },
  );
}

/** KST_DEPENDENCY_CHANGE_NOT_APPROVED: a held dependency change was declined, or replaced by a newer one, before it installed. */
export function dependencyChangeNotApproved(
  changeId: string,
  reason: "declined" | "superseded",
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_DEPENDENCY_CHANGE_NOT_APPROVED",
    "user",
    reason === "declined"
      ? "The dependency change was declined; nothing was installed"
      : "A newer dependency change replaced this one before it was confirmed; nothing was installed",
    { id: "request-dependency-approval", params: { changeId, reason } },
  );
}

/** KST_DEPENDENCY_REQUEST_INVALID: a dependency operation was refused before it changed anything. */
export function dependencyRequestRefused(
  operation: "add" | "remove" | "update",
  name: string,
  reason: DependencyRequestRefusalReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_DEPENDENCY_REQUEST_INVALID",
    "user",
    `dependency_${operation} refused (${reason}): ${detail}`,
    { id: "fix-dependency-request", params: { operation, package: name, reason } },
  );
}

/**
 * KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED: a browser runtime project with `pnpm-lock.yaml`. The Karst installer
 * installs and resolves only `package-lock.json`, so the project neither installs (`launch`) nor
 * changes its dependencies (`change`).
 */
export function browserRuntimePnpmProject(
  phase: "launch" | "change",
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED",
    "user",
    phase === "launch"
      ? "The browser runtime cannot install this pnpm project: it installs only from package-lock.json."
      : "The browser runtime cannot change this pnpm project's dependencies: it resolves only package-lock.json.",
    { id: "convert-to-package-lock", params: { phase } },
  );
}

/**
 * KST_CONFIGURATION_CHANGED_ON_DISK: `karst.config.json` changed on disk since the editor read it. Nothing
 * was written; a hand edit is never overwritten.
 */
export function karstConfigurationChanged(path: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CONFIGURATION_CHANGED_ON_DISK",
    "user",
    `${path} changed on disk since it was read; nothing was written. Reload it and make the change again`,
    { id: "reload-karst-configuration", params: { path } },
  );
}

/**
 * KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY: a configuration edit on the browser runtime, where every start writes the file again from
 * the selected starter bundle (the image's template with the starter's routing) or the harness's
 * override. Nothing was written.
 */
export function browserRuntimeConfigurationFixed(path: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY",
    "user",
    `${path} cannot change in the browser runtime: its configuration comes from the image's template with the selected starter's routing, and a restart writes that again. Nothing was written`,
    { id: "use-browser-runtime-template", params: { path } },
  );
}

/** KST_ROLE_REQUIRED: a `replace` from a caller below admin changes the file's `auth` block. */
export function karstConfigurationAuthNeedsAdmin(path: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_ROLE_REQUIRED",
    "user",
    `Changing the auth block of ${path} needs the admin role; nothing was written`,
    { id: "request-platform-role", params: { role: "admin" } },
  );
}

/** What `karst start` does when Helm asks it to. */
export type ProjectLifecycleAction = "restart" | "reset";

/** KST_RESTART_CONFIGURATION_INVALID: restart refused while `karst.config.json` is invalid. */
export function projectRestartConfigurationInvalid(path: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_RESTART_CONFIGURATION_INVALID",
    "user",
    `Restart refused: ${path} is invalid, so the service could not start again. Correct the file, then restart`,
    { id: "fix-karst-configuration-file", params: { path } },
  );
}

/** KST_AGENT_RUNS_ACTIVE: restart or reset refused while a Pi conversation is starting or mid-turn. */
export function projectLifecycleRunsActive(
  action: ProjectLifecycleAction,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_AGENT_RUNS_ACTIVE",
    "user",
    `${action === "restart" ? "Restart" : "Reset"} refused: an agent conversation is running. ` +
      "Confirm to end the running turns and send the request again with endRuns",
    { id: "end-agent-runs", params: { action } },
  );
}

/** KST_STARTER_RECORD_UNUSABLE: reset refused because the project has no usable starter record. Nothing was deleted. */
export function projectStarterRecordMissing(
  path: string,
  invalid?: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_STARTER_RECORD_UNUSABLE",
    "user",
    `Reset refused: ${path} ${invalid === undefined ? "does not exist" : `is not a usable starter record (${invalid})`}, ` +
      "so there is no starter to write; nothing was deleted",
    { id: "recreate-project", params: { path } },
  );
}

/** KST_NO_RESET_PENDING: `karst start --reset` with no reset pending; a project is reset from Helm. */
export function projectResetNotPending(path: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_NO_RESET_PENDING",
    "user",
    `No reset is pending (${path} does not exist), so --reset has nothing to finish; nothing was deleted. ` +
      "Reset a project from Studio's Project section",
    { id: "reset-from-helm", params: { path } },
  );
}

/** KST_RESET_MANAGED_DATABASE: reset refused because the database is not stored in the project folder. */
export function projectResetDatabaseUnsupported(kind: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_RESET_MANAGED_DATABASE",
    "user",
    `Reset refused: the database is ${kind}, and Reset deletes only a database stored in the project folder; nothing was closed or deleted`,
    { id: "reset-database-by-hand", params: { kind } },
  );
}

/**
 * KST_ENV_FILE_LINE_INVALID: the project `.env` has a line that is not `NAME=value`, a comment or blank, so the app
 * server does not start. Names the file, line number and closed reason; never the line's text,
 * which may hold a value.
 */
export function projectEnvLineMalformed(
  path: string,
  line: number,
  reason: ProjectEnvLineFault,
  refused: "start" | "save" = "start",
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_ENV_FILE_LINE_INVALID",
    "user",
    `${path} line ${String(line)} is not NAME=value (${reason}), so ` +
      `${refused === "start" ? "the app server was not started" : "nothing was saved"}. ` +
      "Correct or remove the line; its text is not shown",
    { id: "fix-project-env-file", params: { path, line: String(line), reason } },
  );
}

/** KST_ENV_FILE_CHANGED_ON_DISK: a Secrets `set` named a basis other than the current `.env` digest; nothing was written. */
export function projectEnvChanged(path: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_ENV_FILE_CHANGED_ON_DISK",
    "user",
    `${path} changed on disk since it was read; nothing was written. Reload it and make the change again`,
    { id: "reload-project-env", params: { path } },
  );
}

/**
 * KST_SECRET_CHANGE_INVALID: a Secrets change cannot be applied; nothing was written. `change` is the change's
 * 0-based index in the request. The message never holds the value, nor a name the grammar refuses
 * (it may be a value pasted into the wrong field).
 */
export function projectSecretChangeRefused(
  path: string,
  reason: ProjectSecretChangeFault,
  change?: number,
): ProjectServiceDiagnosticError {
  const what = {
    "invalid-name": "is not a name matching [A-Za-z_][A-Za-z0-9_]* of at most 256 characters",
    "reserved-name":
      "names a variable reserved for the database connection (DATABASE_URL or PG*), which .env cannot set",
    "unrepresentable-value":
      "has a value .env cannot hold (a line break, a carriage return, NUL or invalid text)",
    "duplicate-name": "names an entry another change of the request also names",
    "unknown-name": "removes a name .env does not hold",
    "not-regular-file": "cannot be written: .env is a symbolic link or not a regular file",
  }[reason];
  return new ProjectDiagnosticError(
    "KST_SECRET_CHANGE_INVALID",
    "user",
    `${change === undefined ? "The change" : `Change ${String(change + 1)}`} ${what}; nothing was written to ${path}`,
    {
      id: "revise-secret-change",
      params: { path, reason, ...(change === undefined ? {} : { change: String(change) }) },
    },
  );
}

/**
 * KST_RESET_AUTH_CONFIGURATION_UNREADABLE: Reset keeps `.karst/state/auth` but cannot read the `auth` block to carry into the
 * configuration it writes, so it refuses before deleting anything rather than disable auth
 * while accounts survive.
 */
export function projectResetAuthUnreadable(
  path: string,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_RESET_AUTH_CONFIGURATION_UNREADABLE",
    "user",
    `Reset refused: the project has accounts in .karst/state/auth, but Reset cannot read the auth ` +
      `block from ${path} (${detail}); nothing was deleted. Fix the file and reset again, ` +
      "or delete .karst/state/auth to give up the accounts",
    { id: "fix-karst-configuration-file", params: { path } },
    cause === undefined ? undefined : { cause },
  );
}

/** KST_RESET_INCOMPLETE: a reset stopped part-way; the marker stays until a reset completes. */
export function projectResetIncomplete(
  path: string,
  command: string,
  detail?: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_RESET_INCOMPLETE",
    "user",
    `A previous Reset did not complete (${path} exists); reset again with \`${command}\`` +
      (detail === undefined ? "" : `: ${detail}`),
    { id: "reset-project-again", params: { path, command } },
    cause === undefined ? undefined : { cause },
  );
}

/** KST_PAGE_CONTEXT_NOT_RECORDED: the message's page context was not kept with its conversation, so the message was not sent. */
export function pageRecordFailed(
  reason: PageRecordFailureReason,
  detail: string,
  component: MessageRecordComponent = "page-context-record",
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PAGE_CONTEXT_NOT_RECORDED",
    "system",
    `${component === "page-context-record" ? "Page context" : "Attached files"} not recorded (${reason}): ${detail}`,
    { id: "report-system-fault", params: { component, reason } },
  );
}

/**
 * KST_HELM_ATTACHMENT_REFUSED: a message's images or files cannot be sent; nothing reached Pi.
 * `detail` names fields and models, never an attachment's bytes or text.
 */
export function helmAttachmentRefused(
  reason: HelmAttachmentRefusalReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_HELM_ATTACHMENT_REFUSED",
    "user",
    `Attachments refused (${reason}): ${detail}`,
    { id: "review-message-attachments", params: { reason } },
  );
}

/**
 * KST_HELM_ATTACHMENT_UNREADABLE: a conversation's attachment cannot be read back without naming
 * another's bytes. `detail` names ids and counts, never an attachment's bytes or text.
 */
export function helmAttachmentUnreadable(
  reason: HelmAttachmentUnreadableReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_HELM_ATTACHMENT_UNREADABLE",
    "user",
    `Attachment not read (${reason}): ${detail}`,
    { id: "review-attachment-read", params: { reason } },
  );
}

/** KST_CLASSIFIER_ANSWER_REFUSED: an answer does not answer the conversation's open classifier question. */
export function classifierAnswerRefused(
  reason: ClassifierAnswerRefusalReason,
  turnId: string,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CLASSIFIER_ANSWER_REFUSED",
    "user",
    `Classifier answer refused (${reason}): ${detail}`,
    { id: "refresh-classifier-answer", params: { reason, turnId: turnId.slice(0, 128) } },
  );
}

/** KST_CONTEXT_SELECTION_CANCELLED: Stop or Abort arrived while the classifier selected context for a prompt; the prompt was not sent to Pi. */
export function classifierContextCancelled(): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CONTEXT_SELECTION_CANCELLED",
    "user",
    "context selection was cancelled by Stop or Abort, so the prompt was not sent to Pi; send it again",
    { id: "resend-prompt", params: {} },
  );
}

/** KST_CLASSIFIER_SESSION_ROUTE_NOT_SAVED: the session's route override could not be set; the project route is unchanged. */
export function classifierSessionRouteFailed(
  reason: ClassifierSessionRouteFailureReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_CLASSIFIER_SESSION_ROUTE_NOT_SAVED",
    "user",
    `Classifier session route not saved (${reason}): ${detail}`,
    { id: "review-classifier-session-route", params: { reason } },
  );
}

/** An exact provider conversation or transition is already owned. No provider-private path leaks. */
export function providerSessionInUse(
  provider: "pi" | "claude",
  sessionId: string,
  reason: ProviderSessionConflictReason,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROVIDER_SESSION_IN_USE",
    "user",
    `provider session refused (${reason}); choose an idle conversation or stop its owner`,
    {
      id: "choose-idle-provider-session",
      params: {
        provider,
        sessionId: /^[A-Za-z0-9._-]{1,256}$/u.test(sessionId) ? sessionId : "unknown",
        reason,
      },
    },
  );
}

export function helmSessionInterrupted(sessionId: string): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_HELM_TURN_INTERRUPTED",
    "user",
    "helm turn was interrupted by service restart; resume the conversation explicitly",
    {
      id: "resume-interrupted-helm-session",
      params: {
        sessionId: /^[A-Za-z0-9._-]{1,256}$/u.test(sessionId) ? sessionId : "unknown",
      },
    },
  );
}

export function providerSessionSelectionRefused(
  provider: "pi" | "claude",
  reason: ProviderSessionSelectionReason,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROVIDER_SESSION_UNSELECTABLE",
    "user",
    reason === "not-development-conversation"
      ? "a terminal attaches only to Studio-owned conversations; this one belongs to an application or a program, so choose a Studio chat or start a new one"
      : `provider session selection refused (${reason}); choose an existing conversation or start a new one`,
    { id: "choose-or-start-provider-session", params: { provider, reason } },
  );
}

const sourceModeName = (nativeFilesystem: boolean): string =>
  nativeFilesystem ? "folder-sourced" : "history-sourced";

/**
 * The configured source mode differs from the mode the
 * accepted history recorded when it was created. Changing it is not an upgrade.
 */
export function projectSourceModeMismatch(
  path: string,
  recorded: boolean,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_SOURCE_MODE_MISMATCH",
    "user",
    `karst.config.json selects a ${sourceModeName(!recorded)} project, but its accepted history ` +
      `is ${sourceModeName(recorded)}; set "authoring": { "nativeFilesystem": ${recorded} } in ${path}. ` +
      "Changing the source mode needs karst eject or a new project",
    { id: "set-native-filesystem", params: { path, nativeFilesystem: recorded } },
  );
}

/**
 * A history-sourced root holds a source folder that
 * would otherwise be ignored silently. Before any history exists the folder
 * may be the intended sources, so the repair selects folder sourcing. Once
 * the history records history sourcing, that repair would only trade this
 * refusal for KST_SOURCE_MODE_MISMATCH, so the repair removes the folder instead.
 */
export function historySourcedProjectFolderPresent(
  input: Readonly<{
    configurationPath: string;
    folder: "src" | "public";
    folderPath: string;
    historyRecorded: boolean;
    /** The recorded history has no accepted head; false when unknown. */
    historyEmpty: boolean;
  }>,
): ProjectServiceDiagnosticError {
  const { configurationPath, folder, folderPath } = input;
  if (input.historyRecorded) {
    return new ProjectDiagnosticError(
      "KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT",
      "user",
      input.historyEmpty
        ? `this project is history-sourced and its accepted history is recorded but empty, and ${folder}/ ` +
            `exists in the project root; remove or move ${folderPath}. To use the folder as the sources instead, ` +
            `delete the empty .karst/state/accepted-history and set "authoring": { "nativeFilesystem": true } ` +
            `in ${configurationPath}`
        : `this project is history-sourced and its accepted history holds its sources, but ${folder}/ exists ` +
            `in the project root; remove or move ${folderPath}. Run karst eject to another directory to ` +
            "export the sources to a folder",
      { id: "remove-project-source-folder", params: { path: folderPath, folder } },
    );
  }
  return new ProjectDiagnosticError(
    "KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT",
    "user",
    `karst.config.json selects a history-sourced project, but ${folder}/ exists in the project root; ` +
      `set "authoring": { "nativeFilesystem": true } in ${configurationPath} to use the folder as the project's sources`,
    { id: "set-native-filesystem", params: { path: configurationPath, nativeFilesystem: true } },
  );
}

/**
 * An operation needs a source folder this project does
 * not have.
 */
export function historySourcedProjectFolderRequired(
  reason: "folder-required",
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_SOURCE_FOLDER_REQUIRED",
    "user",
    `history-sourced project refused (${reason}): ${detail}; run karst eject to export its sources to a folder, ` +
      `or, if src/ holds this project's sources, set "authoring": {"nativeFilesystem": true} in karst.config.json`,
    { id: "eject-project-sources", params: { command: "karst eject", reason } },
  );
}

/**
 * A history-sourced project with empty accepted history
 * has no usable `.karst/opening.json`. `karst eject` cannot help an
 * empty history; writing the file (or restoring `.karst/`) does.
 */
export function projectOpeningRefused(
  path: string,
  reason: ProjectOpeningRefusalReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROJECT_OPENING_UNUSABLE",
    "user",
    `history-sourced project opening refused (${reason}): ${detail}`,
    { id: "write-project-opening", params: { path, reason } },
  );
}

/**
 * `not-applicable` source synchronization is accepted
 * only when accepted history records history sourcing. A folder-sourced
 * project that sees it would otherwise skip its folder sync silently.
 * `consumer` names where it was seen.
 */
export function sourceSynchronizationNotApplicable(
  consumer: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_SOURCE_SYNC_NOT_APPLICABLE",
    "system",
    notApplicableMessage(consumer),
    {
      id: "report-system-fault",
      params: { component: "source-synchronization" },
    },
  );
}

const notApplicableMessage = (consumer: string): string =>
  `${consumer} received not-applicable source synchronization, but accepted history records ` +
  "a folder-sourced project; its folder synchronization was not proven";

/** The plain diagnostic row a delivery phase or status carries for `sourceSynchronizationNotApplicable`. */
export function sourceSynchronizationNotApplicableRow(consumer: string): Readonly<{
  readonly code: "KST_SOURCE_SYNC_NOT_APPLICABLE";
  readonly fault: "system";
  readonly message: string;
  readonly repair: Readonly<{
    readonly id: "report-system-fault";
    readonly params: Readonly<{ readonly component: "source-synchronization" }>;
  }>;
}> {
  return Object.freeze({
    code: "KST_SOURCE_SYNC_NOT_APPLICABLE" as const,
    fault: "system" as const,
    message: notApplicableMessage(consumer),
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({ component: "source-synchronization" as const }),
    }),
  });
}

/**
 * Helm's Pi child exited without a requested stop. Carries no Pi stderr: provider
 * errors reach the panel as Pi's own notices, and credentials never enter diagnostics.
 */
export function helmSessionEnded(
  exitCode: number | null,
  signal: string | null,
  /** Replaces the exit description, e.g. for a Pi command sent before any `start`. */
  detail?: string,
): ProjectServiceDiagnosticError {
  const outcome = signal === null ? `exit code ${String(exitCode)}` : `signal ${signal}`;
  return new ProjectDiagnosticError(
    "KST_HELM_SESSION_ENDED",
    "user",
    `helm session ended: ${detail ?? `Pi exited with ${outcome}`}`,
    { id: "restart-helm-session", params: { component: "helm-session", exitCode, signal } },
  );
}

/** Pi settings/configuration failed with safe, caller-sanitized detail. */
export function helmSettingsFailed(
  reason: HelmSettingsFailureReason,
  safeDetail: string,
): ProjectServiceDiagnosticError {
  const message = `helm settings operation failed (${reason}): ${safeDetail}`;
  if (reason === "store-unavailable" || reason === "operation-failed")
    return new ProjectDiagnosticError("KST_HELM_SETTINGS_STORE_FAILED", "system", message, {
      id: "report-system-fault",
      params: { component: "helm-settings", reason },
    });
  return new ProjectDiagnosticError("KST_HELM_SETTINGS_FAILED", "user", message, {
    id: "review-helm-settings",
    params: { component: "helm-settings", reason },
  });
}

export function agentAttachmentRefused(
  path: string,
  reason: AgentAttachmentRefusalReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_AGENT_ATTACHMENT_REFUSED",
    "user",
    `project agent attachment refused (${reason}) at ${path}: ${detail}`,
    { id: "release-or-wait-for-agent-attachment", params: { path, reason } },
    cause === undefined ? undefined : { cause },
  );
}

/**
 * A terminal grant that got no `detach-agent` within the grace after its agent socket closed: it
 * keeps agent-writer mode until a late detach or a service restart releases it (BACKLOG #1135).
 */
export function agentAttachmentNotDetachedRow(attachmentId: string): Readonly<{
  readonly code: "KST_AGENT_ATTACHMENT_NOT_DETACHED";
  readonly fault: "system";
  readonly message: string;
  readonly repair: Readonly<{
    readonly id: "restart-service";
    readonly params: Readonly<{ readonly attachmentId: string }>;
  }>;
}> {
  return Object.freeze({
    code: "KST_AGENT_ATTACHMENT_NOT_DETACHED" as const,
    fault: "system" as const,
    message: `agent attachment ${attachmentId} sent no detach within 10 s of its agent socket closing and keeps the project in agent-writer mode; if its karst agent is still running, exit it, otherwise restart the project service`,
    repair: Object.freeze({
      id: "restart-service" as const,
      params: Object.freeze({ attachmentId }),
    }),
  });
}

export function bootstrapFailed(
  path: string,
  reason: BootstrapFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PROJECT_BOOTSTRAP_REFUSED",
    "user",
    `project bootstrap refused (${reason}) at ${path}: ${detail}`,
    { id: "fix-project-bootstrap", params: { path, reason } },
    cause === undefined ? undefined : { cause },
  );
}

/**
 * KST_PUBLICATION_HELD: an accepted publication is held and the prior application retained: its frozen
 * runtime inputs are invalid, or the publication serving merged from a posted delta differs from
 * the one the authoring side built (`crossing-mismatch`).
 */
export function projectPublicationHeld(
  detail: string,
  cause?: unknown,
  reason: "accepted-frozen-input-invalid" | "crossing-mismatch" = "accepted-frozen-input-invalid",
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_PUBLICATION_HELD",
    "system",
    `project publication held (${reason}): ${detail}`,
    { id: "retain-prior-project-application", params: { reason } },
    cause === undefined ? undefined : { cause },
  );
}

export function projectEndpointRefused(
  endpoint: { readonly host: "127.0.0.1"; readonly port: number },
  reason: ProjectEndpointFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  const port = projectEndpointPortEvidence(endpoint.port);
  return new ProjectDiagnosticError(
    "KST_BROWSER_PORT_UNAVAILABLE",
    "user",
    `project browser endpoint refused (${reason}) at ${endpoint.host}:${String(endpoint.port)}: ${detail}`,
    {
      id: "resolve-project-browser-endpoint",
      params: { host: "127.0.0.1", port, reason },
    },
    cause === undefined ? undefined : { cause },
  );
}

function projectEndpointPortEvidence(port: number): ProjectEndpointPortEvidence {
  if (!Number.isFinite(port)) {
    return Object.freeze({ kind: "invalid", classification: "non-finite" });
  }
  if (!Number.isInteger(port)) {
    return Object.freeze({ kind: "invalid", classification: "non-integer" });
  }
  if (port === 0) {
    return Object.freeze({ kind: "invalid", classification: "zero" });
  }
  if (port < 0) {
    return Object.freeze({ kind: "invalid", classification: "below-range" });
  }
  if (port > 65_535) {
    return Object.freeze({ kind: "invalid", classification: "above-range" });
  }
  return Object.freeze({ kind: "requested", value: port });
}

export function projectEndpointHostFailed(
  endpoint: { readonly host: "127.0.0.1"; readonly port: number },
  reason: ProjectEndpointHostFailureReason,
  detail: string,
  cause?: unknown,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_BROWSER_ENDPOINT_HOST_FAILED",
    "system",
    `project browser endpoint host operation failed (${reason}) at ${endpoint.host}:${String(endpoint.port)}: ${detail}`,
    { id: "report-system-fault", params: { component: "project-endpoint", reason } },
    cause === undefined ? undefined : { cause },
  );
}

function boundedPromotionEvidence(evidence: string): string {
  return evidence.slice(0, 512);
}

export function projectPromotionHeld(
  reason: ProjectPromotionHoldReason,
  evidence: string,
): ProjectServiceDiagnosticError {
  const bounded = boundedPromotionEvidence(evidence);
  return new ProjectDiagnosticError(
    "KST_PROMOTION_HELD",
    "system",
    `project promotion held (${reason}): ${bounded}`,
    { id: "retain-prior-project-application", params: { reason, evidence: bounded } },
  );
}

export function projectPromotionAuthorityFailed(
  reason: ProjectPromotionAuthorityFailureReason,
  evidence: string,
): ProjectServiceDiagnosticError {
  const bounded = boundedPromotionEvidence(evidence);
  return new ProjectDiagnosticError(
    "KST_PROMOTION_STATE_FAILED",
    "system",
    reason === "receipt-archive-absent"
      ? `project publication receipt archive is absent; start the project to rebuild it from accepted history: ${bounded}`
      : `project promotion authority failed (${reason}): ${bounded}`,
    {
      id: "report-system-fault",
      params: { component: "project-promotion", reason, evidence: bounded },
    },
  );
}

/** An uncoded failure from a runtime owner other than promotion authority. */
export function projectRuntimeFailed(
  component: ProjectRuntimeFailureComponent,
  evidence: string,
): ProjectServiceDiagnosticError {
  const bounded = evidence.slice(0, 512);
  return new ProjectDiagnosticError(
    "KST_RUNTIME_OPERATION_FAILED",
    "system",
    `project runtime operation failed (${component}): ${bounded}`,
    { id: "report-system-fault", params: { component, evidence: bounded } },
  );
}

/** A boundary channel's own failure (`boundary-channel.ts`): its port failed or closed (R10). */
export function isBoundaryChannelFailure(error: unknown): boolean {
  return (
    isProjectDiagnosticError(error) &&
    error.code === "KST_RUNTIME_OPERATION_FAILED" &&
    (error.repair.params as { readonly component?: unknown }).component === "boundary-channel"
  );
}

/**
 * Authoring-stopped reasons: `stopped` from the boundary's serving end, which cannot know what
 * comes next; the `worker` mode main thread reports `restarting` (its supervisor restarts the
 * service), both KST_AUTHORING_STOPPED, or `crash-loop` (a second Worker death within 60 s: not restarted) or
 * `no-supervisor`, both KST_AUTHORING_STOPPED_NOT_RESTARTED.
 */
export const AUTHORING_UNAVAILABLE_REASONS = Object.freeze([
  "stopped",
  "restarting",
  "crash-loop",
  "no-supervisor",
] as const);
export type AuthoringUnavailableReason = (typeof AUTHORING_UNAVAILABLE_REASONS)[number];

/** The codes that say authoring stopped: KST_AUTHORING_STOPPED comes back by itself, KST_AUTHORING_STOPPED_NOT_RESTARTED does not. */
export type AuthoringUnavailableCode =
  | "KST_AUTHORING_STOPPED"
  | "KST_AUTHORING_STOPPED_NOT_RESTARTED";

/**
 * A stop the service recovers from by itself (KST_AUTHORING_STOPPED) is retried; one it does not (KST_AUTHORING_STOPPED_NOT_RESTARTED)
 * needs a restart.
 */
export function authoringUnavailableCode(
  reason: AuthoringUnavailableReason,
): AuthoringUnavailableCode {
  return reason === "crash-loop" || reason === "no-supervisor"
    ? "KST_AUTHORING_STOPPED_NOT_RESTARTED"
    : "KST_AUTHORING_STOPPED";
}

function authoringUnavailableRepairId(
  reason: AuthoringUnavailableReason,
): "retry-after" | "restart-service" {
  return authoringUnavailableCode(reason) === "KST_AUTHORING_STOPPED_NOT_RESTARTED"
    ? "restart-service"
    : "retry-after";
}

/**
 * KST_AUTHORING_STOPPED or KST_AUTHORING_STOPPED_NOT_RESTARTED (by `reason`): the authoring side stopped (its Worker died) while serving
 * runs on. Pages keep the last served release; what needs authoring is refused until the service
 * restarts.
 */
export function authoringUnavailable(
  reason: AuthoringUnavailableReason,
  evidence: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    authoringUnavailableCode(reason),
    "system",
    `the authoring side of the service stopped (${reason}): ${evidence.slice(0, 512)}`,
    { id: authoringUnavailableRepairId(reason), params: { reason } },
  );
}

/**
 * KST_AUTHORING_OUTCOME_UNKNOWN: a request crossing to authoring when it stopped; it may or may not have taken effect.
 * `request` names it (`requests.route /__karst/history/commands`).
 */
export function authoringOutcomeUnknown(request: string): ProjectServiceDiagnosticError {
  const bounded = request.slice(0, 128);
  return new ProjectDiagnosticError(
    "KST_AUTHORING_OUTCOME_UNKNOWN",
    "system",
    `the authoring side of the service stopped while ${bounded} was in flight; its outcome is unknown`,
    { id: "retry-with-same-request-id", params: { request: bounded } },
  );
}

/** Whether `error` answers that authoring stopped: KST_AUTHORING_STOPPED, KST_AUTHORING_STOPPED_NOT_RESTARTED or KST_AUTHORING_OUTCOME_UNKNOWN. */
export function isAuthoringStopped(error: unknown): error is ProjectDiagnosticError {
  return (
    isProjectDiagnosticError(error) &&
    (error.code === "KST_AUTHORING_STOPPED" ||
      error.code === "KST_AUTHORING_STOPPED_NOT_RESTARTED" ||
      error.code === "KST_AUTHORING_OUTCOME_UNKNOWN")
  );
}

/**
 * `delivery.ssr` is enabled but the active image has no bound UI plan. Document requests serve
 * CSR; SSR takes effect at the next accepted revision that binds a UI plan
 * (one that contains UI declarations). Informational, never a hold.
 */
export function ssrPendingUiPlanActivation(): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_SSR_ACTIVATION_PENDING",
    "user",
    "delivery.ssr is enabled but the active image has no bound UI plan; serving CSR until the next accepted revision binds one (a revision with UI declarations)",
    { id: "await-ssr-activation-revision", params: {} },
  );
}

export function projectAgentRequestReconciling(
  requestKey: string,
  reason: ProjectAgentRequestHoldReason,
  detail: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_AGENT_REQUEST_RECONCILING",
    "system",
    `exact agent request is reconciling (${reason}): ${detail}`,
    { id: "retry-exact-agent-request", params: { requestKey, reason } },
  );
}

export function unknownAgentConfigurationIdentity(
  path: string,
  registry: AgentConfigurationRegistry,
  identity: string,
): ProjectServiceDiagnosticError {
  return new ProjectDiagnosticError(
    "KST_UNKNOWN_AGENT_CONFIGURATION",
    "user",
    `Karst configuration names unknown ${registry} identity ${JSON.stringify(identity)} at ${path}`,
    {
      id: "select-registered-agent-configuration",
      params: { path, registry, identity },
    },
  );
}

export function invalidAgentProtocolComposition(
  path: string,
  reason: AgentProtocolCompositionFailureReason,
  toolName: string,
  protocols: readonly string[],
): ProjectServiceDiagnosticError {
  const canonicalProtocols = Object.freeze([...new Set(protocols)].sort());
  return new ProjectDiagnosticError(
    "KST_DUPLICATE_AGENT_TOOL_NAME",
    "user",
    `Karst agent protocol composition refused (${reason}) at ${path}: public tool ${JSON.stringify(toolName)} is contributed more than once`,
    {
      id: "select-compatible-agent-protocols",
      params: { path, reason, toolName, protocols: canonicalProtocols },
    },
  );
}

/** What made a held start's session context differ from the head's. */
export type StartupUpgradeHeldReasonV1 =
  | "installed-dependencies"
  | "type-checker"
  | "admission-configuration";

const STARTUP_UPGRADE_HELD_CAUSE: Readonly<Record<StartupUpgradeHeldReasonV1, string>> = {
  "installed-dependencies": "the installed dependencies changed",
  "type-checker": "admission.typeChecker selects another type checker",
  "admission-configuration": "the admission configuration changed",
};

const startupUpgradeHeld = (reason: StartupUpgradeHeldReasonV1): string =>
  `The start is held and nothing serves: ${STARTUP_UPGRADE_HELD_CAUSE[reason]} since the accepted source was accepted`;

/**
 * KST_STARTUP_UPGRADE_HELD: a folder-sourced start whose session context differs from the head's
 * refused the upgrade of the folder's source, so nothing serves and authoring holds. `refusal`
 * holds the refusal's own rows, which follow this row in status. The first save or dependency
 * change that passes under the session context lifts the hold, without a restart.
 */
export function projectStartupUpgradeHeld(
  reason: StartupUpgradeHeldReasonV1,
  refusal: readonly unknown[],
  cause: unknown,
  /** The reasons of a candidate that passes and asks for the person's confirmation. */
  confirming?: readonly string[],
): ProjectServiceDiagnosticError {
  const held = startupUpgradeHeld(reason);
  return new ProjectDiagnosticError(
    "KST_STARTUP_UPGRADE_HELD",
    "user",
    confirming !== undefined
      ? `${held}, and the folder's source passes under the new ones but asks for a confirmation${confirming.length === 0 ? "" : ` (${confirming.join(", ")})`}. Confirm it with \`karst confirm\` and it becomes the upgrade and serving starts, without a restart; a newer save replaces the request.`
      : // No rows: the start's capture went stale before its commit, so nothing refused it yet.
        refusal.length === 0
        ? `${held}, and the folder changed while the start assessed it, so the folder is assessed again; the first save that passes becomes the upgrade and serving starts, without a restart.`
        : `${held}, and the folder's source does not pass under the new ones. Repair the files the accompanying diagnostics name and save, or change the dependencies in package.json. The first change that passes lifts the hold, and serving starts without a restart.`,
    { id: "repair-held-source", params: { reason, sourceMode: "folder" } },
    { cause, diagnostics: refusal },
  );
}

/**
 * KST_STARTUP_UPGRADE_HELD `sourceMode: "history"`: a history-sourced start whose installed
 * dependencies, type checker or admission configuration changed refused the upgrade of the
 * accepted source, or found it passing but asking for a confirmation (`confirming`, its reasons),
 * so nothing serves. The agent attaches and repairs the source in its working draft or changes the
 * dependencies with its dependency tools; every other authoring request refuses with this error.
 * The first draft edit or `accept_draft` that passes under the session context (on a clean draft,
 * the accepted source unchanged), confirmed when it asks, commits as the upgrade and lifts the
 * hold, without a restart; so does a dependency change that passes.
 */
export function projectHistoryStartupUpgradeHeld(
  reason: StartupUpgradeHeldReasonV1,
  refusal: readonly unknown[],
  cause: unknown,
  confirming?: readonly string[],
): ProjectServiceDiagnosticError {
  const held = startupUpgradeHeld(reason);
  return new ProjectDiagnosticError(
    "KST_STARTUP_UPGRADE_HELD",
    "user",
    confirming !== undefined
      ? `${held}, and the accepted source passes under the new ones but asks for a confirmation${confirming.length === 0 ? "" : ` (${confirming.join(", ")})`}. Submit it unchanged with the project agent's accept_draft on a clean draft, then confirm it with accept_draft and the returned confirmation; it becomes the upgrade and serving starts, without a restart. The project agent's dependency tools also run. Every other change refuses until then.`
      : `${held}, and the accepted source does not pass under the new ones. Repair the source the accompanying diagnostics name with the project agent's draft tools, or change the dependencies with its dependency tools. The first edit or dependency change that passes lifts the hold, and serving starts without a restart. Every other change refuses until then.`,
    { id: "repair-held-source", params: { reason, sourceMode: "history" } },
    { cause, diagnostics: refusal },
  );
}
