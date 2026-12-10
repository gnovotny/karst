// The service-owned Pi RPC conversation behind Helm. One `HelmSession` lives for one service run. It starts at most one Pi child at a time,
// lazily on the panel's first `start` or `prompt`, and holds the reducer-held snapshot and the seq
// ring that browser streams resume from.
//
// Lease lifecycle (one grant per conversation). Helm releases the grant through one authoring
// request (`releaseAgent`); authoring picks rollback or detach on the registry's live state, never
// Helm's copy of it:
//
//   attach → spawn fails            → release (rollback: the grant was never consumed)
//   attach → Pi exits unconsumed    → release (rollback)
//   attach → Pi exits consumed      → release (detach; one socket loss already released answers done)
//   `stop`                          → end Pi, then release
//   Pi stops answering (timeout)    → end Pi with a coded KST_HELM_SESSION_ENDED, then release
//   service shutdown                → end Pi only; the runtime drains the attachment itself
//
// `stop` and shutdown never wait behind a start: they cancel it, and a Pi child spawned by a
// cancelled start is ended at once.
//
// Pi's stderr is drained and discarded, so it never reaches a browser, a diagnostic or a log:
// provider errors can echo credentials.

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ProgramEndedReason } from "./program-lifetimes.js";
import { randomToken } from "@karst/crypto";
import { lstat, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  APP_UNKNOWN_OBSERVATION_TOKEN,
  HELM_MESSAGE_MAX_CHARS,
  HELM_IDENTIFIER_MAX_CHARS,
  ownHelmQuestion,
  type HelmPreviewAnswerV1,
  type HelmPreviewQuestion,
  ownHelmClassifierRecordV1,
  HELM_PI_COMMAND_TYPES,
  decodePiEntriesData,
  decodePiMessagesData,
  decodePiContextUsage,
  decodePiSessionState,
  decodePiTreeData,
  encodePiCommandLine,
  formatHelmEventIdV1,
  isHelmPiCommand,
  ownHelmActionV1,
  ownHelmCommandRequestV1,
  ownHelmContinuationDetailsV1,
  ownHelmReferencesV1,
  HELM_SET_ASIDE_MAX_CHARS,
  HELM_SET_ASIDE_MAX_ROWS,
  ownHelmSessionListV1,
  ownHelmSseRecordV1,
  parseHelmEventIdV1,
  type HelmActionV1,
  type HelmContinuationDetailsV1,
  type HelmContinuationStartErrorV1,
  type HelmBrowserPiCommandV1,
  type HelmBrowserSessionStateV1,
  type HelmContextUsageV1,
  type HelmConversationFrameV1,
  type HelmQuestion,
  type HelmCommandRequestV1,
  type HelmCommandResponseV1,
  type HelmCommandV1,
  type HelmCatalogComponentsV1,
  type HelmCursorV1,
  type HelmDiagnosticV1,
  type HelmApplicationNodeV1,
  type HelmFileAttachmentV1,
  type HelmImageAttachmentV1,
  type HelmReferenceV1,
  type HelmClassifierFormValuesV1,
  type HelmClassifierRecordV1,
  type HelmRouteStateV1,
  type HelmNotice,
  type HelmOperationConfirmationV1,
  type HelmPiCommandV1,
  type HelmSseRecordV1,
  type HelmSessionListV1,
  type HelmSessionRowV1,
  type HelmTreeV1,
  type HelmRouteV1,
  type ConversationCreateReplyV1,
  type ConversationCreateRequestV1,
  type ConversationForkDataV1,
  type ConversationSendDataV1,
  type ConversationSubscriptionsReplyV1,
  type ConversationSubscriptionsRequestV1,
  type JsonObject,
  type ClassifierAnswerV1,
  type JsonValue,
  type PiDialogMethod,
  type PiEvent,
  type PiExtensionDialogRequest,
  type PiResponse,
  type PiThinkingLevel,
} from "@karst/chat/protocol";
import {
  parseHistoryShapeMisfitChoicesV1,
  parseHistoryShapeRenameAnswersV1,
} from "@karst/authoring-surface/project-history-contract";
import {
  initialHelmState,
  readPiOutputLine,
  RESTORED_TEXT_ID_PREFIX,
  reduceHelm,
  type HelmAttachment,
  type HelmMessage,
  type HelmState,
  type HelmStateInput,
} from "@karst/chat/state";
import { lastPlanCallOf } from "@karst/chat/plan";
import { retryableReply } from "@karst/chat/retry-turn";
import { KARST_REPLAY_MODEL_ID, KARST_REPLAY_PROVIDER_ID } from "@karst/chat/replay";
import {
  type SettingsCommandResultV1,
  type SettingsCommandV1,
  type SettingsLoginAnswerV1,
  type SettingsLaunchV1,
  type SettingsLoginEventV2,
  type SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";
import { appendAttachedContext } from "@karst/chat/classifier-context-block";
import { appendPageContextBlock } from "@karst/chat/page-context-block";
import {
  appendAttachmentsBlock,
  attachmentsBlock,
  imageHeaderSize,
  listedFileName,
  type AttachmentListingV1,
} from "@karst/chat/attachments-block";
import { withoutHostBlocks } from "@karst/chat/classifier-context-block";
import type {
  SourceTargetPreviewCallRefV1,
  SourceTargetPreviewQuestionV1,
  SourceTargetPreviewsV1,
} from "./source-target-previews.js";
import {
  AgentProtocolRegistryError,
  type InstructionSetRegistry,
} from "@karst/authoring-surface/agent-protocol-registry";
import { planToolGrantedV1, UPDATE_PLAN_TOOL_NAME } from "@karst/authoring-surface/plan-tool";
import type {
  SourceTargetRenderedV1,
  SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import type {
  AppLogEntryV1,
  AppRequestResultV1,
  AppRequestV1,
} from "@karst/authoring-surface/app-tools-contract";
import {
  PAGE_CONTEXT_MAX_SELECTIONS,
  type ChatWriteBasisV1,
  type PageContextSnapshotV1,
  type PageContextToolResultV1,
} from "@karst/atlas";

import type {
  ProjectActivityBus,
  ProjectActivityDiagnosticV1,
  ProjectActivityEventV1,
} from "./activity.js";
import { HelmProgramRecordMissingError } from "./helm-program-record-missing.js";
import { branchHelmSession } from "./helm-session-catalog.js";
import {
  observeTurnEvent,
  startTurn,
  turnRecord,
  type RunningTurn,
  type TurnExit,
  type TurnOutcome,
} from "./helm-turn-metrics.js";
import {
  conversationStoreDirectory,
  listDevelopmentConversations,
  listStoredConversations,
  type HelmSessionCatalogEntry,
  type ConversationIndex,
  type ConversationIndexRow,
  sameStoredSelection,
} from "./conversation-store.js";
import { helmInstructionSets } from "./configuration-settings.js";
import { readWorkingStateNotices } from "./working-state.js";
import {
  conversationSessionFile,
  readSessionAttachment,
  sessionAttachmentFiles,
  type ConversationAttachmentQuery,
  type ConversationAttachmentRead,
} from "./helm-attachment-read.js";
import {
  conversationRowPolicy,
  conversationPolicyV1,
  NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
  policyLaunchesAlike,
  policyRefusesCommand,
  type ConversationBindingV1,
  type ConversationOwner,
  type ConversationPolicyV1,
} from "./conversation-policy.js";
import { createHelmManagement } from "./helm-management.js";
import type { KarstKeys } from "./karst-keys.js";
import {
  KARST_PROVIDER_ID,
  karstKeyExhausted,
  karstOutputCapRetry,
} from "@karst/chat/karst-provider";
import { isDatabaseCleanupOperationIdV1 } from "./project-patch-control.js";
import { absentProgramDiagnostic } from "./program-reach.js";
import type { ProgramQuestions } from "./program-questions.js";
import {
  ProviderSessionClaimError,
  type ProviderSessionClaims,
} from "./provider-session-claims.js";
import { HOST_QUEUE_MAX, type HelmRunMarkers, type StoredHostQueue } from "./helm-run-marker.js";
import {
  CONVERSATION_IMAGE_BASE64_MAX,
  CONVERSATION_IMAGES_MAX,
  PendingImages,
  imageCapExceeded,
  imageTotalsOf,
  treeImageTotals,
} from "./helm-conversation-images.js";
import {
  HelmConfigurationError,
  helmConfigurationPaths,
  modelNeedsMissingEgress,
  modelNeedsNodeEgress,
  policyAdmitsModel,
  policyWithoutReplay,
  readPiCompactionSettings,
  readPiImagesBlocked,
  type HelmConfiguration,
  type PiCompactionSettings,
  type HelmProviderPolicy,
} from "./helm-configuration.js";
import type {
  ProjectHelmManagementPort,
  ProjectHelmPort,
  ProjectConversationStream,
} from "./helm-port.js";
import {
  AGENT_PROVIDER_HARNESSES,
  composeProviderEnvironment,
} from "./agent-provider-capabilities.js";
import {
  ProviderCommandError,
  PINNED_PI_PREFLIGHT,
  buildProviderCommand,
  prepareProviderConfiguration,
  removeProviderConfiguration,
  writeProviderConfiguration,
  type PreparedProviderConfiguration,
  type ProviderCommand,
  type ProviderConfigurationPort,
  type ResolvedProviderSelection,
} from "./agent-provider-command.js";
import { defaultPiExtensionEntryPath } from "./agent-provider-entry-paths.js";
import { appDetachedV1 } from "./app-request-result.js";
import {
  APP_REQUEST_DEADLINE_MS,
  AppRequests,
  appSenderOf,
  driveAppRequests,
  keptAppObservations,
  ownAppSenderV1,
  type AppObservationV1,
  type AppRequestActionV1,
  type AppSenderV1,
} from "./app-requests.js";
import type { DocumentCarriers } from "./gateway/carriers.js";
import {
  ensureAgentConfigurationDirectory,
  nodeProviderConfigurationFiles,
} from "./agent-provider-node.js";
import type { PiServiceOutput } from "./pi-service-operations.js";
import { piService } from "./pi-service.js";
import { nodePiWorkerHold, nodePiWorkerSpawn } from "./pi-worker-host.js";
import {
  nodeAgentProviderPreferencesStore,
  rememberedProviderSelection,
  type AgentProviderPreferencesStore,
} from "./agent-provider-preferences.js";
import type { AgentGrantIdentityV1 } from "./attachment.js";
import type { ProjectAgentAttachmentGrant } from "./control-protocol.js";
import { errorDetail, isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  isProjectServiceDiagnosticError,
  type ProjectServiceDiagnosticError,
  agentAttachmentRefused,
  agentProviderClientUnavailable,
  applicationConversationRefused,
  helmClientUnavailable,
  helmCommandRefused,
  helmSessionEnded,
  helmSettingsFailed,
  programGenerationBusy,
  programEndedTurn,
  projectHostFailed,
  providerSessionInUse,
  helmSessionInterrupted,
  classifierAnswerRefused,
  classifierContextCancelled,
  classifierRecordFailed,
  classifierRouteRefused,
  classifierSessionRouteFailed,
  classifierFileUnreadable,
  classifierTurnBusy,
  classifierUnavailable,
  conversationSendCancelled,
  pageContextRefused,
  pageRecordFailed,
  helmAttachmentRefused,
  pageSnapshotMissing,
  unsupportedConversationCommand,
  type ClassifierRecordFailureReason,
} from "./diagnostics.js";
import type { LocatedProjectRoot, ProjectRootFileSystem } from "./project-root.js";
import { createClassifierStores, type ClassifierStores } from "./classifier-stores.js";
import {
  createClassifierClient,
  type ClassifierClient,
  type ClassifierClientOptions,
} from "@karst/classifier/client";
import { createClassifierWireLog } from "@karst/classifier/wire-log";
import {
  selectClassifierContext,
  type ClassifierContextSources,
} from "@karst/classifier/context-selection";
import type { ClassifierDraftOnlyPortV1 } from "@karst/classifier/draft-only";
import { ClassifierStoreError } from "@karst/classifier/files";
import { answerFitsForm, answerText, classifierFormValuesFit } from "@karst/classifier/forms";
import { checkClassifierFormValue } from "@karst/classifier/controller";
import {
  CLASSIFIER_CONVERSATION_BUDGET_BYTES,
  newestClassifierRecord,
  originalGenerationRequest,
  projectClassifierConversation,
} from "@karst/classifier/conversation";
import {
  effectiveClassifierRoute,
  resolveClassifierRoute,
  type ClassifierRouteDecision,
} from "@karst/classifier/route";
import type { Route } from "@karst/classifier/route-settings";
import {
  PAGE_CONTEXT_STORED_MAX,
  ownStoredPageContextV1,
  receivePageContextV1,
  renderPageEvidenceV1,
  revalidateHostPageContextV1,
  type HostPageContextV1,
  type PageContextHostPortV1,
} from "@karst/classifier/page-context-host";
import {
  CLASSIFIER_RECORD_MAX_BYTES,
  type ClassifierActiveRoute,
  type ClassifierController,
  type ClassifierGenerationRun,
  type ClassifierRunReply,
  type ClassifierTurnMode,
  type ClassifierTurnOutcome,
  type ClassifierTurnPageV1,
  type ClassifierTurnStep,
} from "@karst/classifier/turn";
import type {
  ProgramChildMembersV1,
  ProgramChildRequestV1,
  ProgramChildStateV1,
  ProgramClassifierTurnV1,
} from "./program-generation.js";
import {
  diagnosticLogEntry,
  initialRenderEvidenceState,
  observeHinted,
  pageLogOf,
  releaseLogEntry,
  renderEvidenceOf,
  stepRenderEvidence,
  withObserve,
  RENDER_EVIDENCE_WAIT_MS,
  type RenderEvidenceEvent,
  type RenderEvidenceRequestV1,
  type RenderEvidenceState,
  type RenderReport,
  type RenderReportRow,
} from "./render-evidence.js";
import { ContinuationChain, readContinuationTurn } from "./plan-continuation.js";
import { askChatTitle, chatTitleNote, chatTitleSource, cleanChatTitle } from "./chat-titles.js";
import {
  askNextSteps,
  nextStepContext,
  nextStepNote,
  notAdmitted,
  readNextStepTurn,
  type NextStep,
  type NextStepGate,
  type NextStepsModels,
} from "./next-steps.js";

/**
 * Seq ring bound, counted in records. A reconnect replays the records after its cursor; beyond the
 * ring it receives a fresh snapshot, which is always correct, only larger. Pi emits one record per
 * streamed token delta, so a page reload of a few seconds during a fast stream spans a few hundred
 * records. The bound is on count, not bytes: most records are small deltas, but a
 * `hydrate-messages` record carries a whole transcript, so retained memory is bounded only by 512
 * times the largest record.
 */
export const HELM_SEQ_RING_SIZE = 512;
/** A single Pi stdout record larger than this is dropped and surfaced as a malformed notice. */
const HELM_PI_LINE_MAX_BYTES = 32 * 1024 * 1024;
/** After a stop closes Pi's stdin: SIGTERM after this, SIGKILL after twice this. */
const DEFAULT_STOP_GRACE_MS = 3_000;
/** How long an exited child's stdout may keep draining before the session finalizes anyway. */
const STDOUT_DRAIN_MS = 2_000;
/**
 * How long Pi may take to answer a command before the session ends it as unresponsive. `compact`
 * is exempt: Pi answers it only after the compaction's own model call, whose duration is the
 * provider's; `abort` and `stop` stay available while it runs.
 */
const DEFAULT_RESPONSE_TIMEOUT_MS = 60_000;
const UNTIMED_COMMANDS: ReadonlySet<string> = new Set(["compact"]);
/** Bytes of each Pi stdout line kept to identify a response whose full line is refused. */
const LINE_HEAD_BYTES = 512;

const DIALOG_METHODS: ReadonlySet<string> = new Set<PiDialogMethod>([
  "select",
  "confirm",
  "input",
  "editor",
]);
const PI_COMMAND_TYPES: ReadonlySet<string> = new Set(HELM_PI_COMMAND_TYPES);
const CONTEXT_COMMANDS: ReadonlySet<string> = new Set([
  "prompt",
  "steer",
  "follow_up",
  "fork",
  "navigate_tree",
  "set_session_name",
  "classifier_answer",
  "retry",
]);
/** Browser commands a program conversation still answers while its generation run owns it. */
const PROGRAM_RUN_READ_COMMANDS: ReadonlySet<string> = new Set([
  "start",
  "get_state",
  "get_messages",
  "get_entries",
  "get_tree",
  "get_commands",
  "get_available_models",
  "get_available_thinking_levels",
  "source_list",
  "catalog_components",
]);
const NAVIGATION_PREFIX = "karst-tree/1:";
/** The `/karst-classifier-record` acknowledgement (`ui.notify`), as `/karst-tree`'s. */
const CLASSIFIER_RECORD_PREFIX = "karst-classifier-record/1:";
/** The reserved record command: only the service sends it, never a caller's prompt (KST_HELM_COMMAND_REFUSED). */
const CLASSIFIER_RECORD_COMMAND = "/karst-classifier-record";
/**
 * The `/karst-page-record` acknowledgement; the command keeps a page context, a message's files, a
 * refused message or the latest revision with the conversation.
 */
const PAGE_RECORD_PREFIX = "karst-page-record/1:";
const PAGE_RECORD_COMMAND = "/karst-page-record";
/** Acknowledgement tokens share `classifierRecords`; the prefix tells a page record from a classifier one. */
const PAGE_RECORD_TOKEN_PREFIX = "page-record-";
const CLASSIFIER_RECORD_TOKEN_PREFIX = "classifier-record-";
/**
 * `/karst-continuation {token, content, details}`: an automatic continuation (`plan-continuation.ts`),
 * started as a round, acknowledged as the records are. Only the service sends it.
 */
const CONTINUATION_COMMAND = "/karst-continuation";
const CONTINUATION_PREFIX = "karst-continuation/1:";
const CONTINUATION_TOKEN_PREFIX = "continuation-";
/**
 * The extension commands only the service sends: a caller's prompt refuses them (KST_HELM_COMMAND_REFUSED) and
 * `get_commands` does not offer them. `/karst-tree` stays, as a person's prompt may run it.
 */
const SERVICE_COMMANDS: readonly string[] = [
  CLASSIFIER_RECORD_COMMAND,
  PAGE_RECORD_COMMAND,
  CONTINUATION_COMMAND,
];
/** A person's command whose arrival ends the continuation chain and makes a decided round stale. */
const INTERRUPTING_COMMANDS: ReadonlySet<string> = new Set([
  "prompt",
  "steer",
  "follow_up",
  "send",
  "cancel",
  "stop",
  "abort",
  "navigate_tree",
  "classifier_answer",
  "compact",
  "confirm_operation",
  "retry",
]);
/** The custom session entry type the page record writes (`pi-mcp-extension.ts`). */
const PAGE_RECORD_CUSTOM_TYPE = "karst-page-context";
/** The extension refuses a larger record argument; the host refuses it first (KST_PAGE_CONTEXT_NOT_RECORDED `oversize`). */
const PAGE_RECORD_MAX_BYTES = 512 * 1024;
/** A refused message's text kept in its record: at most six bytes a character as JSON, under the record bound. */
const FAILED_MESSAGE_MAX_CHARS = 64 * 1024;
/** Commands a running classifier turn refuses with KST_CLASSIFIER_TURN_BUSY: they would start or reshape conversation work. */
const CLASSIFIER_BUSY_COMMANDS: ReadonlySet<string> = new Set([
  "prompt",
  "steer",
  "follow_up",
  "classifier_answer",
  "compact",
  "navigate_tree",
  "set_session_name",
  "retry",
]);

/** Commands that send a message: one arriving supersedes the next-step idea call in flight. */
const NEXT_STEP_SUPERSEDING_COMMANDS: ReadonlySet<string> = new Set([
  "prompt",
  "steer",
  "follow_up",
  "send",
  "classifier_answer",
  "retry",
]);

/**
 * Helm's attachment port: the grant and its release are requests authoring decides; the reads are
 * Helm's copy of the registry (`helm-mirror.ts`), for display.
 */
export interface HelmAttachmentPort {
  /**
   * The grant of one service conversation: the roster and prompt
   * its binding's policy selects. It never enters the agent writer; the conversation's turns and
   * runs hold it (`HelmWriterHolds`). Released through `releaseAgent`.
   */
  attachConversation(binding: ConversationBindingV1): Promise<ProjectAgentAttachmentGrant>;
  /**
   * Releases the grant: authoring rolls it back or detaches it on its live state
   * (`releaseAgentGrant`); settles once it is released or found already gone.
   */
  releaseAgent(grant: AgentGrantIdentityV1): Promise<void>;
  /**
   * The live grant's id: exact when an id is supplied (that id or null); no id observes whether
   * any attachment exists (the first live id or null).
   */
  liveAttachment(attachmentId?: string): string | null;
  heldAttachmentIds?(): readonly string[];
  terminalHeld?(): boolean;
}

export interface HelmLaunchDependencies {
  readonly files: ProviderConfigurationPort;
  readonly preferences: AgentProviderPreferencesStore;
  /** Classifier settings and key stores for a project; absent means the native locations. */
  readonly classifierStores?: (project: LocatedProjectRoot) => ClassifierStores;
  /** Optional configuration owner for an isolated service fixture. */
  readonly configuration?: HelmConfiguration;
  /** karstbox's login allow-list; absent on Node, where Pi's whole catalog is offered. */
  readonly providerPolicy?: HelmProviderPolicy;
  /**
   * The host's replay route (`replay-route.ts`): every conversation and Settings register
   * `karst-replay` there (`replay-provider.ts`). Natively present only when the start found a
   * replay file; karstbox's launch always carries it.
   */
  readonly replayBaseUrl?: string;
  /**
   * karstbox: whether the replay slot serves a replay now. While it answers false, Settings does not
   * register `karst-replay` and the session's model list and `set_model` do not admit its model.
   * Absent, `replayBaseUrl` alone decides.
   */
  readonly replayServed?: () => boolean;
  /**
   * The replay served now: after a turn of `conversationId` on `karst-replay/replay` settled
   * (`settled`: `finished`, `guarded` when an argument guard aborted it, null when it was
   * stopped or did not finish; `refused` the reason no continuation can start now), the
   * scenario's continuation turn to send next
   * as recorded, its place in the chain (`total`), and `notStarted`, called when the round does
   * not start, which stops the replay; or undefined (`ProjectReplay.continuation`). Such a
   * conversation decides no continuation of its own.
   */
  readonly replayContinuation?: (
    conversationId: string,
    settled: "finished" | "guarded" | null,
    refused?: string,
  ) =>
    | {
        readonly content: string;
        readonly details: unknown;
        readonly total: number;
        readonly notStarted: (why: string) => void;
      }
    | undefined;
  /**
   * Makes Pi launchable before a start attaches: the browser installs its late `agent` image group.
   * Absent on Node, where the pinned Pi is installed with Karst.
   */
  readonly installPi?: () => Promise<void>;
  /**
   * Starts Pi with piped stdio. The native default runs the conversation as a session of the shared
   * Pi Worker (`nodePiWorkerSpawn`); the browser spawns its image's Pi.
   */
  readonly spawn: (
    command: ProviderCommand,
    env: Readonly<Record<string, string>>,
  ) => ChildProcessWithoutNullStreams;
  /**
   * Keeps the Pi Worker started and warm (Pi's library and the extension at `extensionPath`
   * imported) until the returned release; the set holds it while a Helm client has its events
   * stream open. The default is the shared Worker's (`nodePiWorkerHold`); a launch that brings its
   * own `spawn` warms only through its own `holdPi`.
   */
  readonly holdPi?: (extensionPath: string) => () => void;
  readonly ambientEnv: Readonly<Record<string, string | undefined>>;
  readonly piExtensionPath: () => string;
  readonly stopGraceMs: number;
  /** Response deadline for every Pi command except `compact`, hydration included. */
  readonly responseTimeoutMs: number;
  /**
   * An app request's time limit from when it opens, read at each open; absent, it is
   * `APP_REQUEST_DEADLINE_MS`. A test shortens it for the case whose request nobody answers.
   */
  readonly appRequestDeadlineMs?: () => number;
  /**
   * Pi's models for next-step ideas, a new read-only runtime per call so a login applies at once.
   * The native runtime wires it over its classifier stores' Pi files; absent (karstbox), no
   * idea call is ever made.
   */
  readonly nextStepModels?: () => Promise<NextStepsModels>;
  /**
   * Pi's models for a new chat's title (`chat-titles.ts`), a new read-only runtime per call. Both
   * runtimes wire it: natively over the classifier stores' Pi files, in karstbox over its Pi
   * profile, whose models reach the provider through the model bridge. Absent, no title call is made.
   */
  readonly chatTitleModels?: () => Promise<NextStepsModels>;
  /** Pi's compaction settings as its child resolves them (`readPiCompactionSettings`); read once per child. */
  readonly compactionSettings: typeof readPiCompactionSettings;
  /** Pi's `images.blockImages` as its child resolves it (`readPiImagesBlocked`); read per message with images. */
  readonly imagesBlocked: typeof readPiImagesBlocked;
}

/** What reading a stored conversation's context usage takes from the launch. */
type StoredUsageLaunch = Pick<
  HelmLaunchDependencies,
  "ambientEnv" | "compactionSettings" | "replayBaseUrl"
>;

/** A program conversation row's owner field: present for a user's program, absent for a project's. */
function programRowOwner(owner: string | null | undefined): { readonly ownerUserId?: string } {
  return owner == null ? {} : { ownerUserId: owner };
}

/**
 * A program conversation's row. A stored owner stands: no later read rewrites it, and with auth
 * disabled there is no read to agree with a member's row an earlier run wrote. It stores no
 * instruction set: a program's chat attaches with the project's.
 */
function programRow(
  options: Pick<HelmSessionOptions, "conversations" | "programOwner">,
  id: string,
  programId: string,
) {
  return {
    id,
    owner: "program" as const,
    ...programRowOwner(
      options.conversations?.row(id)?.ownerUserId ?? options.programOwner?.(programId),
    ),
  };
}

/** A program conversation's link in its program/run record; no `path` before its Pi first started. */
export interface HelmProgramConversationLink {
  readonly sessionId: string;
  readonly path?: string;
}

/** One program's conversation link, as serving's copy of the linked set holds it. */
export type HelmProgramLinkV1 = HelmProgramConversationLink & { readonly programId: string };

/** The program conversation links, kept in the program/run record. */
export interface HelmProgramConversations {
  /**
   * The linked conversation, or null when none is linked yet. Throws
   * `HelmProgramRecordMissingError` when the program has no record; any other throw is a
   * record that could not be read.
   */
  conversation(programId: string): Promise<HelmProgramConversationLink | null>;
  /** Settles after serving's copy of the linked set (`programLinks`) holds the link. */
  link(programId: string, conversation: HelmProgramConversationLink): Promise<void>;
  /**
   * Whether the program exists (a saved or live head, or a generation record), for the `program`
   * create kind. Absent: a program exists when `conversation` reads its record.
   */
  exists?(programId: string): Promise<boolean>;
}

/** Viewers' claims on a program's conversation, decided by authoring (`ProgramGeneration.beginTurn`). */
export interface HelmProgramTurns {
  /** Request: null when the claim is granted, else the id of the run that holds the program. */
  begin(programId: string, claimId: string): Promise<string | null>;
  /** Post: the claim ended. */
  end(programId: string, claimId: string): void;
}

/** The project's selection and the registry that resolves every other one. */
export interface HelmInstructionSets {
  readonly projectDefault: readonly string[];
  readonly registry: Pick<InstructionSetRegistry, "options" | "groups" | "resolve">;
}

/**
 * `requested` in the registry's canonical order, or the registry's refusal (an unknown or repeated
 * option, two of one group) as text.
 */
function resolvedSelection(
  registry: HelmInstructionSets["registry"],
  requested: readonly string[],
): readonly string[] | string {
  try {
    return registry.resolve(requested).selection;
  } catch (error) {
    if (error instanceof AgentProtocolRegistryError) return error.message;
    throw error;
  }
}

export interface HelmSessionOptions {
  readonly project: LocatedProjectRoot;
  readonly projectFs: ProjectRootFileSystem;
  readonly attachment: HelmAttachmentPort;
  readonly activity: ProjectActivityBus;
  /** A closed, read-only panel path to the selected source observer. */
  readonly listSource?: (
    request: Extract<HelmCommandV1, { readonly type: "source_list" }>["request"],
    sessionId: string | undefined,
  ) => Promise<JsonValue>;
  readonly sourceView?: "accepted" | "draft";
  /**
   * The components the served catalog projection teaches (`catalog_components`), read once per
   * command. Absent, the command refuses: this service serves no catalog.
   */
  readonly catalogComponents?: () => HelmCatalogComponentsV1;
  /**
   * The person's confirmation of an agent's held source change, the same path as
   * `karst confirm`: `choices` answers its misfit rows, `renames` its rename questions.
   * Absent, the panel cannot confirm.
   */
  readonly confirmOperation?: (
    operationId: string,
    choices: Extract<HelmCommandV1, { readonly type: "confirm_operation" }>["choices"],
    renames?: Extract<HelmCommandV1, { readonly type: "confirm_operation" }>["renames"],
  ) => Promise<HelmOperationConfirmationV1>;
  /**
   * The streamed calls' preview questions, which `answer_preview` answers (keyed by the answering
   * conversation's Pi session id); undefined until the project's source previews exist. `answer` is
   * a request to authoring's coordinator, which checks and records the answer in one step.
   */
  readonly previewQuestions?: () =>
    | {
        answer(
          ...args: Parameters<SourceTargetPreviewsV1["answer"]>
        ): Promise<ReturnType<SourceTargetPreviewsV1["answer"]>>;
      }
    | undefined;
  /** The stored conversations a child resumes from (Apply, exact restart); defaults to `listStoredConversations`. */
  readonly listSessions?: (
    projectRoot: string,
    karstDirectory: string,
  ) => Promise<readonly HelmSessionCatalogEntry[]>;
  readonly launch?: Partial<HelmLaunchDependencies>;
  readonly claims?: ProviderSessionClaims;
  /** The project conversation index; required to open a program conversation. */
  readonly conversations?: ConversationIndex;
  /**
   * The project's instruction options, from the startup composition: `projectDefault`
   * (`agent.instructionSet`) is the selection a new row takes unless a Helm create names another
   * the registry resolves, and what a conversation with no row attaches with. The launch reply
   * serves the registry's options and groups.
   */
  readonly instructionSets: HelmInstructionSets;
  readonly runMarkers?: HelmRunMarkers;
  /** Program conversation links; required to open a program conversation. */
  readonly programs?: HelmProgramConversations;
  /**
   * Every program with a linked conversation, read synchronously from serving's copy
   * (`HelmMirrorV1.programLinks`); undefined before authoring posts the set, and absent
   * without programs: the catalogue then lists no program rows.
   */
  readonly programLinks?: () => readonly HelmProgramLinkV1[] | undefined;
  /**
   * A request: cancel the program's claimed generation run, as `handle.cancel()` does, deciding
   * from the runner's own table; true when a run was claimed. A conversation `cancel` sends it
   * first, and when it answers true cancels the run and clears the host queue.
   */
  readonly programRunCancel?: (programId: string) => Promise<boolean>;
  /**
   * Viewers' claims on a program, which authoring decides with run claims in one step, so a run
   * and a viewer's command or turn never both hold the program's conversation. `begin` is a
   * request: null when granted, else the claimed run's id (the command refuses KST_PROGRAM_GENERATION_REFUSED `busy`, a
   * send queues). `end` is a post.
   */
  readonly programTurns?: HelmProgramTurns;
  /**
   * Set by the session set for its children: a generation run holds the program's child, from
   * `ensureProgramChild` until `releaseProgramChild` (Helm's own record, not a copy).
   */
  readonly programRunHeld?: (programId: string) => boolean;
  /**
   * The end reason of a program whose ephemeral program ended, else
   * null. Its conversation stays readable; every other browser command refuses KST_PROGRAM_ENDED.
   */
  readonly programEnded?: (programId: string) => Promise<ProgramEndedReason | null>;
  /**
   * The question registry of `await_program` and `ask_questions`, which authoring owns. A message
   * typed while its conversation's chat-placement question is open answers it. Absent: none does.
   */
  readonly questions?: () => HelmQuestionsPort | undefined;
  /**
   * The conversation this child runs; every child that starts has
   * one. Absent: the set's idle session, which answers commands that need no Pi and never starts.
   */
  readonly conversation?: HelmConversationOptions;
  /**
   * Holds agent-writer mode while a conversation's turn or a program's generation run runs.
   * Absent: no turn holds it.
   */
  readonly writerHolds?: HelmWriterHolds;
  /**
   * Program conversations' policy admits the project target (`agent.programChatProjectSource`,
   * startup-bound): only then do their turns and runs hold the agent writer. The set
   * derives program bindings from it.
   */
  readonly programProjectSource?: boolean;
  /**
   * A program's owner (`ProgramIds.ownerOf`), which its conversation's row records: a user id, or
   * null for a project program. Throws while owners are not rebuilt. Absent with auth disabled.
   */
  readonly programOwner?: (programId: string) => string | null;
  /**
   * The live programs whose creating conversation is `conversationId`, at most 256; absent
   * reports none. `observeCreatedPrograms` hears creates and ends.
   */
  readonly createdPrograms?: (conversationId: string) => Promise<readonly string[]>;
  readonly observeCreatedPrograms?: (listener: () => void) => () => void;
  /** Classifier authoring routes. */
  readonly classifier?: HelmClassifierOptions;
  /**
   * The running bases a message's page context is validated against. Absent:
   * a message carrying page context is refused KST_HELM_COMMAND_REFUSED.
   */
  readonly pageContext?: PageContextHostPortV1;
  /**
   * The project's latest accepted revision id (authoring's `history.accepted()`), null before the
   * first. A project conversation's prompt that starts a turn records it first
   * ({@link HelmSession.recordRevision}); absent: no prompt records one.
   */
  readonly latestAcceptedRevision?: () => Promise<string | null>;
  /** The browser clients on the gateway's feed now: render evidence counts only them. */
  readonly feedClients?: () => ReadonlySet<string>;
  /**
   * The gateway's record of its documents' carriers (`gateway/carriers.ts`): app requests read a
   * document's tab and a tab's newest document from it. Absent: no document names a tab.
   */
  readonly carriers?: DocumentCarriers;
  /**
   * The tab a document's latest carrier named (`AppRequests.lastTabOf`): the event log keeps it
   * with each entry, so a result reads the entries of every document of the driven tab. The
   * session set binds it for its children.
   */
  readonly clientTab?: (clientId: string) => string | undefined;
  /**
   * The project configuration revision (Settings saves raise it). A live child started under an
   * older revision reports `pending-apply` until Apply restarts it; it keeps running meanwhile.
   */
  readonly configurationRevision?: () => number;
  /**
   * The Pi selection a start uses (`HelmManagement.launchSelection`); absent, the saved launch
   * preference or the harness's fixed default. The session set binds it for its children.
   */
  readonly launchSelection?: () => Promise<ResolvedProviderSelection>;
  /**
   * The saved Karst keys (`HelmManagement.karstKeys`): a turn whose `karst` request ran out of its
   * key's limit switches to the next key with balance and is retried once, under the turn's
   * draft-only hold if it has one. Absent, no switch. The session set binds its own store for its
   * children unless given one.
   */
  readonly karstKeys?: () => KarstKeys;
}

/**
 * One conversation's child: everything that differs between conversations is its binding's policy
 * or its bound program. A child is one conversation for its whole life.
 */
export interface HelmConversationOptions {
  /** Known before the start, except a program's conversation without a link: its start mints and links it. */
  readonly conversationId?: string;
  readonly owner: ConversationOwner;
  /**
   * The program this conversation belongs to: its link, default target, write basis,
   * generation run handling and the fork refusal.
   */
  readonly boundProgram?: string;
  /** The bound program's owner, when that is a user: the user this chat reaches programs as. */
  readonly ownerUserId?: string;
  /** The policy now, from the conversation's index row: a change applies from its next turn. */
  policy(): ConversationPolicyV1;
  /**
   * The set minted this Helm chat and no Pi ever launched on it, so no session file exists: its
   * first start launches on the id without listing the store.
   */
  readonly unlaunched?: boolean;
}

/**
 * Helm's reach into the question registry, which authoring owns. `open` reads serving's copy
 * (`HelmMirrorV1.openQuestions`), so it only steers: whether a typed message is offered as a reply.
 */
export interface HelmQuestionsPort {
  readonly open: (conversationId: string) => readonly HelmQuestion[];
  /**
   * A request: authoring checks the conversation's chat question is open and records `text` as its
   * reply in one step (`ProgramQuestions.reply`); false, and nothing recorded, when none is open.
   */
  readonly reply: ProgramQuestions["reply"];
  /** Posted: the conversation's questions end; a later `reply` finds none. */
  readonly abortConversation: ProgramQuestions["abortConversation"];
}

/**
 * Agent-writer holds of conversation turns and program runs, keyed by conversation id; `end` leaves
 * the writer once nothing holds it. Authoring owns them beside the source coordinator
 * (`createConversationWriterHolds`); Helm sends each as a request by conversation id.
 */
interface HelmWriterHolds {
  begin(conversationId: string): Promise<void>;
  end(conversationId: string): Promise<void>;
}

/** A created programs list longer than the reducer's bound is cut to it. */
const PROGRAMS_STATE_MAX = 256;

/** One stream's view of one conversation: the records to send first, then live records. */
export interface HelmSubscription {
  /**
   * A fresh subscriber, or one whose cursor is outside the ring or from another incarnation,
   * receives one `snapshot`; a resumable subscriber receives the records after its cursor.
   */
  readonly initial: readonly HelmSseRecordV1[];
  /** Stops delivery to the sink. Idempotent. */
  unsubscribe(): void;
}

export interface HelmClassifierOptions {
  /** The classifier controller. Absent: a classifier route refuses KST_CLASSIFIER_ROUTE_REFUSED `controller-unavailable`. */
  readonly controller?: ClassifierController;
  /** Bytes of conversation projection a turn receives; defaults to `CLASSIFIER_CONVERSATION_BUDGET_BYTES`. */
  readonly conversationBudgetBytes?: number;
  /** How long the record command may go unacknowledged; defaults to the Pi response timeout. */
  readonly recordTimeoutMs?: number;
  readonly mintTurnId?: () => string;
  /**
   * Context selection: candidate sources for user prompts sent to Pi while helpers are on
   * and Pi has a credential for the classifier provider. Absent: prompts reach Pi unchanged.
   * `ownerUserId` is the conversation's: its guidance is the one its own agent is served.
   */
  readonly context?: (ownerUserId: string | undefined) => ClassifierContextSources;
  /** The context selection client's transport and limits; the key and wire log come from the stores. */
  readonly contextClient?: Pick<
    ClassifierClientOptions,
    "fetch" | "egressAvailable" | "configuration"
  >;
  /**
   * The project's draft-only modes: a handoff packet's turn holds its conversation's,
   * so Pi's edits stay in the working draft until accept_draft. Absent: no mode is held.
   */
  readonly draftOnly?: ClassifierDraftOnlyPortV1;
}

/** A context selection's claim on the conversation. */
interface ContextSelectionClaim {
  readonly turnId: string;
  readonly abort: AbortController;
  readonly run: PiRun;
  readonly sessionId: string;
  readonly sources: ClassifierContextSources;
}

/** The turn that owns this conversation while classifier runs. */
interface ActiveClassifierTurn {
  readonly turnId: string;
  /** Epoch ms when the turn began; its record carries it (`HelmClassifierRecordV1.startedAt`). */
  readonly startedAt: number;
  readonly mode: ClassifierTurnMode;
  readonly abort: AbortController;
  /** The question this turn answers (`classifier_answer`): a second answer to it is refused. */
  readonly answers?: string;
  /** Ends the turn now with `step` when it outlives Stop or Abort (`cancelClassifierTurn`). */
  readonly abandon: (step: ClassifierTurnStep) => void;
  abandoned: boolean;
  done: Promise<ClassifierTurnStep>;
}

interface ClassifierTurnSpec {
  readonly mode: ClassifierTurnMode;
  readonly route: ClassifierActiveRoute;
  readonly target: SourceTargetV1;
  /** The Pi run and session the turn began on; it records and hands off only to them. */
  readonly run: PiRun;
  readonly sessionId: string;
  readonly message: string;
  readonly generation?: ClassifierGenerationRun;
  readonly answer?: { readonly turnId: string; readonly answer: ClassifierAnswerV1 };
  /** The open form's values sent with a chat message, checked on arrival. */
  readonly classifierForm?: HelmClassifierFormValuesV1;
  /** A generation run's id, kept on its record. */
  readonly runId?: string;
  /** A run's reply: who sent it, kept if the reply supersedes the question. */
  readonly replyOrigin?: "app" | "panel";
  /** The request whose prompt carries a handoff; for a chat turn, also the id its refusals are noticed under. */
  readonly requestId: string;
  readonly signal?: AbortSignal;
  /** The message's page context, validated on receipt; its handoff prompt carries Pi's summary of it. */
  readonly page?: HostPageContextV1;
  /** The message's element references: their spellings name its picks for the classifier and Pi. */
  readonly references?: readonly HelmReferenceV1[];
}

/**
 * What a message carries for Pi beside its text and page context: the application nodes attached
 * to it and the references its spellings name (`@karst/chat/chat-references`). Both ride every
 * path a message takes (the host queue, a joined turn, context selection) and are removed before Pi.
 */
interface AttachedContext {
  readonly applicationNodes?: readonly HelmApplicationNodeV1[];
  readonly references?: readonly HelmReferenceV1[];
}

/** The attached context of `source`, its absent fields left out. */
function attachedOf(source: AttachedContext): AttachedContext {
  return {
    ...(source.applicationNodes === undefined ? {} : { applicationNodes: source.applicationNodes }),
    ...(source.references === undefined ? {} : { references: source.references }),
  };
}

/**
 * The images and files a message command carries (`prompt`, `steer`, `follow_up`). Unlike
 * {@link AttachedContext} they never ride the host queue: `send` takes none (its decoder refuses
 * them), so a queued message never holds image bytes.
 */
interface MessageAttachments {
  readonly images?: readonly HelmImageAttachmentV1[];
  readonly files?: readonly HelmFileAttachmentV1[];
}

/** The attachments of `command`, its absent fields left out; none for a command other than a message. */
function attachmentsOf(command: HelmCommandV1): MessageAttachments {
  if (command.type !== "prompt" && command.type !== "steer" && command.type !== "follow_up")
    return {};
  return {
    ...(command.images === undefined ? {} : { images: command.images }),
    ...(command.files === undefined ? {} : { files: command.files }),
  };
}

function hasAttachments(attachments: MessageAttachments): boolean {
  return (attachments.images?.length ?? 0) + (attachments.files?.length ?? 0) > 0;
}

/** `provider/id` of a model in a raw Pi reply. */
function rawModelName(model: Readonly<Record<string, unknown>>): string {
  const part = (value: unknown) => (typeof value === "string" ? value : "?");
  return `${part(model.provider)}/${part(model.id)}`;
}

/** Whether a user message or tool result of `messages` holds an image. */
function transcriptHoldsImages(messages: readonly HelmMessage[]): boolean {
  return messages.some(
    (message) =>
      (message.role === "user" || message.role === "toolResult") &&
      message.parts.some((part) => part.kind === "image"),
  );
}

/** An attachment's id in its message's `<karst-attachments>` block: random, not a secret. */
function attachmentId(): string {
  return randomToken(6, "hex");
}

/** Base64 characters of an image read for its header size: a JPEG's frame header follows its tables. */
const IMAGE_HEADER_BASE64_CHARS = 128 * 1024;

/**
 * Why a message with `attached` and `attachments` cannot take a classifier turn: its application
 * nodes, a reference other than an element's (an element is a page pick, which the classifier
 * reads), or images or files, which the classifier cannot see. Null when it can.
 */
function attachedForPi(
  attached: AttachedContext,
  attachments: MessageAttachments = {},
): "nodes" | "references" | "attachments" | null {
  if ((attached.applicationNodes?.length ?? 0) > 0) return "nodes";
  if (attached.references?.some((reference) => reference.kind !== "element") === true)
    return "references";
  return hasAttachments(attachments) ? "attachments" : null;
}

/** KST_CLASSIFIER_ROUTE_REFUSED: the classifier-only route sends nothing to Pi, so it has no turn to carry `what`. */
function attachedOnClassifierOnly(
  what: "nodes" | "references" | "attachments",
): ProjectServiceDiagnosticError {
  switch (what) {
    case "nodes":
      return classifierRouteRefused(
        "application-nodes-route",
        "the classifier-only route sends nothing to Pi, so it cannot carry application nodes: choose another route, or remove the nodes",
      );
    case "references":
      return classifierRouteRefused(
        "references-route",
        "the classifier-only route sends nothing to Pi, so it cannot carry references: choose another route, or remove the file, component and route chips",
      );
    case "attachments":
      return classifierRouteRefused(
        "attachments-route",
        "the classifier-only route sends nothing to Pi, and the classifier cannot see images or files: choose another route, or remove the attachments",
      );
  }
}

/**
 * A browser command as Pi takes it: without form values, the page snapshot, the attached nodes,
 * the references, the files or what it says of the app (`appUse`, `noApp`); its `images` go as
 * they are. A message with nodes or references other than an element's lists them in a
 * `<karst-context>` block after the user's text, one with validated page context carries Pi's
 * summary of it after that, each element reference's spelling on its `Selected` line, and one
 * with attachments lists them (`listing`) in a `<karst-attachments>` block last.
 */
function piCommand(
  command: HelmBrowserPiCommandV1,
  page: HostPageContextV1 | undefined,
  listing?: AttachmentListingV1,
): HelmPiCommandV1 {
  if (command.type !== "prompt" && command.type !== "steer" && command.type !== "follow_up")
    return command;
  const {
    classifierForm: _values,
    pageContext: _snapshot,
    appUse: _appUse,
    noApp: _noApp,
    applicationNodes,
    references,
    files: _files,
    ...message
  } = command as typeof command & { readonly classifierForm?: unknown };
  const noted = {
    ...message,
    message: appendAttachedContext(message.message, applicationNodes ?? [], references ?? []),
  };
  const paged =
    page === undefined
      ? noted
      : {
          ...noted,
          message: appendPageContextBlock(
            noted.message,
            renderPageEvidenceV1(page, "pi-summary", elementSpellings(references)).block,
          ),
        };
  if (listing === undefined) return paged;
  return { ...paged, message: appendAttachmentsBlock(paged.message, attachmentsBlock(listing)) };
}

/** Each element reference's spelling by the page selection it indexes. */
function elementSpellings(
  references: readonly HelmReferenceV1[] | undefined,
): ReadonlyMap<number, string> {
  return new Map(
    (references ?? []).flatMap((reference) =>
      reference.kind === "element" ? [[reference.selection, reference.spelling] as const] : [],
    ),
  );
}

/** A steer's or follow-up's text as Pi would receive it: what an open chat question's reply carries. */
function piMessage(
  command: Extract<HelmBrowserPiCommandV1, { readonly type: "steer" | "follow_up" }>,
  page: HostPageContextV1 | undefined,
): string {
  return (piCommand(command, page) as Extract<HelmPiCommandV1, { readonly type: "steer" }>).message;
}

type ClassifierRecordAck =
  | { readonly status: "ok" }
  | {
      readonly status: "error";
      readonly reason: ClassifierRecordFailureReason;
      readonly detail: string;
    };

export function defaultHelmLaunchDependencies(): HelmLaunchDependencies {
  return Object.freeze({
    files: nodeProviderConfigurationFiles(),
    preferences: nodeAgentProviderPreferencesStore(),
    spawn: nodePiWorkerSpawn,
    holdPi: nodePiWorkerHold,
    ambientEnv: process.env,
    piExtensionPath: defaultPiExtensionEntryPath,
    stopGraceMs: DEFAULT_STOP_GRACE_MS,
    responseTimeoutMs: DEFAULT_RESPONSE_TIMEOUT_MS,
    compactionSettings: readPiCompactionSettings,
    imagesBlocked: readPiImagesBlocked,
  });
}

type PendingOutcome =
  | { readonly kind: "response"; readonly response: PiResponse; readonly correlated?: true }
  | { readonly kind: "exited" };

interface PromptOffer {
  readonly sessionId: string;
  started: boolean;
  /** An automatic continuation's offer. */
  readonly round?: RoundOffer;
}

/** A round's prompt offer between its command and Pi's `agent_start`. */
interface RoundOffer {
  /** The continuation's number, for the turn record. */
  readonly continuation: number;
  /** A person's `prompt` held in the start gap: told whether the round started. */
  readonly held: ((started: boolean) => void)[];
  /** After an `ok` acknowledgement: the start backstop. */
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** A round on its way to Pi: what it was decided under, and what its admission produced. */
interface RoundDispatch {
  /** The continuation generation the round belongs to. */
  readonly generation: number;
  readonly cancelGeneration: number;
  readonly token: string;
  /** The continuation's number. */
  readonly continuation: number;
  /** The sender of the turn the round continues: the round's turn keeps it. */
  readonly sender: AppSenderV1 | undefined;
  offer: PromptOffer | undefined;
  ack: Promise<ClassifierRecordAck> | undefined;
  /** Admission refused the round because the chat's instructions or policy changed. */
  policyChanged: boolean;
  /**
   * Pi's failure answer was not correlated to the round's command (id-less, malformed or oversized),
   * so it does not prove Pi refused the round: its acknowledgement decides.
   */
  unproven: boolean;
}

/** What a settled turn leaves for the continuation decision after `recordTurn` cleared `run.turn`. */
interface SettledTurnFacts {
  readonly outcome: TurnOutcome;
  /** The turn ran from an automatic continuation (a steer it took included). */
  readonly continued: boolean;
  /** `cancelGeneration` when the turn started: a `cancel` since is a stop requested. */
  readonly cancelGeneration: number;
  /** `haltGeneration` when the turn started: a `cancel`, `stop` or `abort` since is the person's. */
  readonly haltGeneration: number;
}
interface ObservedTurn {
  readonly sessionId: string;
  readonly offer?: PromptOffer;
}

/**
 * Karst's own RPC command (`pi-rpc-mode.js`): re-runs the failed last request after a Karst key
 * switch, or with `by: "person"` for a person's Retry.
 */
interface KarstRetryCommand {
  readonly type: "karst_retry";
  readonly by?: "person";
}

interface PendingCommand {
  readonly command: HelmPiCommandV1["type"] | KarstRetryCommand["type"];
  readonly resolve: (outcome: PendingOutcome) => void;
}

interface PiExit {
  readonly exitCode: number | null;
  readonly signal: string | null;
}

/** One Pi child lifetime. */
interface PiRun {
  readonly grant: ProjectAgentAttachmentGrant;
  readonly configuration: PreparedProviderConfiguration;
  readonly child: ChildProcessWithoutNullStreams;
  readonly childClosed: Promise<void>;
  /** The exact provider claim this run holds, when the service has a claim store. */
  readonly claim: { readonly sessionId: string } | undefined;
  readonly pending: Map<string, PendingCommand>;
  /** Offers stay here until Pi settles their turn or explicitly refuses the exact RPC. */
  readonly promptOffers: PromptOffer[];
  readonly observedTurns: ObservedTurn[];
  /** Evidence inherited from a previous service run survives a refused new prompt. */
  readonly inheritedMarkers: Set<string>;
  readonly dialogs: Map<
    string,
    {
      readonly request: PiExtensionDialogRequest;
      readonly deadline?: number;
      readonly timer?: ReturnType<typeof setTimeout>;
    }
  >;
  readonly navigation: Map<string, (outcome: NavigationOutcome) => void>;
  /** `/karst-classifier-record` acknowledgements awaited by token. */
  readonly classifierRecords: Map<string, (ack: ClassifierRecordAck) => void>;
  suppressHydration: boolean;
  writeChain: Promise<void>;
  stopRequested: boolean;
  leaseReleased: boolean;
  exit: PiExit | undefined;
  /** Set when finalization starts; stdout arriving later is not relayed after `ended`. */
  outputClosed: boolean;
  readonly finalized: Promise<void>;
  terminating: boolean;
  timers: ReturnType<typeof setTimeout>[];
  /** Set when the service ends Pi for a fault (an unanswered command); `ended` carries it. */
  endDiagnostic: ProjectServiceDiagnosticError | undefined;
  /** Pi's verified session file after an exact launch; never browser-visible. */
  sessionFile: string | undefined;
  /** `abortTurn` callers waiting for this run's turns to settle. */
  readonly settleWaiters: Array<() => void>;
  /** Ended to apply changed application instructions: its exit publishes no `ended`. */
  quietEnd: boolean;
  /** The counters of the Pi turn in progress; it leaves here as its one record. */
  turn: RunningTurn | undefined;
  /** `cancelGeneration` at the running turn's first `agent_start`. */
  turnCancelGeneration: number;
  /** `haltGeneration` at the running turn's first `agent_start`. */
  turnHaltGeneration: number;
  /** The settled turn's facts, from `recordTurn` until the continuation decision reads them. */
  settledTurn: SettledTurnFacts | undefined;
  /**
   * The message count at the first `agent_start` since the last `agent_settled`; a settle with none
   * asks no ideas. A retry's `agent_start` keeps it.
   */
  nextStepFrom: number | undefined;
  /**
   * Pi's compaction settings, read on the first usage answer with a count and kept once read; a
   * failed read is dropped, so the next answer reads again.
   */
  compaction: ReturnType<typeof readPiCompactionSettings> | undefined;
  /** The latest `get_session_stats` asked; an older answer is not applied. */
  usageAsked: number;
  /** Pi answered one for this run, so a count shown before it started no longer stands. */
  usageAnswered: boolean;
  /** Images forwarded to this Pi and not yet in its tree (the conversation image cap). */
  readonly pendingImages: PendingImages;
  /** The key store's switch count (`KarstKeys.switches`) at the running request's `turn_start`. */
  karstRequestSwitches: number | undefined;
  /**
   * The run's last assistant message was a `karst` request refused for its key's limit: the
   * switch count at that request's start; `output-cap` when refused for an output cap the key
   * can afford a lower one of (`karstOutputCapRetry`); else undefined.
   */
  karstRefused: number | "output-cap" | undefined;
  /**
   * The settled turn's key switch is in progress (`karst-key-switch`): the counts of prompts sent
   * to Pi and of Pi's `agent_start`s at its settle, and its abort, which a cancel, stop or abort
   * fires.
   */
  karstSwitch:
    | { readonly prompts: number; readonly starts: number; readonly abort: AbortController }
    | undefined;
  /** The prompts sent to this Pi. */
  piPromptsSent: number;
  /** This Pi's `agent_start`s. */
  agentStarts: number;
  /**
   * The kinds of `karst_retry` sent for the request being re-run, cleared by a reply that
   * answered: a second refusal of a kind already retried ends the turn (`karst-balance-empty`).
   */
  readonly karstRetried: Set<"key" | "output-cap">;
  /**
   * Pi will restart its run for its own retry of the same request (`auto_retry_start`, or a
   * compaction that retries): the next start without an offer is the same turn's.
   */
  piRetryPending: boolean;
}

/**
 * A Pi command other than the service's usage read is awaiting its answer. `get_session_stats`
 * changes nothing in Pi, and a later context transition asks it again, so it holds back no
 * transition, stop or Apply.
 */
function workPending(run: PiRun): boolean {
  for (const pending of run.pending.values())
    if (pending.command !== "get_session_stats") return true;
  return false;
}

/** An application API send: whether it came off the host queue, and the cancel generation it arrived under. */
interface SendTicket {
  readonly dequeued: boolean;
  readonly generation: number;
  /** A panel prompt queued behind a run it superseded: its turn keeps the panel origin. */
  readonly panel?: true;
  /** The queued message's page context, validated when it was received. */
  readonly page?: HostPageContextV1;
  /** Who sent the message; a host-queued one keeps it. */
  readonly sender?: AppSenderV1;
}

/** A host-queued message; `panel` only for a panel prompt that superseded a run's question. */
interface HostQueueEntry extends AttachedContext {
  readonly message: string;
  readonly classifierForm?: HelmClassifierFormValuesV1;
  readonly panel?: true;
  /** The page context captured with the message, as received; it is not received again. */
  readonly page?: HostPageContextV1;
  /** Who sent the message: the sender of the turn it starts once it runs. */
  readonly sender?: AppSenderV1;
}

/** One start attempt. `stop` cancels it; each await in `startOnce` checks it. */
interface StartAttempt {
  cancelled: boolean;
}

type StartOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly diagnostic: ProjectServiceDiagnosticError };
type NavigationOutcome = {
  readonly status: "ok" | "cancelled" | "error";
  readonly entryId: string;
  readonly leafId?: string | null;
  readonly editorText?: string;
  readonly error?: string;
};
type ConfigurationStatus = "stopped" | "running" | "pending-apply" | "applying" | "repair-required";
export interface HelmConfigurationState {
  readonly status: ConfigurationStatus;
  readonly sessionId?: string;
  readonly model?: { readonly provider: string; readonly id: string };
  readonly thinkingLevel?: string;
}
/**
 * Pi opens or creates `id` in the project store (`--session-id`, `--session-dir`). `path`, when
 * known, is the exact file Pi must open; without it (a new chat, an unlinked program
 * conversation) the file only has to lie inside the store.
 */
/** `editorText`: a fork's branched message, put back in the editor once the child hydrated. */
interface ExactResumeTarget {
  readonly id: string;
  readonly draftKey: string;
  readonly path?: string;
  readonly editorText?: string;
}

/** One conversation's service-owned Pi child (at most one run at a time), snapshot and seq ring. */
export class HelmSession {
  readonly incarnation = randomToken(12, "base64url");
  private state: HelmState = Object.freeze({
    ...initialHelmState,
    contextToken: `${this.incarnation}:0`,
  });
  private contextOrdinal = 0;
  private admission: Promise<void> = Promise.resolve();
  /** Admitted operations queued or running; with `commandsInFlight`, the child is `busy()`. */
  private admitted = 0;
  /** Commands received and not yet answered, admitted or not. */
  private commandsInFlight = 0;
  private seq = 0;
  private readonly ring: HelmSseRecordV1[] = [];
  private readonly sinks = new Set<(record: HelmSseRecordV1) => void>();
  private readonly launch: HelmLaunchDependencies;
  /** The launch's policy without `karst-replay`, admitted while no replay is served. */
  private readonly policyWithoutReplay: HelmProviderPolicy | undefined;
  private readonly agentSocketPath: string;
  private readonly unsubscribeActivity: () => void;
  /** The one classifier settings and key store pair of this session (Settings and route resolution share it). */
  readonly classifier: ClassifierStores;
  private run: PiRun | undefined;
  private startPromise: Promise<StartOutcome> | undefined;
  private startAttempt: StartAttempt | undefined;
  private attaching = false;
  /** The attachment id of this session's latest grant. Ids are unique, so it never goes stale. */
  private ownAttachmentId: string | undefined;
  private closed = false;
  private closePromise: Promise<void> | undefined;
  private lastExit: PiExit | undefined;
  /** The fault the latest run ended with, if the service ended it (a timeout). */
  private lastEndDiagnostic: ProjectServiceDiagnosticError | undefined;
  private rpcCounter = 0;
  private configurationStatus: ConfigurationStatus | undefined;
  private exactResumeTarget: ExactResumeTarget | undefined;
  /** The configuration revision the current run launched under. */
  private startedRevision = 0;
  /**
   * The launch selection (`model`, `reasoning`) this conversation last started under. A start under
   * another one sets the new selection; otherwise a reopened conversation keeps its own.
   */
  private startedSelection: string | undefined;
  private classifierTurnState: ActiveClassifierTurn | undefined;
  /**
   * The last turn begun draft-only, by its conversation and offer: a Retry of it re-runs
   * draft-only. Unlike the hold, it outlives Pi's exit; another turn's start ends it.
   */
  private draftOnlyTurn: { readonly key: string; readonly offer: PromptOffer } | undefined;
  /** This conversation's draft-only hold for a classifier handoff turn, on the run it began on. */
  private draftOnlyHold:
    | {
        readonly run: PiRun;
        readonly offer: PromptOffer;
        readonly key: string;
        readonly id: string;
      }
    | undefined;
  /** The running context selection; Stop and Abort abort it and its prompt is not sent. */
  private contextSelection: ContextSelectionClaim | undefined;
  /** KST_CLASSIFIER_UNAVAILABLE reasons already noticed for context selection; cleared when a selection succeeds. */
  private readonly contextNoticeReasons = new Set<string>();
  private contextClient: ClassifierClient | undefined;
  private readonly piObservers = new Set<{
    readonly listener: (event: PiEvent) => void;
    readonly filter?: (event: PiEvent) => boolean;
  }>();
  /**
   * Host-queued application API sends, oldest first; at most `HOST_QUEUE_MAX`,
   * or one more after a run's reply was put back at its head (`requeueRunReply`).
   * A send keeps the form values it was sent with.
   */
  private readonly hostQueue: HostQueueEntry[] = [];
  /** A dequeued send is in progress; the queue never drains two at once. */
  private dequeuing = false;
  private dequeueCounter = 0;
  /**
   * The send taken off the host queue until it reaches Pi or the classifier or ends: it still counts toward
   * `HOST_QUEUE_MAX`, and a restart restores it at the queue's head.
   */
  private dequeuedPending: HostQueueEntry | undefined;
  /** Raised by every `cancel`; a send that arrived under an older value and has not reached Pi or the classifier refuses KST_SEND_CANCELLED. */
  private cancelGeneration = 0;
  /**
   * The project service is about to restart or reset: no queued
   * send runs and no new turn is admitted. The host queue stays recorded, so the restarted service
   * restores it (`restoreHostQueue`).
   */
  private ending = false;
  /** Requests whose refusal the caller reports itself (a dequeued send's notice carries its text). */
  private readonly quietRefusals = new Set<string>();
  /** The child restarts to apply changed instructions; it stays this conversation's live child throughout. */
  private restarting = false;
  /**
   * What holds this conversation's agent-writer hold: a chat turn, a generation run, or both.
   * The hold begins when the first holder arrives and ends when the last leaves.
   */
  private readonly writerHolders = new Set<"turn" | "run">();
  /** The conversation id the hold was begun under. */
  private writerHoldKey: string | undefined;
  /**
   * A program conversation's claim for its viewer's turn (`programTurns.begin`), held from the
   * turn's start until the conversation settles, as the writer's `turn` holder is: while held,
   * authoring claims no run of the program. `granted` answers null, or the run that holds it.
   */
  private programClaim:
    | { readonly program: string; readonly id: string; readonly granted: Promise<string | null> }
    | undefined;
  /**
   * The run a refused send's claim named, set when that send queued: later sends wait in the host
   * queue behind it until the run's end releases this child (`drainHostQueue`, which the runner
   * reaches through `releaseProgramChild` after every run) or a later claim is granted.
   */
  private claimRefusedBy: string | undefined;
  /**
   * Who sent the running chat turn's latest admitted message: an application API
   * send, or the panel (a prompt, steer or follow-up). A classifier answer keeps its question's origin.
   */
  private origin: "app" | "panel" = "panel";
  /**
   * The sender of the message the running turn began with; an app request of the turn runs in its
   * tab. A prompt that starts a turn sets it (none for a generation run's), as does a steer or a
   * follow-up that finds no Pi turn; one that joins a turn changes only its `appUse`
   * ({@link joinSender}). The turn's settle and Pi's exit clear it, and a continuation round takes
   * it over.
   */
  private sender: AppSenderV1 | undefined;
  /**
   * The sender of the last turn that settled or that Pi's exit ended: a re-run of that turn's
   * request (a person's Retry or Continue, a Karst key's re-run) runs in its tab again.
   */
  private settledSender: AppSenderV1 | undefined;
  /** The observations app requests of this conversation captured, newest last; in memory only. */
  private observations: readonly AppObservationV1[] = [];
  /** The policy the running child launched with; a changed one restarts it before its next turn. */
  private launchedPolicy: ConversationPolicyV1 | undefined;
  /**
   * The classifier question this program conversation's generation run waits on,
   * published as `classifierWaiting`; `deliver` hands the run one answer or reply and ends the wait.
   */
  private runWait:
    | {
        readonly runId: string;
        readonly turnId: string;
        readonly deliver: (reply: ClassifierRunReply | null) => void;
      }
    | undefined;
  /** The run question whose answer was delivered: another answer to it is stale. */
  private runAnswered: string | undefined;
  /**
   * Page context this conversation received, by snapshot id, oldest first: Pi's read_page_context
   * reads it and a resumed classifier choice revalidates it. At most `PAGE_CONTEXT_STORED_MAX`.
   */
  private readonly pageContexts = new Map<string, HostPageContextV1>();
  /** The session whose snapshots {@link pageContexts} holds. */
  private pageContextsSession: string | undefined;
  /** The one next-step idea call in flight; aborting it drops its answer. */
  private nextStepCall: AbortController | undefined;
  /** Set at this child's first live user message, so a chat asks for its title at most once. */
  private titleAsked = false;
  /**
   * A new unnamed chat's first turn is running: its first plan's title names the chat, and a turn
   * that ends without one asks the title call (`titleNewChat`).
   */
  private titleFromPlan = false;
  private titleCall: AbortController | undefined;
  /** The render evidence record (`render-evidence.ts`); every conversation keeps one. */
  private evidence: RenderEvidenceState = initialRenderEvidenceState();
  /** The render evidence waits in flight: each evaluates again on every change to the record. */
  private readonly evidenceWaits = new Set<() => void>();
  private roundCounter = 0;
  /**
   * The automatic continuation chain (`plan-continuation.ts`): Helm and application chats have one,
   * program chats never. `continuationGeneration` rises with every person's command, so a
   * continuation decided before one is stale.
   */
  private readonly continuation: ContinuationChain | undefined;
  private continuationGeneration = 0;
  /** The requests whose text the open chat question took as its answer: not a person's message. */
  private readonly answers = new WeakSet<HelmCommandRequestV1>();
  /** Raised by `cancel`, `stop`, `abort` and `endTurns`: a prompt held across one is refused. */
  private haltGeneration = 0;
  /** A recorded continuation round begun and not started yet: told when it does not start. */
  private replayRoundNotStarted: ((why: string) => void) | undefined;
  /** Held prompts released and not yet dispatched: no queued send overtakes them. */
  private heldReleased = 0;
  /** Until the first start resolves its target: the conversation has no session file to list. */
  private unlaunched: boolean;

  constructor(private readonly options: HelmSessionOptions) {
    this.unlaunched = options.conversation?.unlaunched === true;
    this.launch = Object.freeze({ ...defaultHelmLaunchDependencies(), ...options.launch });
    this.policyWithoutReplay =
      this.launch.providerPolicy === undefined
        ? undefined
        : policyWithoutReplay(this.launch.providerPolicy);
    this.classifier =
      this.launch.classifierStores?.(options.project) ??
      createClassifierStores(options.project, this.launch.ambientEnv);
    this.agentSocketPath = join(options.project.socketsDirectory, "agent.sock");
    const owner = options.conversation?.owner;
    this.continuation =
      owner === "helm" || owner === "application" ? new ContinuationChain() : undefined;
    this.unsubscribeActivity = options.activity.subscribe((event) => this.observeActivity(event));
  }

  /** One owner per Pi conversation; callers never infer identity from the launch path. */
  currentState(): HelmState {
    return this.state;
  }
  currentAttachmentId(): string | undefined {
    return this.ownAttachmentId;
  }
  /** Pi's verified session file while this child's Pi runs its conversation; undefined otherwise. */
  sessionFile(): string | undefined {
    const id = this.conversationId();
    return this.run !== undefined && id !== undefined && this.state.session?.id === id
      ? this.run.sessionFile
      : undefined;
  }
  questionAction(
    action: Extract<HelmActionV1, { type: "question-opened" | "question-resolved" }>,
  ): void {
    this.action(action);
  }
  /** The type errors of the streamed call's last painted preview (`HelmSessionSet`). */
  previewTypeErrors(toolCallId: string, count: number): void {
    this.action({ type: "preview-type-errors", toolCallId, count });
  }
  /** An app request of this conversation opened, changed its target or closed (`app-requests.ts`). */
  appRequestAction(action: AppRequestActionV1): void {
    this.action(action);
  }
  /** The sender of the message the running turn began with; undefined when it has none. */
  turnSender(): AppSenderV1 | undefined {
    return this.sender;
  }
  /**
   * A message from `from` joined the running turn: the switch "Agent can use the app" is read at
   * each message. The turn sender's own document sets the turn's `appUse` to what the message
   * carries; another document can only turn it off, so nobody else's switch undoes the first
   * sender's off. The turn's document and tab stay.
   */
  private joinSender(from: AppSenderV1 | undefined): void {
    const sender = this.sender;
    if (sender === undefined || from === undefined) return;
    const off = from.appUse === false;
    if (off === (sender.appUse === false) || (!off && from.clientId !== sender.clientId)) return;
    this.sender = appSenderOf(sender.clientId, sender.tabId, {
      ...(off ? { appUse: false as const } : {}),
      ...(sender.noApp === true ? { noApp: true as const } : {}),
    });
  }
  /** The newest `serving` cursor of the render-evidence record: the release an app request waits for. */
  servingCursor(): RenderEvidenceState["serving"][number]["cursor"] | undefined {
    return this.evidence.serving.at(-1)?.cursor;
  }

  /** The program this child's conversation belongs to, if any. */
  boundProgram(): string | undefined {
    return this.options.conversation?.boundProgram;
  }

  /** The conversation this child runs, once known (a program's unlinked one after its first start). */
  conversationId(): string | undefined {
    return this.options.conversation?.conversationId ?? this.state.session?.id;
  }

  /** The conversation this child runs; only the set's idle session has none, and it never starts. */
  private bound(): HelmConversationOptions {
    const conversation = this.options.conversation;
    if (conversation === undefined) throw new TypeError("the idle session runs no conversation");
    return conversation;
  }

  /**
   * The conversation's binding now: its owner, bound program, current policy and its row's
   * instruction set. A row without one (a program or application chat) and a conversation with no
   * row (terminal-created) take the project's at each attach.
   */
  binding(conversationId: string): ConversationBindingV1 {
    const conversation = this.bound();
    return {
      conversationId,
      owner: conversation.owner,
      instructionSet:
        this.options.conversations?.row(conversationId)?.instructionSet ??
        this.options.instructionSets.projectDefault,
      ...(conversation.boundProgram === undefined
        ? {}
        : { boundProgram: conversation.boundProgram }),
      ...(conversation.ownerUserId === undefined ? {} : { ownerUserId: conversation.ownerUserId }),
      policy: conversation.policy(),
    };
  }

  /**
   * KST_CONVERSATION_COMMAND_REFUSED when this conversation's policy refuses the browser command `type`. The idle session
   * answers commands for a conversation the set already checked.
   */
  private policyRefusal(type: string): ProjectServiceDiagnosticError | undefined {
    const policy = this.options.conversation?.policy();
    return policy !== undefined && policyRefusesCommand(policy, type)
      ? unsupportedConversationCommand(type, policy.preset)
      : undefined;
  }

  /** How many sends wait in the host queue, a dequeued send that has not reached Pi or the classifier included. */
  hostQueued(): number {
    return this.hostQueue.length + (this.dequeuedPending === undefined ? 0 : 1);
  }

  /** A service notice in this conversation (a restart's lost queue). */
  announce(notice: HelmNotice): void {
    this.notice(notice);
  }

  /**
   * The host queue a restart read back, oldest first. It runs as the queue does: the next send
   * once the conversation settles.
   */
  restoreHostQueue(entries: readonly HostQueueEntry[]): void {
    if (entries.length === 0) return;
    this.hostQueue.push(...entries);
    this.publishHostQueue();
  }

  /** The live programs this conversation created, cut to the reducer's bound. */
  setPrograms(programIds: readonly string[]): void {
    const next = programIds.slice(0, PROGRAMS_STATE_MAX);
    const current = this.state.programs;
    if (next.length === current.length && next.every((id, index) => current[index] === id)) return;
    this.action({ type: "programs-updated", programIds: next });
  }

  /**
   * The count a view showed before this child started, until its Pi answers: the composer's ring
   * stays, and with it an open popover whose Compact now started Pi.
   */
  carryContextUsage(usage: HelmContextUsageV1): void {
    if (this.run !== undefined && !this.run.usageAnswered && this.state.contextUsage === null)
      this.action({ type: "context-usage-updated", usage });
  }

  /** The route request a view showed before this child started; `fixed` when its application set it. */
  setRequestedRoute(requested: HelmRouteV1, fixed: boolean): void {
    this.publishRoute(requested, this.state.route.effective, fixed);
  }

  /**
   * Publishes the conversation's route request and whether its application fixed it. An
   * unreadable route file keeps the shown request (`shownRoute`).
   */
  async refreshRoute(): Promise<void> {
    const conversationId = this.conversationId();
    if (conversationId === undefined) return;
    const fixed = this.bound().policy().routeLocked;
    const requested = await requestedChatRoute(this.classifier, conversationId, fixed);
    this.publishRoute(
      shownRoute(this.state.route, requested),
      this.state.route.effective,
      fixed !== undefined,
    );
  }

  /** Run the next host-queued send once the conversation has settled (after a program run ended). */
  drainHostQueue(): void {
    this.claimRefusedBy = undefined;
    this.afterSettle();
  }

  private publishRoute(
    requested: HelmRouteV1 | null,
    effective: "agent" | "classifier" | null,
    fixed: boolean,
  ): void {
    const route = this.state.route;
    if (
      route.requested === requested &&
      route.effective === effective &&
      (route.fixed === true) === fixed
    )
      return;
    this.action({
      type: "route-updated",
      requested,
      effective,
      ...(fixed ? { fixed: true as const } : {}),
    });
  }

  // -------------------------------------------------------------------------------------------
  // Host queue and application turns
  // -------------------------------------------------------------------------------------------

  /** Pi has a turn offered, running or queued. */
  private piTurnActive(): boolean {
    const run = this.run;
    return (
      this.state.connection === "running" ||
      (run !== undefined &&
        run.exit === undefined &&
        (run.promptOffers.length > 0 || run.observedTurns.length > 0)) ||
      this.state.queue.steering.length > 0 ||
      this.state.queue.followUp.length > 0
    );
  }

  /**
   * Starting, or a turn offered, running or queued: a restart
   * or reset would end it.
   */
  turnInProgress(): boolean {
    return this.state.connection === "starting" || this.turnActive() || this.hostQueued() > 0;
  }

  /** A Pi turn, a classifier turn or context selection, a dequeued send or an instructions restart is in progress. */
  private turnActive(): boolean {
    return this.classifierClaimed() || this.dequeuing || this.restarting || this.piTurnActive();
  }

  /**
   * A send waits in the host queue while a turn or the program's generation run is active, and
   * behind sends already waiting. A dequeued send (its own `dequeuing`) waits only on turns and runs.
   * A run counts from its child's hold (`ensureProgramChild`) or once a claim was refused for it;
   * a run claimed and not yet known here refuses the send's own claim (`sendAdmitted`).
   */
  private sendWaits(dequeued: boolean): boolean {
    return (
      this.classifierClaimed() ||
      this.restarting ||
      this.piTurnActive() ||
      (!dequeued && (this.dequeuing || this.hostQueue.length > 0)) ||
      this.runHoldsProgram()
    );
  }

  /** A generation run holds this program child (Helm's own record), or refused its claim. */
  private runHoldsProgram(): boolean {
    const program = this.boundProgram();
    return (
      program !== undefined &&
      (this.claimRefusedBy !== undefined || this.options.programRunHeld?.(program) === true)
    );
  }

  /**
   * Claim the bound program for a viewer's turn before it starts: undefined when granted or held
   * already (or the conversation is no program's), else the run that holds it and KST_PROGRAM_GENERATION_REFUSED `busy`
   * naming it. The claim lasts until the conversation settles (`releaseProgramClaim`). A failed
   * request throws.
   */
  private async claimProgram(
    command: string,
  ): Promise<{ readonly runId: string; readonly busy: ProjectServiceDiagnosticError } | undefined> {
    const program = this.boundProgram();
    const turns = this.options.programTurns;
    if (program === undefined || turns === undefined) return undefined;
    if (this.programClaim === undefined) {
      const id = randomToken(12, "base64url");
      this.programClaim = Object.freeze({ program, id, granted: turns.begin(program, id) });
    }
    const claim = this.programClaim;
    let runId: string | null;
    try {
      runId = await claim.granted;
    } catch (error) {
      if (this.programClaim === claim) this.programClaim = undefined;
      throw error;
    }
    if (runId === null) {
      this.claimRefusedBy = undefined;
      return undefined;
    }
    if (this.programClaim === claim) this.programClaim = undefined;
    return { runId, busy: programGenerationBusy(program, runId, command) };
  }

  /**
   * The session set's granted claim on this child's program, for the command it dispatches now:
   * the child holds it as its own until it settles, so the command's turn sends no second claim.
   * False when the child holds a claim already or closed; the set then ends its own.
   */
  adoptProgramClaim(program: string, id: string): boolean {
    if (this.closed || this.programClaim !== undefined || this.boundProgram() !== program)
      return false;
    this.programClaim = Object.freeze({ program, id, granted: Promise.resolve(null) });
    return true;
  }

  /** The viewer's turn settled: authoring may claim a run of the program again. */
  private releaseProgramClaim(): void {
    const claim = this.programClaim;
    if (claim === undefined) return;
    this.programClaim = undefined;
    // Posted after the begin on the one channel, so authoring ends a granted claim; a refused one
    // left nothing to end.
    this.options.programTurns?.end(claim.program, claim.id);
  }

  /** Publish and persist the host queue. */
  private publishHostQueue(): void {
    this.action({
      type: "host-queue-updated",
      messages: this.hostQueue.map((entry) => entry.message),
    });
    this.persistHostQueue();
  }

  /** What a restart restores: a dequeued send not yet at Pi or the classifier, then the queue. */
  private persistHostQueue(): void {
    const sessionId = this.conversationId();
    if (sessionId === undefined) return;
    const entries =
      this.dequeuedPending === undefined
        ? this.hostQueue
        : [this.dequeuedPending, ...this.hostQueue];
    try {
      this.options.runMarkers?.setQueue(sessionId, entries.map(storedHostQueueEntry));
    } catch (error) {
      this.reportFault("record the host queue", error);
    }
  }

  /** The dequeued send reached Pi or the classifier, went back to the queue's head, or ended. */
  private releaseDequeued(): void {
    if (this.dequeuedPending === undefined) return;
    this.dequeuedPending = undefined;
    this.persistHostQueue();
  }

  private clearHostQueue(): void {
    if (this.hostQueue.length === 0) return;
    this.hostQueue.splice(0);
    this.publishHostQueue();
  }

  /**
   * After any turn, classifier turn, context selection or command ends: run the next queued send when
   * the conversation is free, else release the turn's writer hold once nothing runs.
   */
  private afterSettle(): void {
    // A prompt released from a round's offer dispatches first; its command's end looks again.
    if (this.closed || this.ending || this.dequeuing || this.heldReleased > 0) return;
    if (this.hostQueue.length > 0) {
      if (!this.sendWaits(true)) this.dequeue();
      return;
    }
    // A command or admitted operation in progress may still start the turn (context selection).
    if (!this.turnActive() && this.admitted === 0 && this.commandsInFlight === 0) {
      if (this.writerHolders.has("turn")) this.releaseWriter("turn");
      this.releaseProgramClaim();
    }
  }

  /**
   * Run the oldest queued send as its own routed prompt turn. Its caller was told `{queued:true}`,
   * so a refusal is one notice carrying the diagnostic and the whole message to send again; a
   * `cancel` since it was dequeued drops it silently, as it clears the queue.
   */
  private dequeue(): void {
    const entry = this.hostQueue.shift();
    if (entry === undefined) return;
    const { message } = entry;
    this.dequeuing = true;
    this.dequeuedPending = entry;
    this.publishHostQueue();
    const id = `host-queue-${String(++this.dequeueCounter)}`;
    const generation = this.cancelGeneration;
    this.quietRefusals.add(id);
    void this.commandFor(
      {
        id,
        command: {
          type: "send",
          message,
          ...(entry.classifierForm === undefined ? {} : { classifierForm: entry.classifierForm }),
          ...attachedOf(entry),
        },
      },
      false,
      true,
      entry.panel === true,
      entry.page,
      entry.sender,
    )
      .then(
        (response) => {
          if (response.ok || generation !== this.cancelGeneration) return;
          const why =
            response.failure.kind === "diagnostic"
              ? `${response.failure.diagnostic.code}: ${response.failure.diagnostic.message}`
              : `Pi refused ${response.failure.command}: ${response.failure.error}`;
          // The notice wire bounds no notify text; a send is at most `HELM_COMMAND_MAX_BYTES` characters.
          this.notice({
            kind: "notify",
            level: "error",
            message: `A queued message was not sent (${why}). Send it again; its text was:\n${message}`,
          });
        },
        (error: unknown) => {
          this.reportFault("run a queued message", error);
        },
      )
      .finally(() => {
        this.quietRefusals.delete(id);
        this.releaseDequeued();
        this.dequeuing = false;
        this.afterSettle();
      });
  }

  /**
   * `send`: a routed prompt turn now when the conversation is free, else the host queue. A send a
   * `cancel` overtook refuses KST_SEND_CANCELLED instead of joining the queue that cancel cleared.
   */
  private async sendAdmitted(
    request: HelmCommandRequestV1,
    message: string,
    classifierForm: HelmClassifierFormValuesV1 | undefined,
    attached: AttachedContext,
    ticket: SendTicket,
    defer?: (continuation: () => Promise<HelmCommandResponseV1>) => void,
  ): Promise<HelmCommandResponseV1> {
    const { id } = request;
    if (ticket.generation !== this.cancelGeneration)
      return this.refuse(id, conversationSendCancelled());
    // Form values are checked on arrival, so a refused send never joins the queue.
    const unfit = this.classifierFormRefusal(classifierForm);
    if (unfit !== undefined) return this.refuse(id, unfit);
    // A run waiting on its classifier question takes the send as its reply instead of the queue.
    // Checked again after every await below: the run may begin waiting during one.
    const runReply = (): HelmCommandResponseV1 | undefined => {
      if (this.runWait === undefined) return undefined;
      this.runWait.deliver({
        kind: "reply",
        message,
        ...(classifierForm === undefined ? {} : { classifierForm }),
        origin: "app",
        ...(ticket.page === undefined ? {} : { page: ticket.page }),
        ...(attached.references === undefined ? {} : { references: attached.references }),
      });
      return {
        id,
        ok: true,
        command: "send",
        data: { queued: false } satisfies ConversationSendDataV1 as unknown as JsonValue,
      };
    };
    const waiting = runReply();
    if (waiting !== undefined) return waiting;
    // A send while the conversation's chat question is open answers it instead of the queue: a
    // queue-mode send never reaches the dispatch boundary, and a send with no turn to join (a
    // generation run's) arrives here too. One queued before the question opened stays queued.
    const run = this.run;
    if (
      !ticket.dequeued &&
      classifierForm === undefined &&
      run !== undefined &&
      this.chatQuestionOpen()
    ) {
      if (ticket.page !== undefined) {
        const unkept = await this.keepPageContext(run, ticket.page);
        if (unkept !== undefined) return this.refuse(id, unkept);
        if (ticket.generation !== this.cancelGeneration)
          return this.refuse(id, conversationSendCancelled());
      }
      const text = piMessage({ type: "steer", message, ...attached }, ticket.page);
      if (await this.replyToChatQuestion(text, ticket.panel === true ? "panel" : "app", request))
        return {
          id,
          ok: true,
          command: "send",
          data: { queued: false } satisfies ConversationSendDataV1 as unknown as JsonValue,
        };
      // No question took it; a cancel during the request overtook it.
      if (ticket.generation !== this.cancelGeneration)
        return this.refuse(id, conversationSendCancelled());
      const replied = runReply();
      if (replied !== undefined) return replied;
    }
    // A send queued while its program's run ran is refused once the program ended; the
    // session set refuses direct sends to an ended program before they reach this child.
    const program = this.boundProgram();
    if (ticket.dequeued && program !== undefined) {
      const ended = (await this.options.programEnded?.(program)) ?? null;
      if (ended !== null) return this.refuse(id, programEndedTurn(program, ended, "send"));
      const replied = runReply();
      if (replied !== undefined) return replied;
    }
    // A send that would start a turn claims the program first: a run authoring claimed and this
    // child does not know of yet refuses it, and the send waits in the queue for that run.
    let waits = this.sendWaits(ticket.dequeued);
    let refusedBy: string | undefined;
    if (!waits && program !== undefined) {
      refusedBy = (await this.claimProgram("send"))?.runId;
      if (ticket.generation !== this.cancelGeneration)
        return this.refuse(id, conversationSendCancelled());
      const replied = runReply();
      if (replied !== undefined) return replied;
      waits = refusedBy !== undefined || this.sendWaits(ticket.dequeued);
    }
    if (waits) {
      // The dequeued send counts toward the bound, so going back to the head never exceeds it.
      if (!ticket.dequeued && this.hostQueued() >= HOST_QUEUE_MAX) {
        return this.refuse(
          id,
          helmCommandRefused(
            "transition-busy",
            "send",
            `the conversation already queues ${String(HOST_QUEUE_MAX)} messages`,
          ),
        );
      }
      const entry: HostQueueEntry = {
        message,
        ...(classifierForm === undefined ? {} : { classifierForm }),
        ...(ticket.panel === true ? { panel: true as const } : {}),
        ...(ticket.page === undefined ? {} : { page: ticket.page }),
        ...(ticket.sender === undefined ? {} : { sender: ticket.sender }),
        ...attached,
      };
      if (ticket.dequeued) {
        this.dequeuedPending = undefined;
        this.hostQueue.unshift(entry);
      } else this.hostQueue.push(entry);
      // The queued send waits for the run that refused its claim, as later sends do.
      if (refusedBy !== undefined) this.claimRefusedBy = refusedBy;
      this.publishHostQueue();
      return {
        id,
        ok: true,
        command: "send",
        data: { queued: true } satisfies ConversationSendDataV1 as unknown as JsonValue,
      };
    }
    const sent = (response: HelmCommandResponseV1): HelmCommandResponseV1 =>
      response.ok
        ? {
            id,
            ok: true,
            command: "send",
            data: { queued: false } satisfies ConversationSendDataV1 as unknown as JsonValue,
          }
        : response;
    return sent(
      await this.commandAdmitted(
        {
          id,
          command: {
            type: "prompt",
            message,
            ...(classifierForm === undefined ? {} : { classifierForm }),
            ...attached,
          },
        },
        false,
        defer === undefined ? undefined : (next) => defer(async () => sent(await next())),
        ticket,
      ),
    );
  }

  /**
   * Whether this conversation shows an open chat-placement question (`ask_questions`,
   * `await_program`), as serving's copy has it: it decides only whether a message is offered as a
   * reply, which authoring then takes or refuses. A preview question is not one: it lives outside
   * the question registry, so typed text passes to Pi while it is open and only `answer_preview`
   * answers it.
   */
  chatQuestionOpen(): boolean {
    const conversationId = this.conversationId();
    return (
      conversationId !== undefined &&
      (this.options
        .questions?.()
        ?.open(conversationId)
        .some((question) => question.placement === "chat") ??
        false)
    );
  }

  /**
   * A Stop ends this conversation's questions when it arrives, before any `await`: Pi's abort and
   * each held call's cancellation travel separately, and until the latter arrives a message typed
   * after the Stop would answer a question whose result Pi never reads. With the questions gone,
   * that message falls through to the host queue or Pi as after any Stop.
   */
  private abortQuestions(): void {
    const conversationId = this.conversationId();
    if (conversationId !== undefined) this.options.questions?.()?.abortConversation(conversationId);
  }

  /**
   * Typed text answers the open chat-placement question, which returns `replied` with
   * `text` as Pi would have received it, and is not also delivered; its sender becomes the turn's
   * origin. Authoring checks the question is open and records the reply in one step; this is the
   * message's last `await` before its answer, so text is never delivered twice: false when no such
   * question is open, and the message goes on as it would have.
   */
  private async replyToChatQuestion(
    text: string,
    origin: "app" | "panel",
    request: HelmCommandRequestV1,
  ): Promise<boolean> {
    const conversationId = this.conversationId();
    if (
      conversationId === undefined ||
      (await this.options.questions?.()?.reply(conversationId, text)) !== true
    )
      return false;
    this.origin = origin;
    this.answers.add(request);
    return true;
  }

  /**
   * A Pi chat turn is offered or running that a `send` with `whileRunning` joins through Pi's queue:
   * no classifier turn or context selection, instructions restart, or generation run (nor its
   * question) holds the conversation. Decided when the send is admitted, so a turn that ended
   * before then is not joined and its message runs as its own turn instead of waiting in Pi's queue.
   */
  private joinableTurn(): boolean {
    const run = this.run;
    if (run === undefined || run.exit !== undefined || run.stopRequested) return false;
    if (this.classifierClaimed() || this.restarting || this.runWait !== undefined) return false;
    // A run's turn is not joined. A run authoring claimed has not driven Pi before its child's hold.
    if (this.runHoldsProgram()) return false;
    // A key switch's turn shows running over an idle Pi, which would only enqueue a steer: the send
    // waits in the host queue for the re-run, or for the switch's end.
    if (run.karstSwitch !== undefined) return false;
    return (
      this.state.connection === "running" ||
      run.promptOffers.length > 0 ||
      run.observedTurns.length > 0
    );
  }

  /**
   * A `send` joining the running turn: dispatched as Pi's `steer` or `follow_up`, with that
   * command's checks; the reply is the send's, `queued` unless Pi handled the input itself.
   */
  private async joinTurn(
    request: HelmCommandRequestV1,
    whileRunning: "steer" | "follow-up",
    message: string,
    attached: AttachedContext,
    ticket: SendTicket,
  ): Promise<HelmCommandResponseV1> {
    const { id } = request;
    if (ticket.generation !== this.cancelGeneration)
      return this.refuse(id, conversationSendCancelled());
    const joined: HelmCommandRequestV1 = {
      id,
      command: {
        type: whileRunning === "steer" ? "steer" : "follow_up",
        message,
        ...attached,
      },
    };
    const response = await this.commandAdmitted(joined, false, undefined, ticket);
    // A joining send that answered the open question is an answer, not a person's message.
    if (this.answers.has(joined)) this.answers.add(request);
    if (!response.ok) return response;
    const handled = plainRecord(response.data) && response.data.disposition === "handled";
    return {
      id,
      ok: true,
      command: "send",
      data: { queued: !handled } satisfies ConversationSendDataV1 as unknown as JsonValue,
    };
  }

  /**
   * `cancel`: every send that arrived before it and has not reached Pi or the classifier refuses KST_SEND_CANCELLED (the
   * generation is raised synchronously on arrival); then clear the host queue and Pi's queue and
   * abort the running Pi or classifier turn.
   */
  private async cancelCommand(id: string): Promise<HelmCommandResponseV1> {
    this.cancelGeneration += 1;
    this.abortQuestions();
    this.clearHostQueue();
    await this.cancelClassifierTurn();
    const run = this.run;
    if (run === undefined || run.exit !== undefined || run.stopRequested)
      return { id, ok: true, command: "cancel" };
    if (this.state.queue.steering.length > 0 || this.state.queue.followUp.length > 0) {
      const cleared = await this.send(run, { type: "clear_queue" });
      if (cleared.kind === "exited") return { id, ok: true, command: "cancel" };
      if (cleared.response.success) this.queueCleared(run);
    }
    if (!(await this.cancelRunDialogs(run))) return this.refuse(id, this.notRunning());
    // A Karst key's `karst_retry` Pi took but has not started: its abort, released above, did not
    // reach Pi, which reads this after the retry and stops the re-run at its start.
    if (
      run.promptOffers.length > 0 ||
      run.observedTurns.length > 0 ||
      this.state.connection === "running" ||
      [...run.pending.values()].some((pending) => pending.command === "karst_retry")
    ) {
      const aborted = await this.send(run, { type: "abort" });
      if (aborted.kind === "response" && !aborted.response.success) {
        return {
          id,
          ok: false,
          failure: { kind: "pi", command: "abort", error: bounded(aborted.response.error) },
        };
      }
    }
    return { id, ok: true, command: "cancel" };
  }

  /**
   * The conversation whose turns and runs hold the agent writer: every conversation whose grant
   * admits the project target (`policy.projectTarget`). Undefined: this child never holds it (a
   * program chat without project source).
   */
  private writerConversation(): string | undefined {
    const conversationId = this.conversationId();
    return conversationId !== undefined && this.bound().policy().projectTarget
      ? conversationId
      : undefined;
  }

  /** Hold the agent writer for `holder`; the refusal when it cannot be held. */
  private async holdWriter(
    holder: "turn" | "run",
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    const turns = this.options.writerHolds;
    const conversationId = this.writerHoldKey ?? this.writerConversation();
    if (conversationId === undefined || turns === undefined || this.writerHolders.has(holder))
      return undefined;
    if (this.writerHolders.size === 0) {
      try {
        await turns.begin(conversationId);
      } catch (error) {
        return this.systemDiagnostic(error);
      }
      this.writerHoldKey = conversationId;
    }
    this.writerHolders.add(holder);
    return undefined;
  }

  /** `holder` leaves; the last one ends the hold once in-flight tool work drained (the port waits). */
  private releaseWriter(holder: "turn" | "run"): void {
    const conversationId = this.writerHoldKey;
    if (
      !this.writerHolders.delete(holder) ||
      this.writerHolders.size > 0 ||
      conversationId === undefined
    )
      return;
    this.writerHoldKey = undefined;
    void this.options.writerHolds?.end(conversationId).catch((error: unknown) => {
      this.reportFault("release the conversation's agent writer", error);
    });
  }

  /**
   * A generation run on this program conversation holds the agent writer from before its classifier turn
   * or prompt until it concluded; undefined when held or not needed, else the refusal.
   */
  holdRunWriter(): Promise<{ readonly code: string; readonly message: string } | undefined> {
    return this.holdWriter("run");
  }

  releaseRunWriter(): void {
    this.releaseWriter("run");
  }

  /** Who sent the running chat turn's latest admitted message: `app` for an application API send, else `panel`. */
  turnOrigin(): "app" | "panel" {
    return this.origin;
  }

  /** The running child launched under instructions or a policy that have changed since. */
  private policyChanged(): boolean {
    const launched = this.launchedPolicy;
    return launched !== undefined && !policyLaunchesAlike(launched, this.bound().policy());
  }

  /**
   * Changed instructions or policy apply from the next turn, a dequeued send's included: Pi is idle
   * between turns, so the running child whose launch prompt differs restarts on its exact
   * conversation first. A message joining a running turn (a panel steer or follow-up) keeps that
   * turn's prompt. The restart stays inside this child: it remains the conversation's live child,
   * publishes no `ended`, keeps the host queue and the writer hold, and sends meanwhile queue.
   */
  private async refreshPolicy(): Promise<ProjectServiceDiagnosticError | undefined> {
    const run = this.run;
    const sessionId = this.state.session?.id;
    if (run === undefined || run.exit !== undefined || run.stopRequested || sessionId === undefined)
      return undefined;
    if (!this.policyChanged() || this.classifierClaimed() || this.piTurnActive()) return undefined;
    if (!(await this.settled(run))) {
      return helmCommandRefused(
        "transition-busy",
        "prompt",
        "the conversation must settle before its changed instructions or policy apply",
      );
    }
    const target: ExactResumeTarget = {
      id: sessionId,
      draftKey: sessionId,
      ...(run.sessionFile === undefined ? {} : { path: run.sessionFile }),
    };
    this.restarting = true;
    try {
      run.quietEnd = true;
      this.terminate(run, "stop");
      await run.finalized;
      if (this.closed) return this.closing();
      const started = await this.ensureStarted(target);
      if (started.ok) return undefined;
      // The restart could not launch: the view must not keep showing a live conversation.
      if (this.run === undefined && this.state.connection !== "ended") {
        this.action({
          type: "ended",
          exitCode: null,
          signal: null,
          diagnostic: diagnosticWire(started.diagnostic),
        });
      }
      return started.diagnostic;
    } finally {
      this.restarting = false;
    }
  }

  /** A conversation's launch target: its id, at its stored file once one exists (Pi creates a new chat's). */
  private async storedTarget(conversationId: string): Promise<ExactResumeTarget> {
    const stored = (
      await listStoredConversations(this.options.project.root, this.options.project.karstDirectory)
    ).find((row) => row.id === conversationId);
    return {
      id: conversationId,
      draftKey: conversationId,
      ...(stored === undefined ? {} : { path: stored.path }),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Page context
  // -------------------------------------------------------------------------------------------

  /** The basis this chat writes: its program, else the project. */
  private writeBasis(): ChatWriteBasisV1 {
    const program = this.boundProgram();
    return program === undefined ? { kind: "project" } : { kind: "program", programId: program };
  }

  /**
   * Receive a message's page context once, before it is routed: validated against the current
   * bases under a minted snapshot id. A pick to select again (KST_PAGE_SELECTION_STALE, KST_RUNTIME_TRACKING_MISMATCH) or in another
   * basis than the chat writes (KST_PAGE_SELECTION_OUTSIDE_CHAT) refuses the message; nothing is sent to Pi or the classifier. The
   * result is kept only once the message reaches Pi or the classifier ({@link keepPageContext}).
   */
  private async receivePageContext(
    id: string,
    command: "prompt" | "steer" | "follow_up" | "send",
    snapshot: PageContextSnapshotV1,
  ): Promise<HostPageContextV1 | HelmCommandResponseV1> {
    const port = this.options.pageContext;
    if (port === undefined)
      return this.refuse(
        id,
        helmCommandRefused("not-allowlisted", command, "this service does not accept page context"),
      );
    const write = this.writeBasis();
    const receipt = await receivePageContextV1(snapshot, port, write);
    if (receipt.kind === "refused") return this.refuse(id, pageContextRefused(receipt.diagnostic));
    return Object.freeze({
      snapshotId: `page_${randomToken(12, "base64url")}`,
      write,
      judged: receipt.judged,
    });
  }

  /**
   * Past the last refusal point (the message is sent to Pi or a classifier turn starts): record `page`
   * with the conversation, keep it for read_page_context and publish its receipt notices (dropped
   * rows, incomplete capture, tracking off). Once per snapshot; the kept receipt is never replaced
   * (a revalidation is separate). KST_PAGE_CONTEXT_NOT_RECORDED when the record did not land: the message is not sent.
   */
  private async keepPageContext(
    run: PiRun,
    page: HostPageContextV1,
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    if (this.pageContexts.has(page.snapshotId)) return undefined;
    const failed = await this.recordPageContext(run, page);
    if (failed !== undefined) return failed;
    this.holdPageContext(page);
    for (const notice of page.judged.notices)
      this.notice({ kind: "notify", level: "info", message: bounded(notice.message) });
    return undefined;
  }

  /**
   * Hold `page` in the conversation's map; the oldest beyond {@link PAGE_CONTEXT_STORED_MAX} is
   * dropped, except `pinned`: the snapshot the open classifier question was asked with, which its answer
   * resumes with.
   */
  private holdPageContext(
    page: HostPageContextV1,
    pinned = pendingPageSnapshot(this.state.messages),
  ): void {
    this.pageContexts.delete(page.snapshotId);
    this.pageContexts.set(page.snapshotId, page);
    for (const oldest of this.pageContexts.keys()) {
      if (
        this.pageContexts.size <=
        PAGE_CONTEXT_STORED_MAX + (pinned !== undefined && this.pageContexts.has(pinned) ? 1 : 0)
      )
        break;
      if (oldest !== pinned) this.pageContexts.delete(oldest);
    }
  }

  /**
   * The conversation's kept snapshots, read from its session file when the child shows another
   * session than the map was built for (start, resume, fork): every `karst-page-context` entry
   * of the file (ids are unique, so a later tree navigation still finds them), the newest
   * {@link PAGE_CONTEXT_STORED_MAX} plus the one `messages`' open classifier question names. An unreadable
   * file or entry leaves those ids unknown (KST_PAGE_SNAPSHOT_UNAVAILABLE), never guessed.
   */
  private async loadPageContexts(
    sessionId: string,
    sessionFile: string | undefined,
    messages: readonly HelmMessage[],
  ): Promise<void> {
    if (this.pageContextsSession === sessionId) return;
    this.pageContextsSession = sessionId;
    this.pageContexts.clear();
    if (sessionFile === undefined || this.options.pageContext === undefined) return;
    let records: readonly unknown[];
    try {
      records = await piService.call("sessions.customEntries", {
        path: sessionFile,
        customType: PAGE_RECORD_CUSTOM_TYPE,
      });
    } catch {
      return;
    }
    if (this.pageContextsSession !== sessionId) return;
    const pinned = pendingPageSnapshot(messages);
    for (const data of records) {
      const page = ownStoredPageContextV1(data);
      if (page !== undefined) this.holdPageContext(page, pinned);
    }
  }

  /** Pi's read_page_context: the kept snapshot `snapshotId` of this conversation, or undefined. */
  readPageContext(snapshotId: string): PageContextToolResultV1 | undefined {
    const page = this.pageContexts.get(snapshotId);
    return page === undefined ? undefined : renderPageEvidenceV1(page, "pi-tool");
  }

  /**
   * An app request's snapshot, as its target document captured it: received as a message's page
   * context is (every row's basis judged) and rendered for Pi under a minted snapshot id. Nothing
   * else of a message's snapshot applies: no session entry, no receipt notice, and no place among
   * the snapshots messages carried. A string says why nothing was received.
   */
  async receiveObservation(
    snapshot: PageContextSnapshotV1,
  ): Promise<PageContextToolResultV1 | string> {
    const port = this.options.pageContext;
    if (port === undefined) return "This service accepts no page context.";
    const write = this.writeBasis();
    try {
      const receipt = await receivePageContextV1(snapshot, port, write);
      if (receipt.kind === "refused") return receipt.diagnostic.message.slice(0, 500);
      const snapshotId = `page_${randomToken(12, "base64url")}`;
      return renderPageEvidenceV1({ snapshotId, write, judged: receipt.judged }, "pi-tool");
    } catch (error) {
      return `The tab's snapshot could not be read: ${errorDetail(error)}`.slice(0, 500);
    }
  }

  /** An observation a call answered joins the newest 4 (`APP_OBSERVATIONS_KEPT`), in memory. */
  keepObservation(observation: AppObservationV1): void {
    this.observations = keptAppObservations(this.observations, observation);
  }

  /** The kept observation `snapshotId` names: the document that captured it and its token there. */
  observation(snapshotId: string): AppObservationV1 | undefined {
    return this.observations.find((kept) => kept.snapshotId === snapshotId);
  }

  /**
   * Before a write or a resumed target choice: the kept snapshot with the rows of bases that
   * are no longer current dropped; undefined when this conversation does not keep it. A separate
   * result: what Pi reads by id stays the receipt.
   */
  private async revalidatedPage(snapshotId: string): Promise<HostPageContextV1 | undefined> {
    const page = this.pageContexts.get(snapshotId);
    const port = this.options.pageContext;
    if (page === undefined || port === undefined) return undefined;
    return revalidateHostPageContextV1(page, port);
  }

  /** {@link revalidatedPage} as the classifier's input. */
  private async revalidatePageContext(
    snapshotId: string,
  ): Promise<ClassifierTurnPageV1 | undefined> {
    const page = await this.revalidatedPage(snapshotId);
    return page === undefined
      ? undefined
      : classifierTurnPage(
          page,
          this.options.pageContext?.runningSource.bind(this.options.pageContext),
        );
  }

  // -------------------------------------------------------------------------------------------
  // classifier turns
  // -------------------------------------------------------------------------------------------

  /** Whether a classifier turn owns this conversation; the conversation list shows it `busy`. */
  classifierTurnActive(): boolean {
    return this.classifierClaimed();
  }

  /** A classifier turn or a context selection owns the conversation. */
  private classifierClaimed(): boolean {
    return this.classifierTurnState !== undefined || this.contextSelection !== undefined;
  }

  /**
   * A generation run's request on the project route. `pi`: the caller prompts Pi as
   * before. Otherwise the turn is recorded before this resolves, and the caller acts on the step
   * (`handoff`: it sends the prompt). `signal` is the run's cancel and deadline.
   */
  async classifierTurn(input: {
    readonly mode: "generation";
    readonly generation: ClassifierGenerationRun;
    /** The generate prompt; repair and retry use the conversation's original request. */
    readonly prompt?: string;
    /** The id of the prompt a handoff sends. */
    readonly requestId: string;
    /** The run, recorded on the turn's record. */
    readonly runId?: string;
    /** What the run's question received while it waited (`awaitClassifierReply`): the turn resumes it. */
    readonly reply?: ClassifierRunReply;
    readonly signal: AbortSignal;
  }): Promise<ClassifierTurnStep> {
    const begun = await this.admit(
      async (): Promise<{ readonly step: ClassifierTurnStep | Promise<ClassifierTurnStep> }> => {
        // A typed reply no classifier turn takes is not dropped: it runs as a chat turn after the run.
        const untaken = (): void => {
          if (input.reply?.kind === "reply") this.requeueRunReply(input.reply);
        };
        const refused = (error: ProjectServiceDiagnosticError) => {
          untaken();
          return { step: { kind: "refused" as const, diagnostic: diagnosticWire(error) } };
        };
        if (this.classifierClaimed()) return refused(classifierTurnBusy("prompt"));
        let decision: ClassifierRouteDecision;
        try {
          decision = await this.resolveClassifierRouteFor(input.mode);
        } catch (error) {
          return refused(this.systemDiagnostic(error));
        }
        if (decision.kind === "pi") {
          untaken();
          return { step: { kind: "pi" } };
        }
        if (decision.kind === "refused") return refused(classifierRouteRefusal(decision));
        if (this.options.classifier?.controller === undefined) {
          return refused(
            classifierRouteRefused(
              "controller-unavailable",
              "this service has no classifier controller",
            ),
          );
        }
        // A reply's text, or an answer's, is the turn's request, as in chat.
        const reply = input.reply;
        const latest =
          reply?.kind === "answer" ? newestClassifierRecord(this.state.messages) : undefined;
        // An answer resumes with its question's page context, revalidated; a reply carries its own.
        const named =
          reply?.kind === "answer" && latest?.turnId === reply.answer.turnId
            ? latest.pageSnapshotId
            : undefined;
        const answered = named === undefined ? undefined : await this.revalidatedPage(named);
        if (named !== undefined && answered === undefined)
          return refused(pageSnapshotMissing(named));
        if (input.signal.aborted) return { step: { kind: "cancelled" } };
        const run = this.run;
        const sessionId = this.state.session?.id;
        if (
          run === undefined ||
          run.exit !== undefined ||
          run.stopRequested ||
          sessionId === undefined
        )
          return refused(this.notRunning());
        if (this.piBusy(run))
          return refused(
            helmCommandRefused(
              "transition-busy",
              "prompt",
              "a classifier turn starts only while Pi is idle",
            ),
          );
        const message =
          reply?.kind === "reply"
            ? reply.message
            : reply !== undefined &&
                latest?.pending !== undefined &&
                latest.turnId === reply.answer.turnId
              ? answerText(latest.pending.form, reply.answer.answer)
              : (input.prompt ??
                originalGenerationRequest(this.state.messages) ??
                input.generation.problem ??
                input.generation.instructions);
        return {
          step: this.beginClassifierTurn({
            mode: input.mode,
            route: decision.route,
            target: decision.target,
            run,
            sessionId,
            message,
            generation: input.generation,
            requestId: input.requestId,
            signal: input.signal,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            ...(reply?.kind === "answer"
              ? { answer: reply.answer, ...(answered === undefined ? {} : { page: answered }) }
              : {}),
            ...(reply?.kind === "reply"
              ? {
                  replyOrigin: reply.origin,
                  ...(reply.classifierForm === undefined
                    ? {}
                    : { classifierForm: reply.classifierForm }),
                  ...(reply.page === undefined ? {} : { page: reply.page }),
                  ...(reply.references === undefined ? {} : { references: reply.references }),
                }
              : {}),
          }),
        };
      },
    );
    return begun.step;
  }

  /**
   * Claim the conversation for context selection of a user prompt bound for Pi, or undefined
   * when the prompt goes to Pi as typed: no sources wired, no session, a `/` command, Pi busy,
   * helpers off or no key. The claim refuses busy commands like a classifier turn and shows as the
   * `selecting-context` stage, so Abort is offered; it ends in `promptWithContext`.
   */
  private async claimContextSelection(message: string): Promise<ContextSelectionClaim | undefined> {
    const context = this.options.classifier?.context;
    const sessionId = this.state.session?.id;
    const run = this.run;
    if (
      context === undefined ||
      sessionId === undefined ||
      message.trimStart().startsWith("/") ||
      run === undefined ||
      run.exit !== undefined ||
      run.stopRequested ||
      this.piBusy(run)
    )
      return undefined;
    try {
      if (
        !(await this.classifier.settings.read()).helpers ||
        !(await this.classifier.hasCredential())
      )
        return undefined;
    } catch {
      // The route check already refused an unreadable `classifier.json`; an unreadable credential reads as absent here.
      return undefined;
    }
    const claim: ContextSelectionClaim = {
      turnId: `context_${randomToken(12, "base64url")}`,
      abort: new AbortController(),
      run,
      sessionId,
      // Only now: its guidance may be composed on first use.
      sources: context(this.options.conversation?.ownerUserId),
    };
    this.contextSelection = claim;
    this.action({
      type: "classifier-turn",
      turn: { turnId: claim.turnId, mode: "chat", stage: "selecting-context" },
    });
    return claim;
  }

  private endContextSelection(claim: ContextSelectionClaim): void {
    if (this.contextSelection !== claim) return;
    this.contextSelection = undefined;
    if (this.state.classifierTurn?.turnId === claim.turnId)
      this.action({ type: "classifier-turn", turn: null });
    this.afterSettle();
  }

  /**
   * Select context outside admission, then re-admit and send: the selected block appended, or the
   * prompt as typed when selection failed or chose nothing. Stop or Abort while selecting refuses
   * KST_CONTEXT_SELECTION_CANCELLED and nothing is sent; a conversation that changed meanwhile refuses `context-stale`.
   */
  private async promptWithContext(
    request: HelmCommandRequestV1,
    message: string,
    claim: ContextSelectionClaim,
    page: HostPageContextV1 | undefined,
    sender: AppSenderV1 | undefined,
  ): Promise<HelmCommandResponseV1> {
    const { id } = request;
    try {
      const program = this.boundProgram();
      const selection = await selectClassifierContext({
        message,
        sessionId: claim.sessionId,
        sources: claim.sources,
        client: this.contextClassifierClient(),
        signal: claim.abort.signal,
        ...(program === undefined ? {} : { programId: program }),
      });
      if (selection.kind === "cancelled") return this.refuse(id, classifierContextCancelled());
      if (selection.kind === "unchanged" && selection.unavailable !== undefined) {
        const reason = selection.unavailable.reason;
        // Once per reason until a selection succeeds again.
        if (!this.contextNoticeReasons.has(reason)) {
          this.contextNoticeReasons.add(reason);
          this.notice({
            kind: "notify",
            level: "info",
            message: bounded(
              `Context selection skipped (KST_CLASSIFIER_UNAVAILABLE ${reason}): ` +
                `${selection.unavailable.message}; prompts are sent without selected context`,
            ),
          });
        }
      } else if (selection.kind === "augmented" || selection.reason === "nothing-selected") {
        this.contextNoticeReasons.clear();
      }
      const prompt = selection.kind === "augmented" ? selection.prompt : message;
      return await this.admit(async () => {
        if (claim.abort.signal.aborted) return this.refuse(id, classifierContextCancelled());
        const run = this.run;
        if (run !== claim.run || run.exit !== undefined || run.stopRequested)
          return this.refuse(id, this.notRunning());
        if (
          this.state.session?.id !== claim.sessionId ||
          !this.state.contextReady ||
          request.expectedContextToken !== this.state.contextToken
        ) {
          return this.refuse(
            id,
            helmCommandRefused(
              "context-stale",
              "prompt",
              "conversation changed during context selection",
            ),
          );
        }
        if (this.piBusy(run))
          return this.refuse(
            id,
            helmCommandRefused(
              "transition-busy",
              "prompt",
              "Pi started a turn during context selection",
            ),
          );
        this.endContextSelection(claim);
        // Route resolved and context selected: send it as a routed prompt.
        const attached = request.command.type === "prompt" ? attachedOf(request.command) : {};
        return this.commandAdmitted(
          {
            ...request,
            command: {
              type: "prompt",
              message: prompt,
              ...attached,
              ...attachmentsOf(request.command),
            },
          },
          true,
          undefined,
          undefined,
          page,
          undefined,
          sender,
        );
      });
    } catch (error) {
      return this.refuse(id, this.systemDiagnostic(error));
    } finally {
      this.endContextSelection(claim);
    }
  }

  private contextClassifierClient(): ClassifierClient {
    return (this.contextClient ??= createClassifierClient({
      ...this.options.classifier?.contextClient,
      selection: () => this.classifier.selection(),
      ...(this.classifier.wireLog === undefined
        ? {}
        : { onWire: createClassifierWireLog(this.classifier.wireLog) }),
    }));
  }

  /**
   * The one route resolution: a chat follows the route its application fixed, else its
   * override, else the project route. A chat's decision is published as the conversation's `route`
   * state. Throws a coded diagnostic: KST_CLASSIFIER_SETTINGS_UNREADABLE for an unreadable `route.json`, `classifier.json` or key file.
   */
  private async resolveClassifierRouteFor(
    mode: ClassifierTurnMode,
  ): Promise<ClassifierRouteDecision> {
    const settings = await this.classifier.routes.read().catch((error: unknown) => {
      throw this.classifierFileFailure("route", error);
    });
    const routeLocked = this.bound().policy().routeLocked;
    const decision = await resolveClassifierRoute({
      settings,
      mode,
      sessionId: this.conversationId(),
      programId: this.boundProgram(),
      ...(routeLocked === undefined ? {} : { routeLocked }),
      hasKey: () =>
        this.classifier.hasCredential().catch((error: unknown) => {
          throw this.classifierCredentialFailure(error);
        }),
    });
    if (mode === "chat") {
      this.publishRoute(
        decision.route,
        decision.kind === "refused" ? null : decision.kind === "pi" ? "agent" : "classifier",
        routeLocked !== undefined,
      );
    }
    return decision;
  }

  private classifierFileFailure(
    file: "settings" | "route",
    error: unknown,
  ): ProjectServiceDiagnosticError {
    return error instanceof ClassifierStoreError &&
      (error.reason === "malformed" || error.reason === "not-a-regular-file")
      ? classifierFileUnreadable(file)
      : this.systemDiagnostic(error);
  }

  /** Reading the credential reads `classifier.json` for the provider first, then Pi's `auth.json`. */
  private classifierCredentialFailure(error: unknown): ProjectServiceDiagnosticError {
    return error instanceof ClassifierStoreError
      ? this.classifierFileFailure("settings", error)
      : this.systemDiagnostic(error);
  }

  /** The chat route decision, or the refusal of request `id` when the saved files cannot be read. */
  private async chatClassifierRoute(
    id: string,
  ): Promise<ClassifierRouteDecision | HelmCommandResponseV1> {
    try {
      return await this.resolveClassifierRouteFor("chat");
    } catch (error) {
      return this.refuse(id, this.systemDiagnostic(error));
    }
  }

  /** Admitted chat request on a classifier route: the turn runs in the background and owns the conversation. */
  private startChatClassifierTurn(
    id: string,
    command: "prompt" | "classifier_answer",
    message: string,
    decision: Extract<ClassifierRouteDecision, { kind: "classifier" }>,
    answer?: { readonly turnId: string; readonly answer: ClassifierAnswerV1 },
    classifierForm?: HelmClassifierFormValuesV1,
    page?: HostPageContextV1,
    references?: readonly HelmReferenceV1[],
  ): HelmCommandResponseV1 {
    const run = this.run;
    const sessionId = this.state.session?.id;
    if (run === undefined || run.exit !== undefined || run.stopRequested)
      return this.refuse(id, this.notRunning());
    if (sessionId === undefined)
      return this.refuse(
        id,
        helmCommandRefused("hydration-failed", command, "Pi conversation identity is unavailable"),
      );
    if (this.piBusy(run))
      return this.refuse(
        id,
        helmCommandRefused(
          "transition-busy",
          command,
          "a classifier turn starts only while Pi is idle",
        ),
      );
    void this.beginClassifierTurn({
      mode: "chat",
      route: decision.route,
      target: decision.target,
      run,
      sessionId,
      message,
      requestId: id,
      ...(answer === undefined ? {} : { answer }),
      ...(classifierForm === undefined ? {} : { classifierForm }),
      ...(page === undefined ? {} : { page }),
      ...(references === undefined ? {} : { references }),
    });
    return { id, ok: true, command };
  }

  /** Pi has a turn offered, running or queued: a classifier turn would interleave with it. */
  private piBusy(run: PiRun): boolean {
    return (
      this.state.connection !== "idle" ||
      run.promptOffers.length > 0 ||
      run.observedTurns.length > 0 ||
      this.state.queue.steering.length > 0 ||
      this.state.queue.followUp.length > 0
    );
  }

  /**
   * Draft-only mode: held from just before a draft-only handoff packet is written to Pi
   * until another turn of this conversation starts (Pi's `agent_start` for another offer, or a classifier
   * turn), Pi's run ends, or the conversation changes; a saved accept_draft also ends it (in the
   * host). Tool calls run only inside turns, so for Pi it covers exactly the handed-off turn,
   * including a call that reaches the host late after an abort. Both go to authoring by the
   * conversation's id and this hold's id, so a retired child's late end leaves a newer hold. The
   * begin is a request the caller awaits before the packet goes to Pi: Pi's tool calls reach
   * authoring over the agent socket, not this port, so only its answer orders them after the mode.
   */
  private holdDraftOnly(run: PiRun, offer: PromptOffer, sessionId: string): Promise<void> {
    this.endDraftOnly();
    const modes = this.options.classifier?.draftOnly;
    if (modes === undefined) return Promise.resolve();
    const id = randomToken(12, "base64url");
    this.draftOnlyHold = { run, offer, key: sessionId, id };
    this.draftOnlyTurn = { key: sessionId, offer };
    return modes.begin(sessionId, id);
  }

  private endDraftOnly(): void {
    const hold = this.draftOnlyHold;
    this.draftOnlyHold = undefined;
    if (hold !== undefined) this.options.classifier?.draftOnly?.end(hold.key, hold.id);
  }

  /** Claim the conversation for one classifier turn now; the returned promise settles after it ended. */
  private beginClassifierTurn(spec: ClassifierTurnSpec): Promise<ClassifierTurnStep> {
    // The classifier controller's own writes (a covered save) are never held by an earlier handoff's mode.
    this.draftOnlyTurn = undefined;
    this.endDraftOnly();
    const turnId =
      this.options.classifier?.mintTurnId?.() ?? `classifier_${randomToken(12, "base64url")}`;
    let abandon!: (step: ClassifierTurnStep) => void;
    const abandoned = new Promise<ClassifierTurnStep>((resolve) => {
      abandon = resolve;
    });
    const turn: ActiveClassifierTurn = {
      turnId,
      startedAt: Date.now(),
      mode: spec.mode,
      abort: new AbortController(),
      abandoned: false,
      ...(spec.answer === undefined ? {} : { answers: spec.answer.turnId }),
      abandon: (step) => {
        turn.abandoned = true;
        abandon(step);
      },
      done: Promise.resolve({ kind: "cancelled" }),
    };
    const external = spec.signal;
    const forward = (): void => turn.abort.abort();
    if (external?.aborted === true) turn.abort.abort();
    else external?.addEventListener("abort", forward, { once: true });
    this.classifierTurnState = turn;
    this.action({ type: "classifier-turn", turn: { turnId, mode: spec.mode, stage: "running" } });
    const ran = this.runClassifierTurn(turn, spec).catch((error: unknown): ClassifierTurnStep =>
      this.classifierTurnFailed(spec, this.systemDiagnostic(error)),
    );
    turn.done = Promise.race([ran, abandoned])
      .then((step) => {
        // A cancelled chat turn says so; a generation run reports it through its own settlement.
        if (step.kind === "cancelled" && spec.mode === "chat") {
          this.notice({
            kind: "notify",
            level: "info",
            message: "Classifier turn cancelled; nothing was recorded or sent to Pi",
          });
        }
        return step;
      })
      .finally(() => {
        external?.removeEventListener("abort", forward);
        if (this.classifierTurnState === turn) this.classifierTurnState = undefined;
        if (this.state.classifierTurn?.turnId === turnId)
          this.action({ type: "classifier-turn", turn: null });
        this.afterSettle();
      });
    return turn.done;
  }

  /**
   * Run the controller, then record and act under the admission boundary. Cancellation is checked
   * after the controller and again before the record and before the handoff: a turn cancelled
   * before its record records nothing and hands nothing off.
   */
  private async runClassifierTurn(
    turn: ActiveClassifierTurn,
    spec: ClassifierTurnSpec,
  ): Promise<ClassifierTurnStep> {
    const signal = turn.abort.signal;
    const classifier = this.options.classifier!;
    const latest = newestClassifierRecord(this.state.messages);
    if (spec.page !== undefined) {
      const unkept = await this.keepPageContext(spec.run, spec.page);
      if (unkept !== undefined)
        return signal.aborted ? { kind: "cancelled" } : this.classifierTurnFailed(spec, unkept);
    }
    let outcome: ClassifierTurnOutcome;
    try {
      outcome = await classifier.controller!.run({
        mode: spec.mode,
        route: spec.route,
        target: spec.target,
        sessionId: spec.sessionId,
        message: spec.message,
        ...(spec.generation === undefined ? {} : { generation: spec.generation }),
        conversation: projectClassifierConversation(
          this.state.messages,
          classifier.conversationBudgetBytes ?? CLASSIFIER_CONVERSATION_BUDGET_BYTES,
        ),
        // A run's question belongs to its run: only that run's turns receive
        // it, and they receive no other question.
        pending:
          latest?.pending === undefined || latest.runId !== spec.runId
            ? null
            : { turnId: latest.turnId, request: latest.request, pending: latest.pending },
        ...(spec.answer === undefined ? {} : { answer: spec.answer }),
        ...(spec.classifierForm === undefined ? {} : { classifierForm: spec.classifierForm }),
        ...(spec.page === undefined
          ? {}
          : {
              page: classifierTurnPage(
                spec.page,
                this.options.pageContext?.runningSource.bind(this.options.pageContext),
                elementSpellings(spec.references),
              ),
            }),
        ...(this.options.pageContext === undefined
          ? {}
          : { revalidatePage: (snapshotId: string) => this.revalidatePageContext(snapshotId) }),
        signal,
      });
    } catch (error) {
      if (signal.aborted) return { kind: "cancelled" };
      throw error;
    }
    if (signal.aborted) return { kind: "cancelled" };
    if (outcome.next.kind === "superseded") {
      // A run's reply that is not an answer records nothing; it runs as a chat turn after the run.
      this.requeueRunReply({
        message: outcome.next.message,
        origin: spec.replyOrigin ?? "app",
        ...(spec.page === undefined ? {} : { page: spec.page }),
        ...(spec.references === undefined ? {} : { references: spec.references }),
      });
      return { kind: "superseded" };
    }
    const next = outcome.next;
    let details: HelmClassifierRecordV1;
    try {
      details = ownHelmClassifierRecordV1({
        format: 3,
        turnId: turn.turnId,
        startedAt: turn.startedAt,
        mode: spec.mode,
        route: spec.route,
        request: spec.message,
        ...(spec.answer === undefined ? {} : { answer: spec.answer }),
        outcome: {
          next: next.kind,
          summary: outcome.summary,
          ...(next.kind === "refused" ? { diagnostic: next.diagnostic } : {}),
        },
        ...(outcome.pending === undefined
          ? {}
          : {
              pending: outcome.pending,
              ...(spec.page === undefined ? {} : { pageSnapshotId: spec.page.snapshotId }),
            }),
        ...(spec.runId === undefined ? {} : { runId: spec.runId }),
        trace: outcome.trace,
      });
    } catch (error) {
      return this.classifierTurnFailed(
        spec,
        classifierRecordFailed("invalid-outcome", errorDetail(error)),
      );
    }
    return this.admit(async (): Promise<ClassifierTurnStep> => {
      if (signal.aborted || turn.abandoned) return { kind: "cancelled" };
      const changed = this.classifierConversationChanged(spec);
      if (changed !== undefined) return this.classifierTurnFailed(spec, changed);
      this.action({
        type: "classifier-turn",
        turn: { turnId: turn.turnId, mode: spec.mode, stage: "recording" },
      });
      const unrecorded = await this.recordClassifierTurn(spec.run, details);
      // Stop, Abort or Pi's exit while the record was in flight: cancelled, not a record fault.
      if (unrecorded !== undefined)
        return signal.aborted ? { kind: "cancelled" } : this.classifierTurnFailed(spec, unrecorded);
      switch (next.kind) {
        case "done":
          return next.dropped === true ? { kind: "done", dropped: true } : { kind: "done" };
        case "pending":
          return { kind: "pending", question: details.pending!.question, turnId: turn.turnId };
        case "refused": {
          const diagnostic = details.outcome.diagnostic!;
          if (spec.requestId !== undefined)
            this.notice({ kind: "command-refused", requestId: spec.requestId, diagnostic });
          return { kind: "refused", diagnostic };
        }
        case "handoff": {
          // The record says Pi was handed the packet, so it is sent even when an abort arrived during
          // the record; the abort then reaches Pi's turn. Only a changed conversation stops it.
          const moved = this.classifierConversationChanged(spec);
          if (moved !== undefined) return this.classifierTurnFailed(spec, moved);
          this.action({
            type: "classifier-turn",
            turn: { turnId: turn.turnId, mode: spec.mode, stage: "handing-off" },
          });
          // Pi's turn on the packet is draft-only from before the prompt is written when the
          // classifier left changes in the working draft; otherwise it runs as on the `agent` route.
          const handed = await this.commandAdmitted(
            {
              id: spec.requestId,
              command: {
                type: "prompt",
                message: next.prompt,
                ...(spec.references === undefined ? {} : { references: spec.references }),
              },
              ...(this.state.contextToken === null
                ? {}
                : { expectedContextToken: this.state.contextToken }),
            },
            next.draftOnly ? "draft-only-handoff" : "handoff",
            undefined,
            undefined,
            spec.page,
          );
          if (handed.ok && signal.aborted) await this.send(spec.run, { type: "abort" });
          if (spec.mode === "chat" && !handed.ok && handed.failure.kind === "pi") {
            this.notice({
              kind: "notify",
              level: "error",
              message: bounded(`Pi did not accept the classifier handoff: ${handed.failure.error}`),
            });
          }
          return {
            kind: "handoff",
            prompt: next.prompt,
            draftOnly: next.draftOnly,
            response: handed,
          };
        }
      }
    });
  }

  /** KST_CLASSIFIER_TURN_NOT_RECORDED when Pi ended or changed conversation since the turn began; it records only where it began. */
  private classifierConversationChanged(
    spec: ClassifierTurnSpec,
  ): ProjectServiceDiagnosticError | undefined {
    const run = this.run;
    if (run !== spec.run || run.exit !== undefined || run.stopRequested)
      return classifierRecordFailed("not-running", "Pi is not running");
    if (this.state.session?.id !== spec.sessionId) {
      return classifierRecordFailed(
        "conversation-changed",
        "the conversation changed while the classifier ran",
      );
    }
    return undefined;
  }

  /** A chat turn's failure is noticed under its request id; every caller gets the coded step. */
  private classifierTurnFailed(
    spec: ClassifierTurnSpec,
    error: ProjectServiceDiagnosticError,
  ): ClassifierTurnStep {
    const diagnostic = diagnosticWire(error);
    if (spec.mode === "chat")
      this.notice({ kind: "command-refused", requestId: spec.requestId, diagnostic });
    return { kind: "refused", diagnostic };
  }

  /**
   * Persist the turn in Pi's session through the reserved `/karst-classifier-record` command: the
   * extension appends a `karst-classifier` custom message without a model turn and acknowledges
   * through `ui.notify`. Returns the refusal, or undefined once acknowledged.
   */
  private async recordClassifierTurn(
    run: PiRun,
    details: HelmClassifierRecordV1,
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    const token = `${CLASSIFIER_RECORD_TOKEN_PREFIX}${String(++this.rpcCounter)}`;
    const payload = JSON.stringify({ token, details });
    const bytes = Buffer.byteLength(payload, "utf8");
    if (bytes > CLASSIFIER_RECORD_MAX_BYTES) {
      return classifierRecordFailed(
        "oversize",
        `the record is ${String(bytes)} bytes; the limit is ${String(CLASSIFIER_RECORD_MAX_BYTES)}`,
      );
    }
    const ack = await this.sendRecord(run, CLASSIFIER_RECORD_COMMAND, token, payload);
    return ack.status === "ok" ? undefined : classifierRecordFailed(ack.reason, ack.detail);
  }

  /** Keep `page` with the conversation as a `karst-page-context` entry; KST_PAGE_CONTEXT_NOT_RECORDED when it did not land. */
  private async recordPageContext(
    run: PiRun,
    page: HostPageContextV1,
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    const token = `${PAGE_RECORD_TOKEN_PREFIX}${String(++this.rpcCounter)}`;
    const payload = JSON.stringify({ token, page });
    const bytes = Buffer.byteLength(payload, "utf8");
    if (bytes > PAGE_RECORD_MAX_BYTES) {
      return pageRecordFailed(
        "oversize",
        `the record is ${String(bytes)} bytes; the limit is ${String(PAGE_RECORD_MAX_BYTES)}`,
      );
    }
    const ack = await this.sendRecord(run, PAGE_RECORD_COMMAND, token, payload);
    if (ack.status === "ok") return undefined;
    return pageRecordFailed(
      ack.reason === "timeout" || ack.reason === "not-running" ? ack.reason : "not-acknowledged",
      ack.detail,
    );
  }

  /**
   * Before a project conversation's prompt that starts a turn reaches Pi: keep the latest accepted
   * revision with the conversation as a `karst-revision` entry `{acceptedRevisionId}`, through the
   * page record command, so the message's Rewind and Fork can restore the project to it. No
   * revision, or a read or record that fails, sends the prompt without one, and that message
   * offers no restore.
   */
  private async recordRevision(run: PiRun): Promise<void> {
    const latest = this.options.latestAcceptedRevision;
    if (latest === undefined || this.boundProgram() !== undefined) return;
    let acceptedRevisionId: string | null;
    try {
      acceptedRevisionId = await latest();
    } catch {
      return;
    }
    if (acceptedRevisionId === null) return;
    const token = `${PAGE_RECORD_TOKEN_PREFIX}${String(++this.rpcCounter)}`;
    const revision = { acceptedRevisionId };
    // No tree refresh: the panel reads the record only once the turn settles, which refreshes it.
    await this.sendRecord(
      run,
      PAGE_RECORD_COMMAND,
      token,
      JSON.stringify({ token, revision }),
      false,
    );
  }

  /**
   * Keep a message's text files with the conversation as one `karst-attachments` entry, through
   * the page record command, before Pi gets the message; KST_PAGE_CONTEXT_NOT_RECORDED
   * (`attachments-record`) when it did not land, and the message is not sent.
   */
  private async recordAttachments(
    run: PiRun,
    files: readonly { readonly id: string; readonly name: string; readonly text: string }[],
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    const token = `${PAGE_RECORD_TOKEN_PREFIX}${String(++this.rpcCounter)}`;
    const payload = JSON.stringify({ token, attachments: { files } });
    const bytes = Buffer.byteLength(payload, "utf8");
    if (bytes > PAGE_RECORD_MAX_BYTES) {
      return pageRecordFailed(
        "oversize",
        `the record is ${String(bytes)} bytes; the limit is ${String(PAGE_RECORD_MAX_BYTES)}`,
        "attachments-record",
      );
    }
    const ack = await this.sendRecord(run, PAGE_RECORD_COMMAND, token, payload);
    if (ack.status === "ok") return undefined;
    return pageRecordFailed(
      ack.reason === "timeout" || ack.reason === "not-running" ? ack.reason : "not-acknowledged",
      ack.detail,
      "attachments-record",
    );
  }

  /**
   * Past the last refusal point: record the message's files and list its attachments, each under
   * a new id, an image with its size read from its header. The listing, or the refusal when the
   * files' record did not land.
   */
  private async keepAttachments(
    run: PiRun,
    attachments: MessageAttachments,
  ): Promise<AttachmentListingV1 | ProjectServiceDiagnosticError> {
    const images = (attachments.images ?? []).map((image) => {
      const size = imageHeaderSize(
        image.mimeType,
        Buffer.from(image.data.slice(0, IMAGE_HEADER_BASE64_CHARS), "base64"),
      );
      return { id: attachmentId(), mimeType: image.mimeType, ...size };
    });
    const files = (attachments.files ?? []).map((file) => ({
      id: attachmentId(),
      name: file.name,
      text: file.text,
    }));
    if (files.length > 0) {
      const failed = await this.recordAttachments(run, files);
      if (failed !== undefined) return failed;
    }
    return {
      images,
      files: files.map((file) => ({
        id: file.id,
        name: file.name,
        bytes: Buffer.byteLength(file.text, "utf8"),
      })),
    };
  }

  /**
   * KST_HELM_ATTACHMENT_REFUSED when a message's images cannot go to Pi now: the selected model
   * lists no `image` input, Pi's `images.blockImages` is on, or the chat would hold more images
   * than the conversation cap allows. Pi's raw `get_state` reply gives the model's `input`:
   * `decodePiSessionState` keeps no such field, and its result is the browser's exact state. The
   * tree's images come from the raw `get_tree` reply. KST_HELM_COMMAND_REFUSED `hydration-failed`
   * when Pi's model, its tree or its `images.blockImages` setting cannot be read. Undefined with no
   * images.
   */
  private async imageRefusal(
    run: PiRun,
    command: "prompt" | "steer" | "follow_up",
    images: readonly HelmImageAttachmentV1[],
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    if (images.length === 0) return undefined;
    const sessionId = this.state.session?.id;
    const state = await this.send(run, { type: "get_state" });
    if (state.kind === "exited") return run.endDiagnostic ?? this.notRunning();
    const model =
      state.response.success && plainRecord(state.response.data)
        ? state.response.data.model
        : undefined;
    if (!plainRecord(model) || sessionId === undefined)
      return helmCommandRefused("hydration-failed", command, "Pi did not report its model");
    const name = rawModelName(model);
    if (!Array.isArray(model.input) || !model.input.includes("image"))
      return helmAttachmentRefused(
        "no-vision",
        `${name} does not read images: choose a model that does, or send the message without its images`,
      );
    const blocked = await this.launch
      .imagesBlocked(this.options.project.root, this.launch.ambientEnv)
      .catch(() => undefined);
    // Unread, the setting may be on: Pi would then send the model a placeholder.
    if (blocked === undefined)
      return helmCommandRefused(
        "hydration-failed",
        command,
        "Pi's images.blockImages setting could not be read",
      );
    if (blocked)
      return helmAttachmentRefused(
        "images-blocked",
        "Pi's images.blockImages setting is on, so no model sees images: turn it off, or send the message without its images",
      );
    // Read before the tree: a message Pi writes while `get_tree` is in flight then counts in the
    // pending totals, the tree, or both, never in neither.
    const pending = run.pendingImages.totals(sessionId);
    const tree = await this.send(run, { type: "get_tree" });
    if (tree.kind === "exited") return run.endDiagnostic ?? this.notRunning();
    if (!tree.response.success)
      return helmCommandRefused("hydration-failed", command, "Pi did not report its tree");
    const held = treeImageTotals(tree.response.data);
    if (
      imageCapExceeded(
        { images: held.images + pending.images, base64: held.base64 + pending.base64 },
        imageTotalsOf(images),
      ) !== undefined
    )
      return helmAttachmentRefused(
        "conversation-images",
        `this chat holds too many images, start a new one (a chat holds at most ${String(CONVERSATION_IMAGES_MAX)} images and ${String(CONVERSATION_IMAGE_BASE64_MAX / (1024 * 1024))} MiB of image data)`,
      );
    return undefined;
  }

  /**
   * KST_HELM_ATTACHMENT_REFUSED or KST_CLASSIFIER_ANSWER_REFUSED `attachments-question` when a
   * message's attachments cannot be sent from here, decided on arrival before anything is received
   * or started: a chat with an owner (Helm's own chats only), a `/` command (Pi would run it and
   * drop them), an open classifier question (an answer carries no attachment) or an open chat
   * question (a typed message answers it, with text only).
   */
  private attachmentsRefusal(
    command: Extract<HelmCommandV1, { readonly type: "prompt" | "steer" | "follow_up" }>,
  ): ProjectServiceDiagnosticError | undefined {
    if (this.options.conversation?.owner !== "helm")
      return helmAttachmentRefused(
        "owned-conversation",
        "only a Helm chat takes attachments, not a program or application chat",
      );
    if (command.message.trimStart().startsWith("/"))
      return helmAttachmentRefused(
        "slash-command",
        "a message starting with / runs a command, which would drop its attachments: send them in a message of their own",
      );
    const pending = newestClassifierRecord(this.state.messages);
    if (pending?.pending !== undefined)
      return classifierAnswerRefused(
        "attachments-question",
        pending.turnId,
        "a message with attachments does not answer a classifier question: answer it first, or remove the attachments",
      );
    if (this.chatQuestionOpen()) return this.chatQuestionAttachmentRefusal();
    return undefined;
  }

  private chatQuestionAttachmentRefusal(): ProjectServiceDiagnosticError {
    return helmAttachmentRefused(
      "chat-question",
      "a message sent while the chat's question is open answers it, and an answer carries text only: answer it first, or remove the attachments",
    );
  }

  /**
   * Keep a message Pi refused (no model or credentials, compaction running) with the conversation.
   * Pi writes a user message only once a run starts, so without this a later audit of the session
   * file finds neither its text nor the error, only the message's page context. Pi runs the record
   * command before those checks. The caller already reports the refusal; a record that does not
   * land is a notice and changes nothing else.
   */
  private async recordFailedMessage(
    run: PiRun,
    command: "prompt" | "steer" | "follow_up",
    message: string,
    error: string,
  ): Promise<void> {
    const token = `${PAGE_RECORD_TOKEN_PREFIX}${String(++this.rpcCounter)}`;
    const failedMessage = {
      command,
      message: message.slice(0, FAILED_MESSAGE_MAX_CHARS),
      chars: message.length,
      error: bounded(error),
    };
    const ack = await this.sendRecord(
      run,
      PAGE_RECORD_COMMAND,
      token,
      JSON.stringify({ token, failedMessage }),
    );
    if (ack.status !== "ok")
      this.notice({
        kind: "notify",
        level: "warning",
        message: bounded(`The refused message is not in the session file: ${ack.detail}`),
      });
  }

  /**
   * The extension's acknowledgement of reserved command `token` on `run` (`classifierRecords`), or
   * a `timeout` error once the record timeout passed without one.
   */
  private recordAcknowledgement(run: PiRun, token: string): Promise<ClassifierRecordAck> {
    const timeoutMs = this.options.classifier?.recordTimeoutMs ?? this.launch.responseTimeoutMs;
    return new Promise<ClassifierRecordAck>((resolve) => {
      const timer = setTimeout(() => {
        if (run.classifierRecords.delete(token))
          resolve({
            status: "error",
            reason: "timeout",
            detail: `no acknowledgement within ${String(timeoutMs)} ms`,
          });
      }, timeoutMs);
      timer.unref?.();
      run.classifierRecords.set(token, (ack) => {
        clearTimeout(timer);
        resolve(ack);
      });
    });
  }

  /**
   * Send one reserved record command and wait for the extension's acknowledgement of `token`; one
   * that landed refreshes the tree unless `refresh` is false.
   */
  private async sendRecord(
    run: PiRun,
    command: string,
    token: string,
    payload: string,
    refresh = true,
  ): Promise<ClassifierRecordAck> {
    const acknowledged = this.recordAcknowledgement(run, token);
    const sent = await this.send(run, { type: "prompt", message: `${command} ${payload}` });
    // Pi releases differ in whether prompt replies include `data.disposition`. The matching
    // extension acknowledgement below proves the record landed, as for tree navigation.
    if (sent.kind === "exited" || !sent.response.success) {
      const failure: ClassifierRecordAck =
        sent.kind === "exited"
          ? { status: "error", reason: "not-running", detail: "Pi stopped before the record" }
          : {
              status: "error",
              reason: "not-acknowledged",
              detail: "Pi did not accept the record command",
            };
      const waiting = run.classifierRecords.get(token);
      run.classifierRecords.delete(token);
      waiting?.(failure);
      return failure;
    }
    const ack = await acknowledged;
    if (ack.status === "ok" && refresh) void this.refreshTree(run);
    return ack;
  }

  /** `classifier_route`: read this session's route; with `route`, set or clear its override first. */
  private async classifierRouteCommand(
    id: string,
    route: Route | null | undefined,
  ): Promise<HelmCommandResponseV1> {
    const result = await classifierRouteState(
      this.classifier,
      this.state.session?.id,
      route,
      (error) => this.systemDiagnostic(error),
    );
    return result.ok
      ? { id, ok: true, command: "classifier_route", data: result.data as unknown as JsonValue }
      : this.refuse(id, result.error);
  }

  /**
   * A run's typed reply that its run cannot take (superseded, or a route that no longer runs
   * the classifier) waits at the head of the host queue and runs as a chat turn once the run ended and released
   * the conversation. The head may exceed `HOST_QUEUE_MAX` by this one entry: sends queued during the
   * run's resumed turn already filled the queue; it is still bounded, by one.
   */
  private requeueRunReply(
    reply: Pick<
      Extract<ClassifierRunReply, { kind: "reply" }>,
      "message" | "origin" | "page" | "references"
    >,
  ): void {
    this.hostQueue.unshift({
      message: reply.message,
      ...(reply.origin === "panel" ? { panel: true as const } : {}),
      ...(reply.page === undefined ? {} : { page: reply.page }),
      ...(reply.references === undefined ? {} : { references: reply.references }),
    });
    this.publishHostQueue();
  }

  /** Whether a generation run of this conversation waits on its classifier question (busy exemptions). */
  classifierRunWaiting(): boolean {
    return this.runWait !== undefined;
  }

  /** Whether this conversation's run already took an answer or reply to its question `turnId`. */
  classifierRunAnswered(turnId: string): boolean {
    return this.runAnswered === turnId;
  }

  /**
   * A generation run waits on its classifier question `waiting.turnId`:
   * published as `classifierWaiting` until the first checked `classifier_answer` or message (`send`, panel
   * `prompt`, or the host queue's head, taken at once) arrives, which resolves the wait. Null when
   * `signal` aborted (the run's cancel or program end), Pi exited or the session closed. No timeout.
   */
  awaitClassifierReply(
    waiting: { readonly runId: string; readonly turnId: string },
    signal: AbortSignal,
  ): Promise<ClassifierRunReply | null> {
    return new Promise<ClassifierRunReply | null>((resolve) => {
      const run = this.run;
      if (
        signal.aborted ||
        this.closed ||
        this.runWait !== undefined ||
        run === undefined ||
        run.exit !== undefined ||
        run.stopRequested
      ) {
        resolve(null);
        return;
      }
      const stop = (): void => wait.deliver(null);
      const wait = {
        runId: waiting.runId,
        turnId: waiting.turnId,
        deliver: (reply: ClassifierRunReply | null): void => {
          if (this.runWait !== wait) return;
          this.runWait = undefined;
          signal.removeEventListener("abort", stop);
          if (reply !== null) this.runAnswered = waiting.turnId;
          this.action({ type: "classifier-waiting", waiting: null });
          resolve(reply);
        },
      };
      this.runWait = wait;
      signal.addEventListener("abort", stop, { once: true });
      this.action({
        type: "classifier-waiting",
        waiting: { runId: waiting.runId, turnId: waiting.turnId },
      });
      // A send queued during the run's turn is its reply. One whose form values are for another
      // question is refused as a dequeued send is, with a notice carrying its text; the next one is taken.
      // One with nodes or references for Pi answers no question, as a direct send would not: it
      // stays queued, with the sends after it, and runs as a chat turn after the run.
      for (let head = this.hostQueue[0]; head !== undefined; head = this.hostQueue[0]) {
        if (attachedForPi(head) !== null) return;
        this.hostQueue.shift();
        this.publishHostQueue();
        const unfit =
          head.classifierForm === undefined
            ? undefined
            : this.classifierFormRefusal(head.classifierForm);
        if (unfit !== undefined) {
          this.notice({
            kind: "notify",
            level: "error",
            message: `A queued message was not sent (${unfit.code}: ${unfit.message}). Send it again; its text was:\n${head.message}`,
          });
          continue;
        }
        wait.deliver({
          kind: "reply",
          message: head.message,
          ...(head.classifierForm === undefined ? {} : { classifierForm: head.classifierForm }),
          origin: head.panel === true ? "panel" : "app",
          ...(head.page === undefined ? {} : { page: head.page }),
          ...(head.references === undefined ? {} : { references: head.references }),
        });
        return;
      }
    });
  }

  /**
   * KST_CLASSIFIER_ANSWER_REFUSED `form-values` when a message's form values are not for the
   * conversation's open chat `input` form or do not have its definition's shape; undefined when
   * there are none or they fit. The request decoder bounds their size with the message.
   */
  private classifierFormRefusal(
    classifierForm: HelmClassifierFormValuesV1 | undefined,
  ): ProjectServiceDiagnosticError | undefined {
    if (classifierForm === undefined) return undefined;
    const refused = (detail: string) =>
      classifierAnswerRefused("form-values", classifierForm.turnId, detail);
    const latest = newestClassifierRecord(this.state.messages);
    // The run already took an answer or reply to this question.
    if (latest?.turnId === classifierForm.turnId && this.runAnswered === classifierForm.turnId) {
      return classifierAnswerRefused(
        "stale-turn",
        classifierForm.turnId,
        "the question already has an answer",
      );
    }
    // A run's question takes values only while its run waits on it, and then as the run's reply.
    if (
      latest?.pending === undefined ||
      latest.turnId !== classifierForm.turnId ||
      (latest.runId !== undefined &&
        (this.runWait?.runId !== latest.runId || this.runWait.turnId !== latest.turnId))
    ) {
      return refused("the values are not for the conversation's open classifier question");
    }
    if (latest.pending.form.kind !== "input")
      return refused(`a ${latest.pending.form.kind} question takes no form values`);
    if (!classifierFormValuesFit(latest.pending.form, classifierForm.values))
      return refused("the values do not fit the form");
    return undefined;
  }

  /**
   * The running turn already answers `turnId`, or its run took an answer to it, so another
   * `classifier_answer` to it is stale, not busy.
   */
  private classifierAnswerTaken(turnId: string): boolean {
    return this.classifierTurnState?.answers === turnId || this.runAnswered === turnId;
  }

  /**
   * `classifier_answer`: answer the newest record's pending question. The answer must fit its form;
   * `{ cancel: true }` fits every form and drops the question. The answer's text is the turn's
   * request.
   */
  private async classifierAnswer(
    id: string,
    turnId: string,
    answer: ClassifierAnswerV1,
  ): Promise<HelmCommandResponseV1> {
    const latest = newestClassifierRecord(this.state.messages);
    if (latest?.pending === undefined)
      return this.refuse(
        id,
        classifierAnswerRefused(
          "no-pending",
          turnId,
          "the newest classifier turn asks no question",
        ),
      );
    if (latest.turnId !== turnId)
      return this.refuse(
        id,
        classifierAnswerRefused(
          "stale-turn",
          turnId,
          "only the newest classifier question can be answered",
        ),
      );
    const waiting = this.runWait;
    // The run already took an answer to it; the run is alive, the question is not.
    if (latest.runId !== undefined && this.runAnswered === turnId) {
      return this.refuse(
        id,
        classifierAnswerRefused("stale-turn", turnId, "the question already has an answer"),
      );
    }
    if (
      latest.runId !== undefined &&
      (waiting?.runId !== latest.runId || waiting.turnId !== turnId)
    ) {
      return this.refuse(
        id,
        classifierAnswerRefused(
          "run-ended",
          turnId,
          "the generation run that asked this question no longer waits on it",
        ),
      );
    }
    const fits = answerFitsForm(latest.pending.form, answer);
    if (fits === "unknown-option")
      return this.refuse(
        id,
        classifierAnswerRefused("unknown-option", turnId, "that option is not offered"),
      );
    if (fits === "wrong-answer-kind") {
      return this.refuse(
        id,
        classifierAnswerRefused(
          "wrong-answer-kind",
          turnId,
          `a ${latest.pending.form.kind} question does not take this answer`,
        ),
      );
    }
    // A form's value is checked from the question's saved state; issues go back to the
    // form, and no turn starts.
    if ("value" in answer) {
      const issues = checkClassifierFormValue(latest.pending, answer.value);
      if (issues.length > 0)
        return {
          id,
          ok: true,
          command: "classifier_answer",
          data: { accepted: false, issues } as unknown as JsonValue,
        };
    }
    // The run's question: its run resumes the classifier with the answer, not a chat turn.
    if (waiting !== undefined && latest.runId !== undefined) {
      waiting.deliver({ kind: "answer", answer: { turnId, answer } });
      return { id, ok: true, command: "classifier_answer" };
    }
    const decision = await this.chatClassifierRoute(id);
    if (!("kind" in decision)) return decision;
    if (decision.kind === "refused") return this.refuse(id, classifierRouteRefusal(decision));
    if (decision.kind !== "classifier")
      return this.refuse(
        id,
        classifierAnswerRefused(
          "not-classifier-route",
          turnId,
          "this conversation no longer runs on a classifier route",
        ),
      );
    if (this.options.classifier?.controller === undefined) {
      return this.refuse(
        id,
        classifierRouteRefused(
          "controller-unavailable",
          "this service has no classifier controller",
        ),
      );
    }
    // The question's page context, revalidated: rows of bases changed since the question was asked are dropped.
    const page =
      latest.pageSnapshotId === undefined
        ? undefined
        : await this.revalidatedPage(latest.pageSnapshotId);
    // Never as if no page arrived: a question asked with a page resumes only with it.
    if (latest.pageSnapshotId !== undefined && page === undefined)
      return this.refuse(id, pageSnapshotMissing(latest.pageSnapshotId));
    // The answer starts a viewer's classifier turn, which claims the program first.
    const refused = await this.claimProgram("classifier_answer");
    if (refused !== undefined) return this.refuse(id, refused.busy);
    return this.startChatClassifierTurn(
      id,
      "classifier_answer",
      answerText(latest.pending.form, answer),
      decision,
      { turnId, answer },
      undefined,
      page,
    );
  }

  /**
   * Observe every Pi RPC event this child relays, including `message_update` tool-call deltas.
   * Observers run after the event updated the held state; a throwing observer
   * cannot affect the session or another observer. Returns the unsubscribe.
   */
  observePi(listener: (event: PiEvent) => void, filter?: (event: PiEvent) => boolean): () => void {
    const entry = { listener, ...(filter === undefined ? {} : { filter }) };
    this.piObservers.add(entry);
    return () => {
      this.piObservers.delete(entry);
    };
  }

  /**
   * Abort the running classifier turn and wait for it, at most the response timeout. A controller that
   * ignores its signal past that is abandoned: the turn ends KST_CLASSIFIER_TURN_NOT_RECORDED `abort-timeout`, the
   * conversation is released, and anything the turn returns later is discarded.
   */
  private async cancelClassifierTurn(): Promise<void> {
    this.contextSelection?.abort.abort();
    const turn = this.classifierTurnState;
    if (turn === undefined) return;
    turn.abort.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), this.launch.responseTimeoutMs);
      timer.unref?.();
    });
    const late = await Promise.race([turn.done.then(() => false as const), expired]);
    clearTimeout(timer);
    if (!late) return;
    const failure = classifierRecordFailed(
      "abort-timeout",
      `the classifier turn did not stop within ${String(this.launch.responseTimeoutMs)} ms`,
    );
    if (turn.mode === "chat" && this.state.classifierTurn?.turnId === turn.turnId) {
      this.notice({
        kind: "notify",
        level: "error",
        message: bounded(`${failure.code}: ${failure.message}`),
      });
    }
    turn.abandon({ kind: "refused", diagnostic: diagnosticWire(failure) });
    await turn.done;
  }

  /**
   * A restart or reset was decided: admit no further send or queued send from now on, and raise
   * the cancel generation so a send already waiting refuses (KST_SEND_CANCELLED) instead of starting.
   */
  stopAdmitting(): void {
    this.ending = true;
    this.cancelGeneration += 1;
  }

  /**
   * Before a restart or reset (`endRuns`): admit no further send or queued send, raise the
   * cancel generation so sends already waiting refuse, then abort the running turn.
   */
  async endTurns(): Promise<void> {
    this.ending = true;
    this.cancelGeneration += 1;
    this.haltGeneration += 1;
    this.interrupt();
    await this.abortTurn();
  }

  /**
   * Abort the running turn (Pi RPC `abort`, after cancelling any pending dialog) and resolve only
   * once the turn is over: every turn of this child settled (`agent_settled`) or Pi exited. Resolves
   * at once when no turn is offered or running. When the abort cannot be delivered (a dialog or the
   * abort write failed, or a stop is in progress), or Pi does not settle within the response
   * timeout, Pi is ended and this waits for its exit. Service-initiated (exhaustion and cancel);
   * no browser selection or context token is involved.
   */
  async abortTurn(): Promise<void> {
    await this.cancelClassifierTurn();
    const run = this.run;
    if (run === undefined || run.exit !== undefined) return;
    const settled = this.turnsSettled(run);
    const ended = async () => {
      this.terminate(run, "stop");
      await run.finalized;
    };
    if (run.stopRequested || !(await this.cancelRunDialogs(run))) return ended();
    const outcome = await this.send(run, { type: "abort" });
    if (outcome.kind === "exited") return ended();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), this.launch.responseTimeoutMs);
      timer.unref?.();
    });
    const late = await Promise.race([settled.then(() => false as const), timedOut]);
    clearTimeout(timer);
    if (!late) return;
    this.failRun(
      run,
      helmSessionEnded(
        null,
        null,
        `Pi did not settle an aborted turn within ${String(this.launch.responseTimeoutMs)} ms and was stopped`,
      ),
    );
    await run.finalized;
  }

  /**
   * Resolve once every offered or running turn of this child has settled (`agent_settled`) or Pi
   * has exited; at once when none is (a generation run's turn end).
   */
  turnsIdle(): Promise<void> {
    const run = this.run;
    return run === undefined ? Promise.resolve() : this.turnsSettled(run);
  }

  private turnsSettled(run: PiRun): Promise<void> {
    if (
      run.exit !== undefined ||
      (run.observedTurns.length === 0 && run.promptOffers.length === 0)
    ) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      run.settleWaiters.push(resolve);
    });
  }

  private wakeSettled(run: PiRun, exited: boolean): void {
    if (!exited && (run.observedTurns.length > 0 || run.promptOffers.length > 0)) return;
    for (const wake of run.settleWaiters.splice(0)) wake();
  }

  /**
   * A command or admitted operation, a start, a classifier turn or context selection, a Pi RPC awaiting
   * its response, or a Pi turn is in progress.
   */
  busy(): boolean {
    const run = this.run;
    return (
      this.commandsInFlight > 0 ||
      this.admitted > 0 ||
      this.startPromise !== undefined ||
      this.classifierClaimed() ||
      this.hostQueue.length > 0 ||
      this.dequeuing ||
      this.state.connection === "running" ||
      (run !== undefined &&
        run.exit === undefined &&
        (workPending(run) || run.promptOffers.length > 0 || run.observedTurns.length > 0))
    );
  }

  /** Resolves once the admitted operations, start, classifier turn and Pi turns in progress at the call have ended. */
  async quiesced(): Promise<void> {
    await this.admission;
    await this.startPromise?.catch(() => undefined);
    await this.classifierTurnState?.done.catch(() => undefined);
    await this.turnsIdle();
  }

  /** Start this program conversation's child; a running child answers at once. */
  startProgram(): Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly diagnostic: ProjectServiceDiagnosticError }
  > {
    return this.admit(async () => {
      if (this.boundProgram() === undefined) {
        return {
          ok: false,
          diagnostic: helmCommandRefused("malformed", "start", "not a program conversation"),
        };
      }
      const started = await this.ensureStarted();
      if (!started.ok) return started;
      return this.state.session?.id === undefined
        ? {
            ok: false,
            diagnostic: helmCommandRefused(
              "hydration-failed",
              "start",
              "program conversation identity is unavailable",
            ),
          }
        : { ok: true };
    });
  }

  private store(): string {
    return conversationStoreDirectory(this.options.project.karstDirectory);
  }

  /** The rows this child may resume: every stored conversation. */
  private listOwnSessions(): Promise<readonly HelmSessionCatalogEntry[]> {
    return (this.options.listSessions ?? listStoredConversations)(
      this.options.project.root,
      this.options.project.karstDirectory,
    );
  }

  private exactTarget(row: HelmSessionCatalogEntry): ExactResumeTarget {
    return { id: row.id, path: row.path, draftKey: row.id };
  }

  /**
   * The program's linked conversation, or a fresh id. Its `program` index row is written before
   * the launch, so a crash before Pi starts never leaves a Helm chat behind.
   */
  private async programTarget(programId: string): Promise<ExactResumeTarget> {
    if (this.options.programs === undefined || this.options.conversations === undefined) {
      throw new TypeError("program conversations are not available");
    }
    const linked = await this.options.programs.conversation(programId);
    if (linked?.path !== undefined && !insideDirectory(this.store(), linked.path)) {
      throw new TypeError("program conversation link lies outside the project conversation store");
    }
    const id = linked?.sessionId ?? globalThis.crypto.randomUUID();
    await this.options.conversations.register(programRow(this.options, id, programId));
    // A minted link without a path launches by id: Pi creates the file, then it is linked. So does
    // a link whose file is gone (moved aside with an unreadable index): the launch relinks it.
    const path =
      linked?.path === undefined ||
      (await lstat(linked.path).then(
        () => true,
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
          throw error;
        },
      ))
        ? linked?.path
        : undefined;
    return { id, draftKey: id, ...(path === undefined ? {} : { path }) };
  }

  /** Start on a fork the conversation set branched (its exact file and the branched message). */
  startFork(requestId: string, target: ExactResumeTarget): Promise<HelmCommandResponseV1> {
    return this.admit(async () => {
      const started = await this.ensureStarted(target);
      const sessionId = this.state.session?.id;
      return started.ok && sessionId !== undefined
        ? { id: requestId, ok: true, command: "fork" }
        : this.refuse(
            requestId,
            started.ok
              ? helmCommandRefused("hydration-failed", "fork", "fork identity is unavailable")
              : started.diagnostic,
          );
    });
  }

  // -------------------------------------------------------------------------------------------
  // Streams and commands
  // -------------------------------------------------------------------------------------------

  /**
   * Subscribes one stream. `lastEventId` is the stream's cursor for this conversation, if any; an
   * unparseable value is treated as absent. Later records are pushed to `sink` in seq order.
   */
  subscribe(
    lastEventId: string | undefined,
    sink: (record: HelmSseRecordV1) => void,
  ): HelmSubscription {
    // A panel opened while `karst agent` holds the attachment must show `terminal-held` before
    // it sends `start`; the activity bus keeps it current afterwards.
    this.syncAttachment();
    const cursor = resumableCursor(lastEventId, this.incarnation);
    const oldest = this.ring[0]?.seq;
    const resumable =
      cursor !== undefined &&
      cursor.seq <= this.seq &&
      (cursor.seq === this.seq || (oldest !== undefined && oldest <= cursor.seq + 1));
    const initial: readonly HelmSseRecordV1[] = resumable
      ? Object.freeze(this.ring.filter((record) => record.seq > cursor.seq))
      : Object.freeze([this.snapshot()]);
    this.sinks.add(sink);
    return Object.freeze({
      initial,
      unsubscribe: () => {
        this.sinks.delete(sink);
      },
    });
  }

  /** `sender`: who sent a message command (the session set names the browser client). */
  command(request: HelmCommandRequestV1, sender?: AppSenderV1): Promise<HelmCommandResponseV1> {
    return this.commandFor(request, false, false, false, undefined, sender);
  }

  /**
   * A command whose classifier route the caller already resolved (the generation runner after `classifierTurn`):
   * a prompt goes to Pi as it is, without the chat route check.
   */
  routedCommand(request: HelmCommandRequestV1): Promise<HelmCommandResponseV1> {
    return this.commandFor(request, true);
  }

  /**
   * `dequeued`: a host-queued send the queue runs now (it re-queues first if a turn began meanwhile);
   * `panel`: it is a panel prompt queued behind the run it superseded; `sender`: who sent a
   * message command.
   */
  private async commandFor(
    request: HelmCommandRequestV1,
    classifierRouted: boolean,
    dequeued = false,
    panel = false,
    page?: HostPageContextV1,
    sender?: AppSenderV1,
  ): Promise<HelmCommandResponseV1> {
    // Taken on arrival, before any wait: a later `cancel` overtakes this send until it reaches Pi or the classifier.
    const ticket: SendTicket | undefined =
      request.command.type === "send"
        ? {
            dequeued,
            generation: this.cancelGeneration,
            ...(panel ? { panel: true as const } : {}),
            ...(page === undefined ? {} : { page }),
            ...(sender === undefined ? {} : { sender }),
          }
        : undefined;
    this.commandsInFlight += 1;
    if (NEXT_STEP_SUPERSEDING_COMMANDS.has(request.command.type)) this.abortNextSteps();
    // A person wins on arrival, before any wait: the continuation chain ends and a decided round is
    // stale. In a Helm chat a message that may answer the open chat question (a typed answer) is
    // decided after it ran.
    const type = request.command.type;
    const mayAnswer =
      this.options.conversation?.owner === "helm" &&
      (type === "steer" || type === "follow_up" || type === "send") &&
      (request.command as { readonly classifierForm?: unknown }).classifierForm === undefined &&
      this.chatQuestionOpen();
    if (INTERRUPTING_COMMANDS.has(type) && !mayAnswer) this.interrupt();
    if (type === "cancel" || type === "stop" || type === "abort") {
      this.haltGeneration += 1;
      this.run?.karstSwitch?.abort.abort();
    }
    try {
      if (
        request.command.type === "classifier_answer" &&
        this.classifierAnswerTaken(request.command.turnId)
      ) {
        return this.refuse(
          request.id,
          classifierAnswerRefused(
            "stale-turn",
            request.command.turnId,
            "the question already has an answer",
          ),
        );
      }
      if (
        !classifierRouted &&
        this.classifierClaimed() &&
        CLASSIFIER_BUSY_COMMANDS.has(request.command.type)
      ) {
        return this.refuse(request.id, classifierTurnBusy(request.command.type));
      }
      if (request.command.type === "cancel") return await this.cancelCommand(request.id);
      if (
        [
          "stop",
          "abort",
          "clear_queue",
          "extension_ui_response",
          "dismiss_editor_request",
        ].includes(request.command.type)
      ) {
        return await this.commandAdmitted(request, classifierRouted);
      }
      if (this.ending) {
        return this.refuse(
          request.id,
          helmCommandRefused(
            "transition-busy",
            request.command.type,
            "the project service is restarting",
          ),
        );
      }
      let continuation: (() => Promise<HelmCommandResponseV1>) | undefined;
      const admitted = await this.admit(() =>
        this.commandAdmitted(
          request,
          classifierRouted,
          (next) => {
            continuation = next;
          },
          ticket,
          undefined,
          undefined,
          sender,
        ),
      );
      const response = continuation === undefined ? admitted : await continuation();
      // A typed answer to the agent's question is not a person's message; a message the question
      // did not take is, decided now.
      if (mayAnswer && !this.answers.has(request)) this.interrupt();
      return response;
    } finally {
      this.commandsInFlight -= 1;
      // A turn that did not start, a refused prompt or an ended context selection may free the queue or the writer.
      if (!dequeued) this.afterSettle();
    }
  }

  private async admit<T>(operation: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.admission;
    this.admission = next;
    this.admitted += 1;
    try {
      await previous;
      return await operation();
    } finally {
      this.admitted -= 1;
      release();
    }
  }

  /**
   * `pending-apply`: the live child launched before the latest configuration save; it keeps
   * running on its launch configuration until Apply restarts it.
   */
  configurationState(): HelmConfigurationState {
    const active = this.run !== undefined && this.run.exit === undefined && !this.run.stopRequested;
    const stale =
      active &&
      this.options.configurationRevision !== undefined &&
      this.options.configurationRevision() !== this.startedRevision;
    const status =
      this.configurationStatus ?? (active ? (stale ? "pending-apply" : "running") : "stopped");
    return Object.freeze({
      status,
      ...(active && this.state.session !== null
        ? { sessionId: this.state.session.id }
        : this.exactResumeTarget !== undefined
          ? { sessionId: this.exactResumeTarget.id }
          : {}),
      ...(active && this.state.contextReady && this.state.model !== null
        ? {
            model: { provider: this.state.model.provider, id: this.state.model.id },
            thinkingLevel: this.state.model.thinking,
          }
        : {}),
    });
  }

  /** Restart this live child on its exact persisted conversation under the saved configuration. */
  async applyConfiguration(precondition?: () => Promise<void>): Promise<HelmConfigurationState> {
    // The child and its configuration change under a window: it drops, and no round starts.
    this.interrupt();
    return this.admit(async () => {
      await precondition?.();
      if (this.closed) throw this.closing();
      const live =
        this.ownAttachmentId === undefined
          ? null
          : this.options.attachment.liveAttachment(this.ownAttachmentId);
      const run = this.run;
      if (
        run !== undefined &&
        run.exit === undefined &&
        !run.stopRequested &&
        live !== run.grant.attachmentId
      )
        throw helmCommandRefused(
          "transition-busy",
          "start",
          "browser no longer owns the agent attachment",
        );
      if (run === undefined || run.exit !== undefined || run.stopRequested) {
        // Nothing runs: the next start launches under the saved configuration anyway.
        if (this.exactResumeTarget === undefined) return this.configurationState();
      } else {
        if (!(await this.settled(run)))
          throw helmCommandRefused("transition-busy", "start", "Pi has pending conversation work");
        const id = this.state.session?.id;
        const rows = await this.listOwnSessions();
        const matches = rows.filter((row) => row.id === id);
        if (matches.length !== 1 || !isAbsolute(matches[0]!.path))
          throw helmCommandRefused(
            "session-not-found",
            "start",
            "current conversation is not persisted uniquely",
          );
        this.exactResumeTarget = this.exactTarget(matches[0]!);
      }
      const target = this.exactResumeTarget!;
      this.configurationStatus = "applying";
      try {
        if (run !== undefined && run.exit === undefined) await this.stop();
        if (this.closed) throw this.closing();
        const rows = await this.listOwnSessions();
        if (rows.filter((row) => row.id === target.id && row.path === target.path).length !== 1)
          throw helmCommandRefused(
            "session-not-found",
            "start",
            "saved conversation changed during Apply",
          );
        const started = await this.ensureStarted(target);
        if (!started.ok) throw started.diagnostic;
        if (this.state.session?.id !== target.id || target.draftKey !== this.state.session.id)
          throw helmCommandRefused(
            "hydration-failed",
            "start",
            "Pi resumed a different conversation",
          );
        this.exactResumeTarget = undefined;
        this.configurationStatus = undefined;
        return this.configurationState();
      } catch {
        this.configurationStatus = "repair-required";
        if (this.run !== undefined && this.run.exit === undefined) await this.stop();
        throw helmCommandRefused(
          "hydration-failed",
          "start",
          "helm configuration could not be applied; the saved conversation is recoverable",
        );
      }
    });
  }

  /**
   * `defer` (admitted callers only): a prompt needing context selection hands its
   * continuation to the caller, which runs it after admission is released; the response returned
   * here is then discarded.
   */
  /**
   * `classifierRouted`: the caller resolved the classifier route; `"handoff"` is a handoff packet's prompt,
   * and `"draft-only-handoff"` one whose turn is also held draft-only.
   */
  /**
   * `send`: an application API send (direct or host-queued) run as a routed prompt; its context
   * token is taken after start, and a `cancel` since its arrival refuses it before Pi or the classifier.
   */
  /**
   * `page`: page context this message already carries, received earlier (a queued send, a classifier
   * handoff, a prompt after context selection); a browser message's own `pageContext` is received
   * here, once, before it is routed to Pi or the classifier.
   */
  /**
   * `automatic`: an automatic continuation's `/karst-continuation` prompt (`startRound`). It alone
   * passes that command's reserved refusal; it skips the classifier route and a run's reply, and is
   * refused once stale immediately before its offer is made.
   */
  /**
   * `sentBy`: who sent this message (a send's ticket carries its own); none for a generation
   * run's prompt. See {@link sender}.
   */
  private async commandAdmitted(
    request: HelmCommandRequestV1,
    classifierRouted: boolean | "handoff" | "draft-only-handoff" = false,
    defer?: (continuation: () => Promise<HelmCommandResponseV1>) => void,
    send?: SendTicket,
    page?: HostPageContextV1,
    automatic?: RoundDispatch,
    sentBy?: AppSenderV1,
  ): Promise<HelmCommandResponseV1> {
    const { id, command } = request;
    let received = page ?? send?.page;
    const from = sentBy ?? send?.sender;
    /** A classifier route's message with application nodes, which skips the classifier and runs Pi draft-only. */
    let draftOnly = false;
    try {
      // Abort and Stop cancel a running classifier turn; Abort still reaches Pi, where it is harmless.
      if (command.type === "abort") {
        this.abortQuestions();
        void this.cancelClassifierTurn();
      }
      if (command.type === "classifier_answer" && this.classifierAnswerTaken(command.turnId)) {
        return this.refuse(
          id,
          classifierAnswerRefused(
            "stale-turn",
            command.turnId,
            "the question already has an answer",
          ),
        );
      }
      if (
        !classifierRouted &&
        this.classifierClaimed() &&
        CLASSIFIER_BUSY_COMMANDS.has(command.type)
      ) {
        return this.refuse(id, classifierTurnBusy(command.type));
      }
      const refusedByPolicy = this.policyRefusal(command.type);
      if (refusedByPolicy !== undefined) return this.refuse(id, refusedByPolicy);
      // Application nodes (Helm's Projection tab) and references other than an element's ride a
      // prompt, steer, follow_up or send in any conversation, an application chat's included. They
      // cannot answer an open classifier question: the message's form values, or a send that would
      // reply to a waiting run, are not a turn that reaches Pi. Refused before anything is received
      // or started.
      const messageCommand =
        command.type === "prompt" ||
        command.type === "steer" ||
        command.type === "follow_up" ||
        command.type === "send";
      const attached = messageCommand ? attachedOf(command) : {};
      // Images and files ride `prompt`, `steer` and `follow_up` of a Helm chat only (`send` takes
      // none); what refuses them on arrival refuses before anything is received or started.
      const attachments = attachmentsOf(command);
      if (
        hasAttachments(attachments) &&
        (command.type === "prompt" || command.type === "steer" || command.type === "follow_up")
      ) {
        const refused = this.attachmentsRefusal(command);
        if (refused !== undefined) return this.refuse(id, refused);
      }
      const forPi = attachedForPi(attached, attachments);
      if (forPi !== null && (command.type === "prompt" || command.type === "send")) {
        const answering =
          command.classifierForm?.turnId ?? (!classifierRouted ? this.runWait?.turnId : undefined);
        if (answering !== undefined) {
          return this.refuse(
            id,
            forPi === "nodes"
              ? classifierAnswerRefused(
                  "application-nodes-question",
                  answering,
                  "a message with application nodes does not answer a classifier question: answer it first, or remove the nodes",
                )
              : forPi === "references"
                ? classifierAnswerRefused(
                    "references-question",
                    answering,
                    "a message with file, component or route chips does not answer a classifier question: answer it first, or remove the chips",
                  )
                : classifierAnswerRefused(
                    "attachments-question",
                    answering,
                    "a message with attachments does not answer a classifier question: answer it first, or remove the attachments",
                  ),
          );
        }
      }
      if (command.type === "send") {
        let ticket: SendTicket = send ?? { dequeued: false, generation: this.cancelGeneration };
        // A send's own page context is received once, on arrival: the
        // routed turn, the run's reply, the host queue and a joined Pi turn all carry the receipt.
        if (command.pageContext !== undefined && ticket.page === undefined) {
          const receipt = await this.receivePageContext(id, command.type, command.pageContext);
          if (!("snapshotId" in receipt)) return receipt;
          ticket = { ...ticket, page: receipt };
        }
        // Steer and Follow-up join only a Pi chat turn running now; with
        // none to join, or with form values (a routed turn's), the message is a routed send.
        if (
          command.whileRunning !== undefined &&
          command.classifierForm === undefined &&
          this.joinableTurn()
        ) {
          return await this.joinTurn(
            request,
            command.whileRunning,
            command.message,
            attached,
            ticket,
          );
        }
        // A routed send is decided on arrival, so a refused one never joins the host queue.
        if (forPi !== null) {
          const decision = await this.chatClassifierRoute(id);
          if (!("kind" in decision)) return decision;
          if (decision.kind === "classifier" && decision.route === "classifier-only")
            return this.refuse(id, attachedOnClassifierOnly(forPi));
        }
        return await this.sendAdmitted(
          request,
          command.message,
          command.classifierForm,
          attached,
          ticket,
          defer,
        );
      }
      // A child is one conversation for its whole life: a fork is a new conversation, created by
      // the conversation set (`startFork`), never a transition of this child.
      if (command.type === "fork") {
        return this.refuse(
          id,
          this.boundProgram() !== undefined
            ? unsupportedConversationCommand("fork", "program")
            : helmCommandRefused(
                "not-allowlisted",
                command.type,
                "a fork is created through the conversation collection",
              ),
        );
      }
      const requiresContext =
        send === undefined &&
        (CONTEXT_COMMANDS.has(command.type) ||
          (command.type === "source_list" &&
            (command.request.view ?? this.options.sourceView ?? "accepted") === "draft"));
      if (
        requiresContext &&
        (request.expectedContextToken === undefined ||
          request.expectedContextToken !== this.state.contextToken ||
          !this.state.contextReady)
      ) {
        return this.refuse(
          id,
          helmCommandRefused(
            "context-stale",
            command.type,
            "conversation changed; refresh before retrying",
          ),
        );
      }
      if (command.type === "start") {
        if (
          this.configurationStatus === "applying" ||
          this.configurationStatus === "repair-required"
        )
          return this.refuse(
            id,
            helmCommandRefused("transition-busy", "start", "apply Helm configuration first"),
          );
        const started = await this.ensureStarted();
        return started.ok
          ? { id, ok: true, command: "start" }
          : this.refuse(id, started.diagnostic);
      }
      if (command.type === "stop") {
        this.abortQuestions();
        this.clearHostQueue();
        await this.stop();
        return { id, ok: true, command: "stop" };
      }
      if (command.type === "dismiss_editor_request") {
        if (this.state.editorRequest?.id !== command.id)
          return this.refuse(
            id,
            helmCommandRefused("malformed", command.type, "editor request is no longer pending"),
          );
        this.action({ type: "editor-text-dismissed", requestId: command.id });
        return { id, ok: true, command: command.type };
      }
      if (command.type === "classifier_route")
        return await this.classifierRouteCommand(id, command.route);
      if (command.type === "classifier_answer")
        return await this.classifierAnswer(id, command.turnId, command.answer);
      if (command.type === "catalog_components") {
        const components = this.options.catalogComponents;
        if (components === undefined)
          return this.refuse(
            id,
            helmCommandRefused("not-allowlisted", command.type, "this project serves no catalog"),
          );
        return {
          id,
          ok: true,
          command: command.type,
          data: components() as unknown as JsonValue,
        };
      }
      if (command.type === "source_list") {
        if (this.options.listSource === undefined)
          return this.refuse(
            id,
            helmCommandRefused(
              "not-allowlisted",
              command.type,
              "this project has no source_list observer",
            ),
          );
        const run = this.run;
        const sessionId =
          run !== undefined && run.exit === undefined && !run.stopRequested
            ? this.state.session?.id
            : undefined;
        const view = command.request.view ?? this.options.sourceView ?? "accepted";
        if (view === "draft" && (this.options.sourceView !== "draft" || sessionId === undefined)) {
          return this.refuse(
            id,
            this.options.sourceView === "draft"
              ? this.notRunning()
              : helmCommandRefused(
                  "malformed",
                  command.type,
                  "this project has no draft source view",
                ),
          );
        }
        return {
          id,
          ok: true,
          command: command.type,
          data: await this.options.listSource({ ...command.request, view }, sessionId),
        };
      }
      if (command.type === "confirm_operation") {
        if (this.options.confirmOperation === undefined)
          return this.refuse(
            id,
            helmCommandRefused(
              "not-allowlisted",
              command.type,
              "this project has no person confirmation path",
            ),
          );
        let choices: typeof command.choices;
        try {
          choices =
            command.choices === undefined
              ? undefined
              : parseHistoryShapeMisfitChoicesV1(command.choices);
        } catch (error) {
          return this.refuse(
            id,
            helmCommandRefused(
              "malformed",
              command.type,
              `choices are invalid: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
        }
        let renames: typeof command.renames;
        try {
          renames =
            command.renames === undefined
              ? undefined
              : parseHistoryShapeRenameAnswersV1(command.renames);
        } catch (error) {
          return this.refuse(
            id,
            helmCommandRefused(
              "malformed",
              command.type,
              `renames are invalid: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
        }
        return {
          id,
          ok: true,
          command: command.type,
          data: (await this.options.confirmOperation(
            command.operationId,
            choices,
            renames,
          )) as unknown as JsonValue,
        };
      }
      if (command.type === "navigate_tree") return this.navigateTree(id, command.entryId);
      if (command.type === "retry") return await this.retryTurn(id);
      // The gateway admits only allowlisted commands; an in-process caller is held to the same rule.
      if (!isHelmPiCommand(command) || !PI_COMMAND_TYPES.has(command.type)) {
        return this.refuse(
          id,
          helmCommandRefused(
            "not-allowlisted",
            typeof (command as { type?: unknown }).type === "string"
              ? (command as { type: string }).type
              : null,
            "only allowlisted Pi RPC commands reach Pi",
          ),
        );
      }
      // Pi runs a leading extension command before anything else; a caller (chat, an app's
      // `generate`, a classifier handoff packet) must never append a forged classifier record.
      if (command.type === "prompt" || command.type === "steer" || command.type === "follow_up") {
        const reservedRecord = SERVICE_COMMANDS.find((name) =>
          command.message.trimStart().startsWith(name),
        );
        const round =
          automatic !== undefined &&
          command.type === "prompt" &&
          reservedRecord === CONTINUATION_COMMAND;
        if (reservedRecord !== undefined && !round) {
          return this.refuse(
            id,
            helmCommandRefused(
              "not-allowlisted",
              command.type,
              `${reservedRecord} is reserved for the service`,
            ),
          );
        }
      }
      if (command.type === "prompt") {
        if (
          this.configurationStatus === "applying" ||
          this.configurationStatus === "repair-required"
        )
          return this.refuse(
            id,
            helmCommandRefused("transition-busy", "prompt", "apply Helm configuration first"),
          );
        const reserved = /^\/karst-tree(?:\s+(.+))?$/u.exec(command.message.trim());
        // A run waiting on its classifier question still owns the conversation: tree navigation is not a reply.
        if (reserved !== null && !classifierRouted && this.runWait !== undefined) {
          return this.refuse(
            id,
            programGenerationBusy(this.boundProgram()!, this.runWait.runId, "prompt"),
          );
        }
        const reservedRefusal = reserved === null ? undefined : this.policyRefusal("navigate_tree");
        if (reservedRefusal !== undefined) return this.refuse(id, reservedRefusal);
        if (reserved !== null) {
          const entryId = reserved[1]?.trim();
          if (entryId === undefined || !/^[^\s]{1,256}$/u.test(entryId))
            return this.refuse(
              id,
              helmCommandRefused("malformed", command.type, "tree entry id is required"),
            );
          return this.navigateTree(id, entryId, "prompt");
        }
        // A message's form values must fit the open form; a refusal starts nothing.
        const unfit = this.classifierFormRefusal(command.classifierForm);
        if (unfit !== undefined) return this.refuse(id, unfit);
        // From a round's command until it settles Pi counts the run active and refuses a prompt,
        // while the panel may not show the round yet. Before `agent_start` the person's prompt waits
        // on the round's offer, then joins it as a steer, or runs as the prompt it was when the
        // round never started; after it, it joins the round as a steer at once.
        const gap =
          !classifierRouted &&
          automatic === undefined &&
          send === undefined &&
          command.classifierForm === undefined
            ? this.roundOffer()
            : undefined;
        if (gap !== undefined && defer !== undefined) {
          const held = request;
          const halt = this.haltGeneration;
          defer(() => this.heldPrompt(held, gap, halt, from));
          return { id, ok: true, command: "prompt" };
        }
        if (command.pageContext !== undefined) {
          const receipt = await this.receivePageContext(id, command.type, command.pageContext);
          if (!("snapshotId" in receipt)) return receipt;
          received = receipt;
        }
        // A panel prompt to a run waiting on its classifier question is the run's reply. The session
        // set let it past the run-busy check only while the run waited: once another reply won,
        // it starts nothing.
        if (!classifierRouted && automatic === undefined && this.runWait !== undefined) {
          this.runWait.deliver({
            kind: "reply",
            message: command.message,
            ...(command.classifierForm === undefined
              ? {}
              : { classifierForm: command.classifierForm }),
            origin: "panel",
            ...(received === undefined ? {} : { page: received }),
            ...(command.references === undefined ? {} : { references: command.references }),
          });
          return { id, ok: true, command: "prompt" };
        }
        // A viewer's turn claims the program before anything starts; a run authoring claimed
        // refuses it KST_PROGRAM_GENERATION_REFUSED. A routed prompt (a run's, or a handoff's) is its turn's own.
        if (!classifierRouted) {
          const refused = await this.claimProgram("prompt");
          if (refused !== undefined) return this.refuse(id, refused.busy);
        }
        // Route, then key, then target; a refusal sends nothing to the classifier or Pi.
        let classifier: Extract<ClassifierRouteDecision, { kind: "classifier" }> | undefined;
        if (!classifierRouted && automatic === undefined) {
          const decision = await this.chatClassifierRoute(id);
          if (!("kind" in decision)) return decision;
          if (decision.kind === "refused") {
            return this.refuse(id, classifierRouteRefusal(decision));
          }
          if (decision.kind === "classifier") {
            if (this.options.classifier?.controller === undefined) {
              return this.refuse(
                id,
                classifierRouteRefused(
                  "controller-unavailable",
                  "this service has no classifier controller",
                ),
              );
            }
            classifier = decision;
          }
        }
        // The classifier never sees application nodes or references other than an element's and may
        // end its turn without handing off, so a message carrying them skips it. Pi then runs under
        // the draft-only hold a classifier handoff runs under, so the route's authority is
        // unchanged; the classifier-only route has no Pi turn to take them. Decided here, before
        // anything starts.
        if (classifier !== undefined && forPi !== null) {
          if (classifier.route === "classifier-only")
            return this.refuse(id, attachedOnClassifierOnly(forPi));
          classifier = undefined;
          draftOnly = true;
        }
        // A changed policy or instructions apply from this turn. A round does not restart Pi (the
        // restart's end would make it stale): its last check below refuses it instead.
        const before = this.state;
        const refreshed =
          classifierRouted || automatic !== undefined ? undefined : await this.refreshPolicy();
        if (refreshed !== undefined) return this.refuse(id, refreshed);
        // A classifier route starts Pi too: the turn is recorded in Pi's session.
        const started = await this.ensureStarted();
        if (!started.ok) return this.refuse(id, started.diagnostic);
        if (send !== undefined)
          request = {
            ...request,
            ...(this.state.contextToken === null
              ? {}
              : { expectedContextToken: this.state.contextToken }),
          };
        // A start, or a restart for a changed policy, that shows the view the panel saw keeps its context.
        else request = sameContextRequest(request, before, this.state, this.conversationId()!);
        if (request.expectedContextToken !== this.state.contextToken)
          return this.refuse(
            id,
            helmCommandRefused(
              "context-stale",
              command.type,
              "conversation changed during startup",
            ),
          );
        // A model that cannot see and the conversation image cap refuse here, before the writer
        // hold, a classifier turn or context selection, so a refused image spends no helper call.
        if ((command.images?.length ?? 0) > 0) {
          const imageRun = this.run;
          if (imageRun === undefined) return this.refuse(id, this.notRunning());
          const refused = await this.imageRefusal(imageRun, "prompt", command.images!);
          if (refused !== undefined) return this.refuse(id, refused);
        }
        // The latest message's sender decides the turn's question placements; a routed prompt
        // (a classifier handoff or answer) keeps the origin of the prompt it continues.
        if (!classifierRouted)
          this.origin = send !== undefined && send.panel !== true ? "app" : "panel";
        // The turn this prompt starts is its sender's, and nobody's when a generation run sends it.
        // A classifier handoff continues its prompt's turn, a continuation round takes the settled
        // turn's with its offer, and a prompt that joins a running turn changes only its switch.
        if (automatic === undefined && typeof classifierRouted === "boolean") {
          if (this.piTurnActive()) this.joinSender(from);
          else this.sender = from;
        }
        // Every conversation's turn whose grant admits the project target holds the agent writer
        // until it settles; a generation run holds it for the run.
        const held = classifierRouted === true ? undefined : await this.holdWriter("turn");
        if (held !== undefined) return this.refuse(id, held);
        // Last check before Pi or the classifier: a cancel during the start, the instructions restart or the
        // writer hold's entry overtook this send.
        if (send !== undefined && send.generation !== this.cancelGeneration)
          return this.refuse(id, conversationSendCancelled());
        // A dequeued send leaves the stored queue once its turn owns it: the classifier turn, the
        // context selection, or Pi's run marker below. A crash before then restores it.
        if (classifier !== undefined) {
          if (send?.dequeued === true) this.releaseDequeued();
          return this.startChatClassifierTurn(
            id,
            "prompt",
            command.message,
            classifier,
            undefined,
            command.classifierForm,
            received,
            command.references,
          );
        }
        // A prompt reaching Pi from chat (route `agent`, or `classifier-then-agent` without a program target)
        // may carry selected context; a handoff packet or a generation run's prompt (`classifierRouted`)
        // never does, nor do steer and follow-up. Selection runs after admission is released.
        if (!classifierRouted && automatic === undefined && !draftOnly && defer !== undefined) {
          const claim = await this.claimContextSelection(command.message);
          if (claim !== undefined) {
            if (send?.dequeued === true) this.releaseDequeued();
            const message = command.message;
            const carried = received;
            defer(() => this.promptWithContext(request, message, claim, carried, from));
            return { id, ok: true, command: "prompt" };
          }
        }
      }
      const run = this.run;
      if (run === undefined || run.exit !== undefined || run.stopRequested)
        return this.refuse(id, this.notRunning());
      let promptOffer: PromptOffer | undefined;
      // A prompt that starts a turn records the latest revision; one Pi queues behind a running
      // turn does not, as that turn may still save revisions before it. A round is no message.
      const recordsRevision =
        command.type === "prompt" && automatic === undefined && !this.piTurnActive();
      if (command.type === "prompt") {
        const sessionId = this.state.session?.id;
        if (sessionId === undefined)
          return this.refuse(
            id,
            helmCommandRefused(
              "hydration-failed",
              "prompt",
              "Pi conversation identity is unavailable",
            ),
          );
        // A model needing Node networking the runtime lacks (a subscription default or login saved
        // where it had it) would fail inside Pi uncoded; nothing is sent.
        const model = this.state.model;
        if (model !== null) {
          const refusal = await this.egressRefusal(model.provider, model.id, model.api);
          if (refusal !== undefined) return this.refuse(id, refusal);
        }
        // A round's last check, after its last await: a person's command or a Stop since the
        // round was decided refuses it, so nothing starts.
        if (automatic !== undefined && this.roundStale(automatic))
          return this.refuse(
            id,
            helmCommandRefused(
              "transition-busy",
              "prompt",
              "the automatic continuation was overtaken before it started",
            ),
          );
        // A changed policy or instructions end the chain; the person's next turn applies them.
        if (automatic !== undefined && this.policyChanged()) {
          automatic.policyChanged = true;
          return this.refuse(
            id,
            helmCommandRefused(
              "transition-busy",
              "prompt",
              "the chat's instructions or policy changed before the automatic continuation",
            ),
          );
        }
        let draftOnlyBegun: Promise<void> | undefined;
        try {
          this.inheritRunMarker(run, sessionId);
          this.options.runMarkers?.markActive(sessionId);
          if (send?.dequeued === true) this.releaseDequeued();
          promptOffer =
            automatic === undefined
              ? { sessionId, started: false }
              : {
                  sessionId,
                  started: false,
                  round: { continuation: automatic.continuation, held: [], timer: undefined },
                };
          run.promptOffers.push(promptOffer);
          if (automatic !== undefined) {
            automatic.offer = promptOffer;
            automatic.ack = this.recordAcknowledgement(run, automatic.token);
            // The round continues the settled turn, in its sender's tab.
            this.sender = automatic.sender;
          }
          // A draft-only handoff packet's turn holds the draft-only mode; another turn's start ends it. So
          // does a classifier route's message that carries application nodes and skipped the classifier.
          if (classifierRouted === "draft-only-handoff" || draftOnly)
            draftOnlyBegun = this.holdDraftOnly(run, promptOffer, sessionId);
        } catch (error) {
          return this.refuse(id, this.systemDiagnostic(error));
        }
        // The mode holds in authoring before the packet reaches Pi (and so before its tool calls).
        if (draftOnlyBegun !== undefined) {
          try {
            await draftOnlyBegun;
          } catch (error) {
            this.endDraftOnly();
            this.retireRefusedPrompt(run, promptOffer);
            return this.refuse(id, this.systemDiagnostic(error));
          }
        }
      }
      if (command.type === "set_session_name") {
        if (!(await this.settled(run)))
          return this.refuse(
            id,
            helmCommandRefused("transition-busy", command.type, "Pi has pending conversation work"),
          );
        // A rename wins over a plan title or a title call in flight, and a renamed chat asks for none.
        this.titleAsked = true;
        this.titleFromPlan = false;
        this.titleCall?.abort();
        const renamed = await this.send(run, command);
        if (renamed.kind === "exited") return this.refuse(id, this.notRunning());
        if (!renamed.response.success)
          return {
            id,
            ok: false,
            failure: { kind: "pi", command: command.type, error: bounded(renamed.response.error) },
          };
        const state = await this.send(run, { type: "get_state" });
        if (
          state.kind !== "response" ||
          !state.response.success ||
          decodePiSessionState(state.response.data).sessionName !== command.name
        ) {
          return this.refuse(
            id,
            helmCommandRefused(
              "hydration-failed",
              command.type,
              "Pi did not confirm the session name",
            ),
          );
        }
        return { id, ok: true, command: command.type };
      }
      if (command.type === "extension_ui_response") {
        // Pi silently ignores an unknown id. Claim a matching current-run request before any
        // awaited write, so two tabs cannot both receive a successful acknowledgement.
        const pending = run.dialogs.get(command.id);
        if (
          pending === undefined ||
          (pending.deadline !== undefined && Date.now() >= pending.deadline) ||
          !dialogAnswerMatches(pending.request, command)
        ) {
          return this.refuse(
            id,
            helmCommandRefused(
              "malformed",
              command.type,
              "dialog id, method, answer or selection is no longer valid",
            ),
          );
        }
        run.dialogs.delete(command.id);
        if (pending.timer !== undefined) clearTimeout(pending.timer);
        this.action({
          type: "dialog-resolved",
          requestId: command.id,
          outcome: "cancelled" in command ? "cancelled" : "answered",
        });
        if (!(await this.write(run, encodePiCommandLine(command, command.id)))) {
          return this.refuse(id, this.notRunning());
        }
        return { id, ok: true, command: command.type };
      }
      if (command.type === "abort" && !(await this.cancelRunDialogs(run)))
        return this.refuse(id, this.notRunning());
      if (command.type === "set_model") {
        const refusal = await this.modelChoiceRefusal(run, command.provider, command.modelId);
        if (refusal !== undefined) return this.refuse(id, refusal);
      }
      if ((command.type === "steer" || command.type === "follow_up") && this.state.model !== null) {
        const { provider, id: modelId, api } = this.state.model;
        const refusal = await this.egressRefusal(provider, modelId, api);
        if (refusal !== undefined) return this.refuse(id, refusal);
      }
      if ((command.type === "steer" || command.type === "follow_up") && attachments.images) {
        const refusal = await this.imageRefusal(run, command.type, attachments.images);
        if (refusal !== undefined) return this.refuse(id, refusal);
      }
      if (
        (command.type === "steer" || command.type === "follow_up") &&
        command.pageContext !== undefined
      ) {
        const receipt = await this.receivePageContext(id, command.type, command.pageContext);
        if (!("snapshotId" in receipt)) return receipt;
        received = receipt;
      }
      // The common dispatch boundary: every message reaching Pi takes its page summary here.
      // A prompt's form values are the service's; Pi never receives them.
      if (received !== undefined) {
        const unkept = await this.keepPageContext(run, received);
        if (unkept !== undefined) return this.refuse(id, unkept);
      }
      // Here too, every message reaching Pi has its files recorded and its attachments listed,
      // once; a chat question opened since arrival still refuses them.
      let listing: AttachmentListingV1 | undefined;
      if (hasAttachments(attachments)) {
        if (this.chatQuestionOpen()) return this.refuse(id, this.chatQuestionAttachmentRefusal());
        const kept = await this.keepAttachments(run, attachments);
        if (!("images" in kept)) return this.refuse(id, kept);
        listing = kept;
      }
      // A message joining the running turn makes its sender the turn's origin: an application
      // send joins through `joinTurn` with its ticket, a panel steer or follow-up without one.
      if ((command.type === "steer" || command.type === "follow_up") && this.chatQuestionOpen()) {
        // A question opened while the files' record was written: an answer carries text only.
        // The record stays unlisted, as a refused message's page record does.
        if (listing !== undefined) return this.refuse(id, this.chatQuestionAttachmentRefusal());
        const sender = send !== undefined && send.panel !== true ? "app" : "panel";
        // Pi takes steering only after a tool result, so a steer would wait behind the held call:
        // it answers the open chat question instead, `handled` as an extension command's reply is.
        if (await this.replyToChatQuestion(piMessage(command, received), sender, request)) {
          this.joinSender(from);
          return { id, ok: true, command: command.type, data: { disposition: "handled" } };
        }
        // No question took it; a cancel during the request overtook a joining send.
        if (send !== undefined && send.generation !== this.cancelGeneration)
          return this.refuse(id, conversationSendCancelled());
      }
      if (command.type === "steer" || command.type === "follow_up") {
        // The session set let it past a generation run only to answer the question, which
        // another tab answered first: it does not reach Pi mid-run. A viewer's own turn holds the
        // claim already.
        const refused = await this.claimProgram(command.type);
        if (refused !== undefined) return this.refuse(id, refused.busy);
      }
      const origin = this.origin;
      if (command.type === "steer" || command.type === "follow_up") {
        const sender = send !== undefined && send.panel !== true ? "app" : "panel";
        this.origin = sender;
        // One that finds no Pi turn is the first message of the turn it starts; one that joins a
        // turn leaves the turn its first sender, also when it comes from another tab, and changes
        // only its switch.
        if (this.piTurnActive()) this.joinSender(from);
        else this.sender = from;
      }
      if (recordsRevision) await this.recordRevision(run);
      const forwarded = piCommand(command, received, listing);
      // Forwarded images count toward the conversation cap until Pi writes their message to its
      // tree, from before the write: Pi's `message_end` can be read before its reply.
      const pending =
        attachments.images !== undefined &&
        this.state.session !== null &&
        (forwarded.type === "prompt" ||
          forwarded.type === "steer" ||
          forwarded.type === "follow_up")
          ? run.pendingImages.forwarded({
              sessionId: this.state.session.id,
              message: forwarded.message,
              ...imageTotalsOf(attachments.images),
            })
          : undefined;
      const outcome = await this.send(run, forwarded);
      // Only Pi's own refusal withdraws them; a timeout or a reply that names no command may
      // follow a message Pi took, so they stay counted, which errs safe.
      if (pending !== undefined && outcome.kind === "response") {
        if (outcome.response.success) run.pendingImages.accepted(pending);
        else if (outcome.correlated) run.pendingImages.withdrawn(pending);
      }
      if (outcome.kind === "exited") return this.refuse(id, run.endDiagnostic ?? this.notRunning());
      const response = outcome.response;
      if (response.success && command.type === "clear_queue") this.queueCleared(run);
      if (!response.success && (command.type === "steer" || command.type === "follow_up"))
        this.origin = origin;
      if (!response.success) {
        // A decoded response with the exact RPC id proves Pi did not accept this prompt.
        // Id-less, malformed, or oversized responses do not prove that; keep their marker. A
        // round's kept offer waits on its acknowledgement instead (`startRound`).
        if (promptOffer !== undefined && outcome.correlated)
          this.retireRefusedPrompt(run, promptOffer);
        else if (automatic !== undefined && promptOffer !== undefined) automatic.unproven = true;
        if (
          automatic === undefined &&
          (command.type === "prompt" || command.type === "steer" || command.type === "follow_up")
        )
          await this.recordFailedMessage(run, command.type, command.message, response.error);
        return {
          id,
          ok: false,
          failure: { kind: "pi", command: command.type, error: bounded(response.error) },
        };
      }
      if (command.type === "set_model" || command.type === "set_thinking_level") {
        const state = await this.send(run, { type: "get_state" });
        if (state.kind === "exited") return this.refuse(id, run.endDiagnostic ?? this.notRunning());
        if (!state.response.success)
          return {
            id,
            ok: false,
            failure: { kind: "pi", command: command.type, error: bounded(state.response.error) },
          };
        let selected;
        try {
          selected = decodePiSessionState(state.response.data);
        } catch {
          return {
            id,
            ok: false,
            failure: {
              kind: "pi",
              command: command.type,
              error: "Pi returned malformed model state",
            },
          };
        }
        if (
          command.type === "set_model" &&
          (selected.model?.provider !== command.provider || selected.model.id !== command.modelId)
        ) {
          return {
            id,
            ok: false,
            failure: {
              kind: "pi",
              command: command.type,
              error: "Pi did not select the requested model",
            },
          };
        }
        if (command.type === "set_thinking_level" && selected.thinkingLevel !== command.level) {
          return {
            id,
            ok: false,
            failure: {
              kind: "pi",
              command: command.type,
              error: "Pi did not select the requested thinking level",
            },
          };
        }
        // Another model has another window and compaction point, and may not see the chat's images.
        if (command.type === "set_model") {
          void this.refreshContextUsage(run);
          this.warnUnseenImages(state.response.data);
        }
      }
      if (command.type === "get_tree") {
        const tree = decodePiTreeData(response.data);
        if (this.state.session !== null)
          this.action({ type: "tree-updated", sessionId: this.state.session.id, tree });
      }
      return {
        id,
        ok: true,
        command: command.type,
        ...(response.data === undefined &&
        command.type !== "get_state" &&
        command.type !== "get_available_models" &&
        command.type !== "set_model"
          ? {}
          : { data: browserCommandData(command.type, response.data, this.admittingPolicy()) }),
      };
    } catch (error) {
      return this.refuse(id, this.systemDiagnostic(error));
    }
  }

  private async settled(run: PiRun): Promise<boolean> {
    if (
      this.classifierClaimed() ||
      this.state.connection !== "idle" ||
      !this.state.contextReady ||
      this.state.pendingUi.length > 0 ||
      run.dialogs.size > 0 ||
      workPending(run) ||
      this.state.editorRequest !== null ||
      this.state.queue.steering.length > 0 ||
      this.state.queue.followUp.length > 0
    )
      return false;
    const reply = await this.send(run, { type: "get_state" });
    if (reply.kind !== "response" || !reply.response.success) return false;
    try {
      const state = decodePiSessionState(reply.response.data);
      return (
        !state.isStreaming &&
        !state.isCompacting &&
        state.sessionId === this.state.session?.id &&
        run.exit === undefined &&
        !run.stopRequested
      );
    } catch {
      return false;
    }
  }

  /** KST_HELM_SETTINGS_FAILED `guest-network-unavailable` when a turn on this model needs Node networking the runtime lacks. */
  private async egressRefusal(
    provider: string,
    modelId: string,
    api?: unknown,
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    const policy = this.launch.providerPolicy;
    const { authPath } = helmConfigurationPaths(this.options.project.root, this.launch.ambientEnv);
    if (
      !(typeof api === "string" && modelNeedsMissingEgress(policy, { provider, api })) &&
      !(await modelNeedsNodeEgress(policy, provider, authPath))
    )
      return undefined;
    return helmSettingsFailed(
      "guest-network-unavailable",
      `${provider}/${modelId} needs the guest network ` +
        "(a subscription-only provider, its saved subscription login, or an Anthropic-format OpenRouter or Karst model), which this runtime does not have; " +
        "choose another model or log in with an API key",
    );
  }

  /** The launch's policy as it admits models now: `karst-replay`'s only while a replay is served. */
  private admittingPolicy(): HelmProviderPolicy | undefined {
    return this.launch.replayServed?.() === false
      ? this.policyWithoutReplay
      : this.launch.providerPolicy;
  }

  /** A browser `set_model` is held to the model policy Settings applies, so no later turn runs on a refused model. */
  private async modelChoiceRefusal(
    run: PiRun,
    provider: string,
    modelId: string,
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    const policy = this.admittingPolicy();
    if (policy === undefined) return this.egressRefusal(provider, modelId);
    const available = await this.send(run, { type: "get_available_models" });
    if (available.kind === "exited") return run.endDiagnostic ?? this.notRunning();
    if (
      !available.response.success ||
      !plainRecord(available.response.data) ||
      !Array.isArray(available.response.data.models)
    ) {
      return helmCommandRefused(
        "hydration-failed",
        "set_model",
        "Pi's model catalog could not be read",
      );
    }
    const item: unknown = available.response.data.models.find(
      (entry) => plainRecord(entry) && entry.provider === provider && entry.id === modelId,
    );
    // An Anthropic-format OpenRouter or Karst model needs the relay, as Settings says.
    const egress = await this.egressRefusal(
      provider,
      modelId,
      plainRecord(item) ? item.api : undefined,
    );
    if (egress !== undefined) return egress;
    return sessionAdmitsModel(policy, item)
      ? undefined
      : helmSettingsFailed("invalid-input", `${provider}/${modelId} is not offered here`);
  }

  private async navigateTree(
    id: string,
    entryId: string,
    resultCommand: "navigate_tree" | "prompt" = "navigate_tree",
  ): Promise<HelmCommandResponseV1> {
    const run = this.run;
    if (run === undefined || run.exit !== undefined || run.stopRequested)
      return this.refuse(id, this.notRunning());
    if (!(await this.settled(run)))
      return this.refuse(
        id,
        helmCommandRefused("transition-busy", resultCommand, "Pi has pending conversation work"),
      );
    const current = await this.send(run, { type: "get_tree" });
    if (current.kind !== "response" || !current.response.success)
      return this.refuse(
        id,
        helmCommandRefused("navigation-failed", resultCommand, "Pi tree could not be read"),
      );
    let tree: HelmTreeV1;
    try {
      tree = decodePiTreeData(current.response.data);
    } catch {
      return this.refuse(
        id,
        helmCommandRefused("navigation-failed", resultCommand, "Pi tree was malformed"),
      );
    }
    const entry = tree.entries.find((item) => item.id === entryId);
    if (entry === undefined)
      return this.refuse(
        id,
        helmCommandRefused("navigation-failed", resultCommand, "tree entry is no longer present"),
      );
    const expectedLeaf =
      entry.role === "user" || entry.type === "custom_message" ? entry.parentId : entry.id;
    const token = `nav-${String(++this.rpcCounter)}`;
    let resolveOutcome!: (outcome: NavigationOutcome) => void;
    const acknowledgement = new Promise<NavigationOutcome>((resolve) => {
      resolveOutcome = resolve;
    });
    run.navigation.set(token, resolveOutcome);
    const timer = setTimeout(() => {
      if (run.navigation.delete(token))
        resolveOutcome({ status: "error", entryId, error: "outcome-timeout" });
    }, this.launch.responseTimeoutMs);
    timer.unref?.();
    const prompt = await this.send(run, {
      type: "prompt",
      message: `/karst-tree ${JSON.stringify({ token, entryId })}`,
    });
    if (prompt.kind !== "response" || !prompt.response.success) {
      clearTimeout(timer);
      run.navigation.delete(token);
      this.action({ type: "context-invalidated" });
      return this.refuse(
        id,
        helmCommandRefused("navigation-failed", resultCommand, "Pi did not accept tree navigation"),
      );
    }
    const outcome = await acknowledgement;
    clearTimeout(timer);
    if (
      outcome.status !== "ok" ||
      outcome.entryId !== entryId ||
      outcome.leafId !== expectedLeaf ||
      ((entry.role === "user" || entry.type === "custom_message") &&
        outcome.editorText === undefined)
    ) {
      this.action({ type: "context-invalidated" });
      return this.refuse(
        id,
        helmCommandRefused(
          "navigation-failed",
          resultCommand,
          "Pi did not acknowledge the selected tree entry",
        ),
      );
    }
    const after = await this.send(run, { type: "get_tree" });
    if (after.kind !== "response" || !after.response.success) {
      this.action({ type: "context-invalidated" });
      return this.refuse(
        id,
        helmCommandRefused("hydration-failed", resultCommand, "Pi tree could not be verified"),
      );
    }
    try {
      if (decodePiTreeData(after.response.data).leafId !== expectedLeaf)
        throw new Error("wrong leaf");
    } catch {
      this.action({ type: "context-invalidated" });
      return this.refuse(
        id,
        helmCommandRefused("hydration-failed", resultCommand, "Pi selected the wrong tree leaf"),
      );
    }
    const sessionId = this.state.session?.id;
    if (!(await this.hydrate(run, true, sessionId, outcome.editorText))) {
      return this.refuse(
        id,
        helmCommandRefused("hydration-failed", resultCommand, "Pi navigation hydration failed"),
      );
    }
    return {
      id,
      ok: true,
      command: resultCommand,
      data: { sessionId: this.state.session!.id, leafId: expectedLeaf },
    };
  }

  /**
   * Service shutdown: end Pi and remove its files. The runtime drains the attachment. Idempotent.
   * An in-flight start sees `closed` at its next step and ends any Pi it spawned at once, so the
   * wait below is bounded by the start's own bounded steps.
   */
  close(): Promise<void> {
    this.closePromise ??= (async () => {
      this.closed = true;
      this.abortNextSteps();
      this.titleCall?.abort();
      this.releaseWriter("turn");
      this.releaseWriter("run");
      this.releaseProgramClaim();
      this.classifierTurnState?.abort.abort();
      this.runWait?.deliver(null);
      this.unsubscribeActivity();
      if (this.run !== undefined) this.terminate(this.run, "shutdown");
      await this.startPromise?.catch(() => undefined);
      const run = this.run;
      if (run !== undefined) {
        this.terminate(run, "shutdown");
        await run.finalized;
      }
    })();
    return this.closePromise;
  }

  // -------------------------------------------------------------------------------------------
  // Snapshot and seq ring
  // -------------------------------------------------------------------------------------------

  private snapshot(): HelmSseRecordV1 {
    return Object.freeze({
      kind: "snapshot",
      incarnation: this.incarnation,
      seq: this.seq,
      state: this.state,
    });
  }

  /**
   * Apply one reducer input to the held state and relay it as exactly one record. A record the
   * exact wire codec refuses would end every browser stream that encodes it, so it is replaced by
   * a malformed-record notice before it changes any state.
   */
  private apply(input: HelmStateInput): void {
    const seq = this.seq + 1;
    let record = recordOf(input, this.incarnation, seq);
    let applied = input;
    try {
      ownHelmSseRecordV1(record);
    } catch {
      applied = {
        kind: "action",
        action: {
          type: "notice",
          notice: {
            kind: "unknown-pi-event",
            reason: "malformed",
            rawType:
              input.kind === "pi"
                ? input.event.type === "unknown"
                  ? input.event.rawType
                  : input.event.type
                : `action:${input.action.type}`,
          },
        },
      };
      record = recordOf(applied, this.incarnation, seq);
    }
    if (
      (applied.kind === "pi" && applied.event.type === "agent_start") ||
      (applied.kind === "action" &&
        (applied.action.type === "replace-conversation" ||
          (applied.action.type === "classifier-turn" && applied.action.turn !== null)))
    )
      this.abortNextSteps();
    this.state = reduceHelm(this.state, applied);
    if (applied.kind === "pi") this.titleChat(applied.event);
    this.seq = seq;
    this.ring.push(record);
    if (this.ring.length > HELM_SEQ_RING_SIZE)
      this.ring.splice(0, this.ring.length - HELM_SEQ_RING_SIZE);
    for (const sink of [...this.sinks]) {
      try {
        sink(record);
      } catch {
        // One browser stream cannot affect the session or another stream.
      }
    }
  }

  private action(action: HelmActionV1): void {
    this.apply({ kind: "action", action });
  }

  private notice(notice: HelmNotice): void {
    this.action({ type: "notice", notice });
  }

  // -------------------------------------------------------------------------------------------
  // Attachment view and activity
  // -------------------------------------------------------------------------------------------

  private syncAttachment(): void {
    // While our own attach is in flight the live lease may already be ours under an id we have
    // not been handed yet.
    if (this.attaching) return;
    const terminalHeld = this.options.attachment.terminalHeld?.();
    const live =
      this.ownAttachmentId === undefined
        ? terminalHeld === false
          ? null
          : this.options.attachment.liveAttachment()
        : this.options.attachment.liveAttachment(this.ownAttachmentId);
    const next: HelmAttachment =
      this.ownAttachmentId === undefined
        ? (terminalHeld ?? live !== null)
          ? "terminal-held"
          : "none"
        : live === null
          ? "none"
          : live === this.ownAttachmentId
            ? "browser"
            : "terminal-held";
    if (next !== this.state.attachment) this.action({ type: "attachment", attachment: next });
    if (
      next !== "browser" &&
      this.state.contextReady &&
      this.run !== undefined &&
      this.run.exit === undefined &&
      !this.run.stopRequested
    ) {
      this.action({ type: "context-invalidated" });
    }
  }

  private observeActivity(event: ProjectActivityEventV1): void {
    this.observePageActivity(event);
    // A service conversation's attach or detach (it names its conversation) changes no other
    // conversation's view; its own child syncs itself. Only a terminal attachment is shown.
    if (
      (event.kind === "agent-attached" || event.kind === "agent-detached") &&
      event.conversation !== undefined
    )
      return;
    const notice =
      this.options.conversation?.policy().activityNotices === true
        ? activityNotice(event)
        : undefined;
    if (notice !== undefined) this.notice(notice);
    if (event.kind === "agent-attached" || event.kind === "agent-detached") this.syncAttachment();
  }

  // -------------------------------------------------------------------------------------------
  // Start
  // -------------------------------------------------------------------------------------------

  private async ensureStarted(target?: ExactResumeTarget): Promise<StartOutcome> {
    for (;;) {
      if (this.startPromise !== undefined) return this.startPromise;
      const run = this.run;
      if (run === undefined) break;
      if (run.exit === undefined && !run.stopRequested) {
        if (this.state.contextReady) return { ok: true };
        if (this.state.connection !== "idle" || workPending(run)) {
          return {
            ok: false,
            diagnostic: helmCommandRefused(
              "transition-busy",
              "start",
              "Pi has pending conversation work",
            ),
          };
        }
        return (await this.hydrate(run, true))
          ? { ok: true }
          : {
              ok: false,
              diagnostic: helmCommandRefused(
                "hydration-failed",
                "start",
                "Pi context could not be recovered",
              ),
            };
      }
      // A previous child is still being finalized; its lease must be released before a new attach.
      await run.finalized;
    }
    if (this.closed) return { ok: false, diagnostic: this.closing() };
    const attempt: StartAttempt = { cancelled: false };
    this.startAttempt = attempt;
    this.startPromise = this.startOnce(attempt, target).finally(() => {
      this.startPromise = undefined;
      if (this.startAttempt === attempt) this.startAttempt = undefined;
    });
    return this.startPromise;
  }

  /** A start that `stop` or shutdown overtook: nothing is running for it to report. */
  private cancelledStart(attempt: StartAttempt): ProjectServiceDiagnosticError | undefined {
    if (this.closed) return this.closing();
    return attempt.cancelled
      ? helmSessionEnded(null, null, "stopped before Pi started")
      : undefined;
  }

  private async startOnce(
    attempt: StartAttempt,
    target?: ExactResumeTarget,
  ): Promise<StartOutcome> {
    const launch = this.launch;
    // Read before the launch configuration: a save during the start leaves this run stale.
    const revision = this.options.configurationRevision?.() ?? 0;
    const conversation = this.options.conversation;
    if (conversation === undefined)
      return {
        ok: false,
        diagnostic: this.systemDiagnostic(new TypeError("the idle session runs no conversation")),
      };
    const program = conversation.boundProgram;
    let selection;
    try {
      // Pi is the only Helm backend: a remembered Claude selection contributes nothing.
      selection =
        (await this.options.launchSelection?.()) ??
        rememberedProviderSelection(
          { harness: "pi" },
          await launch.preferences.read(this.options.project),
        );
      await launch.installPi?.();
    } catch (error) {
      return { ok: false, diagnostic: clientDiagnostic(error) ?? this.systemDiagnostic(error) };
    }
    const beforeAttach = this.cancelledStart(attempt);
    if (beforeAttach !== undefined) return { ok: false, diagnostic: beforeAttach };

    // The conversation this launch runs, resolved before the attach so its binding names it: a
    // program's through its link (minted and linked on its first start), any other by its id.
    if (target === undefined) {
      const unlaunched = this.unlaunched;
      this.unlaunched = false;
      try {
        target =
          program !== undefined
            ? await this.programTarget(program)
            : unlaunched
              ? { id: conversation.conversationId!, draftKey: conversation.conversationId! }
              : await this.storedTarget(conversation.conversationId!);
      } catch (error) {
        return { ok: false, diagnostic: this.systemDiagnostic(error) };
      }
    }
    const exact = target;

    let grant: ProjectAgentAttachmentGrant;
    // The policy this launch's grant carries, from one read; a later change restarts an idle child.
    const binding = this.binding(exact.id);
    this.attaching = true;
    try {
      grant = await this.options.attachment.attachConversation(binding);
    } catch (error) {
      this.attaching = false;
      this.syncAttachment();
      return {
        ok: false,
        diagnostic: isProjectServiceDiagnosticError(error) ? error : this.systemDiagnostic(error),
      };
    }
    this.attaching = false;
    this.ownAttachmentId = grant.attachmentId;
    this.syncAttachment();
    const afterAttach = this.cancelledStart(attempt);
    if (afterAttach !== undefined) {
      // Shutdown drains the attachment itself; a cancelled start releases its own grant.
      if (!this.closed) await this.releaseAfterFailedLaunch(grant, undefined);
      this.syncAttachment();
      return { ok: false, diagnostic: afterAttach };
    }

    let claim: PiRun["claim"];
    try {
      if (this.options.claims !== undefined) {
        await this.options.claims.claim({
          provider: "pi",
          sessionId: exact.id,
          attachmentId: grant.attachmentId,
          ownerPid: process.pid,
        });
        claim = { sessionId: exact.id };
      }
    } catch (error) {
      await this.releaseAfterFailedLaunch(grant, undefined);
      return {
        ok: false,
        diagnostic:
          error instanceof ProviderSessionClaimError
            ? this.claimDiagnostic(error, exact.id)
            : this.systemDiagnostic(error),
      };
    }

    // Helm and application chats plan with update_plan; a program chat does not.
    const planTool = planToolGrantedV1(binding.policy.prompt.role);
    let configuration: PreparedProviderConfiguration | undefined;
    let child: ChildProcessWithoutNullStreams;
    let childExit!: Promise<{
      readonly exitCode: number | null;
      readonly signal: NodeJS.Signals | null;
    }>;
    let childClosed!: Promise<void>;
    try {
      this.action({ type: "starting" });
      const configDirectory = await ensureAgentConfigurationDirectory(
        this.options.project,
        this.options.projectFs,
        launch.files,
      );
      const materialized = prepareProviderConfiguration({
        configDirectory,
        // No proxy launch: Karst's extension runs the agent MCP proxy inside Pi's own process.
        client: { socketPath: this.agentSocketPath, credential: grant.credential },
        selection,
        tools: grant.manifest.tools,
        systemPrompt: grant.prompt,
        piPlanTool: planTool,
        piAgentNetwork: grant.agentNetwork,
      });
      configuration = materialized;
      await writeProviderConfiguration(materialized, launch.files);
      const command = buildProviderCommand({
        selection,
        preflight: PINNED_PI_PREFLIGHT,
        rpc: true,
        workspace: this.options.project.root,
        systemPromptPath: materialized.systemPromptPath,
        mcpConfigPath: materialized.mcpConfigPath,
        tools: grant.manifest.tools,
        piExtensionPath: launch.piExtensionPath(),
        piPresentationProfile: launch.ambientEnv.KARST_PI_PRESENTATION_PROFILE,
        piPlanTool: planTool,
        // `--session-dir` overrides Pi's environment and settings: every conversation lives in
        // the project store.
        piSessionId: exact.id,
        piSessionDirectory: this.store(),
        ...(launch.replayBaseUrl === undefined ? {} : { piReplayBaseUrl: launch.replayBaseUrl }),
      });
      const launched = launch.spawn(
        command,
        composeProviderEnvironment({
          harness: "pi",
          ambient: launch.ambientEnv,
          overlay: command.environmentOverlay,
        }),
      );
      childExit = new Promise((resolve) =>
        launched.once("exit", (exitCode, signal) => resolve({ exitCode, signal })),
      );
      childClosed = new Promise((resolve) => launched.once("close", () => resolve()));
      child = await spawned(launched);
    } catch (error) {
      // Nothing ran, so the grant was never consumed: roll it back and remove the files.
      await this.releaseAfterFailedLaunch(grant, configuration);
      const diagnostic = clientDiagnostic(error) ?? this.systemDiagnostic(error);
      this.action({
        type: "ended",
        exitCode: null,
        signal: null,
        diagnostic: diagnosticWire(diagnostic),
      });
      this.syncAttachment();
      return { ok: false, diagnostic };
    }

    if (claim !== undefined && this.options.claims !== undefined) {
      try {
        if (child.pid === undefined) throw new Error("Pi child has no process identity");
        await this.options.claims.bindChild({
          provider: "pi",
          sessionId: claim.sessionId,
          attachmentId: grant.attachmentId,
          childPid: child.pid,
        });
      } catch (error) {
        child.kill("SIGKILL");
        await childClosed;
        let released = false;
        try {
          if (child.pid !== undefined) {
            await this.options.claims.releaseUnboundAfterExit({
              attachmentId: grant.attachmentId,
              childPid: child.pid,
            });
            released = true;
          }
        } catch (releaseError) {
          this.reportFault("release the unbound provider claim", releaseError);
        }
        await removeProviderConfiguration(launch.files, configuration).catch(() => undefined);
        if (released) await this.options.attachment.releaseAgent(grant).catch(() => undefined);
        const diagnostic = this.systemDiagnostic(error);
        this.action({
          type: "ended",
          exitCode: null,
          signal: null,
          diagnostic: diagnosticWire(diagnostic),
        });
        this.syncAttachment();
        return { ok: false, diagnostic };
      }
    }

    // Assigned before the spawn succeeded; the catch above returns on every earlier failure.
    const run = this.attachRun(grant, configuration!, child, claim, childExit, childClosed);
    const afterSpawn = this.cancelledStart(attempt);
    if (afterSpawn !== undefined) {
      this.terminate(run, this.closed ? "shutdown" : "stop");
      await run.finalized;
      return { ok: false, diagnostic: afterSpawn };
    }
    const selected = `${selection.model} ${selection.reasoning}`;
    const hydrated = await this.hydrateExactConfiguration(
      run,
      exact,
      selection.model,
      selection.reasoning,
      this.startedSelection === undefined || this.startedSelection === selected,
      exact.editorText,
    );
    if (!hydrated) {
      const failure =
        this.cancelledStart(attempt) ??
        run.endDiagnostic ??
        (run.exit === undefined
          ? helmCommandRefused(
              "hydration-failed",
              "start",
              "Pi did not return a complete conversation",
            )
          : this.notRunning());
      this.terminate(run, "stop");
      await run.finalized;
      return { ok: false, diagnostic: failure };
    }
    if (program !== undefined) {
      const sessionId = this.state.session?.id;
      const sessionFile = run.sessionFile;
      try {
        if (sessionId === undefined || sessionFile === undefined || sessionId !== exact.id) {
          throw new Error("program conversation identity is unavailable");
        }
        // The link names the conversation a generation run uses and the picker lists; a launch without it fails.
        if (sessionFile !== exact.path) {
          await this.options.programs!.link(program, { sessionId, path: sessionFile });
        }
      } catch (error) {
        this.terminate(run, "stop");
        await run.finalized;
        return { ok: false, diagnostic: this.systemDiagnostic(error) };
      }
    }
    this.startedRevision = revision;
    this.startedSelection = selected;
    this.launchedPolicy = binding.policy;
    this.action({ type: "started" });
    await this.refreshRoute();
    // The start may have selected a model of its own (`hydrateExactConfiguration`).
    if (transcriptHoldsImages(this.state.messages)) {
      const state = await this.send(run, { type: "get_state" });
      if (state.kind === "response" && state.response.success)
        this.warnUnseenImages(state.response.data);
    }
    return { ok: true };
  }

  /**
   * A warning notice when the transcript holds images and Pi's raw `get_state` data names a model
   * that cannot see them: Pi sends that model a placeholder in place of each image, which the
   * person would not otherwise see. The model change itself stands.
   */
  private warnUnseenImages(data: unknown): void {
    const model = plainRecord(data) ? data.model : undefined;
    if (!plainRecord(model) || !transcriptHoldsImages(this.state.messages)) return;
    if (Array.isArray(model.input) && model.input.includes("image")) return;
    this.notice({
      kind: "notify",
      level: "warning",
      message: bounded(`${rawModelName(model)} cannot see images; it gets a placeholder instead.`),
    });
  }

  /**
   * Verify the exact resumed file and its selection before publishing the successor. With
   * `keepsRestored`, the selection is the one Pi restored from a reopened conversation while this
   * session may offer its model (`pi-worker.ts`); otherwise, and when Pi restored none, it is the
   * launch selection, which is set when Pi runs another.
   */
  private async hydrateExactConfiguration(
    run: PiRun,
    target: ExactResumeTarget,
    model: string,
    launchThinkingLevel: string,
    keepsRestored: boolean,
    editorText?: string,
  ): Promise<boolean> {
    const slash = model.indexOf("/");
    if (slash < 1 || slash === model.length - 1) return false;
    let provider = model.slice(0, slash);
    let modelId = model.slice(slash + 1);
    let thinkingLevel = launchThinkingLevel;
    run.suppressHydration = true;
    try {
      const before = await this.send(run, { type: "get_state" });
      if (before.kind !== "response" || !before.response.success) return false;
      const selected = decodePiSessionState(before.response.data);
      if (
        selected.sessionId !== target.id ||
        !sessionFileMatches(this.store(), target, selected.sessionFile) ||
        target.draftKey !== selected.sessionId ||
        selected.isStreaming ||
        selected.isCompacting
      )
        return false;
      if (
        keepsRestored &&
        target.path !== undefined &&
        selected.model !== undefined &&
        (selected.model.provider !== provider ||
          selected.model.id !== modelId ||
          selected.thinkingLevel !== thinkingLevel) &&
        (await this.modelChoiceRefusal(run, selected.model.provider, selected.model.id)) ===
          undefined
      ) {
        provider = selected.model.provider;
        modelId = selected.model.id;
        thinkingLevel = selected.thinkingLevel;
      }
      if (selected.model?.provider !== provider || selected.model.id !== modelId) {
        const available = await this.send(run, { type: "get_available_models" });
        if (
          available.kind !== "response" ||
          !available.response.success ||
          !plainRecord(available.response.data) ||
          !Array.isArray(available.response.data.models) ||
          !available.response.data.models.some(
            (item) =>
              plainRecord(item) &&
              item.provider === provider &&
              item.id === modelId &&
              sessionAdmitsModel(this.admittingPolicy(), item),
          )
        )
          return false;
        const changed = await this.send(run, { type: "set_model", provider, modelId });
        if (changed.kind !== "response" || !changed.response.success) return false;
      }
      let expectedThinkingLevel = thinkingLevel;
      if (selected.thinkingLevel !== thinkingLevel) {
        const available = await this.send(run, { type: "get_available_thinking_levels" });
        if (
          available.kind !== "response" ||
          !available.response.success ||
          !plainRecord(available.response.data) ||
          !Array.isArray(available.response.data.levels)
        )
          return false;
        if (available.response.data.levels.includes(thinkingLevel)) {
          const changed = await this.send(run, {
            type: "set_thinking_level",
            level: thinkingLevel as PiThinkingLevel,
          });
          if (changed.kind !== "response" || !changed.response.success) return false;
        } else {
          // Pi clamps a requested level when the selected model cannot reason. Its observed
          // effective level, rather than the unsupported request, is the session authority.
          if (!available.response.data.levels.includes(selected.thinkingLevel)) return false;
          expectedThinkingLevel = selected.thinkingLevel;
        }
      }
      const after = await this.send(run, { type: "get_state" });
      if (after.kind !== "response" || !after.response.success) return false;
      const verified = decodePiSessionState(after.response.data);
      if (
        verified.sessionId !== target.id ||
        !sessionFileMatches(this.store(), target, verified.sessionFile) ||
        verified.model?.provider !== provider ||
        verified.model.id !== modelId ||
        verified.thinkingLevel !== expectedThinkingLevel ||
        verified.isStreaming ||
        verified.isCompacting
      )
        return false;
      run.sessionFile = verified.sessionFile;
    } catch {
      return false;
    } finally {
      run.suppressHydration = false;
    }
    return this.hydrate(run, true, target.id, editorText);
  }

  /** Read one matching Pi context and publish it only after all three replies decode. */
  private async hydrate(
    run: PiRun,
    rotate: boolean,
    expectedSessionId?: string,
    editorText?: string,
    differentFrom?: string,
  ): Promise<boolean> {
    run.suppressHydration = true;
    try {
      const [state, messages, tree] = await Promise.all([
        this.send(run, { type: "get_state" }),
        this.send(run, { type: "get_messages" }),
        this.send(run, { type: "get_tree" }),
      ]);
      if (
        state.kind !== "response" ||
        !state.response.success ||
        messages.kind !== "response" ||
        !messages.response.success ||
        tree.kind !== "response" ||
        !tree.response.success
      )
        throw new Error("incomplete Pi hydration");
      const selected = decodePiSessionState(state.response.data);
      const transcript = decodePiMessagesData(messages.response.data);
      const projectedTree = decodePiTreeData(tree.response.data);
      if (
        selected.isStreaming ||
        selected.isCompacting ||
        (expectedSessionId !== undefined && selected.sessionId !== expectedSessionId) ||
        (differentFrom !== undefined && selected.sessionId === differentFrom) ||
        this.options.attachment.liveAttachment(run.grant.attachmentId) !== run.grant.attachmentId ||
        run.exit !== undefined ||
        run.stopRequested
      )
        throw new Error("Pi context did not settle");
      const nextOrdinal = rotate ? this.contextOrdinal + 1 : this.contextOrdinal;
      const contextToken = `${this.incarnation}:${String(nextOrdinal)}`;
      const { sessionFile: _privatePath, ...browserState } = selected;
      const replacement = ownHelmActionV1({
        type: "replace-conversation",
        contextToken,
        state: browserState,
        messages: transcript,
        tree: projectedTree,
        // A restored message is the user's text, without the blocks the host appended to it.
        ...(editorText === undefined
          ? {}
          : {
              editorRequest: {
                id: `${RESTORED_TEXT_ID_PREFIX}${String(nextOrdinal)}`,
                text: withoutHostBlocks(editorText),
              },
            }),
      });
      this.action(replacement);
      if (
        this.state.contextToken !== contextToken ||
        this.state.session?.id !== selected.sessionId ||
        this.options.attachment.liveAttachment(run.grant.attachmentId) !== run.grant.attachmentId
      )
        throw new Error("replacement was not applied");
      this.contextOrdinal = nextOrdinal;
      // Pi attached or moved to another context: its count is asked anew.
      void this.refreshContextUsage(run);
      await this.loadPageContexts(selected.sessionId, selected.sessionFile, this.state.messages);
      return true;
    } catch {
      this.syncAttachment();
      this.action({ type: "context-invalidated" });
      return false;
    } finally {
      run.suppressHydration = false;
    }
  }

  /**
   * Ask Pi how full its context is and publish it (`context-usage-updated`): when Pi attaches,
   * after each settled turn, after a model change and after a compaction ends. The command is
   * written before the first `await`, so its place among Pi's commands is fixed; only the latest
   * answer for the current session is applied. A malformed answer is a notice and unknown usage.
   */
  private async refreshContextUsage(run: PiRun): Promise<void> {
    if (this.run !== run || run.exit !== undefined || run.stopRequested) return;
    const asked = (run.usageAsked += 1);
    const sessionId = this.state.session?.id;
    const reply = await this.send(run, { type: "get_session_stats" });
    const current = () =>
      this.run === run && run.usageAsked === asked && this.state.session?.id === sessionId;
    if (reply.kind !== "response" || !current()) return;
    let usage: ReturnType<typeof decodePiContextUsage> = null;
    if (reply.response.success) {
      try {
        usage = decodePiContextUsage(reply.response.data);
      } catch {
        this.notice({
          kind: "unknown-pi-event",
          reason: "malformed",
          rawType: "get_session_stats",
        });
      }
    }
    if (usage === null) {
      run.usageAnswered = true;
      if (this.state.contextUsage !== null)
        this.action({ type: "context-usage-updated", usage: null });
      return;
    }
    const model = this.state.model;
    const reading = (run.compaction ??= this.launch
      .compactionSettings(this.options.project.root, this.launch.ambientEnv)
      .catch(() => undefined));
    const resolve = await reading;
    // A failed read is not kept: the next count reads the files again.
    if (resolve === undefined && run.compaction === reading) run.compaction = undefined;
    const settings = model === null ? undefined : await resolve?.(model);
    if (!current()) return;
    run.usageAnswered = true;
    this.action({
      type: "context-usage-updated",
      usage: contextUsageWire(usage, settings),
    });
  }

  private async refreshTree(run: PiRun): Promise<void> {
    const previous = this.admission;
    let release!: () => void;
    this.admission = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      if (
        this.run !== run ||
        run.exit !== undefined ||
        run.stopRequested ||
        this.state.connection !== "idle" ||
        !this.state.contextReady
      )
        return;
      const sessionId = this.state.session?.id;
      const contextToken = this.state.contextToken;
      if (sessionId === undefined) return;
      const reply = await this.send(run, { type: "get_tree" });
      if (
        reply.kind !== "response" ||
        !reply.response.success ||
        this.state.session?.id !== sessionId ||
        this.state.contextToken !== contextToken
      )
        return;
      try {
        this.action({
          type: "tree-updated",
          sessionId,
          tree: decodePiTreeData(reply.response.data),
        });
      } catch {
        /* A later explicit tree read can report the malformed Pi result. */
      }
    } finally {
      release();
    }
  }

  private attachRun(
    grant: ProjectAgentAttachmentGrant,
    configuration: PreparedProviderConfiguration,
    child: ChildProcessWithoutNullStreams,
    claim: PiRun["claim"],
    childExit: Promise<{
      readonly exitCode: number | null;
      readonly signal: NodeJS.Signals | null;
    }>,
    childClosed: Promise<void>,
  ): PiRun {
    let finalize!: () => void;
    const finalized = new Promise<void>((resolve) => {
      finalize = resolve;
    });
    const run: PiRun = {
      grant,
      configuration,
      child,
      childClosed,
      claim,
      pending: new Map(),
      promptOffers: [],
      observedTurns: [],
      inheritedMarkers: new Set(),
      dialogs: new Map(),
      navigation: new Map(),
      classifierRecords: new Map(),
      suppressHydration: false,
      writeChain: Promise.resolve(),
      stopRequested: false,
      leaseReleased: false,
      exit: undefined,
      outputClosed: false,
      finalized,
      terminating: false,
      timers: [],
      endDiagnostic: undefined,
      sessionFile: undefined,
      settleWaiters: [],
      quietEnd: false,
      turn: undefined,
      turnCancelGeneration: 0,
      turnHaltGeneration: 0,
      settledTurn: undefined,
      nextStepFrom: undefined,
      compaction: undefined,
      usageAsked: 0,
      usageAnswered: false,
      pendingImages: new PendingImages(),
      karstRequestSwitches: undefined,
      karstRefused: undefined,
      karstSwitch: undefined,
      piPromptsSent: 0,
      agentStarts: 0,
      karstRetried: new Set(),
      piRetryPending: false,
    };
    this.run = run;
    // A write to a dead pipe is reported by the write itself; the stream error is not a crash.
    child.stdin.on("error", () => undefined);
    child.on("error", () => undefined);
    // Drained and discarded, so Pi never blocks on a full stderr pipe.
    child.stderr.resume();
    const stdoutEnded = new Promise<void>((resolve) => {
      child.stdout.once("end", resolve);
      child.stdout.once("close", resolve);
    });
    this.readStdout(run);
    void childExit.then(({ exitCode, signal }) => {
      const drained = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, STDOUT_DRAIN_MS);
        void stdoutEnded.then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      void drained.then(() => this.finalize(run, { exitCode, signal }).finally(finalize));
    });
    return run;
  }

  // -------------------------------------------------------------------------------------------
  // JSONL
  // -------------------------------------------------------------------------------------------

  /** LF-only framing over raw bytes: never `readline`, which also splits on U+2028/U+2029. */
  private readStdout(run: PiRun): void {
    let parts: Buffer[] = [];
    let bytes = 0;
    let oversize = false;
    let head = Buffer.alloc(0);
    const take = (chunk: Buffer): void => {
      if (head.length < LINE_HEAD_BYTES) {
        head = Buffer.concat([head, chunk.subarray(0, LINE_HEAD_BYTES - head.length)]);
      }
      if (oversize) return;
      if (bytes + chunk.length > HELM_PI_LINE_MAX_BYTES) {
        oversize = true;
        parts = [];
        bytes = 0;
        return;
      }
      parts.push(chunk);
      bytes += chunk.length;
    };
    const flush = (): void => {
      const line = oversize
        ? { refused: head.toString("utf8") }
        : Buffer.concat(parts, bytes).toString("utf8");
      parts = [];
      bytes = 0;
      oversize = false;
      head = Buffer.alloc(0);
      this.onLine(run, line);
    };
    run.child.stdout.on("data", (chunk: Buffer) => {
      let start = 0;
      for (;;) {
        const lf = chunk.indexOf(0x0a, start);
        if (lf === -1) {
          if (start < chunk.length) take(chunk.subarray(start));
          return;
        }
        take(chunk.subarray(start, lf));
        flush();
        start = lf + 1;
      }
    });
    run.child.stdout.once("end", () => {
      if (bytes > 0 || oversize) flush();
    });
  }

  /** One Pi stdout line, or the head of one refused for its size. */
  private onLine(run: PiRun, raw: string | { readonly refused: string }): void {
    if (run.outputClosed) return;
    if (typeof raw !== "string") {
      this.notice({ kind: "unknown-pi-event", reason: "malformed", rawType: null });
      this.failRefusedResponse(run, raw.refused, "exceeded the Pi output line bound");
      return;
    }
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.length === 0) return;
    const reading = readPiOutputLine(line);
    const output = reading.output;
    const recordPrefix =
      output !== null && output.type === "extension_ui_request" && output.method === "notify"
        ? [CLASSIFIER_RECORD_PREFIX, PAGE_RECORD_PREFIX, CONTINUATION_PREFIX].find((prefix) =>
            output.message.startsWith(prefix),
          )
        : undefined;
    if (
      output !== null &&
      output.type === "extension_ui_request" &&
      output.method === "notify" &&
      recordPrefix !== undefined
    ) {
      try {
        // The classifier and page records and the continuation share the acknowledgement table;
        // their tokens differ by prefix.
        const value = JSON.parse(output.message.slice(recordPrefix.length)) as Record<
          string,
          unknown
        >;
        const resolve =
          typeof value.token === "string" ? run.classifierRecords.get(value.token) : undefined;
        if (resolve !== undefined) {
          run.classifierRecords.delete(value.token as string);
          resolve(
            value.status === "ok"
              ? { status: "ok" }
              : {
                  status: "error",
                  reason: "not-acknowledged",
                  detail:
                    typeof value.error === "string"
                      ? value.error.slice(0, 256)
                      : "the extension refused the record",
                },
          );
        }
      } catch {
        // An unparseable acknowledgement names no token: every record of its kind fails now
        // instead of at its deadline. One with no record waiting is reported as a Pi event.
        const tokenPrefix =
          recordPrefix === PAGE_RECORD_PREFIX
            ? PAGE_RECORD_TOKEN_PREFIX
            : recordPrefix === CONTINUATION_PREFIX
              ? CONTINUATION_TOKEN_PREFIX
              : CLASSIFIER_RECORD_TOKEN_PREFIX;
        let failed = false;
        for (const [token, resolve] of run.classifierRecords) {
          if (!token.startsWith(tokenPrefix)) continue;
          run.classifierRecords.delete(token);
          resolve({
            status: "error",
            reason: "not-acknowledged",
            detail: "the extension's acknowledgement did not parse",
          });
          failed = true;
        }
        if (!failed)
          this.notice({ kind: "unknown-pi-event", reason: "malformed", rawType: output.type });
      }
      return;
    }
    if (
      output !== null &&
      output.type === "extension_ui_request" &&
      output.method === "notify" &&
      output.message.startsWith(NAVIGATION_PREFIX)
    ) {
      const rawOutcome = output.message.slice(NAVIGATION_PREFIX.length);
      try {
        const value = JSON.parse(rawOutcome) as Record<string, unknown>;
        if (typeof value.token === "string") {
          const resolve = run.navigation.get(value.token);
          if (resolve !== undefined) {
            run.navigation.delete(value.token);
            if (
              typeof value.entryId === "string" &&
              (value.status === "ok" || value.status === "cancelled" || value.status === "error") &&
              (value.leafId === undefined ||
                value.leafId === null ||
                typeof value.leafId === "string") &&
              (value.editorText === undefined || typeof value.editorText === "string") &&
              (value.error === undefined || typeof value.error === "string")
            ) {
              resolve({
                status: value.status,
                entryId: value.entryId,
                ...(value.leafId === undefined ? {} : { leafId: value.leafId }),
                ...(value.editorText === undefined ? {} : { editorText: value.editorText }),
                ...(value.error === undefined ? {} : { error: value.error }),
              });
            } else resolve({ status: "error", entryId: "", error: "invalid-outcome" });
          }
        }
      } catch {
        // An unparseable outcome names no token: every waiting navigation fails now instead of at
        // its deadline. One with no navigation waiting is reported as a Pi event.
        for (const resolve of run.navigation.values())
          resolve({ status: "error", entryId: "", error: "invalid-outcome" });
        if (run.navigation.size === 0)
          this.notice({ kind: "unknown-pi-event", reason: "malformed", rawType: output.type });
        run.navigation.clear();
      }
      return;
    }
    if (
      reading.input !== null &&
      !(
        run.suppressHydration &&
        output?.type === "response" &&
        (output.command === "get_state" || output.command === "get_messages")
      )
    ) {
      if (
        reading.input.kind === "pi" &&
        (reading.input.event.type === "agent_start" ||
          reading.input.event.type === "agent_settled") &&
        this.state.session?.id !== undefined
      ) {
        try {
          if (reading.input.event.type === "agent_start")
            this.observeTurnStart(run, this.state.session.id);
          else this.observeTurnSettled(run, this.state.session.id);
        } catch (error) {
          this.failRun(run, this.systemDiagnostic(error));
          return;
        }
      }
      this.apply(reading.input);
      if (reading.input.kind === "pi") this.observeKarstExhaustion(run, reading.input.event);
      if (reading.input.kind === "pi") this.observePendingImages(run, reading.input.event);
      if (reading.input.kind === "pi") {
        this.observeTurnMetrics(run, reading.input.event);
        this.notifyPiObservers(reading.input.event);
        if (reading.input.event.type === "agent_start")
          run.nextStepFrom ??= this.state.messages.length;
      }
      if (
        reading.input.kind === "pi" &&
        (reading.input.event.type === "agent_settled" ||
          reading.input.event.type === "compaction_end")
      )
        void this.refreshContextUsage(run);
      if (reading.input.kind === "pi" && reading.input.event.type === "agent_settled") {
        // Before `afterSettle`, which may take the next queued send off the host queue.
        const since = run.nextStepFrom;
        run.nextStepFrom = undefined;
        // The turn is over: the next one is its own first message's, or a continuation round's.
        const sender = this.sender;
        this.sender = undefined;
        this.settledSender = sender;
        if (since !== undefined)
          this.nextStepsAfterSettle(since, reading.input.event.aborted === true);
        // Before `afterSettle`: a key switch holds the turn, so no queued send overtakes its retry.
        this.settleKarstKey(run, reading.input.event.aborted === true);
        this.afterSettle();
        const settled = run.settledTurn;
        run.settledTurn = undefined;
        const aborted = reading.input.event.aborted === true;
        // After `afterSettle`: a send it took off the queue continues nothing.
        this.settleContinuation(run, settled, aborted, since, sender);
      }
      // `_prepareRun` failing for a round's custom message reaches the session only as this event.
      if (
        reading.input.kind === "pi" &&
        reading.input.event.type === "extension_error" &&
        reading.input.event.event === "send_message"
      ) {
        // The error names no command, so any extension's failed send in a round's start gap fails
        // the round. Only Karst's extension sends while a round waits to start, and a round failed
        // wrongly costs one continuation, while a missed failure would hold the writer.
        const offer = this.unstartedRound();
        if (offer !== undefined) this.roundFailed(run, offer, "start-failed");
      }
    }
    if (output === null) {
      this.failRefusedResponse(run, line, "did not decode");
      return;
    }
    if (output.type === "response") {
      if (output.id === undefined) {
        // Pi answers a line it could not parse or route with an id-less failure. It cannot be
        // correlated, so every waiting command fails with it rather than hanging.
        if (!output.success) this.resolveAllPending(run, { kind: "response", response: output });
        return;
      }
      const pending = run.pending.get(output.id);
      this.resolvePending(run, output.id, {
        kind: "response",
        response: output,
        ...(pending?.command === output.command ? { correlated: true } : {}),
      });
      return;
    }
    if (output.type === "extension_ui_request" && DIALOG_METHODS.has(output.method)) {
      const request = output as PiExtensionDialogRequest;
      const timeout =
        "timeout" in request && request.timeout !== undefined && request.timeout > 0
          ? request.timeout
          : undefined;
      const deadline = timeout === undefined ? undefined : Date.now() + timeout;
      const timer =
        timeout === undefined
          ? undefined
          : setTimeout(() => {
              if (run.dialogs.get(request.id)?.request !== request) return;
              run.dialogs.delete(request.id);
              this.action({ type: "dialog-resolved", requestId: request.id, outcome: "timed-out" });
            }, timeout);
      timer?.unref?.();
      run.dialogs.set(request.id, {
        request,
        ...(deadline === undefined ? {} : { deadline }),
        ...(timer === undefined ? {} : { timer }),
      });
    }
    if (output.type === "agent_settled") void this.refreshTree(run);
  }

  /**
   * Each assistant message says whether the run's last request was refused for a Karst key's
   * balance; an exhausted one keeps the key store's switch count at its request's `turn_start`,
   * so a switch another conversation made while it ran is not made again.
   */
  private observeKarstExhaustion(run: PiRun, event: PiEvent): void {
    if (event.type === "agent_start") run.agentStarts += 1;
    if (event.type === "auto_retry_start" || (event.type === "compaction_end" && event.willRetry))
      run.piRetryPending = true;
    const keys = this.options.karstKeys?.();
    if (event.type === "turn_start") run.karstRequestSwitches = keys?.switches();
    if (event.type !== "message_end" || event.message.role !== "assistant") return;
    const message = event.message;
    const failed =
      keys !== undefined &&
      message.provider === KARST_PROVIDER_ID &&
      message.stopReason === "error";
    run.karstRefused = !failed
      ? undefined
      : karstKeyExhausted(message.errorMessage ?? "")
        ? (run.karstRequestSwitches ?? keys.switches())
        : karstOutputCapRetry(message.errorMessage ?? "") !== undefined
          ? "output-cap"
          : undefined;
    // A reply that answered ends the request a retry re-ran: a later refusal is another
    // request's. An error, which Pi may retry as the same request, or an abort, clears nothing.
    if (
      message.stopReason === "stop" ||
      message.stopReason === "toolUse" ||
      message.stopReason === "length"
    )
      run.karstRetried.clear();
  }

  /**
   * A person's Retry (`retry`, Continue after a Stop): Pi re-runs the conversation's failed or
   * stopped last request in the same turn, its reply out of model context and no new user message (`karst_retry` with `by:
   * "person"`). The re-run is a turn as a prompt's is: a changed policy applies first, and it
   * claims the program, holds the writer and is offered until Pi starts it; its sender is the
   * re-run turn's ({@link settledSender}), whichever tab pressed Retry; a
   * failed turn that ran draft-only re-runs under a new draft-only hold. Refused while a turn, a queued send
   * or a configuration change runs, and when the last turn offers no Retry (`retryableReply`); Pi
   * refuses too when its last request did not fail. Answered once the re-run started.
   */
  private async retryTurn(id: string): Promise<HelmCommandResponseV1> {
    const refused = (reason: "transition-busy" | "context-stale", detail: string) =>
      this.refuse(id, helmCommandRefused(reason, "retry", detail));
    if (this.configurationStatus === "applying" || this.configurationStatus === "repair-required")
      return refused("transition-busy", "apply Helm configuration first");
    if (this.turnActive() || this.hostQueued() > 0 || this.runWait !== undefined)
      return refused("transition-busy", "a turn is running or waiting");
    if (retryableReply(this.state) === null)
      return refused("context-stale", "the last turn did not end in an error or a Stop");
    const changed = await this.refreshPolicy();
    if (changed !== undefined) return this.refuse(id, changed);
    const claim = await this.claimProgram("retry");
    if (claim !== undefined) return this.refuse(id, claim.busy);
    const started = await this.ensureStarted();
    if (!started.ok) return this.refuse(id, started.diagnostic);
    const run = this.run;
    if (run === undefined || run.exit !== undefined || run.stopRequested)
      return this.refuse(id, this.notRunning());
    const model = this.state.model;
    if (model !== null) {
      const egress = await this.egressRefusal(model.provider, model.id, model.api);
      if (egress !== undefined) return this.refuse(id, egress);
    }
    const sessionId = this.state.session?.id;
    if (sessionId === undefined)
      return this.refuse(
        id,
        helmCommandRefused("hydration-failed", "retry", "Pi conversation identity is unavailable"),
      );
    this.origin = "panel";
    this.sender = this.settledSender;
    const held = await this.holdWriter("turn");
    if (held !== undefined) return this.refuse(id, held);
    // Offered as a prompt's turn is, so it counts as active until Pi starts it (and its start
    // makes a Karst key switchable for it again) and leaves a run marker meanwhile.
    const offer: PromptOffer = { sessionId, started: false };
    try {
      this.inheritRunMarker(run, sessionId);
      this.options.runMarkers?.markActive(sessionId);
      run.promptOffers.push(offer);
    } catch (error) {
      return this.refuse(id, this.systemDiagnostic(error));
    }
    // The failed turn ran draft-only (a handoff, or a message with application nodes): so does its
    // re-run.
    if (this.draftOnlyTurn?.key === sessionId) {
      try {
        await this.holdDraftOnly(run, offer, sessionId);
      } catch (error) {
        this.endDraftOnly();
        this.retireRefusedPrompt(run, offer);
        return this.refuse(id, this.systemDiagnostic(error));
      }
    }
    const outcome = await this.send(run, { type: "karst_retry", by: "person" });
    if (outcome.kind === "exited") return this.refuse(id, run.endDiagnostic ?? this.notRunning());
    if (!outcome.response.success) {
      if (outcome.correlated) this.retireRefusedPrompt(run, offer);
      return refused("context-stale", `Pi did not re-run the request: ${outcome.response.error}`);
    }
    return { id, ok: true, command: "retry" };
  }

  /**
   * After a settle whose last request ran out of a Karst key's limit (`karstKeyExhausted`): the
   * next key with balance becomes the credential, unless another conversation's switch already
   * moved it since the failure, and Pi re-runs the failed request once (`karst_retry`), which
   * produced no output, so no tool effect repeats. A request refused for an output cap the key can
   * afford a lower one of (`karstOutputCapRetry`) is re-run the same way on the same key, and
   * Karst's extension lowers the re-run's cap. Each kind re-runs a request once: a second
   * exhaustion of the re-run (after a switch) or a second output-cap refusal of it, or no key with
   * balance, ends the turn with KST_HELM_SETTINGS_FAILED `karst-balance-empty`; a refused or
   * failed retry with `karst-retry-failed`. A stopped turn is not retried. Until the retry starts
   * or will not, the turn reads as running (`karst-key-switch`): Retry is not offered and sends
   * wait in the host queue (`joinableTurn`). A prompt sent to Pi or a run started meanwhile drops
   * the retry silently; a cancel, stop or abort ends the switch at once.
   */
  private settleKarstKey(run: PiRun, aborted: boolean): void {
    const since = run.karstRefused;
    if (since === undefined) {
      run.karstRetried.clear();
      return;
    }
    run.karstRefused = undefined;
    const keys = this.options.karstKeys?.();
    if (keys === undefined || aborted || run.stopRequested) return;
    const refuse = (code: HelmConfigurationError["code"], detail: string): void =>
      this.notice({
        kind: "command-refused",
        requestId: null,
        diagnostic: diagnosticWire(helmSettingsFailed(code, detail)),
      });
    const kind = since === "output-cap" ? "output-cap" : "key";
    if (run.karstRetried.has(kind)) {
      run.karstRetried.clear();
      refuse(
        "karst-balance-empty",
        kind === "output-cap"
          ? "the Karst key cannot afford the retried request either"
          : "the retried request ran out of the next Karst key too",
      );
      return;
    }
    run.karstRetried.add(kind);
    const held = {
      prompts: run.piPromptsSent,
      starts: run.agentStarts,
      abort: new AbortController(),
    };
    run.karstSwitch = held;
    this.action({ type: "karst-key-switch", phase: "switching" });
    // The turn no longer reads as running, unless a run started meanwhile; held sends go next.
    const release = (): void => {
      if (run.karstSwitch !== held) return;
      run.karstSwitch = undefined;
      if (this.run !== run || run.exit !== undefined) return;
      if (run.agentStarts === held.starts)
        this.action({ type: "karst-key-switch", phase: "ended" });
      this.afterSettle();
    };
    held.abort.signal.addEventListener("abort", () => {
      run.karstRetried.clear();
      release();
    });
    void (async () => {
      try {
        // A lower output cap needs no other key.
        const switched =
          since === "output-cap" || (await keys.switchFromActive(since, held.abort.signal));
        if (held.abort.signal.aborted) return;
        if (!switched) {
          run.karstRetried.clear();
          release();
          refuse("karst-balance-empty", "no saved Karst key has balance left");
          return;
        }
      } catch (error) {
        if (held.abort.signal.aborted) return;
        run.karstRetried.clear();
        release();
        if (error instanceof HelmConfigurationError) refuse(error.code, error.message);
        else this.reportFault("switch the Karst key", error);
        return;
      }
      if (since !== "output-cap") this.action({ type: "karst-key-switch", phase: "switched" });
      if (
        this.run !== run ||
        run.exit !== undefined ||
        run.stopRequested ||
        held.abort.signal.aborted ||
        run.piPromptsSent !== held.prompts ||
        run.agentStarts !== held.starts
      ) {
        run.karstRetried.clear();
        release();
        return;
      }
      // The re-run continues the settled turn, in its sender's tab.
      this.sender = this.settledSender;
      const outcome = await this.send(run, { type: "karst_retry" });
      if (outcome.kind === "response" && outcome.response.success) {
        // Answered at the retry's `agent_start`: the turn runs.
        if (run.karstSwitch === held) run.karstSwitch = undefined;
        return;
      }
      run.karstRetried.clear();
      release();
      if (outcome.kind === "exited") return;
      refuse(
        "karst-retry-failed",
        `Pi did not re-run the request: ${outcome.response.success ? "" : outcome.response.error}`,
      );
    })();
  }

  /**
   * A user message Pi wrote to its tree, or Pi settled with its queue empty: forwarded images
   * leave the pending count. Called after the event is applied, so the queue is Pi's at the settle.
   * A `queue_update` alone drops nothing: Pi sends one without a steer as it takes the steer off
   * its queue, before the steer reaches its tree at `message_end`.
   */
  private observePendingImages(run: PiRun, event: PiEvent): void {
    if (event.type === "message_end" && event.message.role === "user") {
      const text = event.message.content.find((block) => block.type === "text");
      if (text?.type === "text") run.pendingImages.delivered(text.text);
    } else if (
      event.type === "agent_settled" &&
      this.state.queue.steering.length === 0 &&
      this.state.queue.followUp.length === 0
    )
      run.pendingImages.settledEmpty();
  }

  /**
   * Pi cleared its queue. With no Pi run, no queued message is being delivered: Pi takes one only
   * inside a run's agent loop, after its `agent_start`. So the accepted messages not yet in the tree
   * were all in the cleared queue, and they leave as at a settle with the queue empty. During a run
   * they stay counted until its settle (`observePendingImages`).
   */
  private queueCleared(run: PiRun): void {
    if (
      this.state.connection !== "running" &&
      run.promptOffers.length === 0 &&
      run.observedTurns.length === 0
    )
      run.pendingImages.settledEmpty();
  }

  private notifyPiObservers(event: PiEvent): void {
    for (const observer of [...this.piObservers]) {
      try {
        if (observer.filter === undefined || observer.filter(event)) observer.listener(event);
      } catch {
        // An observer cannot affect the session or another observer.
      }
    }
  }

  /** A retry or a before-settle continuation starts Pi again without settling: still one turn. */
  private observeTurnMetrics(run: PiRun, event: PiEvent): void {
    try {
      if (event.type === "agent_start") {
        const model = this.state.model;
        if (run.turn === undefined) {
          run.turn = startTurn({
            conversationId: this.conversationId() ?? null,
            model: model === null ? null : `${model.provider}/${model.id}`,
            nowMs: Date.now(),
          });
          run.turnCancelGeneration = this.cancelGeneration;
          run.turnHaltGeneration = this.haltGeneration;
        }
        // A start from a round's offer makes the turn an automatic continuation.
        const round = run.observedTurns.at(-1)?.offer?.round;
        if (round !== undefined) run.turn.continuation = round.continuation;
      } else if (run.turn !== undefined) {
        observeTurnEvent(run.turn, event, Date.now());
        if (event.type === "agent_settled") this.recordTurn(run);
      }
    } catch (error) {
      this.reportFault("count an agent turn", error);
    }
  }

  /**
   * Next-step ideas for the Pi turn that just settled (`docs/specs/helm.md#next-step-ideas`); not
   * awaited and not counted in `busy()`. The run's turns are read from message
   * `since`. Only a clean run that saved nothing keeps the ideas; every other run clears them at
   * once, and a clean saved run then asks for new ones when every service gate holds. An answer is
   * applied only if its call was not aborted and the conversation has not moved on since the settle.
   */
  private nextStepsAfterSettle(since: number, aborted: boolean): void {
    this.abortNextSteps();
    const models = this.launch.nextStepModels;
    // Program chats never get ideas, so they read nothing and log nothing.
    const owner = this.options.conversation?.owner;
    if (models === undefined || this.closed || (owner !== "helm" && owner !== "application"))
      return;
    const settled = this.state;
    const reading = readNextStepTurn({
      messages: settled.messages,
      openQuestions: settled.openQuestions,
      classifierWaiting: settled.classifierWaiting,
      classifierTurn: settled.classifierTurn,
      aborted,
      since,
    });
    // A changed or failed turn's old ideas are stale at once, whether or not new ones arrive.
    if (reading.kind !== "keep") this.setNextSteps([]);
    // Read at the settle, before `afterSettle` can start a queued send.
    const refused = reading.kind === "eligible" ? this.nextStepsRefusal() : null;
    const controller = new AbortController();
    this.nextStepCall = controller;
    const count = settled.messages.length;
    const lastKey = settled.messages.at(-1)?.key;
    void (async () => {
      try {
        const enabled = await this.classifier.settings.read().then(
          (settings) => settings.nextSteps,
          () => false,
        );
        if (controller.signal.aborted) return;
        if (refused !== null) {
          if (enabled) this.options.activity.emit(nextStepNote(notAdmitted(refused))!);
          return;
        }
        const outcome = await askNextSteps({
          enabled,
          reading,
          context: nextStepContext(settled.messages),
          signal: controller.signal,
          models,
        });
        const note = nextStepNote(outcome);
        if (note !== null) this.options.activity.emit(note);
        const messages = this.state.messages;
        if (
          controller.signal.aborted ||
          messages.length !== count ||
          messages.at(-1)?.key !== lastKey ||
          outcome.ideas === null
        )
          return;
        this.setNextSteps(outcome.ideas);
      } catch (error) {
        this.reportFault("ask for next-step ideas", error);
      } finally {
        if (this.nextStepCall === controller) this.nextStepCall = undefined;
      }
    })();
  }

  /**
   * The first service gate a saved run fails, or null: idle with its context ready, the browser
   * holding the attachment, nothing in the host queue, no question, dialog or classifier wait open,
   * and someone subscribed to see the ideas.
   */
  private nextStepsRefusal(): NextStepGate | null {
    const state = this.state;
    if (state.connection !== "idle") return "connection";
    if (!state.contextReady) return "context";
    if (state.attachment !== "browser") return "attachment";
    if (this.hostQueued() > 0) return "host-queue";
    if (state.openQuestions.length > 0) return "question";
    if (state.pendingUi.length > 0) return "dialog";
    if (state.classifierWaiting !== null) return "classifier-waiting";
    if (this.sinks.size === 0) return "no-subscriber";
    return null;
  }

  /**
   * A new Helm chat's name (`docs/specs/helm.md#chat-titles`). At the chat's first live user
   * message (never a hydrated one: a resumed chat's history arrives as a snapshot), an unnamed Helm
   * chat whose first message this is watches its first turn: the first plan that turn sets names the
   * chat with its title. A first turn that settles without a plan asks the title call.
   */
  private titleChat(event: PiEvent): void {
    if (!this.titleAsked && event.type === "message_start" && event.message.role === "user") {
      this.titleAsked = true;
      this.titleFromPlan =
        !this.closed &&
        this.options.conversation?.owner === "helm" &&
        this.state.session?.name === undefined &&
        this.state.messages.filter((message) => message.role === "user").length === 1;
      return;
    }
    if (!this.titleFromPlan) return;
    if (
      event.type === "tool_execution_end" &&
      event.toolName === UPDATE_PLAN_TOOL_NAME &&
      !event.isError
    ) {
      // The plan this call set, when its result decoded; a title that cleans to nothing waits for
      // the next plan, or the settle.
      const set = lastPlanCallOf(this.state.messages);
      if (set === null || set.toolCallId !== event.toolCallId) return;
      const name = cleanChatTitle(set.plan.title);
      if (name === null) return;
      this.titleFromPlan = false;
      if (this.closed || this.state.session?.name !== undefined) return;
      void this.giveName(name).catch((error: unknown) =>
        this.reportFault("name the chat from its plan", error),
      );
      return;
    }
    if (event.type === "agent_settled") {
      this.titleFromPlan = false;
      this.titleNewChat();
    }
  }

  /**
   * A new Helm chat's title call, asked when its first turn settled without a plan; not awaited and
   * not counted in `busy()`. A name given while the call runs (a rename) wins, and the child's close
   * aborts it.
   */
  private titleNewChat(): void {
    const models = this.launch.chatTitleModels;
    const state = this.state;
    if (models === undefined || this.closed || state.session?.name !== undefined) return;
    const controller = new AbortController();
    this.titleCall = controller;
    void (async () => {
      try {
        const enabled = await this.classifier.settings.read().then(
          (settings) => settings.chatTitles,
          () => false,
        );
        if (controller.signal.aborted) return;
        const outcome = await askChatTitle({
          enabled,
          provider: state.model?.provider,
          source: chatTitleSource(state.messages),
          signal: controller.signal,
          models,
        });
        const note = chatTitleNote(outcome);
        if (note !== null) this.options.activity.emit(note);
        if (
          outcome.title === null ||
          controller.signal.aborted ||
          this.closed ||
          this.state.session?.name !== undefined
        )
          return;
        await this.giveName(outcome.title);
      } catch (error) {
        this.reportFault("ask for the chat's title", error);
      } finally {
        if (this.titleCall === controller) this.titleCall = undefined;
      }
    })();
  }

  /** A new turn, send, conversation replacement or close supersedes the call in flight. */
  private abortNextSteps(): void {
    this.nextStepCall?.abort();
    this.nextStepCall = undefined;
  }

  private setNextSteps(ideas: readonly NextStep[]): void {
    const current = this.state.nextSteps;
    if (
      current.length === ideas.length &&
      current.every(
        (idea, index) => idea.label === ideas[index]!.label && idea.prompt === ideas[index]!.prompt,
      )
    )
      return;
    this.action({ type: "next-steps-updated", nextSteps: ideas });
  }

  /** Writes the run's running turn, if any, as its one activity log line (never to the panel). */
  private recordTurn(run: PiRun, exit?: TurnExit): void {
    const turn = run.turn;
    if (turn === undefined) return;
    run.turn = undefined;
    try {
      const record = turnRecord(turn, Date.now(), exit);
      if (exit === undefined)
        run.settledTurn = {
          outcome: record.outcome,
          continued: turn.continuation !== undefined,
          cancelGeneration: run.turnCancelGeneration,
          haltGeneration: run.turnHaltGeneration,
        };
      this.options.activity.emit({
        kind: "note",
        component: "agent-turn",
        level: "info",
        message: record.outcome,
        detail: record,
      });
    } catch (error) {
      this.reportFault("record an agent turn", error);
    }
  }

  private inheritRunMarker(run: PiRun, sessionId: string): void {
    if (
      run.promptOffers.some((offer) => offer.sessionId === sessionId) ||
      run.observedTurns.some((turn) => turn.sessionId === sessionId)
    )
      return;
    if (this.options.runMarkers?.has(sessionId)) run.inheritedMarkers.add(sessionId);
  }

  private syncRunMarker(run: PiRun, sessionId: string): void {
    if (
      run.inheritedMarkers.has(sessionId) ||
      run.promptOffers.some((offer) => offer.sessionId === sessionId) ||
      run.observedTurns.some((turn) => turn.sessionId === sessionId)
    ) {
      this.options.runMarkers?.markActive(sessionId);
    } else {
      this.options.runMarkers?.markSettled(sessionId);
    }
  }

  private observeTurnStart(run: PiRun, sessionId: string): void {
    this.inheritRunMarker(run, sessionId);
    const offer = run.promptOffers.find(
      (candidate) => candidate.sessionId === sessionId && !candidate.started,
    );
    if (offer !== undefined) offer.started = true;
    // A prompt's own turn starts: an earlier turn's Karst key retry is behind it.
    if (offer !== undefined) run.karstRetried.clear();
    // A round started: a prompt held in its start gap now joins it as a steer.
    if (offer?.round !== undefined) {
      this.replayRoundNotStarted = undefined;
      this.releaseHeldPrompts(offer.round, true);
    }
    // Any turn but the handoff's own ends its draft-only mode (a later prompt, a queued follow-up).
    // A Karst key's re-run (no offer, started while the switch holds the turn) and Pi's own retry
    // (no offer, announced before the restart) are the held turn's.
    const piRetry = run.piRetryPending;
    run.piRetryPending = false;
    if (
      this.draftOnlyTurn !== undefined &&
      this.draftOnlyTurn.offer !== offer &&
      (offer !== undefined || (run.karstSwitch === undefined && !piRetry))
    ) {
      this.draftOnlyTurn = undefined;
      this.endDraftOnly();
    }
    run.observedTurns.push({ sessionId, ...(offer === undefined ? {} : { offer }) });
    this.options.runMarkers?.markActive(sessionId);
  }

  private observeTurnSettled(run: PiRun, sessionId: string): void {
    // Pi's own retries restart before the settle: a cancelled one's mark ends here.
    run.piRetryPending = false;
    // One settle ends every start since the last: Pi's run restarts its loop without settling for an
    // auto-retry, an overflow recovery, a queued message or a before-settle continuation.
    for (const turn of run.observedTurns.filter((turn) => turn.sessionId === sessionId)) {
      run.observedTurns.splice(run.observedTurns.indexOf(turn), 1);
      if (turn.offer === undefined) continue;
      const offerIndex = run.promptOffers.indexOf(turn.offer);
      if (offerIndex >= 0) run.promptOffers.splice(offerIndex, 1);
    }
    run.inheritedMarkers.delete(sessionId);
    this.syncRunMarker(run, sessionId);
    this.wakeSettled(run, false);
    // The queue and the writer hold look again once `agent_settled` itself is applied (`connection`).
  }

  private retireRefusedPrompt(run: PiRun, offer: PromptOffer): void {
    const index = run.promptOffers.indexOf(offer);
    if (index >= 0) run.promptOffers.splice(index, 1);
    // A round that never started: a prompt held in its start gap runs as the prompt it was.
    if (offer.round !== undefined && !offer.started) this.releaseHeldPrompts(offer.round, false);
    // A turn that started despite a refusal remains evidenced until Pi settles it.
    this.syncRunMarker(run, offer.sessionId);
    this.wakeSettled(run, false);
    this.afterSettle();
  }

  private async cancelRunDialogs(run: PiRun): Promise<boolean> {
    // Pi editor has neither a timeout nor an abort signal. Deliver cancellation before `abort`,
    // otherwise Pi may keep waiting after the panel has hidden the request.
    const pending = [...run.dialogs];
    for (const [requestId, dialog] of pending) {
      if (dialog.timer !== undefined) clearTimeout(dialog.timer);
      run.dialogs.delete(requestId);
      this.action({ type: "dialog-resolved", requestId, outcome: "cancelled" });
    }
    for (const [requestId] of pending) {
      if (
        !(await this.write(
          run,
          encodePiCommandLine(
            { type: "extension_ui_response", id: requestId, cancelled: true },
            requestId,
          ),
        ))
      )
        return false;
    }
    return true;
  }

  /**
   * A refused line (oversize or undecodable) that identifies as a response to a waiting command
   * fails that command now. One that does not identify is left to the response timeout.
   */
  private failRefusedResponse(run: PiRun, head: string, why: string): void {
    const id = refusedResponseId(head);
    const pending = id === undefined ? undefined : run.pending.get(id);
    if (id === undefined || pending === undefined) return;
    this.resolvePending(run, id, {
      kind: "response",
      response: {
        type: "response",
        id,
        command: pending.command,
        success: false,
        error: `Pi's response ${why}`,
      },
    });
  }

  private resolvePending(run: PiRun, id: string, outcome: PendingOutcome): void {
    const pending = run.pending.get(id);
    if (pending === undefined) return;
    run.pending.delete(id);
    pending.resolve(outcome);
  }

  private resolveAllPending(run: PiRun, outcome: PendingOutcome): void {
    const waiting = [...run.pending.values()];
    run.pending.clear();
    for (const pending of waiting) pending.resolve(outcome);
  }

  /**
   * Name the session through Pi, as the service does for a fork or a title: unlike the browser's
   * `set_session_name` it waits for no settle (Pi takes a name at any time, mid-turn or with restored
   * text open). Whether Pi took it; Pi's `session_info_changed` updates the state.
   */
  async giveName(name: string): Promise<boolean> {
    const run = this.run;
    if (run === undefined) return false;
    const named = await this.send(run, { type: "set_session_name", name });
    return named.kind === "response" && named.response.success;
  }

  private send(run: PiRun, command: HelmPiCommandV1 | KarstRetryCommand): Promise<PendingOutcome> {
    this.rpcCounter += 1;
    const rpcId = `rpc-${String(this.rpcCounter)}`;
    if (run.exit !== undefined || run.stopRequested) return Promise.resolve({ kind: "exited" });
    if (command.type === "prompt") run.piPromptsSent += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = new Promise<PendingOutcome>((resolve) => {
      run.pending.set(rpcId, {
        command: command.type,
        resolve: (value) => {
          if (timer !== undefined) clearTimeout(timer);
          resolve(value);
        },
      });
    });
    if (!UNTIMED_COMMANDS.has(command.type)) {
      const timeoutMs = this.launch.responseTimeoutMs;
      timer = setTimeout(() => {
        if (!run.pending.has(rpcId)) return;
        this.failRun(
          run,
          helmSessionEnded(
            null,
            null,
            `Pi did not answer ${command.type} within ${String(timeoutMs)} ms and was stopped`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
    }
    const line =
      command.type === "karst_retry"
        ? `${JSON.stringify({ ...command, id: rpcId })}\n`
        : encodePiCommandLine(command, rpcId);
    void this.write(run, line).then((written) => {
      if (!written) this.resolvePending(run, rpcId, { kind: "exited" });
    });
    return outcome;
  }

  /** End an unresponsive Pi: every waiting command fails now, and `ended` carries `diagnostic`. */
  private failRun(run: PiRun, diagnostic: ProjectServiceDiagnosticError): void {
    if (run.exit !== undefined) return;
    run.endDiagnostic ??= diagnostic;
    this.resolveAllPending(run, { kind: "exited" });
    for (const resolve of run.navigation.values())
      resolve({ status: "error", entryId: "", error: "child-exited" });
    run.navigation.clear();
    for (const resolve of run.classifierRecords.values())
      resolve({ status: "error", reason: "not-running", detail: "Pi stopped" });
    run.classifierRecords.clear();
    this.terminate(run, "stop");
  }

  /** Serialized, backpressure-aware stdin write. Resolves false when Pi's stdin is gone. */
  private write(run: PiRun, line: string): Promise<boolean> {
    const written = run.writeChain.then(
      () =>
        new Promise<boolean>((resolve) => {
          const stdin = run.child.stdin;
          if (run.exit !== undefined || stdin.destroyed || !stdin.writable) {
            resolve(false);
            return;
          }
          const settle = (value: boolean): void => {
            stdin.off("drain", onDrain);
            stdin.off("close", onClose);
            stdin.off("error", onClose);
            resolve(value);
          };
          const onDrain = (): void => settle(true);
          const onClose = (): void => settle(false);
          let flushed: boolean;
          try {
            flushed = stdin.write(line);
          } catch {
            resolve(false);
            return;
          }
          if (flushed) {
            resolve(true);
            return;
          }
          stdin.once("drain", onDrain);
          stdin.once("close", onClose);
          stdin.once("error", onClose);
        }),
    );
    run.writeChain = written.then(() => undefined);
    return written;
  }

  // -------------------------------------------------------------------------------------------
  // Render evidence and automatic continuation
  // -------------------------------------------------------------------------------------------

  /** The browser clients subscribed to this conversation now (the session set's subscriptions). */
  observeSubscribers(clientIds: ReadonlySet<string>): void {
    this.stepEvidence({ kind: "subscribers", clientIds });
  }

  /**
   * A page's render report, as the gateway admitted it, with the tab its carrier named for the
   * event log's rows of its `serverCaught`: else the tab of the page it replaced, since a
   * replacement often reports before its carrier opens.
   */
  observeRenderReport(clientId: string, report: RenderReport): void {
    const tabId =
      this.options.clientTab?.(clientId) ??
      (report.reloadedFrom === undefined
        ? undefined
        : this.options.clientTab?.(report.reloadedFrom));
    this.stepEvidence({
      kind: "render-report",
      clientId,
      ...(tabId === undefined ? {} : { tabId }),
      report,
    });
  }

  /**
   * Entries for the event log from the document `clientId`, kept with the tab its carrier named:
   * page events as the gateway admitted them (with how many the document left out), or what the
   * project's activity says of a subscribed document.
   */
  observePageEvents(clientId: string, entries: readonly AppLogEntryV1[], dropped = 0): void {
    const tabId = this.options.clientTab?.(clientId);
    this.stepEvidence({
      kind: "log",
      clientId,
      ...(tabId === undefined ? {} : { tabId }),
      entries,
      ...(dropped > 0 ? { dropped } : {}),
    });
  }

  /**
   * An app request's result with the event log of the tab it drove, the turn sender's: the
   * entries of that tab's documents since the last result that carried a log, rendered as page
   * evidence is. A result carries it only when it holds an entry or a dropped count; an empty read
   * is not returned, so the log keeps its `since` marker for the first log that is. A refusal
   * never returns it when the request had no tab to run in or the tab was another chat's
   * (`tab-busy`): the log then keeps its entries for the next result.
   */
  withAppLog(result: AppRequestResultV1, sender: AppSenderV1 | undefined): AppRequestResultV1 {
    if (this.closed || sender === undefined || sender.appUse === false || sender.noApp === true)
      return result;
    if (result.outcome === "refused" && result.diagnostics[0].repair.params.reason === "tab-busy")
      return result;
    const read = pageLogOf(this.evidence, sender);
    if (read.entries.length === 0 && read.dropped === 0) return result;
    this.stepEvidence({ kind: "log-returned", driven: sender });
    // A chat without the project target may be a visitor's: it is shown no source site.
    const sites = this.options.conversation?.policy().projectTarget === true;
    return Object.freeze({ ...result, log: renderPageEvidenceV1(read, "pi-log", sites) });
  }

  /** One fact for the render evidence record; every wait in flight evaluates again. */
  private stepEvidence(event: RenderEvidenceEvent): void {
    if (this.closed) return;
    this.evidence = stepRenderEvidence(this.evidence, event);
    for (const evaluate of [...this.evidenceWaits]) evaluate();
  }

  /**
   * The activity facts the record keeps: the records served, the deliveries held, and for the
   * event log what a subscribed document reported (a counted failure, a release installed, held or
   * reloading).
   */
  private observePageActivity(event: ProjectActivityEventV1): void {
    if (event.kind === "serving")
      this.stepEvidence({
        kind: "serving",
        acceptedRecordId: event.acceptedRecordId,
        cursor: event.promotionCursor,
      });
    else if (event.kind === "delivery-held" && event.supersededBy !== undefined)
      this.stepEvidence({ kind: "superseded", acceptedRecordId: event.acceptedRecordId });
    else if (event.kind === "delivery-held")
      this.stepEvidence({
        kind: "delivery-held",
        acceptedRecordId: event.acceptedRecordId,
        code: event.diagnostic.code,
        message: event.diagnostic.message,
        ...(event.refusedPromotion === undefined
          ? {}
          : { refusedPromotion: event.refusedPromotion }),
      });
    else if (event.kind === "browser-diagnostic" || event.kind === "browser-client-state") {
      // The event log: a subscribed document's counted failure or other coded fault with a cause
      // message, and what it did with a release.
      // Every child hears every document's activity, so the cheap test comes first.
      if (!this.evidence.subscribed.has(event.browserClientId)) return;
      const entry =
        event.kind === "browser-diagnostic" ? diagnosticLogEntry(event) : releaseLogEntry(event);
      if (entry !== undefined) this.observePageEvents(event.browserClientId, [entry]);
    }
  }

  /**
   * A saved write's render evidence (Render evidence in `helm.md`). Answered in this call's
   * synchronous part when it can be; else it waits for the counted pages, the clients subscribed
   * here that are on the gateway's feed now and not late. Each change to the record evaluates again;
   * {@link RENDER_EVIDENCE_WAIT_MS}, the signal or another record served ends it. A page with no
   * report at the cap is marked late until it reports, so a frozen tab costs one cap.
   * `request.wait: false` answers at once from what the record holds. A wait's time is added to the
   * turn running when it began (`evidenceWaitMs` of its record).
   */
  renderEvidence(
    request: RenderEvidenceRequestV1,
    signal?: AbortSignal,
  ): Promise<SourceTargetRenderedV1> {
    const feed = this.options.feedClients?.() ?? new Set<string>();
    // Every row at any cursor the wait saw: a later report or a full ring cannot lose one.
    const seen = new Map<string, RenderReportRow>();
    const evaluate = (final: boolean) => {
      for (const row of this.evidence.renderReports)
        seen.set(JSON.stringify([row.clientId, row.cursor.epoch, row.cursor.seq]), row);
      return renderEvidenceOf({
        record: this.evidence,
        request,
        feed,
        reports: [...seen.values()],
        final,
      });
    };
    const first = evaluate(signal?.aborted === true);
    if (first.rendered !== undefined) return Promise.resolve(first.rendered);
    // The turn running now gets the wait in its record; a request outside a turn is not counted.
    const turn = this.run?.turn;
    const began = Date.now();
    return new Promise((resolve) => {
      const finish = (rendered: SourceTargetRenderedV1) => {
        if (turn !== undefined) turn.evidenceWaitMs += Date.now() - began;
        this.evidenceWaits.delete(change);
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        resolve(rendered);
      };
      const change = () => {
        const { rendered } = evaluate(false);
        if (rendered !== undefined) finish(rendered);
      };
      const aborted = () => finish(evaluate(true).rendered!);
      const timer = setTimeout(() => {
        const { rendered, unreported } = evaluate(true);
        finish(rendered!);
        this.stepEvidence({ kind: "late", clientIds: unreported });
      }, RENDER_EVIDENCE_WAIT_MS);
      timer.unref?.();
      this.evidenceWaits.add(change);
      signal?.addEventListener("abort", aborted, { once: true });
    });
  }

  /**
   * The turn ended because an argument guard aborted it, not the person. Pi reads the person's
   * Abort and a guard's abort alike; only the halt generation tells them apart.
   */
  private guardAborted(run: PiRun, facts: SettledTurnFacts, aborted: boolean): boolean {
    return (
      facts.outcome === "aborted" &&
      aborted &&
      !this.stopRequested(run, facts, false) &&
      facts.haltGeneration === this.haltGeneration
    );
  }

  /** `aborted` (Pi's settle flag), a Stop of the child or a `cancel` since the turn started. */
  private stopRequested(run: PiRun, facts: SettledTurnFacts, aborted: boolean): boolean {
    return aborted || run.stopRequested || facts.cancelGeneration !== this.cancelGeneration;
  }

  /**
   * After `agent_settled` and `afterSettle`: whether the settled turn continues by itself
   * (`plan-continuation.ts`). Never in a program chat, nor when the turn did not finish or was
   * stopped, except a turn an argument guard aborted that the person did not also stop (its
   * `karst-source-generation-diagnostic` record decides, `readContinuationTurn`); when a message
   * waits (the host queue, Pi's steer or follow-up queue) or another turn is active; when a
   * question, approval or dialog is open; or when the answer's last line asks the person or says it
   * waits. The chain decides for the turns from `since`. A continuation supersedes the settled
   * turn's next-step ideas. A chat with a chain publishes the decision here, in the settle's
   * handler: `continuation` `none` or `starting`. A conversation the replay answers decides none of
   * its own: it sends the replay's recorded continuation turn (`settleReplayContinuation`).
   */
  private settleContinuation(
    run: PiRun,
    facts: SettledTurnFacts | undefined,
    aborted: boolean,
    since: number | undefined,
    sender: AppSenderV1 | undefined,
  ): void {
    const continuation = this.continuation;
    if (continuation === undefined) return;
    const none = () => this.action({ type: "continuation", outcome: "none" });
    if (this.repliedByReplay())
      return this.settleReplayContinuation(run, facts, aborted, since, sender);
    if (facts === undefined || since === undefined) return none();
    const guarded = this.guardAborted(run, facts, aborted);
    if (
      (!guarded && (facts.outcome !== "finished" || this.stopRequested(run, facts, aborted))) ||
      this.continuationRefused(run) !== undefined
    ) {
      continuation.end();
      return none();
    }
    const reading = this.readContinuation(since);
    if (reading.blocked) {
      continuation.end();
      return none();
    }
    const decision = continuation.decide({
      chained: facts.continued,
      saved: reading.saved,
      plan: reading.plan,
      earlierPlan: reading.earlierPlan,
      answer: reading.answer,
      home: reading.home,
      homeDraft: reading.homeDraft,
      stopped: guarded ? reading.stopped : undefined,
    });
    if (decision === null) return none();
    this.abortNextSteps();
    const details: HelmContinuationDetailsV1 = {
      v: 1,
      kind: decision.kind,
      triggerTurn: true,
      count: decision.count,
      limit: decision.limit,
    };
    // Every `starting` ends in the round's `agent_start`, a `not-started` or the child's `ended`.
    this.beginRound(run, decision.total, continuation.note(), details, sender);
  }

  /** Publishes `starting` and starts the round; every `starting` ends as `startRound` says. */
  private beginRound(
    run: PiRun,
    total: number,
    content: string,
    details: HelmContinuationDetailsV1,
    sender: AppSenderV1 | undefined,
  ): void {
    this.action({ type: "continuation", outcome: "starting", details });
    void this.startRound(run, {
      generation: this.continuationGeneration,
      continuation: total,
      content,
      details,
      sender,
    }).catch((error: unknown) => {
      this.reportFault("start an automatic continuation", error);
      this.replayRoundEnded("start-failed");
      this.publishNotStarted(run, "start-failed");
    });
  }

  /** The conversation's last reply came from the replay provider (`karst-replay/replay`). */
  private repliedByReplay(): boolean {
    const messages = this.state.messages;
    for (let at = messages.length - 1; at >= 0; at -= 1) {
      const message = messages[at]!;
      if (message.role === "assistant")
        return (
          message.provider === KARST_REPLAY_PROVIDER_ID && message.model === KARST_REPLAY_MODEL_ID
        );
    }
    return false;
  }

  /**
   * A replay conversation's settle: it decides no continuation of its own. The replay names the
   * scenario's continuation turn that follows the settled one, sent with its recorded note and
   * details; none when the turn was stopped (the person's Stop, the replay's stop line, a held stop)
   * or did not end as recorded, which stops the replay (`ProjectReplay.continuation`).
   */
  private settleReplayContinuation(
    run: PiRun,
    facts: SettledTurnFacts | undefined,
    aborted: boolean,
    since: number | undefined,
    sender: AppSenderV1 | undefined,
  ): void {
    this.continuation?.end();
    const none = () => this.action({ type: "continuation", outcome: "none" });
    const conversationId = this.conversationId();
    const ask = this.launch.replayContinuation;
    if (conversationId === undefined || ask === undefined) return none();
    // Settled as it would continue live: finished and not stopped, or aborted by an argument guard
    // (its run holds the guard's record; a recorded `stopped-call` continuation follows that), as
    // `settleContinuation` reads them. A refused round (a message waits, a question is open) cannot
    // follow the recording either; the replay logs its reason.
    const ended =
      facts === undefined
        ? null
        : this.guardAborted(run, facts, aborted)
          ? since !== undefined && this.readContinuation(since).stopped !== undefined
            ? "guarded"
            : null
          : facts.outcome === "finished" && !this.stopRequested(run, facts, aborted)
            ? "finished"
            : null;
    const next = ask(conversationId, ended, this.continuationRefused(run));
    if (next === undefined) return none();
    let details: HelmContinuationDetailsV1;
    try {
      details = ownHelmContinuationDetailsV1(next.details);
    } catch (error) {
      next.notStarted(`its details do not decode (${(error as Error).message})`);
      return none();
    }
    this.abortNextSteps();
    this.replayRoundNotStarted = next.notStarted;
    this.beginRound(run, next.total, next.content, details, sender);
  }

  /** A recorded continuation round decided and not started yet did not start: the replay stops. */
  private replayRoundEnded(why: string): void {
    const notStarted = this.replayRoundNotStarted;
    this.replayRoundNotStarted = undefined;
    notStarted?.(why);
  }

  /**
   * The live reason no continuation runs now, or undefined: the service is ending, the child
   * exited or changed, a round offer is pending, the role has no plan tool, a message waits,
   * another turn is active, or a question, approval or dialog is open.
   */
  private continuationRefused(run: PiRun): string | undefined {
    const state = this.state;
    if (this.closed || this.ending) return "the service is closing";
    if (this.run !== run || run.exit !== undefined) return "Pi exited or was replaced";
    if (this.roundOffer() !== undefined) return "a round offer is pending";
    if (!planToolGrantedV1(this.bound().policy().prompt.role)) return "the role has no plan tool";
    if (this.hostQueued() > 0 || state.queue.steering.length > 0 || state.queue.followUp.length > 0)
      return "a message waits";
    if (this.turnActive()) return "another turn is active";
    if (this.chatQuestionOpen()) return "a question is open";
    if (run.dialogs.size > 0) return "a dialog is open";
    return undefined;
  }

  private readContinuation(since: number): ReturnType<typeof readContinuationTurn> {
    const state = this.state;
    return readContinuationTurn({
      messages: state.messages,
      openQuestions: state.openQuestions,
      classifierWaiting: state.classifierWaiting,
      classifierTurn: state.classifierTurn,
      since,
    });
  }

  /**
   * A person's command arrived, or the child or its configuration is ending: the chain ends and no
   * continuation decided before it starts.
   */
  private interrupt(): void {
    this.continuationGeneration += 1;
    this.continuation?.end();
  }

  /** The live run's round offer, from the round's command until it settles. */
  private roundOffer(): PromptOffer | undefined {
    const run = this.run;
    if (run === undefined || run.exit !== undefined) return undefined;
    return run.promptOffers.find((offer) => offer.round !== undefined);
  }

  /**
   * Tell every prompt held on a round's offer whether the round started. Until each one dispatched,
   * `afterSettle` neither dequeues a send nor frees the writer, so a queued send never overtakes it.
   */
  private releaseHeldPrompts(round: RoundOffer, started: boolean): void {
    const held = round.held.splice(0);
    this.heldReleased += held.length;
    for (const resolve of held) resolve(started);
  }

  /** The live run's round offer that Pi has not started yet. */
  private unstartedRound(): PromptOffer | undefined {
    const run = this.run;
    if (run === undefined || run.exit !== undefined) return undefined;
    return run.promptOffers.find((offer) => offer.round !== undefined && !offer.started);
  }

  /**
   * A round decided under `dispatch` no longer holds: a person's command or a child's end raised its
   * generation, a `cancel` came, or the service is ending.
   */
  private roundStale(dispatch: RoundDispatch): boolean {
    return (
      this.closed ||
      this.ending ||
      this.cancelGeneration !== dispatch.cancelGeneration ||
      this.continuationGeneration !== dispatch.generation
    );
  }

  /**
   * A round decided on `run` that did not start ends its chain. A round overtaken (no `error`)
   * logs nothing; any other logs a note.
   */
  private roundNotStarted(run: PiRun, error: HelmContinuationStartErrorV1 | undefined): void {
    this.continuation?.end();
    this.replayRoundEnded(error ?? "overtaken by the person's command");
    if (error !== undefined)
      this.options.activity.emit({
        kind: "note",
        component: "plan-continuation",
        level: "info",
        message: "not-started",
        detail: { conversationId: this.conversationId() ?? null, error },
      });
    this.publishNotStarted(run, error);
  }

  /**
   * `continuation` `not-started`, the round's one end a client sees, unless an `ended` is published
   * or will be: the conversation ended, or `run` is being stopped other than for a quiet restart.
   */
  private publishNotStarted(run: PiRun, error: HelmContinuationStartErrorV1 | undefined): void {
    if (this.state.connection === "ended" || (run.stopRequested && !run.quietEnd)) return;
    this.action({
      type: "continuation",
      outcome: "not-started",
      ...(error === undefined ? {} : { error }),
    });
  }

  /**
   * A decided continuation: the round's `/karst-continuation` prompt through admission and the
   * prompt branch, as a person's prompt but for the classifier route. Counted in `commandsInFlight`
   * and followed by `afterSettle`, as a command is, so a refusal frees the writer. An `ok`
   * acknowledgement means Pi accepted the send; Pi's `agent_start` starts the round. An error
   * acknowledgement, a send failure (`extension_error`) or no start within the response timeout
   * retires the offer and ends the chain. `run` is the child whose settle decided it: its offer is
   * made there, or the round goes stale first.
   */
  private async startRound(
    run: PiRun,
    request: {
      readonly generation: number;
      /** The continuation's number among the request's continuations, for the turn record. */
      readonly continuation: number;
      readonly content: string;
      readonly details: unknown;
      /** The settled turn's sender. */
      readonly sender: AppSenderV1 | undefined;
    },
  ): Promise<void> {
    const dispatch: RoundDispatch = {
      generation: request.generation,
      cancelGeneration: this.cancelGeneration,
      token: `${CONTINUATION_TOKEN_PREFIX}${String(++this.rpcCounter)}`,
      continuation: request.continuation,
      sender: request.sender,
      offer: undefined,
      ack: undefined,
      policyChanged: false,
      unproven: false,
    };
    const payload = JSON.stringify({
      token: dispatch.token,
      content: request.content,
      details: request.details,
    });
    const id = `continuation-${String(++this.roundCounter)}`;
    this.commandsInFlight += 1;
    try {
      const response = await this.admit(() =>
        this.commandAdmitted(
          {
            id,
            command: { type: "prompt", message: `${CONTINUATION_COMMAND} ${payload}` },
            ...(this.state.contextToken === null
              ? {}
              : { expectedContextToken: this.state.contextToken }),
          },
          false,
          undefined,
          undefined,
          undefined,
          dispatch,
        ),
      );
      // An id-less failure fails every waiting command, so it does not prove Pi refused the round:
      // its offer stays and the acknowledgement decides, as for an accepted round. The decision
      // rests on the failure, not on the offer: Pi's lines read with it may have started and
      // settled the round, or failed it, before this resumes.
      const unproven = !response.ok && dispatch.unproven && run.exit === undefined;
      if (!response.ok && !unproven) {
        // `commandAdmitted` retired any offer it made. The acknowledgement will not come.
        const waiter = run.classifierRecords.get(dispatch.token);
        if (waiter !== undefined) {
          run.classifierRecords.delete(dispatch.token);
          waiter({ status: "error", reason: "not-acknowledged", detail: "the round was refused" });
        }
        // A round a person overtook ends silently; any other refusal is logged.
        this.roundNotStarted(
          run,
          this.roundStale(dispatch)
            ? undefined
            : dispatch.policyChanged
              ? "policy-changed"
              : "start-failed",
        );
        return;
      }
      // `commandAdmitted` makes the offer and its acknowledgement wait before Pi takes the prompt.
      // The extension acknowledges `ok` only once Pi took the send; none within the timeout fails it.
      const offer = dispatch.offer!;
      const ack = await dispatch.ack!;
      if (ack.status === "error") {
        this.roundFailed(run, offer, startError(ack.detail));
        return;
      }
      // Accepted: the run starts after `_prepareRun`. A Pi that neither starts it nor reports
      // `extension_error` within the response timeout is unresponsive and ends, as an unanswered
      // command does: retiring only the offer would leave Pi free to start the round untracked.
      if (!offer.started && run.promptOffers.includes(offer) && offer.round !== undefined) {
        const round = offer.round;
        const timeoutMs = this.launch.responseTimeoutMs;
        round.timer = setTimeout(() => {
          round.timer = undefined;
          if (!offer.started && run.promptOffers.includes(offer))
            this.failRun(
              run,
              helmSessionEnded(
                null,
                null,
                `Pi did not start the automatic continuation within ${String(timeoutMs)} ms and was stopped`,
              ),
            );
        }, timeoutMs);
        round.timer.unref?.();
      }
    } finally {
      this.commandsInFlight -= 1;
      this.afterSettle();
    }
  }

  /**
   * A round that will not start: its offer retires at once, which frees the writer and runs a held
   * prompt as itself, and the chain ends. A round Pi started anyway is left.
   */
  private roundFailed(run: PiRun, offer: PromptOffer, error: HelmContinuationStartErrorV1): void {
    if (offer.started || offer.round === undefined) return;
    if (offer.round.timer !== undefined) clearTimeout(offer.round.timer);
    offer.round.timer = undefined;
    // Retired already: the failure that retired it published the round's end.
    if (!run.promptOffers.includes(offer)) return;
    this.retireRefusedPrompt(run, offer);
    this.roundNotStarted(run, error);
  }

  /**
   * A person's `prompt` that arrived in a round's start gap: held on the offer, then sent as a
   * `steer` once the round started (it joins it), or as the prompt it was once the offer retired
   * without a start. A `cancel` while it waited cancels it, as it does a send.
   */
  private async heldPrompt(
    request: HelmCommandRequestV1,
    offer: PromptOffer,
    halt: number,
    sender: AppSenderV1 | undefined,
  ): Promise<HelmCommandResponseV1> {
    let released = false;
    const started =
      offer.started ||
      (await new Promise<boolean>((resolve) =>
        offer.round!.held.push((value) => {
          released = true;
          resolve(value);
        }),
      ));
    try {
      return await this.dispatchHeld(request, started, halt, sender);
    } finally {
      if (released) this.heldReleased -= 1;
    }
  }

  private async dispatchHeld(
    request: HelmCommandRequestV1,
    started: boolean,
    halt: number,
    sender: AppSenderV1 | undefined,
  ): Promise<HelmCommandResponseV1> {
    // A cancel, stop or abort since it arrived: it does not survive, as a queued send does not.
    if (halt !== this.haltGeneration) return this.refuse(request.id, conversationSendCancelled());
    const prompt = request.command as Extract<HelmCommandV1, { readonly type: "prompt" }>;
    const next: HelmCommandRequestV1 = started
      ? {
          ...request,
          command: {
            type: "steer",
            message: prompt.message,
            ...attachedOf(prompt),
            ...attachmentsOf(prompt),
            ...(prompt.pageContext === undefined ? {} : { pageContext: prompt.pageContext }),
          },
        }
      : request;
    let continuation: (() => Promise<HelmCommandResponseV1>) | undefined;
    const admitted = await this.admit(() =>
      this.commandAdmitted(
        next,
        false,
        (deferred) => {
          continuation = deferred;
        },
        undefined,
        undefined,
        undefined,
        sender,
      ),
    );
    const response = continuation === undefined ? admitted : await continuation();
    return started && response.ok ? { id: request.id, ok: true, command: "prompt" } : response;
  }

  // -------------------------------------------------------------------------------------------
  // Stop, exit, lease
  // -------------------------------------------------------------------------------------------

  private async stop(): Promise<void> {
    this.haltGeneration += 1;
    // A turn whose record is in flight finishes it (and a recorded handoff is sent) before Pi ends.
    await this.cancelClassifierTurn();
    // Cancel an in-flight start and end its Pi first, so `stop` never waits behind a stuck start.
    if (this.startAttempt !== undefined) this.startAttempt.cancelled = true;
    if (this.run !== undefined) this.terminate(this.run, "stop");
    await this.startPromise?.catch(() => undefined);
    const run = this.run;
    if (run === undefined) return;
    // Pi goes first, as `karst agent` does on exit: a detach waits for in-flight agent work, and
    // Pi must not start more while it waits. Finalization then releases the lease.
    this.terminate(run, "stop");
    await run.finalized;
    if (this.state.session?.id !== undefined)
      this.options.runMarkers?.markSettled(this.state.session.id);
  }

  /** Close stdin (Pi's orderly shutdown), then SIGTERM, then SIGKILL. */
  private terminate(run: PiRun, reason: "stop" | "shutdown"): void {
    run.stopRequested = true;
    if (run.terminating || run.exit !== undefined) return;
    run.terminating = true;
    const grace = this.launch.stopGraceMs;
    run.child.stdin.end();
    if (reason === "shutdown") run.child.kill("SIGTERM");
    run.timers.push(
      setTimeout(() => {
        if (run.exit === undefined) run.child.kill("SIGTERM");
      }, grace),
    );
    run.timers.push(
      setTimeout(() => {
        if (run.exit === undefined) run.child.kill("SIGKILL");
      }, grace * 2),
    );
  }

  private async finalize(
    run: PiRun,
    exit: { readonly exitCode: number | null; readonly signal: NodeJS.Signals | null },
  ): Promise<void> {
    const ended: PiExit = { exitCode: exit.exitCode, signal: exit.signal };
    run.exit = ended;
    run.outputClosed = true;
    this.lastExit = ended;
    for (const timer of run.timers) clearTimeout(timer);
    this.resolveAllPending(run, { kind: "exited" });
    this.wakeSettled(run, true);
    if (this.draftOnlyHold?.run === run) this.endDraftOnly();
    // The child ended: a window drops, a round in flight is marked, a held prompt runs as itself.
    this.interrupt();
    this.replayRoundEnded("Pi ended");
    for (const offer of run.promptOffers)
      if (offer.round !== undefined && !offer.started) {
        if (offer.round.timer !== undefined) clearTimeout(offer.round.timer);
        this.releaseHeldPrompts(offer.round, false);
      }
    this.classifierTurnState?.abort.abort();
    // A run waiting on its classifier question cannot be answered once Pi ended.
    this.runWait?.deliver(null);
    for (const resolve of run.classifierRecords.values())
      resolve({ status: "error", reason: "not-running", detail: "Pi exited" });
    run.classifierRecords.clear();
    for (const dialog of run.dialogs.values())
      if (dialog.timer !== undefined) clearTimeout(dialog.timer);
    run.dialogs.clear();
    const diagnostic =
      run.endDiagnostic ??
      (run.stopRequested ? undefined : helmSessionEnded(ended.exitCode, ended.signal));
    this.lastEndDiagnostic = run.endDiagnostic;
    // A turn Pi's exit ended can be retried: its re-run runs in its sender's tab.
    if (this.sender !== undefined) this.settledSender = this.sender;
    this.sender = undefined;
    this.recordTurn(run, {
      exitCode: ended.exitCode,
      signal: ended.signal,
      requested: run.stopRequested,
      ...(diagnostic === undefined ? {} : { diagnostic: diagnostic.code }),
    });
    // An instructions restart keeps the conversation live: its successor starts at once.
    if (!run.quietEnd) {
      this.action({
        type: "ended",
        exitCode: ended.exitCode,
        signal: ended.signal,
        ...(diagnostic === undefined ? {} : { diagnostic: diagnosticWire(diagnostic) }),
      });
    }
    try {
      await removeProviderConfiguration(this.launch.files, run.configuration);
    } catch (error) {
      this.reportFault("remove Helm launch files", error);
    }
    // `close` proves process exit; a claim is never released while Pi may still write its file.
    await run.childClosed;
    let claimReleased = true;
    if (this.options.claims !== undefined && run.claim !== undefined) {
      try {
        await this.options.claims.releaseAttachment(run.grant.attachmentId);
      } catch (error) {
        // An uncertain release stays durable; a future service must not guess this conversation free.
        claimReleased = false;
        this.reportFault("release the provider conversation claim", error);
      }
    }
    if (claimReleased) await this.releaseRunLease(run);
    if (this.run === run) this.run = undefined;
    this.syncAttachment();
    // Pi ended: the turn's writer hold ends with it; a stop already cleared the queue.
    this.afterSettle();
  }

  private async releaseRunLease(run: PiRun): Promise<void> {
    if (run.leaseReleased) return;
    try {
      await this.options.attachment.releaseAgent(run.grant);
      run.leaseReleased = true;
    } catch (error) {
      this.reportFault("release Helm agent attachment", error);
    }
  }

  private async releaseAfterFailedLaunch(
    grant: AgentGrantIdentityV1,
    configuration: PreparedProviderConfiguration | undefined,
  ): Promise<void> {
    if (this.options.claims !== undefined) {
      try {
        await this.options.claims.abandonUnlaunched(grant.attachmentId);
      } catch (error) {
        this.reportFault("abandon the unlaunched provider claim", error);
        return;
      }
    }
    try {
      await removeProviderConfiguration(this.launch.files, configuration);
    } catch (error) {
      this.reportFault("remove Helm launch files", error);
    }
    try {
      await this.options.attachment.releaseAgent(grant);
    } catch (error) {
      this.reportFault("release Helm agent attachment", error);
    }
  }

  // -------------------------------------------------------------------------------------------
  // Diagnostics
  // -------------------------------------------------------------------------------------------

  private refuse(requestId: string, error: ProjectServiceDiagnosticError): HelmCommandResponseV1 {
    const diagnostic = diagnosticWire(error);
    if (!this.quietRefusals.has(requestId))
      this.notice({ kind: "command-refused", requestId, diagnostic });
    return { id: requestId, ok: false, failure: { kind: "diagnostic", diagnostic } };
  }

  private notRunning(): ProjectServiceDiagnosticError {
    if (this.lastEndDiagnostic !== undefined) return this.lastEndDiagnostic;
    return this.lastExit === undefined
      ? helmSessionEnded(null, null, "Pi is not running; send start first")
      : helmSessionEnded(this.lastExit.exitCode, this.lastExit.signal);
  }

  private closing(): ProjectServiceDiagnosticError {
    return agentAttachmentRefused(this.agentSocketPath, "held", "project runtime is closing");
  }

  private systemDiagnostic(error: unknown): ProjectServiceDiagnosticError {
    if (isProjectServiceDiagnosticError(error)) return error;
    return projectHostFailed(
      this.options.project.karstDirectory,
      "session-state-failed",
      `Helm: ${errorDetail(error)}`,
      error,
    );
  }

  private claimDiagnostic(
    error: ProviderSessionClaimError,
    sessionId: string,
  ): ProjectServiceDiagnosticError {
    return providerSessionInUse("pi", sessionId, error.reason);
  }

  /** Operator-visible cleanup faults go to the terminal activity log, never to the panel. */
  private reportFault(action: string, error: unknown): void {
    try {
      this.options.activity.emit({
        kind: "note",
        component: "helm",
        level: "error",
        message: `could not ${action}: ${isProjectDiagnosticError(error) ? error.code : errorDetail(error)}`,
      });
    } catch {
      // Observation cannot change a settled transition.
    }
  }
}

/** One client's subscription to one conversation. */
interface ConversationSubscription {
  /** Delivery to the client's open stream; undefined while no stream delivers it. */
  delivery: { unsubscribe(): void } | undefined;
  /** A creator's hold the client has not named (`subscribeCreator`); a header omitting it keeps it. */
  created: boolean;
}

interface ClientStream {
  readonly sink: (frame: HelmConversationFrameV1) => void;
  readonly ended: () => void;
}

/** One browser client (tab): its subscription set and its one events stream. */
interface ConversationClient {
  readonly subscriptions: Map<string, ConversationSubscription>;
  stream: ClientStream | undefined;
  /** In-flight requests, stream opens included; the client does not retire while any runs. */
  requests: number;
  retirement: ReturnType<typeof setTimeout> | undefined;
  /** Stream opens and subscription changes apply in arrival order. */
  tail: Promise<void>;
}

/** A client without a stream or a request for this long is forgotten, its subscriptions with it. */
const CLIENT_RETIREMENT_MS = 30_000;

/** A generation run's hold on its program's child (`ensureProgramChild`). */
interface ProgramRunHold {
  count: number;
  readonly child: HelmSession;
  /** The last error Pi reported since the first hold. */
  piError: string | null;
  readonly unobserve: () => void;
}

function programChildState(child: HelmSession): ProgramChildStateV1 {
  const { contextToken, connection } = child.currentState();
  return { contextToken, connection };
}

/**
 * The project's conversations. Each live conversation has one child with its own reducer
 * and replay ring. Each client (browser tab) has a subscription set and one events stream that
 * carries every subscribed conversation; commands name their conversation. A child stays alive
 * while any client subscribes to it and stops once its turn has settled after the last subscriber
 * left (a running turn continues). A subscribed stored conversation without a child is
 * shown from its session file without starting Pi.
 */
export class HelmSessionSet implements ProjectHelmPort, ProjectHelmManagementPort {
  /** Answers what needs no Pi: the attachment view, accepted source reads, the classifier stores. */
  private readonly idle: HelmSession;
  private readonly childOptions: HelmSessionOptions;
  private readonly launch: StoredUsageLaunch;
  private readonly children = new Map<string, HelmSession>();
  /** The unreadable set-aside notices the last catalogue counted (`catalogue`). */
  private unreadableNotices = 0;
  private readonly pendingChildren = new Set<HelmSession>();
  /** Snapshots of subscribed stored conversations without a child, each a fresh incarnation. */
  private readonly idleViews = new Map<
    string,
    Extract<HelmSseRecordV1, { readonly kind: "snapshot" }>
  >();
  private readonly clients = new Map<string, ConversationClient>();
  /** `launch.holdPi` and the extension path it warms; absent for a launch with its own spawn and no hold. */
  private readonly holdPi: (() => () => void) | undefined;
  /** Releases the Pi Worker hold taken while any client's events stream is open. */
  private piRelease: (() => void) | undefined;
  /**
   * Helm chats this service minted on which no Pi launched yet: no session file can exist for
   * them, so their views and first start list no store. A child's start takes its id out.
   */
  private readonly unlaunched = new Set<string>();
  /** Open preview questions by conversation id, held until resolved: a view or child shows them. */
  private readonly previewQuestions = new Map<string, Map<string, HelmPreviewQuestion>>();
  /** Conversations whose unsubscribed child waits to stop once settled. */
  private readonly retiring = new Set<string>();
  /**
   * Programs whose child a generation run holds, from `ensureProgramChild` to `releaseProgramChild`
   * (counted; both serialized). Helm's own record: retirement and the host queue read it, and the
   * runner's requests (`programChildRequest`) reach the child it holds, whose Pi errors it keeps.
   */
  private readonly runHeld = new Map<string, ProgramRunHold>();
  /** Program conversation children: conversation session id → program id. */
  private readonly programOfSession = new Map<string, string>();
  /** Project-wide Settings. */
  private readonly management: ReturnType<typeof createHelmManagement>;
  /** Raised by every configuration save; a child launched under an older revision is `pending-apply`. */
  private configurationRevision = 0;
  private configurationTail = Promise.resolve();
  private readonly configurationMutations = new Set<AbortController>();
  private transitionTail = Promise.resolve();
  /** Commands numbered on arrival; per conversation, the arrival of the latest `cancel` that ran. */
  private commandArrivals = 0;
  private readonly lastCancel = new Map<string, number>();
  /** The newest created-programs read per conversation (`readCreatedPrograms`). */
  private readonly programReads = new Map<string, number>();
  private programReadCounter = 0;
  private closed = false;
  /** A restart or reset was taken (`endTurns`): commands refuse as while closing. */
  private ending = false;
  /** The turns `endTurns` ended, settling. */
  private turnsEnding: Promise<void> | undefined;
  private closePromise: Promise<void> | undefined;
  private readonly unobservePrograms: () => void;
  /** Every program conversation's policy, derived from `agent.programChatProjectSource`. */
  private readonly programPolicy: ConversationPolicyV1;
  /**
   * The app requests of every conversation (`app-requests.ts`): one registry, so a tab runs one
   * request at a time across them. It reads a conversation's counted pages and newest served
   * release when a request opens, and the gateway's carrier record for a document or a tab.
   */
  private readonly appRequests = new AppRequests(
    {
      pages: (conversationId) => this.countedPages(conversationId),
      cursor: (conversationId) => this.children.get(conversationId)?.servingCursor(),
      // Read through `options` at each lookup: this initializer runs before the constructor body.
      carriers: {
        of: (clientId) => this.options.carriers?.of(clientId),
        newest: (tabId) => this.options.carriers?.newest(tabId),
        connected: () => this.options.carriers?.connected() ?? 0,
      },
    },
    () => this.options.launch?.appRequestDeadlineMs?.() ?? APP_REQUEST_DEADLINE_MS,
  );
  /** The registry on this service's clock: its actions reach the conversation's child. */
  private readonly appDriver = driveAppRequests(this.appRequests, (conversationId, action) =>
    this.children.get(conversationId)?.appRequestAction(action),
  );

  /**
   * The conversation whose child holds `attachmentId`: its id, its binding now and who started its
   * running chat turn (its `await_program` conversation and placements). Undefined when no
   * child holds it or the child's conversation is not known yet.
   */
  conversationForAttachment(attachmentId: string):
    | {
        readonly conversationId: string;
        readonly binding: ConversationBindingV1;
        readonly origin: "app" | "panel";
        /** The row owner; a question records it as who may answer. */
        readonly ownerUserId: string | null;
      }
    | undefined {
    for (const child of [...this.children.values(), ...this.pendingChildren]) {
      if (child.currentAttachmentId() !== attachmentId) continue;
      const conversationId = child.conversationId();
      return conversationId === undefined
        ? undefined
        : {
            conversationId,
            binding: child.binding(conversationId),
            origin: child.turnOrigin(),
            ownerUserId: this.conversationOwner(conversationId),
          };
    }
    return undefined;
  }
  /**
   * Pi's read_page_context for the attachment's conversation: the snapshot it kept under
   * `snapshotId`, or undefined when no live conversation holds the attachment or it keeps no such id.
   */
  readPageContext(attachmentId: string, snapshotId: string): PageContextToolResultV1 | undefined {
    for (const child of [...this.children.values(), ...this.pendingChildren]) {
      if (child.currentAttachmentId() === attachmentId) return child.readPageContext(snapshotId);
    }
    return undefined;
  }
  /**
   * The session file an attachment read of `conversationId` reads: its live child's verified file,
   * else the store's file for the id. Never the catalogue, which parses every session file.
   */
  private async attachmentSessionFile(
    conversationId: string,
  ): Promise<string | ProjectServiceDiagnosticError | undefined> {
    if (this.unlaunched.has(conversationId)) return undefined;
    return (
      this.children.get(conversationId)?.sessionFile() ??
      conversationSessionFile(
        conversationStoreDirectory(this.options.project.karstDirectory),
        conversationId,
      )
    );
  }

  /**
   * One attachment of conversation `conversationId` as sent (`helm-attachment-read.ts`): an image
   * by its user message's timestamp and content index, or an image or file by attachment id. A
   * live conversation's newest message may not be written yet: Pi emits before it appends, so it
   * answers `missing` until then. The route reaches it through `conversationsReachedBy`; a save by
   * id calls it with the caller's conversation (`conversationForAttachment`).
   */
  async readAttachment(
    conversationId: string,
    query: ConversationAttachmentQuery,
  ): Promise<ConversationAttachmentRead> {
    const path = await this.attachmentSessionFile(conversationId);
    if (path === undefined) return { kind: "missing" };
    if (typeof path !== "string") return { kind: "refused", diagnostic: path };
    return readSessionAttachment(path, query);
  }

  /**
   * `bash`'s `/attachments` for agent attachment `attachmentId`: every text file kept in the
   * session file of the conversation whose child holds it, each under the name its message's
   * block lists (`listedFileName`), so the listed path resolves. None when no child holds it.
   */
  async attachmentFiles(attachmentId: string): Promise<
    | {
        readonly kind: "read";
        readonly files: readonly {
          readonly id: string;
          readonly name: string;
          readonly text: string;
        }[];
      }
    | { readonly kind: "refused"; readonly diagnostic: { code: string; message: string } }
  > {
    const conversationId = [...this.children.values(), ...this.pendingChildren]
      .find((child) => child.currentAttachmentId() === attachmentId)
      ?.conversationId();
    const path =
      conversationId === undefined ? undefined : await this.attachmentSessionFile(conversationId);
    if (path === undefined) return { kind: "read", files: [] };
    if (typeof path !== "string")
      return { kind: "refused", diagnostic: { code: path.code, message: path.message } };
    const files = await sessionAttachmentFiles(path);
    return {
      kind: "read",
      files: files.map((file) => ({
        id: file.id,
        name: listedFileName(file.name),
        text: file.text,
      })),
    };
  }

  /**
   * `attachment_save`'s read for agent attachment `attachmentId`: attachment `id` of the
   * conversation `conversationForAttachment` finds for it, through the lookup by id
   * (`readAttachment`, with its count rule), as sent: an image block's decoded bytes, or a file's
   * text as UTF-8. No other conversation's attachments resolve. `no-conversation` while no child
   * holds the attachment or its Pi has no conversation yet; `missing` for an id that names nothing
   * or two different attachments.
   */
  async attachmentBytes(
    attachmentId: string,
    id: string,
  ): Promise<
    | { readonly kind: "read"; readonly bytes: Uint8Array }
    | { readonly kind: "missing" | "no-conversation" }
    | {
        readonly kind: "refused";
        readonly diagnostic: Pick<
          ProjectServiceDiagnosticError,
          "code" | "fault" | "message" | "repair"
        >;
      }
  > {
    const conversation = this.conversationForAttachment(attachmentId);
    if (conversation === undefined) return { kind: "no-conversation" };
    const read = await this.readAttachment(conversation.conversationId, { kind: "id", id });
    if (read.kind === "missing") return read;
    if (read.kind === "refused") {
      const { code, fault, message, repair } = read.diagnostic;
      return { kind: "refused", diagnostic: { code, fault, message, repair } };
    }
    return {
      kind: "read",
      bytes:
        read.kind === "image"
          ? Uint8Array.from(Buffer.from(read.data, "base64"))
          : new TextEncoder().encode(read.text),
    };
  }

  /**
   * A saved write's render evidence from the conversation whose child holds `attachmentId`
   * (`HelmSession.renderEvidence`); undefined when no child holds it, as for a terminal attachment.
   * An answer that showed too little carries `observe`, its routes empty, when an app request of
   * the turn's sender could run now (`AppRequests.canRun`); authoring names the routes.
   */
  async renderEvidence(
    attachmentId: string,
    request: RenderEvidenceRequestV1,
    signal?: AbortSignal,
  ): Promise<SourceTargetRenderedV1 | undefined> {
    for (const child of [...this.children.values(), ...this.pendingChildren]) {
      if (child.currentAttachmentId() !== attachmentId) continue;
      const rendered = await child.renderEvidence(request, signal);
      const conversationId = child.conversationId();
      return conversationId !== undefined &&
        observeHinted(rendered) &&
        this.appRequests.canRun(conversationId, child.turnSender())
        ? withObserve(rendered, [])
        : rendered;
    }
    return undefined;
  }
  /**
   * One `app_observe` or `app_act` call of the conversation whose child holds `attachmentId`: a
   * request the running turn's sender's tab runs (`app-requests.ts`), answered with its result or
   * the refusal that ended it. `signal` cancels it. An act that names a `snapshotId` carries the
   * document's token of that observation, or {@link APP_UNKNOWN_OBSERVATION_TOKEN} when the child
   * no longer keeps it: the document then refuses the list `target-stale`, so an evicted or unknown
   * snapshot runs no step.
   */
  async appRequest(
    attachmentId: string,
    request: AppRequestV1,
    signal?: AbortSignal,
  ): Promise<AppRequestResultV1> {
    for (const child of [...this.children.values(), ...this.pendingChildren]) {
      const conversationId = child.conversationId();
      if (child.currentAttachmentId() !== attachmentId || conversationId === undefined) continue;
      const sender = child.turnSender();
      const token =
        request.kind === "act" && request.snapshotId !== undefined
          ? (child.observation(request.snapshotId)?.token ?? APP_UNKNOWN_OBSERVATION_TOKEN)
          : undefined;
      const result = await this.appDriver.call(
        { conversationId, request, sender, ...(token === undefined ? {} : { token }) },
        signal,
      );
      // A cancelled call's result reaches no model: the log keeps its entries for the next one.
      return signal?.aborted === true ? result : child.withAppLog(result, sender);
    }
    return appDetachedV1(request.kind, "no-chat");
  }
  /**
   * A document that reached this set opened its carrier (`ProjectHelmPort.carrierOpened`); the
   * gateway's record holds the tab it named.
   */
  carrierOpened(clientId: string): void {
    this.appDriver.apply(this.appRequests.carrierOpened(clientId, Date.now()));
  }
  /** A document's carrier ended: an app request it runs waits for it or its successor. */
  carrierEnded(clientId: string): void {
    this.appDriver.apply(this.appRequests.carrierEnded(clientId, Date.now()));
  }
  /**
   * A conversation's counted pages, as render evidence counts them: its subscribed clients on the
   * gateway's feed.
   */
  private countedPages(conversationId: string): ReadonlySet<string> {
    const feed = this.options.feedClients?.() ?? new Set<string>();
    const pages = new Set<string>();
    for (const [clientId, client] of this.clients)
      if (client.subscriptions.has(conversationId) && feed.has(clientId)) pages.add(clientId);
    return pages;
  }
  /**
   * A document's answer to an app request, taken here: it needs no child's turn and never reaches
   * Pi. Only the open request's target document is heard; anything else refuses `context-stale`.
   * A result's snapshot is received before the request closes, so the call answers what receipt
   * kept. A forged command under the target's client id is indistinguishable and accepted (D27).
   */
  private async appCommand(
    clientId: string,
    conversationId: string,
    id: string,
    command: Extract<
      HelmCommandV1,
      { readonly type: "app_started" | "app_step" | "app_result" | "app_stop" }
    >,
  ): Promise<HelmCommandResponseV1> {
    const { requestId } = command;
    const ok: HelmCommandResponseV1 = { id, ok: true, command: command.type };
    const stale = (detail = "no such app request is open for this document") =>
      this.refuse(id, command.type, "context-stale", detail);
    const requests = this.appRequests;
    if (command.type === "app_started")
      return requests.started(conversationId, requestId, clientId, command.from, command.visibility)
        ? ok
        : stale();
    if (command.type === "app_step")
      return requests.step(conversationId, requestId, clientId, command.index, command.steps)
        ? ok
        : stale("no such step of an open app request is expected from this document");
    if (command.type === "app_stop") {
      const stopped = requests.stop(conversationId, requestId, clientId, Date.now());
      if (stopped === undefined) return stale();
      this.appDriver.apply(stopped);
      return ok;
    }
    if (!requests.expects(conversationId, requestId, clientId)) return stale();
    if (!requests.expects(conversationId, requestId, clientId, true))
      return stale("app_started must precede app_result");
    const { visibility, steps } = command;
    const answered = { visibility, ...(steps === undefined ? {} : { steps }) };
    const child = this.children.get(conversationId);
    // A string: why the service did not take the document's snapshot.
    const page =
      "unavailable" in command || child === undefined
        ? undefined
        : await child.receiveObservation(command.pageContext);
    const closed = requests.result(
      conversationId,
      requestId,
      clientId,
      "unavailable" in command
        ? { ...answered, unavailable: command.unavailable }
        : page === undefined
          ? { ...answered, unavailable: "agent-stopped" }
          : typeof page === "string"
            ? { ...answered, unavailable: "snapshot-unread", detail: page }
            : {
                ...answered,
                release: command.release,
                page,
                ...(command.interrupted === true ? { interrupted: true as const } : {}),
                ...(command.settled === false && command.pending !== undefined
                  ? { settled: false as const, pending: command.pending }
                  : {}),
              },
      Date.now(),
    );
    // The request closed while its snapshot was received.
    if (closed === undefined) return stale();
    if (!("unavailable" in command) && page !== undefined && typeof page !== "string")
      child?.keepObservation({ snapshotId: page.snapshotId, token: command.token, clientId });
    this.appDriver.apply(closed);
    return ok;
  }
  questionAction(
    question: HelmQuestion,
    action: Extract<HelmActionV1, { type: "question-opened" | "question-resolved" }>,
  ): void {
    this.children.get(question.sessionId)?.questionAction(action);
  }
  /**
   * Shows a streamed call's preview question on the call's tool row in the conversation that owns
   * the call: the one whose id, its Pi session id, is the call's attachment key. The set holds the
   * question until it resolves, so a conversation without a child shows it in its idle view and a
   * child that starts later receives it. False, and nothing shown, for a call without a tool call
   * id, a key that names no conversation (no index row and no child: a terminal attachment's own
   * key), a policy that refuses `answer_preview`, or a question the wire would not carry (noted
   * as an activity warning): nothing could answer it, and the save asks.
   */
  askPreview(call: SourceTargetPreviewCallRefV1, asked: SourceTargetPreviewQuestionV1): boolean {
    const sessionId = call.attachmentKey;
    if (this.closed || this.ending || call.toolCallId === undefined) return false;
    if (
      (!this.children.has(sessionId) && this.options.conversations?.row(sessionId) === undefined) ||
      policyRefusesCommand(this.rowPolicy(sessionId), "answer_preview")
    )
      return false;
    let question: HelmPreviewQuestion;
    try {
      question = ownHelmQuestion({
        kind: "preview",
        questionId: asked.questionId,
        toolCallId: call.toolCallId,
        sessionId,
        placement: "chat",
        ...(asked.admission === undefined ? {} : { admission: asked.admission }),
        ...(asked.shape === undefined ? {} : { shape: asked.shape }),
      }) as HelmPreviewQuestion;
    } catch (error) {
      try {
        this.options.activity.emit({
          kind: "note",
          component: "helm",
          level: "warn",
          message: `could not show a preview question: ${errorDetail(error)}`,
        });
      } catch {
        // Observation cannot change what the call asks.
      }
      return false;
    }
    const open = this.previewQuestions.get(sessionId) ?? new Map<string, HelmPreviewQuestion>();
    open.set(question.questionId, question);
    this.previewQuestions.set(sessionId, open);
    this.previewAction(sessionId, { type: "question-opened", question });
    return true;
  }
  /** The call's preview question closed: its tool row stops showing it. */
  resolvePreview(call: SourceTargetPreviewCallRefV1, questionId: string): void {
    const sessionId = call.attachmentKey;
    const open = this.previewQuestions.get(sessionId);
    if (open?.delete(questionId) !== true) return;
    if (open.size === 0) this.previewQuestions.delete(sessionId);
    this.previewAction(sessionId, { type: "question-resolved", questionId, placement: "chat" });
  }
  /**
   * The type errors of the candidate a streamed call last painted (0: a clean one) reach the call's
   * tool row in the conversation its key names. Only a running child streams a call, so a key
   * without one, or a call without a tool call id, shows nothing; the call's result drops it.
   */
  previewTypeErrors(call: SourceTargetPreviewCallRefV1, count: number): void {
    if (this.closed || this.ending || call.toolCallId === undefined) return;
    this.children.get(call.attachmentKey)?.previewTypeErrors(call.toolCallId, count);
  }
  /** A preview question's change reaches the conversation's child, else its idle view. */
  private previewAction(
    conversationId: string,
    action: Extract<HelmActionV1, { type: "question-opened" | "question-resolved" }>,
  ): void {
    const child = this.children.get(conversationId);
    if (child !== undefined) {
      child.questionAction(action);
      return;
    }
    const view = this.idleViews.get(conversationId);
    if (view === undefined) return;
    this.idleViews.set(conversationId, this.reducedView(view, [action]));
    this.rebind(conversationId);
  }
  /** `view` with `actions` applied, as a fresh snapshot. */
  private reducedView(
    view: Extract<HelmSseRecordV1, { readonly kind: "snapshot" }>,
    actions: readonly HelmActionV1[],
  ): Extract<HelmSseRecordV1, { readonly kind: "snapshot" }> {
    let state = view.state;
    for (const action of actions) state = reduceHelm(state, { kind: "action", action });
    const record = ownHelmSseRecordV1({
      kind: "snapshot",
      incarnation: randomToken(12, "base64url"),
      seq: 0,
      state,
    });
    if (record.kind !== "snapshot") throw new TypeError("conversation view is not a snapshot");
    return Object.freeze(record);
  }
  /** The conversation's held preview questions, as the actions that open them. */
  private previewOpenings(
    conversationId: string,
  ): readonly Extract<HelmActionV1, { type: "question-opened" }>[] {
    return [...(this.previewQuestions.get(conversationId)?.values() ?? [])].map((question) => ({
      type: "question-opened",
      question,
    }));
  }

  constructor(private readonly options: HelmSessionOptions) {
    this.childOptions = {
      ...options,
      configurationRevision: () => this.configurationRevision,
      launchSelection: () => this.management.launchSelection(),
      karstKeys: options.karstKeys ?? (() => this.management.karstKeys),
      clientTab: (clientId) => this.appRequests.lastTabOf(clientId),
      programRunHeld: (programId) => this.runHeld.has(programId),
      attachment: {
        ...options.attachment,
        terminalHeld: () =>
          (options.attachment.heldAttachmentIds?.() ?? []).some(
            (id) =>
              ![...this.children.values(), ...this.pendingChildren].some(
                (child) => child.currentAttachmentId() === id,
              ),
          ),
      },
    };
    this.idle = new HelmSession(this.childOptions);
    this.programPolicy = conversationPolicyV1(
      "program",
      options.programProjectSource === true ? {} : { projectTarget: false },
    );
    this.unobservePrograms =
      options.observeCreatedPrograms?.(() => {
        void this.refreshConversations();
      }) ?? (() => undefined);
    const launch = { ...defaultHelmLaunchDependencies(), ...options.launch };
    this.launch = launch;
    // Warming belongs with the Pi Worker's spawn: a launch with its own spawn warms only through its own hold.
    const holdPi = options.launch?.spawn === undefined ? launch.holdPi : options.launch.holdPi;
    this.holdPi = holdPi === undefined ? undefined : () => holdPi(launch.piExtensionPath());
    this.management = createHelmManagement({
      session: {
        configurationState: (conversationId) => this.configurationStateOf(conversationId),
        withConfigurationMutation: (operation) => this.withConfigurationMutation(operation),
        markConfigurationPending: () => {
          this.configurationRevision += 1;
        },
        anyPendingApply: () =>
          [...this.children.values()].some(
            (child) => child.configurationState().status === "pending-apply",
          ),
        applyConfiguration: (conversationId, precondition) =>
          this.applyConfiguration(conversationId, precondition),
        routesChanged: () => {
          void this.refreshConversations();
        },
      },
      project: options.project,
      env: launch.ambientEnv,
      preferences: launch.preferences,
      classifier: this.idle.classifier,
      instructionSets: helmInstructionSets(
        options.instructionSets.projectDefault,
        options.instructionSets.registry,
      ),
      ...(launch.configuration === undefined ? {} : { configuration: launch.configuration }),
      ...(launch.providerPolicy === undefined ? {} : { policy: launch.providerPolicy }),
      ...(launch.replayBaseUrl === undefined ? {} : { replayBaseUrl: launch.replayBaseUrl }),
      ...(launch.replayServed === undefined ? {} : { replayServed: launch.replayServed }),
    });
  }

  // -------------------------------------------------------------------------------------------
  // Clients, streams and subscriptions
  // -------------------------------------------------------------------------------------------

  private client(clientId: string): ConversationClient {
    let client = this.clients.get(clientId);
    if (client === undefined) {
      client = {
        subscriptions: new Map(),
        stream: undefined,
        requests: 0,
        retirement: undefined,
        tail: Promise.resolve(),
      };
      this.clients.set(clientId, client);
    }
    return client;
  }

  private async hold<T>(
    clientId: string,
    operation: (client: ConversationClient) => Promise<T>,
  ): Promise<T> {
    const client = this.client(clientId);
    client.requests += 1;
    this.cancelRetirement(client);
    try {
      return await operation(client);
    } finally {
      client.requests -= 1;
      this.scheduleRetirement(clientId, client);
    }
  }

  private serialClient<T>(client: ConversationClient, operation: () => Promise<T>): Promise<T> {
    const previous = client.tail;
    let release!: () => void;
    client.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous.then(operation).finally(release);
  }

  private cancelRetirement(client: ConversationClient): void {
    if (client.retirement !== undefined) clearTimeout(client.retirement);
    client.retirement = undefined;
  }

  private scheduleRetirement(clientId: string, client: ConversationClient): void {
    if (
      this.closed ||
      client.stream !== undefined ||
      client.requests !== 0 ||
      this.clients.get(clientId) !== client
    )
      return;
    this.cancelRetirement(client);
    client.retirement = setTimeout(() => {
      client.retirement = undefined;
      if (
        this.clients.get(clientId) === client &&
        client.stream === undefined &&
        client.requests === 0
      )
        this.retireClient(clientId, client);
    }, CLIENT_RETIREMENT_MS);
    client.retirement.unref?.();
  }

  private retireClient(clientId: string, client: ConversationClient): void {
    this.cancelRetirement(client);
    this.clients.delete(clientId);
    for (const conversationId of [...client.subscriptions.keys()])
      this.dropSubscription(client, conversationId);
  }

  /** Gateway reset or client end: the client id is no longer issued. Its stream ends and its set clears now. */
  releaseClient(clientId: string): void {
    // Its document can open no carrier under this id again.
    this.carrierEnded(clientId);
    const client = this.clients.get(clientId);
    if (client === undefined) return;
    this.endStream(client);
    this.retireClient(clientId, client);
  }

  private detachAll(client: ConversationClient): void {
    for (const subscription of client.subscriptions.values()) {
      subscription.delivery?.unsubscribe();
      subscription.delivery = undefined;
    }
  }

  private endStream(client: ConversationClient): void {
    const stream = client.stream;
    if (stream === undefined) return;
    client.stream = undefined;
    this.syncPiHold();
    this.detachAll(client);
    try {
      stream.ended();
    } catch {
      /* The gateway's stream already ended. */
    }
  }

  /**
   * Holds the Pi Worker warm while any client has its events stream open (Helm is open), so a
   * first send finds Pi loaded; the Worker's idle stop applies once the last stream closed. A hold
   * that cannot be taken changes nothing: the first send then starts the Worker.
   */
  private syncPiHold(): void {
    const connected =
      !this.closed && [...this.clients.values()].some((client) => client.stream !== undefined);
    if (connected && this.piRelease === undefined && this.holdPi !== undefined) {
      try {
        this.piRelease = this.holdPi();
      } catch {
        /* Not warmed: the first send starts the Worker. */
      }
    } else if (!connected && this.piRelease !== undefined) {
      const release = this.piRelease;
      this.piRelease = undefined;
      release();
    }
  }

  private watched(conversationId: string): boolean {
    for (const client of this.clients.values())
      if (client.subscriptions.has(conversationId)) return true;
    return false;
  }

  /**
   * The browser clients subscribed to `conversationId` reach its live child, whose render evidence
   * counts only them. They are the gateway's client ids, the same that post render reports.
   */
  private publishSubscribers(conversationId: string): void {
    const child = this.children.get(conversationId);
    if (child === undefined) return;
    const clientIds = new Set<string>();
    for (const [clientId, client] of this.clients)
      if (client.subscriptions.has(conversationId)) clientIds.add(clientId);
    child.observeSubscribers(clientIds);
    // A document that replaced an app request's target may now be a counted page.
    this.appDriver.apply(this.appRequests.pagesChanged(conversationId, Date.now()));
  }

  renderReportWanted(clientId: string, reloadedFrom?: string): boolean {
    return [clientId, reloadedFrom].some(
      (id) => id !== undefined && (this.clients.get(id)?.subscriptions.size ?? 0) > 0,
    );
  }

  /**
   * The report reaches the live children of the conversations the client, or the client its
   * document replaced (`reloadedFrom`), is subscribed to: a replacement may report before it
   * subscribes. No other conversation keeps it.
   */
  renderReport(clientId: string, report: RenderReport): void {
    const conversations = new Set<string>();
    for (const id of [clientId, report.reloadedFrom])
      if (id !== undefined)
        for (const conversationId of this.clients.get(id)?.subscriptions.keys() ?? [])
          conversations.add(conversationId);
    for (const conversationId of conversations)
      this.children.get(conversationId)?.observeRenderReport(clientId, report);
  }

  /**
   * Page events the gateway admitted for the client reach the live children of the conversations
   * it is subscribed to: entries of their event logs. No other conversation keeps them.
   */
  pageEvents(clientId: string, entries: readonly AppLogEntryV1[], dropped: number): void {
    for (const conversationId of this.clients.get(clientId)?.subscriptions.keys() ?? [])
      this.children.get(conversationId)?.observePageEvents(clientId, entries, dropped);
  }

  private dropSubscription(client: ConversationClient, conversationId: string): void {
    const subscription = client.subscriptions.get(conversationId);
    if (subscription === undefined) return;
    subscription.delivery?.unsubscribe();
    client.subscriptions.delete(conversationId);
    this.publishSubscribers(conversationId);
    if (this.watched(conversationId)) return;
    this.idleViews.delete(conversationId);
    void this.retireUnwatched(conversationId);
  }

  /** Keeps a conversation this client created (or forked) alive until the client subscribes or retires. */
  private subscribeCreator(client: ConversationClient, conversationId: string): void {
    if (client.subscriptions.has(conversationId)) return;
    client.subscriptions.set(conversationId, { delivery: undefined, created: true });
    this.publishSubscribers(conversationId);
    this.attach(client, conversationId, null);
  }

  /**
   * Deliver `conversationId` to the client's open stream: the records after `cursor` when they are
   * resumable, else one snapshot, then live records. Replaces an earlier delivery.
   */
  private attach(
    client: ConversationClient,
    conversationId: string,
    cursor: HelmCursorV1 | null,
  ): void {
    const subscription = client.subscriptions.get(conversationId);
    const stream = client.stream;
    if (subscription === undefined || stream === undefined) return;
    subscription.delivery?.unsubscribe();
    subscription.delivery = undefined;
    const send = (record: HelmSseRecordV1): void => {
      if (client.stream === stream) stream.sink({ ...record, conversationId });
    };
    const child = this.children.get(conversationId);
    if (child !== undefined) {
      const delivery = child.subscribe(
        cursor === null ? undefined : formatHelmEventIdV1(cursor),
        send,
      );
      subscription.delivery = delivery;
      for (const record of delivery.initial) send(record);
      return;
    }
    const view = this.idleViews.get(conversationId);
    if (view === undefined) {
      // The view was dropped while this subscription was being admitted (its other subscriber
      // left in between); rebuild it for this one, or say why it cannot be shown.
      void this.viewRefusal(conversationId).then((error) => {
        if (
          client.stream !== stream ||
          client.subscriptions.get(conversationId) !== subscription ||
          subscription.delivery !== undefined
        )
          return;
        if (error === undefined) {
          this.attach(client, conversationId, cursor);
          return;
        }
        this.dropSubscription(client, conversationId);
        stream.sink({ kind: "unavailable", conversationId, error: diagnosticWire(error) });
      });
      return;
    }
    subscription.delivery = { unsubscribe: () => undefined };
    if (cursor === null || cursor.incarnation !== view.incarnation || cursor.seq !== view.seq)
      send(view);
  }

  /** A conversation's source changed (its child started): every stream delivering it gets a snapshot. */
  private rebind(conversationId: string): void {
    for (const client of this.clients.values()) {
      if (client.stream !== undefined && client.subscriptions.has(conversationId))
        this.attach(client, conversationId, null);
    }
  }

  /** The host queue a restart recorded for the conversation. */
  private storedHostQueue(conversationId: string): StoredHostQueue<HostQueueEntry> {
    return (
      this.options.runMarkers?.readQueue(conversationId, ownStoredHostQueueEntry) ?? {
        kind: "entries",
        entries: [],
      }
    );
  }

  private async installChild(conversationId: string, child: HelmSession): Promise<void> {
    const previous = this.children.get(conversationId);
    // What a view showed carries over: its route request and created programs until the refresh below
    // reads them again, its context usage until Pi answers.
    const shown = previous?.currentState() ?? this.idleViews.get(conversationId)?.state;
    if (shown !== undefined) {
      if (shown.route.requested !== null)
        child.setRequestedRoute(shown.route.requested, shown.route.fixed === true);
      child.setPrograms(shown.programs);
      if (shown.contextUsage !== null) child.carryContextUsage(shown.contextUsage);
    }
    this.children.set(conversationId, child);
    this.idleViews.delete(conversationId);
    // The call's preview questions outlive a child: the new one shows those still open.
    for (const action of this.previewOpenings(conversationId)) child.questionAction(action);
    this.publishSubscribers(conversationId);
    // The queue a restart recorded runs in the new child. Text that cannot be read is said lost
    // once more in the live view, then forgotten.
    const stored =
      previous === undefined && child.hostQueued() === 0
        ? this.storedHostQueue(conversationId)
        : undefined;
    if (stored?.kind === "entries") child.restoreHostQueue(stored.entries);
    else if (stored?.kind === "lost") {
      child.announce(lostQueueNotice(stored.count));
      try {
        this.options.runMarkers?.setQueue(conversationId, []);
      } catch {
        /* The notice stays for the next restart. */
      }
    }
    this.rebind(conversationId);
    if (previous !== undefined && previous !== child) await previous.close();
    await this.refreshConversation(conversationId);
  }

  /**
   * A child for a development or application chat: its owner from its index row, its policy read
   * per turn. The first child of a chat minted here launches it unlisted (`unlaunched`).
   */
  private childFor(conversationId: string): HelmSession {
    const unlaunched = this.unlaunched.delete(conversationId);
    return new HelmSession({
      ...this.childOptions,
      conversation: Object.freeze({
        conversationId,
        owner: this.options.conversations?.ownerOf(conversationId) ?? "helm",
        policy: () => this.rowPolicy(conversationId),
        ...(unlaunched ? { unlaunched } : {}),
      }),
    });
  }

  /** A child for a program's conversation: its start reads or mints the program's link. */
  private programChild(programId: string): HelmSession {
    const owner = programRowOwner(this.options.programOwner?.(programId));
    const policy = this.programPolicyFor(owner.ownerUserId);
    return new HelmSession({
      ...this.childOptions,
      conversation: Object.freeze({
        owner: "program" as const,
        boundProgram: programId,
        ...owner,
        policy: () => policy,
      }),
    });
  }

  private programPolicyFor(ownerUserId: string | undefined): ConversationPolicyV1 {
    return ownerUserId === undefined
      ? this.programPolicy
      : NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1;
  }

  /** A conversation's policy from its index row; no row is a terminal-created chat. */
  private rowPolicy(conversationId: string): ConversationPolicyV1 {
    const row = this.options.conversations?.row(conversationId);
    return row?.owner === "program"
      ? this.programPolicyFor(row.ownerUserId)
      : conversationRowPolicy(row);
  }

  /** The user a conversation belongs to, from its row; null for every other conversation. */
  conversationOwner(conversationId: string): string | null {
    return this.options.conversations?.row(conversationId)?.ownerUserId ?? null;
  }

  private liveChild(conversationId: string): HelmSession | undefined {
    const child = this.children.get(conversationId);
    return child !== undefined && child.currentState().connection !== "ended" ? child : undefined;
  }

  private async storedRow(conversationId: string): Promise<HelmSessionCatalogEntry | undefined> {
    if (this.unlaunched.has(conversationId)) return undefined;
    return (
      await listStoredConversations(this.options.project.root, this.options.project.karstDirectory)
    ).find((row) => row.id === conversationId);
  }

  /**
   * Whether the conversation can be shown: it has a child, or a stored session or an index row
   * whose idle view is built here, with its route request and created programs.
   */
  private async ensureView(conversationId: string): Promise<boolean> {
    if (this.children.has(conversationId) || this.idleViews.has(conversationId)) return true;
    const row = await this.storedRow(conversationId);
    // A new chat, or a program conversation minted by the `program` create kind, has an index
    // row and no session file until its Pi first starts.
    if (row === undefined && this.options.conversations?.row(conversationId) === undefined)
      return false;
    const view = row === undefined ? this.emptyView(conversationId) : await this.storedView(row);
    const read = await this.readCreatedPrograms(conversationId);
    const fixed = this.rowPolicy(conversationId).routeLocked;
    const requested = await requestedChatRoute(this.idle.classifier, conversationId, fixed);
    const applied = this.withConversationState(view, requested, fixed !== undefined, read.programs);
    // An unsaved chat discarded during the reads above (`discardUnsaved`) has nothing to show.
    if (row === undefined && this.options.conversations?.row(conversationId) === undefined)
      return false;
    if (!this.children.has(conversationId) && !this.idleViews.has(conversationId)) {
      const openings = this.previewOpenings(conversationId);
      this.idleViews.set(
        conversationId,
        openings.length === 0 ? applied : this.reducedView(applied, openings),
      );
      // A change heard while this view was built found no view to update: read again.
      if (!read.latest()) void this.refreshConversation(conversationId);
    }
    return true;
  }

  /** The idle view of a conversation that has no session file yet: an empty conversation. */
  private emptyView(
    conversationId: string,
  ): Extract<HelmSseRecordV1, { readonly kind: "snapshot" }> {
    return this.snapshotView(
      conversationId,
      { thinkingLevel: "off", isStreaming: false, isCompacting: false, sessionId: conversationId },
      decodePiMessagesData({ messages: [] }),
      decodePiTreeData({ tree: [], leafId: null }),
    );
  }

  /**
   * An idle view with the conversation's route request (`shownRoute`), `fixed` when its application
   * set it, and created programs (unchanged when unreadable).
   */
  private withConversationState(
    view: Extract<HelmSseRecordV1, { readonly kind: "snapshot" }>,
    requested: HelmRouteV1 | null,
    fixed: boolean,
    programs: readonly string[] | undefined,
  ): Extract<HelmSseRecordV1, { readonly kind: "snapshot" }> {
    const route = view.state.route;
    return this.reducedView(view, [
      {
        type: "route-updated",
        requested: shownRoute(route, requested),
        effective: route.effective,
        ...(fixed ? { fixed: true as const } : {}),
      },
      ...(programs === undefined
        ? []
        : [{ type: "programs-updated" as const, programIds: programs }]),
    ]);
  }

  /**
   * The live programs the conversation created, cut to the state bound (undefined when unreadable).
   * Reads overlap: `latest()` says no newer read of this conversation began since, so an older
   * list never replaces a newer one.
   */
  private async readCreatedPrograms(
    conversationId: string,
  ): Promise<{ readonly programs: readonly string[] | undefined; latest(): boolean }> {
    const ticket = ++this.programReadCounter;
    this.programReads.set(conversationId, ticket);
    const latest = () => this.programReads.get(conversationId) === ticket;
    if (this.options.createdPrograms === undefined) return { programs: [], latest };
    try {
      return {
        programs: (await this.options.createdPrograms(conversationId)).slice(0, PROGRAMS_STATE_MAX),
        latest,
      };
    } catch {
      return { programs: undefined, latest };
    }
  }

  /** Bring every shown conversation's route request and created programs up to date. */
  private async refreshConversations(): Promise<void> {
    for (const conversationId of new Set([...this.children.keys(), ...this.idleViews.keys()]))
      await this.refreshConversation(conversationId);
  }

  private async refreshConversation(conversationId: string): Promise<void> {
    if (this.closed) return;
    const child = this.children.get(conversationId);
    if (child !== undefined) {
      await child.refreshRoute();
      const read = await this.readCreatedPrograms(conversationId);
      if (
        read.programs !== undefined &&
        read.latest() &&
        this.children.get(conversationId) === child
      )
        child.setPrograms(read.programs);
      return;
    }
    if (!this.idleViews.has(conversationId)) return;
    const read = await this.readCreatedPrograms(conversationId);
    const fixed = this.rowPolicy(conversationId).routeLocked;
    const requested = await requestedChatRoute(this.idle.classifier, conversationId, fixed);
    const view = this.idleViews.get(conversationId);
    if (view === undefined || !read.latest()) return;
    const next = this.withConversationState(view, requested, fixed !== undefined, read.programs);
    const programs = (state: HelmState) => state.programs.join("\n");
    if (
      this.children.has(conversationId) ||
      (programs(next.state) === programs(view.state) &&
        next.state.route.requested === view.state.route.requested &&
        next.state.route.fixed === view.state.route.fixed)
    )
      return;
    // A changed idle view reaches its subscribers as a fresh snapshot.
    this.idleViews.set(conversationId, next);
    this.rebind(conversationId);
  }

  /**
   * Why the conversation cannot be shown, or undefined once its view is ready: `session-not-found`
   * for an id that names no conversation, a system fault when its session file cannot be read.
   */
  private async viewRefusal(
    conversationId: string,
  ): Promise<ProjectServiceDiagnosticError | undefined> {
    try {
      return (await this.ensureView(conversationId))
        ? undefined
        : helmCommandRefused("session-not-found", null, "the conversation is not in this project");
    } catch (error) {
      return this.systemDiagnostic(error);
    }
  }

  /** The idle snapshot of a stored conversation, read from its session file without Pi. */
  private async storedView(
    row: HelmSessionCatalogEntry,
  ): Promise<Extract<HelmSseRecordV1, { readonly kind: "snapshot" }>> {
    const stored = await readStoredConversation(this.options.project.root, row, this.launch);
    return this.snapshotView(
      row.id,
      stored.state,
      stored.messages,
      stored.tree,
      stored.contextUsage,
    );
  }

  private snapshotView(
    conversationId: string,
    stored: HelmBrowserSessionStateV1,
    messages: ReturnType<typeof decodePiMessagesData>,
    tree: HelmTreeV1,
    contextUsage: HelmContextUsageV1 | null = null,
  ): Extract<HelmSseRecordV1, { readonly kind: "snapshot" }> {
    const incarnation = randomToken(12, "base64url");
    const contextToken = `${incarnation}:0`;
    let state: HelmState = Object.freeze({
      ...initialHelmState,
      contextToken,
      attachment: this.idle.currentState().attachment,
    });
    state = reduceHelm(state, {
      kind: "action",
      action: ownHelmActionV1({
        type: "replace-conversation",
        contextToken,
        state: stored,
        messages,
        tree,
      }),
    });
    if (contextUsage !== null)
      state = reduceHelm(state, {
        kind: "action",
        action: { type: "context-usage-updated", usage: contextUsage },
      });
    if (this.options.runMarkers?.has(conversationId) === true) {
      state = reduceHelm(state, {
        kind: "action",
        action: {
          type: "notice",
          notice: {
            kind: "session-ended",
            exitCode: null,
            signal: null,
            diagnostic: diagnosticWire(helmSessionInterrupted(conversationId)),
          },
        },
      });
    }
    // The host queue a restart restores shows in the view; text that cannot be read is said lost.
    const queue = this.storedHostQueue(conversationId);
    if (queue.kind === "entries" && queue.entries.length > 0) {
      state = reduceHelm(state, {
        kind: "action",
        action: {
          type: "host-queue-updated",
          messages: queue.entries.map((entry) => entry.message),
        },
      });
    } else if (queue.kind === "lost") {
      state = reduceHelm(state, {
        kind: "action",
        action: { type: "notice", notice: lostQueueNotice(queue.count) },
      });
    }
    const record = ownHelmSseRecordV1({ kind: "snapshot", incarnation, seq: 0, state });
    if (record.kind !== "snapshot")
      throw new TypeError("stored conversation view is not a snapshot");
    return Object.freeze(record);
  }

  openStream(
    clientId: string,
    cursors: ReadonlyMap<string, HelmCursorV1 | null>,
    sink: (frame: HelmConversationFrameV1) => void,
    ended: () => void,
  ): Promise<ProjectConversationStream> {
    return this.hold(clientId, (client) =>
      this.serialClient(client, async () => {
        if (this.closed)
          throw helmCommandRefused("transition-busy", null, "helm service is closing");
        this.endStream(client);
        // The header is the client's whole subscription set, but for a chat it created and has not
        // named: the header may predate the create. An id that cannot be served is dropped and the
        // stream says why, so the client stops waiting for its snapshot.
        const known = new Map<string, HelmCursorV1 | null>();
        const unavailable: HelmConversationFrameV1[] = [];
        for (const [conversationId, cursor] of cursors) {
          const error = await this.viewRefusal(conversationId);
          if (error === undefined) known.set(conversationId, cursor);
          else
            unavailable.push({ kind: "unavailable", conversationId, error: diagnosticWire(error) });
        }
        for (const [conversationId, subscription] of [...client.subscriptions]) {
          if (!known.has(conversationId) && (cursors.has(conversationId) || !subscription.created))
            this.dropSubscription(client, conversationId);
        }
        for (const conversationId of known.keys()) {
          const existing = client.subscriptions.get(conversationId);
          if (existing !== undefined) existing.created = false;
          else {
            client.subscriptions.set(conversationId, { delivery: undefined, created: false });
            this.publishSubscribers(conversationId);
          }
        }
        const stream: ClientStream = { sink, ended };
        client.stream = stream;
        this.syncPiHold();
        for (const frame of unavailable) sink(frame);
        for (const [conversationId, cursor] of known) this.attach(client, conversationId, cursor);
        let closed = false;
        return Object.freeze({
          close: () => {
            if (closed) return;
            closed = true;
            if (client.stream !== stream) return;
            client.stream = undefined;
            this.syncPiHold();
            this.detachAll(client);
            this.scheduleRetirement(clientId, client);
          },
        });
      }),
    );
  }

  subscriptions(
    clientId: string,
    request: ConversationSubscriptionsRequestV1,
  ): Promise<ConversationSubscriptionsReplyV1> {
    return this.hold(clientId, (client) =>
      this.serialClient(client, async (): Promise<ConversationSubscriptionsReplyV1> => {
        const subscribe = request.subscribe ?? [];
        const refused = (
          error: ProjectServiceDiagnosticError,
        ): ConversationSubscriptionsReplyV1 => {
          for (const entry of subscribe)
            if (!this.watched(entry.conversationId)) this.idleViews.delete(entry.conversationId);
          return { ok: false, error: diagnosticWire(error) };
        };
        if (this.closed)
          return refused(helmCommandRefused("transition-busy", null, "helm service is closing"));
        // Every subscribed id is checked before anything changes: a refused request changes nothing.
        for (const entry of subscribe) {
          const error = await this.viewRefusal(entry.conversationId);
          if (error !== undefined) return refused(error);
        }
        for (const conversationId of request.unsubscribe ?? [])
          this.dropSubscription(client, conversationId);
        for (const entry of subscribe) {
          const cursor =
            entry.lastEventId === undefined ? null : parseHelmEventIdV1(entry.lastEventId);
          const existing = client.subscriptions.get(entry.conversationId);
          if (existing === undefined) {
            client.subscriptions.set(entry.conversationId, { delivery: undefined, created: false });
            this.publishSubscribers(entry.conversationId);
          } else {
            existing.created = false;
            // Already delivered on this stream: its records keep coming and none is sent twice.
            // Without a cursor the client asks for a fresh snapshot (its sequence broke).
            if (existing.delivery !== undefined && cursor !== null) continue;
          }
          this.attach(client, entry.conversationId, cursor);
        }
        return { ok: true, subscriptions: [...client.subscriptions.keys()] };
      }),
    );
  }

  /** The catalogue; `kind: "app"` lists the application chats only. */
  async list(kind?: "app"): Promise<HelmSessionListV1> {
    return kind === "app"
      ? ownHelmSessionListV1({ sessions: await this.applicationRows() })
      : this.catalogue();
  }

  /**
   * Collection POST, one create for every kind: it mints or finds the conversation and writes
   * its index row without starting Pi; its first send or `start` starts it. `kind: "helm"` mints a
   * Helm chat, `kind: "app"` opens or creates an application chat, `kind: "program"` returns
   * a program's conversation. The creator stays subscribed until it chooses.
   */
  create(
    clientId: string,
    request: ConversationCreateRequestV1,
  ): Promise<ConversationCreateReplyV1> {
    return this.hold(clientId, async (client): Promise<ConversationCreateReplyV1> => {
      const refused = (error: ProjectServiceDiagnosticError) => ({
        ok: false as const,
        error: diagnosticWire(error),
      });
      if (this.closed)
        return refused(helmCommandRefused("transition-busy", "start", "helm service is closing"));
      const index = this.options.conversations;
      if (index === undefined)
        return refused(this.systemDiagnostic(new TypeError("conversations are not available")));
      const opened =
        request.kind === "app"
          ? await this.applicationConversation(index, request)
          : request.kind === "program"
            ? await this.programConversation(index, request.programId)
            : await this.developmentConversation(index, request.route, request.instructionSet);
      if (!opened.ok) return opened;
      const error = await this.viewRefusal(opened.conversationId);
      if (error !== undefined) {
        // A Helm chat minted here is not left behind; other rows name a chat that existed or is linked.
        if (request.kind === "helm") {
          this.unlaunched.delete(opened.conversationId);
          await index.remove(opened.conversationId).catch(() => undefined);
        }
        return refused(error);
      }
      await this.refreshConversation(opened.conversationId);
      this.subscribeCreator(client, opened.conversationId);
      return opened;
    });
  }

  /**
   * A new Helm chat: a minted id and its `helm` row, with the named instruction set or the
   * project's. An unregistered one refuses KST_HELM_COMMAND_REFUSED `malformed` before any row is
   * written. A given `route` is stored as its override before the reply, or the create fails and
   * the row goes.
   */
  private async developmentConversation(
    index: ConversationIndex,
    route: HelmRouteV1 | undefined,
    instructionSet: readonly string[] | undefined,
  ): Promise<ConversationCreateReplyV1> {
    const sets = this.options.instructionSets;
    const selection = resolvedSelection(sets.registry, instructionSet ?? sets.projectDefault);
    if (typeof selection === "string")
      return {
        ok: false,
        error: diagnosticWire(helmCommandRefused("malformed", "start", selection)),
      };
    const conversationId = globalThis.crypto.randomUUID();
    try {
      await index.register({ id: conversationId, owner: "helm", instructionSet: selection });
    } catch (error) {
      return { ok: false, error: diagnosticWire(this.systemDiagnostic(error)) };
    }
    if (route !== undefined) {
      const routed = await classifierRouteState(
        this.idle.classifier,
        conversationId,
        route,
        (error) => this.systemDiagnostic(error),
      );
      if (!routed.ok) {
        await index.remove(conversationId).catch(() => undefined);
        return { ok: false, error: diagnosticWire(routed.error) };
      }
    }
    this.unlaunched.add(conversationId);
    return { ok: true, conversationId };
  }

  /**
   * A program's conversation: its linked conversation, or a new one minted,
   * indexed (`program` row first) and linked. An unknown program refuses KST_PROGRAM_HEAD_CONFLICT, an ended one
   * KST_PROGRAM_ENDED. Serialized with program child starts, so one program never gets two conversations.
   */
  private async programConversation(
    index: ConversationIndex,
    programId: string,
  ): Promise<ConversationCreateReplyV1> {
    const refused = (error: ProjectServiceDiagnosticError) => ({
      ok: false as const,
      error: diagnosticWire(error),
    });
    const programs = this.options.programs;
    if (programs === undefined)
      return refused(
        this.systemDiagnostic(new TypeError("program conversations are not available")),
      );
    try {
      const ended = await this.programEndedTurn(programId, "open");
      if (ended !== null) return refused(ended);
      const exists =
        programs.exists !== undefined
          ? await programs.exists(programId)
          : await programs.conversation(programId).then(
              () => true,
              (error: unknown) => {
                if (error instanceof HelmProgramRecordMissingError) return false;
                throw error;
              },
            );
      if (!exists) return { ok: false, error: absentProgramDiagnostic(programId) };
      const conversationId = await this.serialize(async () => {
        // Only a missing record means no link; an unreadable one refuses rather than mint over a link.
        const linked = await programs.conversation(programId).catch((error: unknown) => {
          if (error instanceof HelmProgramRecordMissingError) return null;
          throw error;
        });
        if (linked !== null) {
          await index.register(programRow(this.options, linked.sessionId, programId));
          return linked.sessionId;
        }
        const minted = globalThis.crypto.randomUUID();
        await index.register(programRow(this.options, minted, programId));
        await programs.link(programId, { sessionId: minted });
        return minted;
      });
      return { ok: true, conversationId };
    } catch (error) {
      return refused(this.systemDiagnostic(error));
    }
  }

  /**
   * An application chat: by `conversationId` (unknown or not an app chat refuses
   * KST_APP_CONVERSATION_NOT_FOUND), by `name` (reopen or create; the index joins concurrent opens), or a new unnamed one.
   * Explicit route and instructions are stored and apply from the next turn.
   */
  private async applicationConversation(
    index: ConversationIndex,
    request: Extract<ConversationCreateRequestV1, { readonly kind: "app" }>,
  ): Promise<ConversationCreateReplyV1> {
    const settings = {
      ...(request.route === undefined ? {} : { route: request.route }),
      ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
      ...(request.policy === undefined ? {} : { policy: request.policy }),
    };
    let row: ConversationIndexRow | undefined;
    try {
      row =
        request.conversationId !== undefined
          ? await index.updatePolicy(request.conversationId, settings)
          : await index.openApplication({
              ...(request.name === undefined ? {} : { name: request.name }),
              ...settings,
            });
    } catch (error) {
      // The wire owner bounds both texts; only a NUL character remains for the index row to refuse.
      return {
        ok: false,
        error: diagnosticWire(
          error instanceof Error && error.message === "conversation index row is invalid"
            ? helmCommandRefused(
                "malformed",
                "start",
                "an application chat name or instructions cannot contain NUL",
              )
            : this.systemDiagnostic(error),
        ),
      };
    }
    if (row === undefined)
      return {
        ok: false,
        error: diagnosticWire(applicationConversationRefused(request.conversationId ?? "")),
      };
    return {
      ok: true,
      conversationId: row.id,
      ...(row.name === undefined ? {} : { name: row.name }),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Commands
  // -------------------------------------------------------------------------------------------

  private refuse(
    id: string,
    command: string,
    reason:
      | "malformed"
      | "context-stale"
      | "session-not-found"
      | "transition-busy"
      | "not-allowlisted",
    detail: string,
  ): HelmCommandResponseV1 {
    const error = helmCommandRefused(reason, command, detail);
    return { id, ok: false, failure: { kind: "diagnostic", diagnostic: diagnosticWire(error) } };
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.transitionTail;
    let release!: () => void;
    this.transitionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous.then(operation).finally(release);
  }

  async command(
    clientId: string,
    conversationId: string,
    request: HelmCommandRequestV1,
  ): Promise<HelmCommandResponseV1> {
    try {
      const response = await this.hold(clientId, (client) =>
        this.commandOn(client, clientId, conversationId, request),
      );
      // An override changes the route request the conversation's views show.
      if (
        response.ok &&
        request.command.type === "classifier_route" &&
        request.command.route !== undefined
      ) {
        await this.refreshConversation(conversationId);
      }
      return response;
    } finally {
      // A conversation nobody subscribes to keeps no child once its work has settled.
      if (!this.closed && !this.watched(conversationId)) void this.retireUnwatched(conversationId);
    }
  }

  /** `clientId` names `client`: a message command's sender, and who answers an app request. */
  private async commandOn(
    client: ConversationClient,
    clientId: string,
    conversationId: string,
    request: HelmCommandRequestV1,
  ): Promise<HelmCommandResponseV1> {
    const { command } = request;
    // A `cancel` that runs overtakes every send that arrived before it, also one still starting
    // this conversation's child; the child keeps the same rule once the send reaches it.
    const arrival = ++this.commandArrivals;
    if (this.closed || this.ending)
      return this.refuse(request.id, command.type, "transition-busy", "helm service is closing");
    // A conversation refuses the commands its policy lists (KST_CONVERSATION_COMMAND_REFUSED), also those answered without a child.
    const policy = this.rowPolicy(conversationId);
    if (policyRefusesCommand(policy, command.type)) {
      return {
        id: request.id,
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: diagnosticWire(unsupportedConversationCommand(command.type, policy.preset)),
        },
      };
    }
    // A database hold answers only a conversation whose policy grants `cleanup_database`, so a program
    // chat cannot delete a project's rows.
    if (
      command.type === "confirm_operation" &&
      isDatabaseCleanupOperationIdV1(command.operationId) &&
      policy.excludedTools.has("cleanup_database")
    ) {
      const unavailable: HelmOperationConfirmationV1 = { status: "unavailable", diagnostics: [] };
      return {
        id: request.id,
        ok: true,
        command: command.type,
        data: unavailable as unknown as JsonValue,
      };
    }
    // The one place every preview answer passes: a gateway command trusted as the person's, as
    // `confirm_operation` is, under the trust class (HRD-436). It needs no child and never reaches Pi.
    if (command.type === "answer_preview")
      return this.answerPreview(conversationId, request.id, command);
    // A document's answers to an app request, before the program claim: they are no turn.
    if (
      command.type === "app_started" ||
      command.type === "app_step" ||
      command.type === "app_result" ||
      command.type === "app_stop"
    )
      return this.appCommand(clientId, conversationId, request.id, command);
    if (command.type === "fork") return this.fork(client, conversationId, request, command.entryId);
    if (command.type === "set_instruction_set")
      return this.setInstructionSet(conversationId, request.id, command.instructionSet);
    if (command.type === "delete_conversation")
      return this.deleteConversation(conversationId, request.id);
    let child = this.liveChild(conversationId);
    // A live child knows its program; only a conversation without one reads the program links.
    const programId =
      child !== undefined ? child.boundProgram() : this.programOwning(conversationId);
    const read =
      PROGRAM_RUN_READ_COMMANDS.has(command.type) ||
      (command.type === "classifier_route" && command.route === undefined);
    // Stopping a running turn is not a new turn: an ended program's conversation still allows it.
    const stopping =
      command.type === "abort" || command.type === "clear_queue" || command.type === "cancel";
    // A `cancel` in a program conversation is Stop, sent to authoring first: it cancels the
    // program's claimed run, deciding from the runner's own table, and answers whether one was.
    // Then the child's cancel clears the host queue.
    const runCancel =
      command.type === "cancel" &&
      programId !== undefined &&
      this.options.programRunCancel !== undefined &&
      (await this.options.programRunCancel(programId));
    // An application API send waits in the host queue while the program's run runs. While
    // the run waits on its classifier question, a send, a panel prompt and a `classifier_answer` are its reply.
    // An answer to a question the run already took is refused by the child as stale, not as busy.
    // A Helm steer or follow-up answers the run's open chat-placement question.
    const replies =
      command.type === "send" ||
      ((command.type === "prompt" || command.type === "classifier_answer") &&
        child?.classifierRunWaiting() === true) ||
      ((command.type === "steer" || command.type === "follow_up") &&
        child?.chatQuestionOpen() === true) ||
      (command.type === "classifier_answer" &&
        child?.classifierRunAnswered(command.turnId) === true);
    const refused = (diagnostic: ProjectServiceDiagnosticError): HelmCommandResponseV1 => ({
      id: request.id,
      ok: false,
      failure: { kind: "diagnostic", diagnostic: diagnosticWire(diagnostic) },
    });
    const ended = read || stopping ? null : await this.programEndedTurn(programId, command.type);
    if (ended !== null) return refused(ended);
    // Every other command that would drive a program conversation claims the program for as long
    // as it runs (authoring decides it with run claims in one step): while a run holds the program
    // it refuses KST_PROGRAM_GENERATION_REFUSED `busy`. The child adopts the granted claim and holds it until it
    // settles, so a turn the command starts sends no second claim (`adoptProgramClaim`).
    const turns =
      programId !== undefined && !read && command.type !== "cancel" && !replies
        ? this.options.programTurns
        : undefined;
    const claimId = turns === undefined ? undefined : randomToken(12, "base64url");
    if (claimId !== undefined) {
      const runId = await turns!.begin(programId!, claimId);
      if (runId !== null) return refused(programGenerationBusy(programId!, runId, command.type));
    }
    if (command.type === "cancel")
      this.lastCancel.set(
        conversationId,
        Math.max(this.lastCancel.get(conversationId) ?? 0, arrival),
      );
    if (runCancel) {
      // Authoring marked the run cancelled before it answered, so the child's abort ends its turn
      // `cancelled`. The child's cancel clears the host queue on arrival, before the run's end
      // could drain it, and refuses sends that arrived earlier (KST_SEND_CANCELLED). A run whose child is
      // still starting has no queue yet.
      return child === undefined
        ? { id: request.id, ok: true, command: "cancel" }
        : await child.command(request);
    }
    const claim = { id: claimId, adopted: false };
    // A message's sender: its document, the tab that document's carrier names, and what the
    // message says of the app. The turn it starts runs its app requests there.
    const sender =
      command.type === "prompt" ||
      command.type === "steer" ||
      command.type === "follow_up" ||
      command.type === "send"
        ? appSenderOf(clientId, this.appRequests.tabOf(clientId), command)
        : undefined;
    try {
      return await this.dispatchCommand(
        conversationId,
        programId,
        child,
        request,
        arrival,
        claim,
        sender,
      );
    } finally {
      if (claimId !== undefined && !claim.adopted) turns!.end(programId!, claimId);
    }
  }

  /**
   * `commandOn` past its checks: start the conversation's child when needed, then run the command.
   * The set's granted claim (`claim.id`) passes to the child that runs it (`claim.adopted`).
   */
  private async dispatchCommand(
    conversationId: string,
    programId: string | undefined,
    live: HelmSession | undefined,
    request: HelmCommandRequestV1,
    arrival: number,
    claim: { readonly id: string | undefined; adopted: boolean },
    sender: AppSenderV1 | undefined,
  ): Promise<HelmCommandResponseV1> {
    const { command } = request;
    let child = live;
    if (child === undefined) {
      if (
        programId === undefined &&
        !this.children.has(conversationId) &&
        this.options.conversations?.row(conversationId) === undefined &&
        (await this.storedRow(conversationId)) === undefined
      ) {
        return this.refuse(
          request.id,
          command.type,
          "session-not-found",
          "the conversation is not in this project",
        );
      }
      const answered = await this.answerWithoutChild(conversationId, request);
      if (answered !== undefined) return answered;
      const before =
        this.children.get(conversationId)?.currentState() ??
        this.idleViews.get(conversationId)?.state;
      const started = await this.startConversation(conversationId, programId, request.id);
      if (!(started instanceof HelmSession)) return started;
      if (command.type === "start") return { id: request.id, ok: true, command: "start" };
      child = started;
      request = sameContextRequest(request, before, child.currentState(), conversationId);
    }
    if (command.type === "send" && (this.lastCancel.get(conversationId) ?? 0) > arrival) {
      return {
        id: request.id,
        ok: false,
        failure: { kind: "diagnostic", diagnostic: diagnosticWire(conversationSendCancelled()) },
      };
    }
    // `command` counts itself in flight before its first await, so the child's settle releases
    // the adopted claim only after the command ended.
    if (claim.id !== undefined && programId !== undefined)
      claim.adopted = child.adoptProgramClaim(programId, claim.id);
    return child.command(request, sender);
  }

  /**
   * Records the person's answer to a preview question of a call this conversation owns: its id is
   * the Pi session id the call's attachment key names, so another conversation's answer finds no
   * call and refuses KST_PREVIEW_ANSWER_NOT_RECORDED `closed`. `{status: "taken"}`, or the coordinator's KST_PREVIEW_ANSWER_NOT_RECORDED.
   */
  private async answerPreview(
    conversationId: string,
    id: string,
    command: Extract<HelmCommandV1, { readonly type: "answer_preview" }>,
  ): Promise<HelmCommandResponseV1> {
    const previews = this.options.previewQuestions?.();
    // No coordinator, so no call has an open question: the answer could change nothing.
    if (previews === undefined)
      return {
        id,
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: "KST_PREVIEW_ANSWER_NOT_RECORDED",
            fault: "user",
            message:
              "This answer was not recorded: no streamed call of this project has an open preview question",
            repair: { id: "answer-current-preview-question", params: { reason: "closed" } },
          },
        },
      };
    let choices: typeof command.choices;
    let renames: typeof command.renames;
    try {
      choices =
        command.choices === undefined
          ? undefined
          : parseHistoryShapeMisfitChoicesV1(command.choices);
      renames =
        command.renames === undefined
          ? undefined
          : parseHistoryShapeRenameAnswersV1(command.renames);
    } catch (error) {
      return this.refuse(
        id,
        command.type,
        "malformed",
        `answers are invalid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const refused = await previews.answer(conversationId, command.questionId, {
      ...(command.consent === undefined ? {} : { consent: command.consent }),
      ...(choices === undefined ? {} : { choices }),
      ...(renames === undefined ? {} : { renames }),
    });
    if (refused !== undefined)
      return {
        id,
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: refused.code,
            fault: refused.fault,
            message: bounded(refused.message),
            // KST_PREVIEW_ANSWER_NOT_RECORDED always names its repair; the fallback only satisfies the wider type.
            repair: {
              id: refused.repair?.id ?? "answer-current-preview-question",
              params: (refused.repair?.params ?? {}) as unknown as JsonObject,
            },
          },
        },
      };
    const taken: HelmPreviewAnswerV1 = { status: "taken" };
    return { id, ok: true, command: command.type, data: taken as unknown as JsonValue };
  }

  /** Commands a conversation without a live child answers from state; undefined when Pi is needed. */
  private async answerWithoutChild(
    conversationId: string,
    request: HelmCommandRequestV1,
  ): Promise<HelmCommandResponseV1 | undefined> {
    const { id, command } = request;
    switch (command.type) {
      case "stop":
      case "abort":
      case "cancel":
        return { id, ok: true, command: command.type };
      case "classifier_route": {
        const result = await classifierRouteState(
          this.idle.classifier,
          conversationId,
          command.route,
          (error) => this.systemDiagnostic(error),
        );
        return result.ok
          ? { id, ok: true, command: "classifier_route", data: result.data as unknown as JsonValue }
          : {
              id,
              ok: false,
              failure: { kind: "diagnostic", diagnostic: diagnosticWire(result.error) },
            };
      }
      case "source_list":
        return (command.request.view ?? this.options.sourceView ?? "accepted") === "accepted"
          ? this.idle.command(request)
          : undefined;
      // The person answers after the agent's turn; no child is needed.
      case "confirm_operation":
      case "catalog_components":
        return this.idle.command(request);
      case "dismiss_editor_request":
        return this.refuse(id, command.type, "malformed", "editor request is no longer pending");
      default:
        return undefined;
    }
  }

  /**
   * Start a conversation's child: a program's through its link, any other on its id, resumed exactly
   * from the store once it has a file. Subscribers then receive the hydrated snapshot.
   */
  private startConversation(
    conversationId: string,
    programId: string | undefined,
    requestId: string,
  ): Promise<HelmSession | HelmCommandResponseV1> {
    return this.serialize(async (): Promise<HelmSession | HelmCommandResponseV1> => {
      // A restart or reset decided while this send waited: no child starts after it.
      if (this.closed || this.ending)
        return this.refuse(requestId, "start", "transition-busy", "helm service is closing");
      const current = this.liveChild(conversationId);
      if (current !== undefined) return current;
      if (programId !== undefined) {
        const changed = () =>
          this.refuse(
            requestId,
            "start",
            "session-not-found",
            "the program's conversation changed",
          );
        let child: HelmSession;
        try {
          // A launch would open the program's linked conversation: when that is not this one,
          // refuse before launching rather than leave a child of another conversation running.
          if (
            this.liveProgramChild(programId) === undefined &&
            (await this.options.programs?.conversation(programId))?.sessionId !== conversationId
          )
            return changed();
          child = await this.programChildLocked(programId);
        } catch (error) {
          return {
            id: requestId,
            ok: false,
            failure: {
              kind: "diagnostic",
              diagnostic: diagnosticWire(this.systemDiagnostic(error)),
            },
          };
        }
        return child.currentState().session?.id === conversationId ? child : changed();
      }
      // Any other conversation has a development or application row (a never-run chat has no file
      // yet) or is a stored terminal-created chat. A program's conversation starts only through its link.
      const owner = this.options.conversations?.ownerOf(conversationId);
      if (
        owner === "program" ||
        (owner === undefined && !(await this.helmRows()).some((row) => row.id === conversationId))
      ) {
        return this.refuse(
          requestId,
          "start",
          "session-not-found",
          "the conversation is not persisted in this project",
        );
      }
      return this.startChild(conversationId, requestId);
    });
  }

  /** A conversation's child (serialized by the caller), launched on its id. */
  private async startChild(
    conversationId: string,
    requestId: string,
  ): Promise<HelmSession | HelmCommandResponseV1> {
    const next = this.childFor(conversationId);
    this.pendingChildren.add(next);
    try {
      const started = await next.command({ id: requestId, command: { type: "start" } });
      if (!started.ok) {
        await next.close();
        return started;
      }
      if (next.currentState().session?.id !== conversationId) {
        await next.close();
        return this.refuse(
          requestId,
          "start",
          "session-not-found",
          "the child resumed another conversation",
        );
      }
      await this.installChild(conversationId, next);
      return next;
    } finally {
      this.pendingChildren.delete(next);
    }
  }

  /**
   * A Helm chat no message was sent in takes another selection of instruction options, stored
   * sorted. A live child starts again on it (a session reads its set at attach), so the next
   * message runs on the new set. Refused once the child holds a message or any work (a send on its way), or the chat has a
   * session file: Pi writes one only once a message was sent.
   */
  private setInstructionSet(
    conversationId: string,
    requestId: string,
    requested: readonly string[],
  ): Promise<HelmCommandResponseV1> {
    const command = "set_instruction_set";
    return this.serialize(async (): Promise<HelmCommandResponseV1> => {
      if (this.closed || this.ending)
        return this.refuse(requestId, command, "transition-busy", "helm service is closing");
      const index = this.options.conversations;
      if (index === undefined || index.row(conversationId)?.owner !== "helm")
        return this.refuse(
          requestId,
          command,
          "session-not-found",
          "the conversation is not a Helm chat",
        );
      const instructionSet = resolvedSelection(this.options.instructionSets.registry, requested);
      if (typeof instructionSet === "string")
        return this.refuse(requestId, command, "malformed", instructionSet);
      const child = this.liveChild(conversationId);
      const sent =
        child !== undefined
          ? child.busy() || child.currentState().messages.length > 0
          : (await this.storedRow(conversationId)) !== undefined;
      if (sent)
        return this.refuse(
          requestId,
          command,
          "context-stale",
          "the chat has a message: its instruction set is fixed",
        );
      try {
        await index.setInstructionSet(conversationId, instructionSet);
      } catch (error) {
        return {
          id: requestId,
          ok: false,
          failure: { kind: "diagnostic", diagnostic: diagnosticWire(this.systemDiagnostic(error)) },
        };
      }
      if (child !== undefined) {
        await child.command({ id: requestId, command: { type: "stop" } });
        const started = await this.startChild(conversationId, requestId);
        if (!(started instanceof HelmSession)) return started;
      }
      await this.refreshConversations();
      return { id: requestId, ok: true, command };
    });
  }

  /**
   * Delete a Helm or application chat the person asked to remove: its Pi stops, its session file and
   * index row go, and every client watching it gets `unavailable` (`session-not-found`), so a tab
   * showing it moves to a new chat. Refused while it works (a turn, a classifier turn, a queued
   * send) or a terminal holds it; a program conversation goes with its program, never alone.
   */
  private deleteConversation(
    conversationId: string,
    requestId: string,
  ): Promise<HelmCommandResponseV1> {
    const command = "delete_conversation";
    return this.serialize(async (): Promise<HelmCommandResponseV1> => {
      if (this.closed || this.ending)
        return this.refuse(requestId, command, "transition-busy", "helm service is closing");
      const index = this.options.conversations;
      const row = index?.row(conversationId);
      if (row?.owner === "program" || this.programOwning(conversationId) !== undefined)
        return this.refuse(
          requestId,
          command,
          "not-allowlisted",
          "a program conversation is removed with its program",
        );
      const stored = await this.storedRow(conversationId);
      if (row === undefined && stored === undefined)
        return this.refuse(
          requestId,
          command,
          "session-not-found",
          "the conversation is not in this project",
        );
      const child = this.children.get(conversationId);
      // A claim with no browser child is a terminal's (the catalogue's `inUse` without `active`).
      if (
        this.options.claims?.owner("pi", conversationId) !== undefined &&
        child?.currentState().attachment !== "browser"
      )
        return this.refuse(requestId, command, "transition-busy", "a terminal is using this chat");
      if (child !== undefined && child.busy())
        return this.refuse(requestId, command, "transition-busy", "the chat is working");
      // A restart's recorded queue waits for the chat's next command, which starts no child here.
      if (child === undefined && (this.options.runMarkers?.queued(conversationId) ?? 0) > 0)
        return this.refuse(requestId, command, "transition-busy", "the chat has queued sends");
      try {
        if (child !== undefined) {
          if (child.currentState().connection !== "ended")
            await child.command({ id: requestId, command: { type: "stop" } });
          this.children.delete(conversationId);
          await child.close();
        }
        this.idleViews.delete(conversationId);
        if (stored !== undefined) await rm(stored.path, { force: true });
        if (row !== undefined) await index!.remove(conversationId);
      } catch (error) {
        return {
          id: requestId,
          ok: false,
          failure: { kind: "diagnostic", diagnostic: diagnosticWire(this.systemDiagnostic(error)) },
        };
      }
      try {
        this.options.runMarkers?.markSettled(conversationId);
        this.options.runMarkers?.setQueue(conversationId, []);
      } catch {
        /* A marker left behind names a chat nothing opens again. */
      }
      const gone = diagnosticWire(
        helmCommandRefused("session-not-found", null, "the conversation was deleted"),
      );
      for (const client of this.clients.values()) {
        const subscription = client.subscriptions.get(conversationId);
        if (subscription === undefined) continue;
        subscription.delivery?.unsubscribe();
        client.subscriptions.delete(conversationId);
        client.stream?.sink({ kind: "unavailable", conversationId, error: gone });
      }
      this.publishSubscribers(conversationId);
      await this.refreshConversations();
      return { id: requestId, ok: true, command };
    });
  }

  /** Every conversation this project holds: index rows, stored session files and live children. */
  private async conversationIds(): Promise<readonly string[]> {
    const stored = await listStoredConversations(
      this.options.project.root,
      this.options.project.karstDirectory,
    );
    return [
      ...new Set([
        ...(this.options.conversations?.rows() ?? []).map((row) => row.id),
        ...stored.map((row) => row.id),
        ...this.children.keys(),
      ]),
    ];
  }

  /**
   * An in-place replay load's conversation check (design §4 step 2), changing nothing: `program`
   * while a program or application conversation exists; `busy` while the set is closing, a
   * conversation other than `replay` (the served replay's own, which the load stops) works or
   * starts, a terminal holds any, or one has queued sends. Example: the replay's own turn runs and
   * nothing else does: no refusal; an idle replay chat beside a chat whose turn runs: `busy`.
   */
  async replayLoadRefusal(replay: string | null): Promise<"program" | "busy" | undefined> {
    if (this.closed || this.ending) return "busy";
    if (
      (this.options.conversations?.rows() ?? []).some((row) => row.owner !== "helm") ||
      (this.options.programLinks?.()?.length ?? 0) > 0 ||
      [...this.children.keys()].some((id) => this.programOwning(id) !== undefined)
    )
      return "program";
    if ([...this.pendingChildren].some((child) => child.conversationId() !== replay)) return "busy";
    for (const id of await this.conversationIds()) {
      const child = this.children.get(id);
      if (
        this.options.claims?.owner("pi", id) !== undefined &&
        child?.currentState().attachment !== "browser"
      )
        return "busy";
      if ((this.options.runMarkers?.queued(id) ?? 0) > 0) return "busy";
      if (child !== undefined && id !== replay && child.busy()) return "busy";
    }
    return undefined;
  }

  /**
   * Ends the turn of conversation `replay` as Helm's Stop does (Pi's abort), and resolves whether
   * its child went idle within `deadlineMs`; true at once without a child. Runs never end here:
   * `endTurns` is a restart's and one-way.
   */
  async endReplayTurn(replay: string, deadlineMs: number): Promise<boolean> {
    const child = this.children.get(replay);
    if (child === undefined) return true;
    const deadline = Date.now() + deadlineMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), deadlineMs);
    });
    try {
      const aborted = await Promise.race([child.abortTurn().then(() => true as const), late]);
      if (!aborted) return false;
      // A command in flight settles after the turn: the child is idle once it has.
      while (child.busy()) {
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return true;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Deletes every conversation as `delete_conversation` does, one at a time (an in-place replay
   * load's step 3); resolves undefined, or the first refusal's message, after which the rest stay.
   */
  async deleteConversations(): Promise<string | undefined> {
    for (const id of await this.conversationIds()) {
      const deleted = await this.deleteConversation(id, `replay-load-${id}`);
      if (deleted.ok) continue;
      return deleted.failure.kind === "diagnostic"
        ? deleted.failure.diagnostic.message
        : `the conversation ${id} was not deleted`;
    }
    return undefined;
  }

  /**
   * A fork is a new conversation branched from a settled parent; it replies its id. Its index row
   * copies the parent's owner, preset, instructions and fixed route, without a name; a
   * terminal-created parent's fork is a Helm chat. A fork whose start fails leaves neither
   * its branched file nor its row behind. A parent shown without Pi (a stored chat) starts first,
   * as for any other command, and the view's token carries over when the start showed the same leaf.
   */
  private async fork(
    client: ConversationClient,
    parentId: string,
    request: HelmCommandRequestV1,
    entryId: string,
  ): Promise<HelmCommandResponseV1> {
    if (this.liveChild(parentId) === undefined && this.programOwning(parentId) === undefined) {
      const before =
        this.children.get(parentId)?.currentState() ?? this.idleViews.get(parentId)?.state;
      const started = await this.startConversation(parentId, undefined, request.id);
      if (!(started instanceof HelmSession)) return started;
      request = sameContextRequest(request, before, started.currentState(), parentId);
    }
    return this.serialize(async (): Promise<HelmCommandResponseV1> => {
      if (this.closed || this.ending)
        return this.refuse(request.id, "fork", "transition-busy", "helm service is closing");
      const forkedProgram = this.programOwning(parentId);
      if (forkedProgram !== undefined) {
        const error = unsupportedConversationCommand("fork", "program");
        return {
          id: request.id,
          ok: false,
          failure: { kind: "diagnostic", diagnostic: diagnosticWire(error) },
        };
      }
      const parent = this.liveChild(parentId);
      if (
        parent === undefined ||
        parent.currentState().connection !== "idle" ||
        !parent.currentState().contextReady ||
        this.options.claims === undefined
      ) {
        return this.refuse(
          request.id,
          "fork",
          "transition-busy",
          "the conversation must be running and settled before fork",
        );
      }
      if (
        request.expectedContextToken === undefined ||
        request.expectedContextToken !== parent.currentState().contextToken
      ) {
        return this.refuse(
          request.id,
          "fork",
          "context-stale",
          "conversation changed; refresh before retrying",
        );
      }
      const index = this.options.conversations;
      if (index === undefined)
        return {
          id: request.id,
          ok: false,
          failure: {
            kind: "diagnostic",
            diagnostic: diagnosticWire(
              this.systemDiagnostic(new TypeError("conversations are not available")),
            ),
          },
        };
      const parentRow = index.row(parentId);
      const owner = parentRow?.owner === "application" ? "application" : "helm";
      // The name the parent lists under: an application chat's row name, else its Pi session name.
      const parentName =
        owner === "application" ? parentRow?.name : parent.currentState().session?.name;
      const source = (
        owner === "helm"
          ? await this.helmRows()
          : await listStoredConversations(
              this.options.project.root,
              this.options.project.karstDirectory,
            )
      ).find((row) => row.id === parentId);
      if (source === undefined)
        return this.refuse(
          request.id,
          "fork",
          "session-not-found",
          "the conversation is not persisted",
        );
      let target: ExactResumeTarget;
      try {
        const branched = await branchHelmSession({
          projectRoot: this.options.project.root,
          karstDirectory: this.options.project.karstDirectory,
          parent: source,
          entryId,
        });
        target = {
          id: branched.id,
          path: branched.path,
          draftKey: branched.id,
          editorText: withoutHostBlocks(branched.editorText),
        };
      } catch {
        return {
          id: request.id,
          ok: false,
          failure: {
            kind: "diagnostic",
            diagnostic: diagnosticWire(
              helmCommandRefused(
                "navigation-failed",
                "fork",
                "Pi could not branch the selected message",
              ),
            ),
          },
        };
      }
      const conversationId = target.id;
      let child: HelmSession | undefined;
      let forked: HelmCommandResponseV1;
      try {
        // The row is written before Pi starts, as for every service-created conversation. It keeps
        // the parent's instruction set; a Helm fork of a terminal-created parent takes the
        // project's, and an application chat's fork, like its parent, stores none.
        const instructionSet =
          parentRow?.instructionSet ??
          (owner === "helm" ? this.options.instructionSets.projectDefault : undefined);
        await index.register({
          id: conversationId,
          owner,
          ...(instructionSet === undefined ? {} : { instructionSet }),
          ...(parentRow?.route === undefined ? {} : { route: parentRow.route }),
          ...(parentRow?.instructions === undefined
            ? {}
            : { instructions: parentRow.instructions }),
          ...(parentRow?.policy === undefined ? {} : { policy: parentRow.policy }),
        });
        child = this.childFor(conversationId);
        this.pendingChildren.add(child);
        forked = await child.startFork(request.id, target);
        // A freshly branched id is never live; a child that hydrated another conversation is refused.
        if (forked.ok && child.currentState().session?.id !== conversationId) {
          forked = this.refuse(request.id, "fork", "transition-busy", "fork identity is absent");
        }
      } catch (error) {
        forked = {
          id: request.id,
          ok: false,
          failure: { kind: "diagnostic", diagnostic: diagnosticWire(this.systemDiagnostic(error)) },
        };
      }
      try {
        if (!forked.ok) {
          await child?.close();
          await this.discardFork(conversationId, target.path!);
          return forked;
        }
        await this.installChild(conversationId, child!);
        await this.nameFork(child!, forkName(parentName));
        this.subscribeCreator(client, conversationId);
        const data: ConversationForkDataV1 = { conversationId };
        return { id: request.id, ok: true, command: "fork", data: data as unknown as JsonValue };
      } finally {
        if (child !== undefined) this.pendingChildren.delete(child);
      }
    });
  }

  /**
   * A fork of a named chat lists as `<name> (fork)`, set through Pi as a rename is; a fork of an
   * unnamed chat stays unnamed. A refused name leaves the fork unnamed and is reported, never failed.
   */
  private async nameFork(child: HelmSession, name: string | undefined): Promise<void> {
    if (name === undefined || (await child.giveName(name))) return;
    try {
      this.options.activity.emit({
        kind: "note",
        component: "helm",
        level: "warn",
        message: "could not name the fork",
      });
    } catch {
      /* Observation cannot change a settled transition. */
    }
  }

  /** A refused fork's branched file and its row. */
  private async discardFork(conversationId: string, path: string): Promise<void> {
    try {
      await rm(path, { force: true });
      await this.options.conversations?.remove(conversationId);
    } catch (error) {
      try {
        this.options.activity.emit({
          kind: "note",
          component: "helm",
          level: "error",
          message: `could not discard the refused fork: ${isProjectDiagnosticError(error) ? error.code : errorDetail(error)}`,
        });
      } catch {
        /* Observation cannot change a settled transition. */
      }
    }
  }

  /**
   * Stop an unsubscribed conversation's child once its start, classifier turn and Pi turns have settled,
   * then forget it, and an unsaved Helm chat with it (`discardUnsaved`). A program child a
   * generation run holds (`runHeld`, from `ensureProgramChild` until `releaseProgramChild`, both
   * serialized with the stop below) is left to the run's release. Subscribing again in the
   * meantime keeps it.
   */
  private async retireUnwatched(conversationId: string): Promise<void> {
    if (this.retiring.has(conversationId)) return;
    this.retiring.add(conversationId);
    const runHeld = () => {
      const programId = this.programOfSession.get(conversationId);
      return programId !== undefined && this.runHeld.has(programId);
    };
    try {
      for (;;) {
        if (this.closed || this.watched(conversationId)) return;
        const child = this.children.get(conversationId);
        if (child === undefined) {
          await this.serialize(() => this.discardUnsaved(conversationId));
          return;
        }
        if (runHeld()) return;
        if (child.busy()) {
          await child.quiesced();
          // A context selection or a racing start has no settlement to await; look again shortly.
          if (child.busy()) await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        const done = await this.serialize(async () => {
          if (
            this.closed ||
            this.watched(conversationId) ||
            this.children.get(conversationId) !== child ||
            runHeld()
          )
            return true;
          if (child.busy()) return false;
          if (child.currentState().connection !== "ended") {
            await child.command({ id: "conversation-unsubscribed", command: { type: "stop" } });
          }
          if (
            !this.watched(conversationId) &&
            this.children.get(conversationId) === child &&
            !child.busy()
          ) {
            this.children.delete(conversationId);
            await child.close();
            await this.discardUnsaved(conversationId);
          }
          return true;
        });
        if (done) return;
      }
    } finally {
      this.retiring.delete(conversationId);
    }
  }

  /**
   * Forget a Helm chat created here that Pi never saved (serialized by the caller). Pi writes
   * a conversation's file with its first message, so a chat left before one (a reload after create,
   * a refused first send, a failed launch) has only its index row; once nobody watches it and no
   * child runs it, the row goes. An unreadable store keeps it.
   */
  private async discardUnsaved(conversationId: string): Promise<void> {
    const index = this.options.conversations;
    if (
      this.closed ||
      index?.ownerOf(conversationId) !== "helm" ||
      this.watched(conversationId) ||
      this.children.has(conversationId)
    )
      return;
    try {
      if ((await this.storedRow(conversationId)) === undefined) await index.remove(conversationId);
    } catch (error) {
      try {
        this.options.activity.emit({
          kind: "note",
          component: "helm",
          level: "error",
          message: `could not discard an unsaved conversation: ${isProjectDiagnosticError(error) ? error.code : errorDetail(error)}`,
        });
      } catch {
        /* Observation cannot change a settled transition. */
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Catalogue and programs
  // -------------------------------------------------------------------------------------------

  private helmRows(): Promise<readonly HelmSessionCatalogEntry[]> {
    return listDevelopmentConversations(
      this.options.project.root,
      this.options.project.karstDirectory,
    );
  }

  /**
   * The catalogue: the Helm chats (stored ones, and service-created ones not run yet), the
   * program conversations and the application chats.
   */
  private async catalogue(): Promise<HelmSessionListV1> {
    const files = await this.helmRows();
    const listed = new Set(files.map((row) => row.id));
    // A Helm chat Pi has not saved yet is listed while it is shown or running (`discardUnsaved`).
    const unsaved = (this.options.conversations?.rows() ?? []).filter(
      (row) =>
        row.owner === "helm" &&
        !listed.has(row.id) &&
        (this.children.has(row.id) || this.watched(row.id)),
    );
    const {
      setAside,
      unreadable,
      files: notices,
    } = await readWorkingStateNotices(this.options.project.karstDirectory, HELM_SET_ASIDE_MAX_ROWS);
    // A new Helm chat clears only the notices a list carried, never one written since.
    this.options.conversations?.noticesListed(notices);
    // A notice that cannot be read is not shown; say so once per change of their count.
    if (unreadable !== this.unreadableNotices) {
      this.unreadableNotices = unreadable;
      if (unreadable > 0)
        this.options.activity.emit({
          kind: "note",
          component: "conversations",
          level: "warn",
          message: `${String(unreadable)} set-aside notice(s) in .karst/state/conversations/set-aside could not be read and are not shown`,
        });
    }
    return ownHelmSessionListV1({
      sessions: [
        ...files.map((file) => this.catalogueRow(file.id, file, this.children.get(file.id))),
        ...unsaved.map((row) => this.catalogueRow(row.id, undefined, this.children.get(row.id))),
        ...(await this.programRows()),
        ...(await this.applicationRows()),
      ],
      // Working state moved aside at open, named until a new chat starts after a list named it.
      ...(setAside.length === 0
        ? {}
        : {
            setAside: setAside.map((aside) => ({
              label: aside.label,
              folder: relative(this.options.project.root, aside.folder).slice(
                0,
                HELM_SET_ASIDE_MAX_CHARS,
              ),
              reason: aside.reason.slice(0, HELM_SET_ASIDE_MAX_CHARS),
            })),
          }),
    });
  }

  /**
   * One catalogue row: its file's preview, times, name and parent, its child's live state. Before
   * its Pi first ran it is unsaved, timed by its index row. An application chat is named by its row.
   * A row's instruction set other than the project's is listed.
   */
  private catalogueRow(
    id: string,
    file: HelmSessionCatalogEntry | undefined,
    child: HelmSession | undefined,
    policy: ConversationPolicyV1 = this.rowPolicy(id),
  ): HelmSessionRowV1 {
    const state = child?.currentState();
    const indexed = this.options.conversations?.row(id);
    const created = file?.created ?? indexed?.createdAt ?? null;
    // An application chat lists under its row's name; its unnamed fork under its Pi session name.
    const name = indexed?.owner === "application" ? (indexed.name ?? file?.name) : file?.name;
    const instructionSet = indexed?.instructionSet;
    return {
      id,
      policy: { refusedCommands: [...policy.refusedCommands] },
      preview: file?.preview.slice(0, 512) ?? "",
      created,
      modified: file?.modified ?? created,
      active: state?.attachment === "browser" && state.connection !== "ended",
      persisted: file !== undefined,
      busy:
        state?.connection === "running" ||
        state?.connection === "starting" ||
        child?.classifierTurnActive() === true,
      inUse: this.options.claims?.owner("pi", id) !== undefined,
      interrupted: this.options.runMarkers?.has(id) ?? false,
      ...(name === undefined ? {} : { name: name.slice(0, 256) }),
      ...(instructionSet === undefined ||
      sameStoredSelection(instructionSet, this.options.instructionSets.projectDefault)
        ? {}
        : { instructionSet: [...instructionSet] }),
      ...(file?.parentSessionId === undefined ? {} : { parentSessionId: file.parentSessionId }),
    };
  }

  /** One row per application chat, owned by the application, named by its index row. */
  private async applicationRows(): Promise<HelmSessionRowV1[]> {
    const rows = (this.options.conversations?.rows() ?? []).filter(
      (row) => row.owner === "application",
    );
    if (rows.length === 0) return [];
    const stored = new Map(
      (
        await listStoredConversations(
          this.options.project.root,
          this.options.project.karstDirectory,
        )
      ).map((row) => [row.id, row]),
    );
    return rows.map((row) => ({
      ...this.catalogueRow(row.id, stored.get(row.id), this.children.get(row.id)),
      owner: { kind: "application", ...(row.name === undefined ? {} : { name: row.name }) },
    }));
  }

  /** One row per linked program conversation, owned by its program; never a development row. */
  private async programRows(): Promise<HelmSessionRowV1[]> {
    const links = this.options.programLinks?.();
    if (links === undefined) return [];
    this.pruneProgramSessions(links);
    const conversations =
      links.length === 0
        ? []
        : await listStoredConversations(
            this.options.project.root,
            this.options.project.karstDirectory,
          );
    return links.flatMap((link) => {
      const stored = conversations.find((row) => row.id === link.sessionId);
      const live = this.children.get(link.sessionId);
      const child = live?.boundProgram() === link.programId ? live : undefined;
      if (stored === undefined && child === undefined) return [];
      return [
        {
          ...this.catalogueRow(
            link.sessionId,
            stored,
            child,
            this.programPolicyFor(this.options.conversations?.row(link.sessionId)?.ownerUserId),
          ),
          owner: { kind: "program" as const, programId: link.programId },
        },
      ];
    });
  }

  /**
   * The program owning a conversation id, from a live child or the program links. Before the
   * links are posted, live program children stay known (nothing is pruned).
   */
  private programOwning(sessionId: string): string | undefined {
    const links = this.options.programLinks?.();
    if (links !== undefined) this.pruneProgramSessions(links);
    return (
      this.programOfSession.get(sessionId) ??
      links?.find((link) => link.sessionId === sessionId)?.programId
    );
  }

  /**
   * Forget a program conversation whose link is gone (its record was removed or relinked) once
   * its child has ended and no client subscribes to it. A kept entry never lists or forks as development.
   */
  private pruneProgramSessions(
    links: readonly { readonly programId: string; readonly sessionId: string }[],
  ): void {
    for (const [sessionId, programId] of this.programOfSession) {
      if (links.some((link) => link.sessionId === sessionId && link.programId === programId))
        continue;
      const child = this.children.get(sessionId);
      if (child !== undefined && child.currentState().connection !== "ended") continue;
      if (this.watched(sessionId)) continue;
      this.programOfSession.delete(sessionId);
      if (child !== undefined) this.children.delete(sessionId);
    }
  }

  /**
   * The one child of a program's conversation: the generation runner and the viewers
   * share it. A live child is returned as is; otherwise one launches with the program profile.
   * Provider claims keep a second writer of the conversation out, in this service or another.
   * The generation runner's call: from here until its `releaseProgramChild` the run holds the
   * child (`runHeld`), so retirement leaves it and sends queue behind the run.
   */
  ensureProgramChild(programId: string): Promise<HelmSession> {
    return this.serialize(async () => {
      if (this.closed || this.ending)
        throw helmCommandRefused("transition-busy", "start", "helm service is closing");
      const child = await this.programChildLocked(programId);
      const held = this.runHeld.get(programId);
      if (held !== undefined) {
        held.count += 1;
        return child;
      }
      // The first hold keeps its child, and the Pi errors it reports, until the last release. A
      // run's `release` is lost only when the port failed, and R10 ends every hold there, so a
      // run never reads an earlier run's error.
      const hold: ProgramRunHold = {
        count: 1,
        child,
        piError: null,
        unobserve: child.observePi((event) => {
          if (
            event.type === "message_end" &&
            event.message.role === "assistant" &&
            event.message.stopReason === "error"
          ) {
            hold.piError = event.message.errorMessage ?? "Pi reported an error";
          } else if (
            event.type === "auto_retry_end" &&
            !event.success &&
            event.finalError !== undefined
          ) {
            hold.piError = event.finalError;
          }
        }),
      };
      this.runHeld.set(programId, hold);
      return child;
    });
  }

  /**
   * The generation runner's requests by program id (`ProgramChildMembersV1`): `hold` and
   * `release` are `ensureProgramChild` and `releaseProgramChild`; every other member reaches the
   * child the run holds, synchronously up to the child's own call, and answers with its state.
   */
  readonly programChildRequest: ProgramChildRequestV1 = (member, ...args) =>
    (this.programChildMembers[member] as (...args: unknown[]) => Promise<unknown>)(
      ...args,
    ) as never;

  private readonly programChildMembers: ProgramChildMembersV1 = Object.freeze({
    hold: async (programId: string) => {
      await this.ensureProgramChild(programId);
      return this.reach(programId, () => ({}));
    },
    release: async (programId: string) => {
      await this.releaseProgramChild(programId);
    },
    holdWriter: (programId: string) =>
      this.reach(programId, async ({ child }) => {
        // The refusal is an error: only its code and message are data.
        const refusal = await child.holdRunWriter();
        return {
          refusal: refusal === undefined ? null : { code: refusal.code, message: refusal.message },
        };
      }),
    releaseWriter: (programId: string) =>
      this.reach(programId, ({ child }) => {
        child.releaseRunWriter();
        return {};
      }),
    classifierTurn: (programId: string, turn: ProgramClassifierTurnV1, signal: AbortSignal) =>
      this.reach(programId, async ({ child }) => ({
        step: await child.classifierTurn({ ...turn, signal }),
      })),
    awaitClassifierReply: (
      programId: string,
      waiting: { readonly runId: string; readonly turnId: string },
      signal: AbortSignal,
    ) =>
      this.reach(programId, async ({ child }) => ({
        reply: await child.awaitClassifierReply(waiting, signal),
      })),
    routedCommand: (programId: string, request: HelmCommandRequestV1) =>
      this.reach(programId, async ({ child }) => ({
        response: await child.routedCommand(request),
      })),
    abortTurn: (programId: string) =>
      this.reach(programId, async ({ child }) => {
        await child.abortTurn();
        return {};
      }),
    turnsIdle: (programId: string) =>
      this.reach(programId, async (hold) => {
        await hold.child.turnsIdle();
        return { piError: hold.piError };
      }),
  });

  /**
   * `f` on the run's hold of `programId`'s child, called before any await; its answer with the
   * held child's state after it. No hold refuses.
   */
  private async reach<T extends object>(
    programId: string,
    f: (hold: ProgramRunHold) => T | Promise<T>,
  ): Promise<T & { readonly state: ProgramChildStateV1 }> {
    const hold = this.runHeld.get(programId);
    if (hold === undefined) throw new TypeError(`no generation run holds ${programId}'s child`);
    const answer = await f(hold);
    return { ...answer, state: programChildState(hold.child) };
  }

  /** The program's live conversation child, if one runs. */
  private liveProgramChild(programId: string): HelmSession | undefined {
    for (const [sessionId, owner] of this.programOfSession) {
      if (owner !== programId) continue;
      const child = this.children.get(sessionId);
      if (child !== undefined && child.currentState().connection !== "ended") return child;
    }
    return undefined;
  }

  private async programChildLocked(programId: string): Promise<HelmSession> {
    const live = this.liveProgramChild(programId);
    if (live !== undefined) return live;
    const next = this.programChild(programId);
    this.pendingChildren.add(next);
    try {
      const started = await next.startProgram();
      const sessionId = next.currentState().session?.id;
      if (!started.ok || sessionId === undefined) {
        await next.close();
        throw started.ok
          ? helmCommandRefused("hydration-failed", "start", "program conversation did not start")
          : started.diagnostic;
      }
      this.programOfSession.set(sessionId, programId);
      await this.installChild(sessionId, next);
      return next;
    } finally {
      this.pendingChildren.delete(next);
    }
  }

  /** KST_PROGRAM_ENDED when `programId` names an ephemeral program that ended. */
  private async programEndedTurn(
    programId: string | undefined,
    command: string,
  ): Promise<ProjectServiceDiagnosticError | null> {
    const reason =
      programId === undefined ? null : ((await this.options.programEnded?.(programId)) ?? null);
    return programId === undefined || reason === null
      ? null
      : programEndedTurn(programId, reason, command);
  }

  /**
   * Whether any conversation's child is starting or mid-turn, as the conversation list shows
   * `busy` (a restart or reset asks first). Generation runs are authoring's to report.
   */
  turnsActive(): boolean {
    return [...this.children.values(), ...this.pendingChildren].some((child) =>
      child.turnInProgress(),
    );
  }

  /**
   * A restart or reset's one step: `busy` while a turn runs, or authoring has a claimed run
   * (`runsClaimed`), and runs may not end; otherwise no child admits a further turn or runs a
   * queued send, and running turns end (`turnsEnded`); authoring cancels its runs. Once ending,
   * every later call answers `ending`. Answered without awaiting anything, so its handler may be
   * ordered.
   */
  endTurns(endRuns: boolean, runsClaimed: boolean): "busy" | "ending" {
    if (!this.ending && !endRuns && (runsClaimed || this.turnsActive())) return "busy";
    if (this.turnsEnding === undefined) {
      this.turnsEnding = this.abortTurns();
      this.turnsEnding.catch(() => undefined);
    }
    return "ending";
  }

  /** Resolves once the turns `endTurns` ended have settled or their Pi ended. */
  turnsEnded(): Promise<void> {
    return this.turnsEnding ?? Promise.resolve();
  }

  /**
   * Stops the set and every child admitting before its first await, so the check in `endTurns`
   * and the end are one step: a queued send cannot start a turn in between.
   */
  private async abortTurns(): Promise<void> {
    this.ending = true;
    for (const child of [...this.children.values(), ...this.pendingChildren]) child.stopAdmitting();
    await Promise.all(
      [...this.children.values(), ...this.pendingChildren].map((child) => child.endTurns()),
    );
  }

  /**
   * Stop a program conversation's child after its generation run settled, so runs do
   * not leave Pi processes behind. A child a client subscribes to stays for its viewer; a busy one
   * stops once it settled (`retireUnwatched`). Returns whether a child was stopped now. The run's
   * hold from `ensureProgramChild` ends here. The runner calls it after every run, also one that
   * never held the child (a run holds the program alone, so its count has nothing else to end).
   */
  releaseProgramChild(programId: string): Promise<boolean> {
    return this.serialize(async () => {
      const held = this.runHeld.get(programId);
      if (held !== undefined && --held.count === 0) {
        held.unobserve();
        this.runHeld.delete(programId);
      }
      if (this.closed) return false;
      for (const [sessionId, owner] of this.programOfSession) {
        if (owner !== programId) continue;
        const child = this.children.get(sessionId);
        if (child === undefined || child.currentState().connection === "ended") continue;
        // The run's refusals end with it, also of sends a Stop cleared since. Sends queued during
        // the run now run as their own turns; the child stays for them.
        const queued = child.hostQueued() > 0;
        child.drainHostQueue();
        if (queued) {
          void this.retireUnwatched(sessionId);
          return false;
        }
        if (this.watched(sessionId)) return false;
        // A command or turn in progress is not cut off: the child stops once it settled.
        if (child.busy()) {
          void this.retireUnwatched(sessionId);
          return false;
        }
        await child.command({ id: "program-generation-release", command: { type: "stop" } });
        if (!this.watched(sessionId) && this.children.get(sessionId) === child) {
          this.children.delete(sessionId);
          await child.close();
        }
        return true;
      }
      return false;
    });
  }

  // -------------------------------------------------------------------------------------------
  // Settings (project-wide)
  // -------------------------------------------------------------------------------------------

  private configurationStateOf(conversationId: string | undefined): HelmConfigurationState {
    const child = conversationId === undefined ? undefined : this.children.get(conversationId);
    return child?.configurationState() ?? Object.freeze({ status: "stopped" as const });
  }

  /** Project configuration writes, one at a time; shutdown aborts the one running. */
  private withConfigurationMutation<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const previous = this.configurationTail;
    let release!: () => void;
    this.configurationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return previous
      .then(async () => {
        if (this.closed)
          throw helmCommandRefused("transition-busy", "settings", "helm service is closing");
        const controller = new AbortController();
        this.configurationMutations.add(controller);
        try {
          return await operation(controller.signal);
        } finally {
          this.configurationMutations.delete(controller);
        }
      })
      .finally(release);
  }

  /** Apply restarts only the named conversation's live child; without one there is nothing to apply. */
  private async applyConfiguration(
    conversationId: string,
    precondition?: () => Promise<void>,
  ): Promise<HelmConfigurationState> {
    const child = this.children.get(conversationId);
    if (child === undefined) {
      await precondition?.();
      return this.configurationStateOf(undefined);
    }
    return child.applyConfiguration(precondition);
  }

  settingsSnapshot(clientId: string, conversationId?: string): Promise<SettingsSnapshotV1> {
    return this.management.settingsSnapshot(clientId, conversationId);
  }

  settingsLaunch(clientId: string): Promise<SettingsLaunchV1> {
    return this.management.settingsLaunch(clientId);
  }

  async settingsCommand(
    clientId: string,
    command: SettingsCommandV1,
    signal?: AbortSignal,
  ): Promise<SettingsCommandResultV1> {
    // Apply restarts the conversation's child: it claims a program conversation as a command does.
    const programId =
      command.op === "apply" ? this.programOwning(command.conversationId) : undefined;
    const turns = programId === undefined ? undefined : this.options.programTurns;
    const claimId = turns === undefined ? undefined : randomToken(12, "base64url");
    if (claimId !== undefined) {
      const runId = await turns!.begin(programId!, claimId);
      if (runId !== null) {
        const busy = programGenerationBusy(programId!, runId, "settings");
        return {
          revision: 1,
          id: command.id,
          ok: false,
          status: "refused",
          error: {
            code: busy.code,
            message: busy.message,
            repair: {
              id: busy.repair.id,
              params: busy.repair.params as Readonly<Record<string, string>>,
            },
          },
        };
      }
    }
    try {
      return await this.management.settingsCommand(clientId, command, signal);
    } finally {
      if (claimId !== undefined) turns!.end(programId!, claimId);
    }
  }

  settingsLoginEvent(
    clientId: string,
    attemptId: string,
    signal: AbortSignal,
  ): Promise<SettingsLoginEventV2> {
    return this.management.settingsLoginEvent(clientId, attemptId, signal);
  }

  settingsLoginAnswer(
    clientId: string,
    answer: SettingsLoginAnswerV1,
  ): ReturnType<ProjectHelmManagementPort["settingsLoginAnswer"]> {
    return this.management.settingsLoginAnswer(clientId, answer);
  }

  private systemDiagnostic(error: unknown): ProjectServiceDiagnosticError {
    if (isProjectServiceDiagnosticError(error)) return error;
    return projectHostFailed(
      this.options.project.karstDirectory,
      "session-state-failed",
      `conversation: ${errorDetail(error)}`,
      error,
    );
  }

  async close(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    this.closed = true;
    this.closePromise = (async () => {
      this.unobservePrograms();
      for (const controller of this.configurationMutations) controller.abort();
      this.management.close();
      // No app request outlives the service: each open or waiting call is answered as cancelled.
      this.appDriver.close();
      for (const client of this.clients.values()) {
        this.cancelRetirement(client);
        this.endStream(client);
      }
      this.clients.clear();
      this.idleViews.clear();
      this.previewQuestions.clear();
      // An admitted launch may still be waiting for Pi to identify its child. Let it publish
      // or fail, then close every resulting child before declaring the service closed.
      await this.transitionTail;
      await Promise.all([...this.children.values(), this.idle].map((child) => child.close()));
      this.children.clear();
      this.pendingChildren.clear();
    })();
    return this.closePromise;
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/**
 * The route a conversation's chat requests: the route its application fixed, else its
 * override, else the project route, else `agent`; null when the route files cannot be read.
 */
async function requestedChatRoute(
  classifier: ClassifierStores,
  conversationId: string,
  fixed: Route | undefined,
): Promise<Route | null> {
  if (fixed !== undefined) return fixed;
  try {
    return (
      effectiveClassifierRoute(await classifier.routes.read(), "chat", conversationId) ?? "agent"
    );
  } catch {
    return null;
  }
}

/**
 * The route request a conversation shows: `read`, else (the route files cannot be read) the one
 * shown, except a route its application fixed and no longer fixes, which reads as unknown (null).
 */
function shownRoute(shown: HelmState["route"], read: Route | null): Route | null {
  return read ?? (shown.fixed === true ? null : shown.requested);
}

/**
 * `classifier_route` on conversation `sessionId`: with `route`, set or clear its override first, then read
 * the effective, project and session routes, an unset project route as `agent`. Needs no Pi:
 * the routes live in the route settings file.
 */
async function classifierRouteState(
  classifier: ClassifierStores,
  sessionId: string | undefined,
  route: Route | null | undefined,
  system: (error: unknown) => ProjectServiceDiagnosticError,
): Promise<
  | { readonly ok: true; readonly data: HelmRouteStateV1 }
  | { readonly ok: false; readonly error: ProjectServiceDiagnosticError }
> {
  if (route !== undefined) {
    if (sessionId === undefined)
      return {
        ok: false,
        error: classifierSessionRouteFailed(
          "no-session",
          "start the conversation before choosing its route",
        ),
      };
    try {
      await classifier.routes.update((current) => {
        const sessionRoutes: Record<string, Route> = { ...current.sessionRoutes };
        if (route === null) delete sessionRoutes[sessionId];
        else sessionRoutes[sessionId] = route;
        return { ...current, sessionRoutes };
      });
    } catch (error) {
      if (error instanceof ClassifierStoreError && error.reason === "too-many-session-routes") {
        return {
          ok: false,
          error: classifierSessionRouteFailed("too-many-session-routes", errorDetail(error)),
        };
      }
      if (
        error instanceof ClassifierStoreError &&
        (error.reason === "malformed" || error.reason === "not-a-regular-file")
      ) {
        return { ok: false, error: classifierFileUnreadable("route") };
      }
      return { ok: false, error: system(error) };
    }
  }
  let settings;
  try {
    settings = await classifier.routes.read();
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof ClassifierStoreError &&
        (error.reason === "malformed" || error.reason === "not-a-regular-file")
          ? classifierFileUnreadable("route")
          : system(error),
    };
  }
  const projectRoute = settings.route ?? "agent";
  const sessionRoute =
    sessionId !== undefined && Object.hasOwn(settings.sessionRoutes, sessionId)
      ? settings.sessionRoutes[sessionId]!
      : null;
  return {
    ok: true,
    data: {
      route: effectiveClassifierRoute(settings, "chat", sessionId) ?? projectRoute,
      projectRoute,
      sessionRoute,
    },
  };
}

function classifierRouteRefusal(
  decision: Extract<ClassifierRouteDecision, { kind: "refused" }>,
): ProjectServiceDiagnosticError {
  return classifierUnavailable(
    "missing-key",
    `the ${decision.route} route needs a credential for its classifier provider; sign in to that provider in Studio settings`,
  );
}

/** A restart could not read the conversation's host-queued sends; `count` is null when none was recorded. */
function lostQueueNotice(count: number | null): HelmNotice {
  const lost =
    count === null
      ? "Queued messages were"
      : `${String(count)} queued ${count === 1 ? "message was" : "messages were"}`;
  return {
    kind: "notify",
    level: "warning",
    message: `${lost} lost when the project service restarted`,
  };
}

/**
 * A host-queued send as its store keeps it: the `send` request it ran as, decoded on restore as
 * the wire is, with where it came from and the page context it was received with.
 */
function storedHostQueueEntry(entry: HostQueueEntry): JsonValue {
  return {
    request: {
      id: "host-queue",
      command: {
        type: "send",
        message: entry.message,
        ...(entry.classifierForm === undefined ? {} : { classifierForm: entry.classifierForm }),
        ...(entry.applicationNodes === undefined
          ? {}
          : { applicationNodes: entry.applicationNodes }),
      },
    },
    ...(entry.panel === true ? { panel: true } : {}),
    ...(entry.page === undefined ? {} : { page: entry.page }),
    ...(entry.sender === undefined ? {} : { sender: entry.sender }),
    // Beside the request: an element reference names a selection of the received page, which the
    // stored request no longer carries as a snapshot.
    ...(entry.references === undefined ? {} : { references: entry.references }),
  } as unknown as JsonValue;
}

function ownStoredHostQueueEntry(value: unknown): HostQueueEntry {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("stored queued send is not a record");
  const { request, panel, page, sender, references, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || (panel !== undefined && panel !== true))
    throw new TypeError("stored queued send is invalid");
  const { command } = ownHelmCommandRequestV1(request);
  if (command.type !== "send" || command.whileRunning !== undefined)
    throw new TypeError("stored queued send is not a send");
  const ownedPage = page === undefined ? undefined : ownStoredPageContextV1(page);
  if (page !== undefined && ownedPage === undefined)
    throw new TypeError("stored queued send's page context is invalid");
  return Object.freeze({
    message: command.message,
    ...(command.classifierForm === undefined ? {} : { classifierForm: command.classifierForm }),
    ...(panel === true ? { panel: true as const } : {}),
    ...(ownedPage === undefined ? {} : { page: ownedPage }),
    ...(sender === undefined ? {} : { sender: ownAppSenderV1(sender) }),
    ...(command.applicationNodes === undefined
      ? {}
      : { applicationNodes: command.applicationNodes }),
    ...(references === undefined
      ? {}
      : {
          references: ownHelmReferencesV1(references, {
            message: command.message,
            selections: ownedPage === undefined ? 0 : PAGE_CONTEXT_MAX_SELECTIONS,
            nodes: command.applicationNodes?.length ?? 0,
          }),
        }),
  });
}

/**
 * A command that starts a conversation's child carries the context token of the view the browser
 * saw (the idle view, or the ended child). When the started child shows the same conversation at
 * the same tree leaf, or both show no messages, that is still the context the browser saw, so the
 * token is carried over; otherwise the command stays stale and is refused. Pi starting a new
 * session records its model and thinking level as entries, which move the leaf but show nothing.
 */
function sameContextRequest(
  request: HelmCommandRequestV1,
  before: HelmState | undefined,
  after: HelmState,
  conversationId: string,
): HelmCommandRequestV1 {
  const sameView =
    (before?.tree?.leafId ?? null) === (after.tree?.leafId ?? null) ||
    (before?.messages.length === 0 && after.messages.length === 0);
  if (
    request.expectedContextToken === undefined ||
    before === undefined ||
    after.contextToken === null ||
    request.expectedContextToken !== before.contextToken ||
    !before.contextReady ||
    !after.contextReady ||
    after.session?.id !== conversationId ||
    !sameView
  )
    return request;
  return { ...request, expectedContextToken: after.contextToken };
}

/** Pi's count with the token count past which Pi compacts under `settings` (undefined: unreadable). */
function contextUsageWire(
  usage: NonNullable<ReturnType<typeof decodePiContextUsage>>,
  settings: PiCompactionSettings | undefined,
): HelmContextUsageV1 {
  return {
    ...usage,
    autoCompactAt:
      settings === undefined
        ? "unknown"
        : settings.enabled
          ? Math.max(0, usage.contextWindow - settings.reserveTokens)
          : "off",
  };
}

/**
 * A stored conversation read without starting a Pi session (`sessions.read`), decoded as hydration
 * decodes Pi's `get_state`, `get_messages`, `get_tree` and `get_session_stats` replies. Its context
 * usage is null when Pi would report none. A file without its header throws.
 */
async function readStoredConversation(
  projectRoot: string,
  row: HelmSessionCatalogEntry,
  launch: StoredUsageLaunch,
): Promise<{
  readonly state: HelmBrowserSessionStateV1;
  readonly messages: ReturnType<typeof decodePiMessagesData>;
  readonly tree: HelmTreeV1;
  readonly contextUsage: HelmContextUsageV1 | null;
}> {
  const context = await piService.call("sessions.read", {
    projectRoot,
    path: row.path,
    id: row.id,
    paths: helmConfigurationPaths(projectRoot, launch.ambientEnv),
    ...(launch.replayBaseUrl === undefined ? {} : { replayBaseUrl: launch.replayBaseUrl }),
  });
  const name = context.name;
  const { sessionFile: _privatePath, ...state } = decodePiSessionState({
    ...(context.model === null
      ? {}
      : { model: { provider: context.model.provider, id: context.model.modelId } }),
    thinkingLevel: context.thinkingLevel,
    isStreaming: false,
    isCompacting: false,
    sessionId: row.id,
    ...(name === undefined ? {} : { sessionName: name }),
  });
  return {
    state,
    messages: decodePiMessagesData({ messages: context.messages }),
    tree: decodePiTreeData({ tree: context.tree, leafId: context.leafId }),
    contextUsage: await storedContextUsage(projectRoot, context, launch),
  };
}

/**
 * The stored count as the view's `contextUsage`. A figure the wire refuses (a `models.json`
 * window that rounds to 0) is null: the conversation shows without it.
 */
async function storedContextUsage(
  projectRoot: string,
  stored: PiServiceOutput<"sessions.read">,
  launch: StoredUsageLaunch,
): Promise<HelmContextUsageV1 | null> {
  if (stored.contextUsage === undefined || stored.model === null) return null;
  try {
    const usage = decodePiContextUsage({ contextUsage: stored.contextUsage });
    if (usage === null) return null;
    const resolve = await launch
      .compactionSettings(projectRoot, launch.ambientEnv)
      .catch(() => undefined);
    const settings = await resolve?.({
      provider: stored.model.provider,
      id: stored.model.modelId,
    });
    const action = ownHelmActionV1({
      type: "context-usage-updated",
      usage: contextUsageWire(usage, settings),
    });
    return action.type === "context-usage-updated" ? action.usage : null;
  } catch {
    return null;
  }
}

function recordOf(input: HelmStateInput, incarnation: string, seq: number): HelmSseRecordV1 {
  return Object.freeze(
    input.kind === "pi"
      ? { kind: "event", incarnation, seq, event: input.event }
      : { kind: "action", incarnation, seq, action: input.action },
  );
}

function resumableCursor(
  lastEventId: string | undefined,
  incarnation: string,
): HelmCursorV1 | undefined {
  if (lastEventId === undefined) return undefined;
  try {
    const cursor = parseHelmEventIdV1(lastEventId);
    return cursor.incarnation === incarnation ? cursor : undefined;
  } catch {
    return undefined;
  }
}

function insideDirectory(directory: string, path: string): boolean {
  const root = resolve(directory);
  const candidate = resolve(path);
  return candidate.startsWith(`${root}${sep}`) && candidate.length > root.length + 1;
}

/** The file lies in the project store and, when the target names one, is exactly that file. */
function sessionFileMatches(
  store: string,
  target: ExactResumeTarget,
  sessionFile: string | undefined,
): boolean {
  if (sessionFile === undefined || !insideDirectory(store, sessionFile)) return false;
  return target.path === undefined || sessionFile === target.path;
}

function spawned(child: ChildProcessWithoutNullStreams): Promise<ChildProcessWithoutNullStreams> {
  return new Promise((resolve, reject) => {
    const onSpawn = (): void => {
      child.off("error", onError);
      resolve(child);
    };
    const onError = (error: Error): void => {
      child.off("spawn", onSpawn);
      reject(
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new ProviderCommandError("client-missing", "the Pi process could not be started")
          : error,
      );
    };
    child.once("spawn", onSpawn);
    child.once("error", onError);
  });
}

/** Pi absent is KST_HELM_CLIENT_UNAVAILABLE; an invalid remembered selection keeps the CLI's KST_AGENT_CLIENT_UNAVAILABLE. */
function clientDiagnostic(error: unknown): ProjectServiceDiagnosticError | undefined {
  if (!(error instanceof ProviderCommandError)) return undefined;
  switch (error.reason) {
    case "client-missing":
      return helmClientUnavailable("client-missing", error.detail, error);
    case "unknown-harness":
    case "invalid-provider-setting":
      return agentProviderClientUnavailable(
        AGENT_PROVIDER_HARNESSES,
        "invalid-selection",
        error.detail,
        error,
      );
    default:
      return undefined;
  }
}

/** Text copied from Pi or a diagnostic into a browser record, cut to the wire codec's bound. */
/** The classifier's view of a received snapshot: its validation and the candidate input rendered from it. */
/** The snapshot the newest classifier record's open question was asked with, if any. */
function pendingPageSnapshot(messages: readonly HelmMessage[]): string | undefined {
  const latest = newestClassifierRecord(messages);
  return latest?.pending === undefined ? undefined : latest.pageSnapshotId;
}

/** `source`: the running project release now, read when the page is handed to the classifier. */
function classifierTurnPage(
  page: HostPageContextV1,
  source: PageContextHostPortV1["runningSource"] | undefined,
  spellings?: ReadonlyMap<number, string>,
): ClassifierTurnPageV1 {
  const project = page.write.kind === "project" ? source?.() : undefined;
  return Object.freeze({
    validation: page.judged,
    candidates: renderPageEvidenceV1(page, "classifier", spellings),
    ...(project === undefined ? {} : { project }),
  });
}

/** A fork's name: `<parent name> (fork)` within the 256-character name bound, or none for an unnamed parent. */
function forkName(parent: string | undefined): string | undefined {
  if (parent === undefined || parent.trim() === "") return undefined;
  const suffix = " (fork)";
  return `${parent.slice(0, 256 - suffix.length)}${suffix}`;
}

function bounded(value: string): string {
  return value.length <= HELM_MESSAGE_MAX_CHARS ? value : value.slice(0, HELM_MESSAGE_MAX_CHARS);
}

/**
 * Whether the running session may offer a model from Pi's available list. Under a host provider
 * policy (karstbox) it is the Settings rule; a model without its API id is not admitted,
 * nor one whose provider needs Node networking the runtime lacks (Settings refuses it coded).
 */
function sessionAdmitsModel(policy: HelmProviderPolicy | undefined, value: unknown): boolean {
  if (policy === undefined) return true;
  return (
    plainRecord(value) &&
    typeof value.provider === "string" &&
    typeof value.id === "string" &&
    typeof value.api === "string" &&
    policyAdmitsModel(policy, { provider: value.provider, id: value.id, api: value.api }) &&
    policy.withoutNodeEgress?.providers.includes(value.provider) !== true
  );
}

/** Pi's Model may contain configured headers or other provider secrets. Browser replies carry
 * only fields the selector renders; internal Pi responses remain available for hydration. */
function browserCommandData(
  command: HelmPiCommandV1["type"],
  data: JsonValue | undefined,
  policy: HelmProviderPolicy | undefined,
): JsonValue {
  if (command === "get_tree") return decodePiTreeData(data) as unknown as JsonValue;
  if (command === "get_entries") return decodePiEntriesData(data) as unknown as JsonValue;
  if (command === "get_state") {
    const state = decodePiSessionState(data);
    return {
      ...(state.model === undefined ? {} : { model: state.model }),
      thinkingLevel: state.thinkingLevel,
      isStreaming: state.isStreaming,
      isCompacting: state.isCompacting,
      sessionId: state.sessionId,
      ...(state.sessionName === undefined ? {} : { sessionName: state.sessionName }),
    };
  }
  if (command === "set_model") return browserModel(data);
  // A person's command menu never offers a command only the service may send.
  if (command === "get_commands" && plainRecord(data) && Array.isArray(data.commands))
    return {
      ...data,
      commands: data.commands.filter(
        (item) =>
          !plainRecord(item) ||
          typeof item.name !== "string" ||
          !SERVICE_COMMANDS.includes(`/${item.name}`),
      ),
    } as JsonValue;
  if (command === "get_available_models") {
    if (!plainRecord(data) || !Array.isArray(data.models))
      throw new TypeError("Pi returned malformed available models");
    return {
      models: data.models.filter((model) => sessionAdmitsModel(policy, model)).map(browserModel),
    };
  }
  return data ?? null;
}

function browserModel(value: unknown): {
  readonly provider: string;
  readonly id: string;
  readonly name?: string;
} {
  if (
    !plainRecord(value) ||
    !nonemptyBounded(value.provider, HELM_IDENTIFIER_MAX_CHARS) ||
    !nonemptyBounded(value.id, HELM_IDENTIFIER_MAX_CHARS) ||
    (value.name !== undefined && !nonemptyBounded(value.name, HELM_MESSAGE_MAX_CHARS))
  ) {
    throw new TypeError("Pi returned malformed model identity");
  }
  return {
    provider: value.provider,
    id: value.id,
    ...(value.name === undefined ? {} : { name: value.name }),
  };
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonemptyBounded(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function dialogAnswerMatches(
  request: PiExtensionDialogRequest,
  answer: Extract<HelmPiCommandV1, { readonly type: "extension_ui_response" }>,
): boolean {
  if ("cancelled" in answer) return answer.cancelled === true;
  if (request.method === "confirm") return "confirmed" in answer;
  if (!("value" in answer)) return false;
  return request.method !== "select" || request.options.includes(answer.value);
}

/**
 * The service's correlation id of a refused Pi line that is a response. Pi writes a response's
 * `id` and `type` first (`rpc-mode.ts` `success`/`error`), so the head of the line is enough.
 */
function refusedResponseId(head: string): string | undefined {
  if (!/"type"\s*:\s*"response"/u.test(head)) return undefined;
  return /"id"\s*:\s*"(rpc-[0-9]+)"/u.exec(head)?.[1];
}

function diagnosticWire(error: ProjectServiceDiagnosticError): HelmDiagnosticV1 {
  return {
    code: error.code,
    fault: error.fault,
    message: bounded(error.message),
    repair: { id: error.repair.id, params: error.repair.params as unknown as JsonObject },
  };
}

function activityDiagnosticWire(diagnostic: ProjectActivityDiagnosticV1): {
  code: string;
  message: string;
  repair?: { id: string; params?: JsonValue };
} {
  return {
    code: diagnostic.code,
    message: bounded(diagnostic.message),
    ...(diagnostic.repair === undefined
      ? {}
      : {
          repair: {
            id: diagnostic.repair.id,
            ...(diagnostic.repair.params === undefined
              ? {}
              : { params: diagnostic.repair.params as JsonValue }),
          },
        }),
  };
}

/** The activity kinds the panel shows. Summaries carry no credential. */
function activityNotice(event: ProjectActivityEventV1): HelmNotice | undefined {
  const notice = (level: "info" | "warn" | "error", summary: string): HelmNotice => ({
    kind: "activity",
    activityKind: event.kind,
    level,
    summary,
  });
  const coded = (diagnostic: { readonly code: string } | undefined): string =>
    diagnostic === undefined ? "" : ` (${diagnostic.code})`;
  switch (event.kind) {
    case "delivery-started":
      return notice("info", `delivery of revision ${String(event.revision)} started`);
    case "delivery-step":
      return notice(
        "info",
        `revision ${String(event.revision)} ${event.step} after ${String(event.elapsedMs)} ms`,
      );
    case "delivery-held":
      return notice(
        "warn",
        `delivery of revision ${String(event.revision)} held at ${event.stage}${coded(event.diagnostic)}`,
      );
    case "serving":
      return notice("info", `server serving revision ${String(event.revision)}`);
    case "browser-client-state":
      // A reloading document is transient; the panel shows its replacement's installed report.
      if (event.outcome === "reloading") return undefined;
      return {
        kind: "browser-client-state",
        browserClientId: event.browserClientId,
        projectId: event.projectId,
        candidateVersionId: event.candidateVersionId,
        cursor: { epoch: event.cursor.epoch, seq: event.cursor.seq },
        outcome: event.outcome,
        ...(event.runningVersionId === undefined
          ? {}
          : { runningVersionId: event.runningVersionId }),
      };
    case "browser-diagnostic":
      return {
        kind: "browser-diagnostic",
        browserClientId: event.browserClientId,
        projectId: event.projectId,
        versionId: event.versionId,
        publicationRef: event.publicationRef,
        ...(event.attemptId === undefined ? {} : { attemptId: event.attemptId }),
        ...(event.page === undefined ? {} : { page: event.page }),
        params: event.params as JsonObject,
        diagnostic: activityDiagnosticWire(event.diagnostic),
      };
    case "ssr-pending-activation":
      return {
        kind: "ui-bootstrap",
        activityKind: event.kind,
        diagnostic: activityDiagnosticWire(event.diagnostic),
      };
    case "ui-bootstrap-failed":
      return {
        kind: "ui-bootstrap",
        activityKind: event.kind,
        attemptId: event.attemptId,
        outcome: event.outcome,
        boundary: event.boundary,
        diagnostic: activityDiagnosticWire(event.diagnostic),
      };
    case "ui-bootstrap-fragment-failed":
      return {
        kind: "ui-bootstrap",
        activityKind: event.kind,
        attemptId: event.attemptId,
        fragmentId: event.fragmentId,
        boundary: event.boundary,
        diagnostic: activityDiagnosticWire(event.diagnostic),
      };
    case "ui-bootstrap-handled-error":
      return {
        kind: "ui-bootstrap",
        activityKind: event.kind,
        attemptId: event.attemptId,
        boundary: event.boundary,
        diagnostic: activityDiagnosticWire(event.diagnostic),
      };
    case "ui-bootstrap-recovery":
      return {
        kind: "ui-bootstrap",
        activityKind: event.kind,
        attemptId: event.attemptId,
        fragmentId: event.fragmentId,
        boundary: event.boundary,
        outcome: event.outcome,
      };
    case "authoring-refused":
      return notice("error", `authoring ${event.outcome}${coded(event.diagnostics[0])}`);
    case "confirmation-required":
      // Misfit rows are the person's to answer: `karst confirm` lists them for any
      // held save, and a coding agent's change card in its conversation offers the same choices.
      return notice(
        "warn",
        `confirmation needed (${event.source}): ${
          event.misfits === undefined
            ? ""
            : `${String(event.misfits)} misfit(s) of application data; answer on the agent's change card or run `
        }karst confirm ${event.operationId}`,
      );
    case "confirmation-resolved":
      return notice("info", `confirmation ${event.resolution} (${event.source})`);
    case "agent-attached":
      return notice("info", "agent attached");
    case "agent-detached":
      return notice("info", `agent ${event.reason}`);
    default:
      return undefined;
  }
}

/** A round's error acknowledgement as the reason its note logs. */
function startError(error: string): HelmContinuationStartErrorV1 {
  return error === "no-model" || error === "no-auth" ? error : "start-failed";
}
