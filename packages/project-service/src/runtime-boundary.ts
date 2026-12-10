/**
 * The one interface between the service's two sides: `composeAuthoring` (`runtime.ts`) and `composeServing` (`compose-serving.ts`)
 * see each other only through it. Serving gets {@link AuthoringPortsV1} when it is composed, the
 * shell and the user assertion key at {@link ServingPortsV1.listen} and
 * {@link HelmAuthoringPortsV1} at {@link ServingPortsV1.startHelm}; authoring gets
 * {@link ServingPortsV1}.
 *
 * Every member is one of:
 * - a request: asynchronous, data in and data out;
 * - a post or an event: data, one way (an event port, or a one-shot promise);
 * - serving's input (`ServingInputV1` in `compose-serving.ts`): configuration and platform.
 * A request's `AbortSignal` argument stays a signal on one thread; across a channel it travels as
 * `abort {id}`.
 *
 * In `direct` mode a request is a call that awaits; in `loopback` mode each crosses a message port
 * on one thread, and in `worker` mode a port between threads (`boundary-ports.ts` tables how).
 * Thread-bound resources stay with the side that opens them: accepted history with authoring, the
 * account store, Helm's Pi and, in the browser, the database store with its frame server with
 * serving (`databaseStore`).
 *
 * What the types enforce: which members exist on each side, and that every request returns a
 * promise.
 */
import type { ReplayResetPortV1 } from "./replay-load.js";
import type { ProjectActivityEventV1 } from "./activity.js";
import type { AuthorRequestsV1 } from "./author-routes.js";
import type { AuthoringEventsV1 } from "./authoring-events.js";
import type { DatabaseStoreRequestV1 } from "./browser-store-port.js";
import type {
  ProjectControlProviderSessionRequest,
  ProjectControlProviderSessionResult,
} from "./control-protocol.js";
import type { HelmSessionOptions, HelmSessionSet } from "./helm-session.js";
import type { ProcessReadingRowV1 } from "./process-readings.js";
import type { AcceptedCollectionListing } from "./project-auth-start.js";
import type {
  ProjectBrowserAttachmentPageStatusV1,
  ProjectBrowserGatewayOptions,
} from "./project-browser-service.js";
import type {
  ProjectLifecycleRuns,
  ProjectLifecycleSupervisorV1,
} from "./project-lifecycle-routes.js";
import type { ProgramChildRequestV1 } from "./program-generation.js";
import type { QuestionConversationV1 } from "./program-questions.js";
import type { ClassifierContextSources } from "@karst/classifier/context-selection";
import type { ClassifierAuthoringRequestV1 } from "@karst/classifier/controller";
import type { ServingClassifierV1 } from "@karst/classifier/resolve-target";
import type { ProjectShellDataV1 } from "@karst/browser-shell/project-shell-assets";
import type { SourceTargetRenderedV1 } from "@karst/authoring-surface/source-target-contract";
import type { AppRequestResultV1, AppRequestV1 } from "@karst/authoring-surface/app-tools-contract";
import type { RenderEvidenceRequestV1 } from "./render-evidence.js";
import type { ServedRefusalV1 } from "./served-release.js";
import type { UserAssertionKey } from "@karst/app-host/user-assertion";

/** What serving gets from authoring when it is composed. */
export interface AuthoringPortsV1 {
  /** Event port: every authoring event, in one order. */
  readonly events: AuthoringEventsV1;
  /** Event (one-shot): authoring bound every late port, or its open failed. */
  readonly portsWired: Promise<unknown>;
  /** Post: serving's activity (the gateway's, Helm's) joins authoring's, and returns on `events`. */
  emitActivity(event: ProjectActivityEventV1): void;
  /** Requests: the author routes, the control commands and the program requests. */
  readonly requests: AuthorRequestsV1;
  /** Event (one-shot): the control members the full handler defines, once it is bound. */
  readonly controlMembers: Promise<readonly string[]>;
  /** Request: check attached programs at a release's accepted base. */
  readonly checkAttachments: NonNullable<ProjectBrowserGatewayOptions["checkAttachments"]>;
  /** Request: a statement's authored lines in a record's sources. */
  readonly locateStatement: NonNullable<ProjectBrowserGatewayOptions["locateStatement"]>;
  /** Request: the accepted collections the auth statement names; null when unreadable. */
  acceptedCollections(): Promise<AcceptedCollectionListing | null>;
  /**
   * Request: the processes authoring started (its host children and checkers), each with its
   * cumulative CPU time and resident memory, or why it has none; for Helm's Resources tab, sent only
   * while a page reads it. Each process's answer is bounded by 1 s (`process-resources.ts`).
   */
  resources(): Promise<readonly ProcessReadingRowV1[]>;
  /**
   * Post: serving refused a posted promotion or issued record and kept what it served; authoring
   * holds delivery and posts the next one whole (G2).
   */
  servedRefused(refusal: ServedRefusalV1): void;
  /**
   * Request (R4), across a channel only: resolves once every event authoring posted before it
   * reached serving. A classifier turn awaits it, so its catalog values are at least as new as
   * the session it runs against. Absent in `direct` mode, where a post delivers before it returns.
   */
  fence?(): Promise<void>;
}

/** The shell the gateway listens with, as data; serving rebuilds it. */
export type ServingShellV1 = ProjectShellDataV1;

/** The listener's result. */
export interface ServingListeningV1 {
  readonly browserUrl: string;
  /** With auth enabled: the admin link `karst start` prints. */
  readonly adminLink?: string | null;
}

type WithoutCredential<T> = T extends unknown ? Omit<T, "credential"> : never;

/**
 * A provider-session claim operation on an attachment authoring authorized (its credential checked,
 * and a live grant for a new claim): a control command's request without its credential, or a
 * terminal detach's release of every claim the attachment holds.
 */
export type ProviderClaimOperationV1 =
  | WithoutCredential<ProjectControlProviderSessionRequest>
  | { readonly action: "release-attachment"; readonly attachmentId: string };

type HelmOption<K extends keyof HelmSessionOptions> = NonNullable<HelmSessionOptions[K]>;

/** What Helm gets from authoring: built when authoring's session is composed. */
export interface HelmAuthoringPortsV1 {
  /**
   * Requests: a conversation's grant and its release, which authoring decides on the registry's
   * live state. Helm's attachment view reads its copy, from `agent-attachments` events.
   */
  readonly attachment: Pick<
    HelmSessionOptions["attachment"],
    "attachConversation" | "releaseAgent"
  >;
  /** Requests: agent-writer holds by conversation id. */
  readonly writerHolds: HelmOption<"writerHolds">;
  /** Request: the live programs a conversation created. */
  readonly createdPrograms: HelmOption<"createdPrograms">;
  /** Requests: program conversation links; present while programs run. */
  readonly programs?: HelmOption<"programs">;
  /**
   * Present with the runner, which alone claims runs. Requests: cancel a program's claimed run
   * (Stop), an ended program's reason, and a viewer's claim on a program (`turns.begin`); post:
   * the claim's end. Each request's handler answers without awaiting serving, so it may be ordered.
   */
  readonly programRuns?: {
    readonly cancel: HelmOption<"programRunCancel">;
    readonly ended: HelmOption<"programEnded">;
    readonly turns: HelmOption<"programTurns">;
  };
  /** Request: the panel's source list; present when the policy observes source. */
  readonly listSource?: HelmOption<"listSource">;
  /** Request (`reply`) and post (`abortConversation`); present with the question registry. */
  readonly questions?: Pick<
    ReturnType<HelmOption<"questions">> & {},
    "reply" | "abortConversation"
  >;
  /** Request: the person's confirmation from the panel. */
  readonly confirmOperation: HelmOption<"confirmOperation">;
  /** Request: a streamed call's preview answer; present with the source previews. */
  readonly previewQuestions?: ReturnType<HelmOption<"previewQuestions">> & {};
  /** Request: a program's current observation basis. */
  readonly programCurrent: HelmOption<"pageContext">["programCurrent"];
  /** Request: the latest accepted revision id, which a project conversation's prompt records. */
  readonly latestAcceptedRevision: HelmOption<"latestAcceptedRevision">;
  /**
   * Requests: an in-place replay load's authoring checks and its reset to the opening
   * (`replay-load.ts`); present once the project session is ready.
   */
  readonly replayReset?: ReplayResetPortV1;
  /**
   * A classifier handoff turn's draft-only mode, by conversation id: `begin` is a request Helm
   * awaits before the packet reaches Pi, `end` a post.
   */
  readonly draftOnly: NonNullable<NonNullable<HelmSessionOptions["classifier"]>["draftOnly"]>;
  /** Request: the classifier's context candidates of a conversation's program. */
  readonly classifierProgramContext: NonNullable<ClassifierContextSources["program"]>;
  /**
   * Request: the classifier controller's one port to authoring, `classifier(member, ...args)`:
   * the source target host's reads and writes and the turn's catalog session, all data. Absent
   * before authoring's source target host is composed; the controller's turns then refuse coded.
   */
  readonly classifier?: ClassifierAuthoringRequestV1;
  /**
   * Not a port: authoring's end of a channel runs it when the channel fails (R10), and the
   * classifier's catalog sessions held for serving's turns close.
   */
  peerFailed?(): void;
}

/** What authoring gets from serving. */
export interface ServingPortsV1 {
  /** Request: live pages' reports of a program running under an attachment selection. */
  attachmentPageStatus(
    programId: string,
    selectionId: string,
  ): Promise<ProjectBrowserAttachmentPageStatusV1>;
  /** Request: Helm shows a call's preview question; false when nothing can answer it. */
  askPreview(...args: Parameters<HelmSessionSet["askPreview"]>): Promise<boolean>;
  /** Post: the call's preview question closed. */
  resolvePreview(...args: Parameters<HelmSessionSet["resolvePreview"]>): void;
  /** Post: the type errors of the candidate the call last painted. */
  previewTypeErrors(...args: Parameters<HelmSessionSet["previewTypeErrors"]>): void;
  /** Request: the conversation whose Helm child holds `attachmentId`. */
  conversationForAttachment(attachmentId: string): Promise<QuestionConversationV1 | undefined>;
  /**
   * Request: `bash`'s `/attachments` for the conversation whose Helm child holds `attachmentId`:
   * the text files its session file keeps; none when no child holds it.
   */
  attachmentFiles(attachmentId: string): ReturnType<HelmSessionSet["attachmentFiles"]>;
  /**
   * Request: `attachment_save`'s read of attachment `id` in the conversation whose Helm child holds
   * `attachmentId` (`HelmSessionSet.attachmentBytes`); `no-conversation` when no child holds it.
   */
  attachmentBytes(attachmentId: string, id: string): ReturnType<HelmSessionSet["attachmentBytes"]>;
  /** Request: a page context snapshot that conversation kept. */
  readPageContext(
    attachmentId: string,
    snapshotId: string,
  ): Promise<ReturnType<HelmSessionSet["readPageContext"]>>;
  /**
   * Request: a saved project write's render evidence from the conversation whose Helm child holds
   * `attachmentId`, after waiting up to 2,000 ms for its pages; undefined when no child holds it.
   * The signal ends the wait.
   */
  renderEvidence(
    attachmentId: string,
    request: RenderEvidenceRequestV1,
    signal?: AbortSignal,
  ): Promise<SourceTargetRenderedV1 | undefined>;
  /**
   * Request: one `app_observe` or `app_act` call of the conversation whose Helm child holds
   * `attachmentId`, answered with the finished tool result. A request no tab can run answers a
   * KST_APP_OBSERVATION_UNAVAILABLE refusal; it never rejects for that. The signal ends the request.
   */
  appRequest(
    attachmentId: string,
    request: AppRequestV1,
    signal?: AbortSignal,
  ): Promise<AppRequestResultV1>;
  /**
   * Request: one operation on Helm's provider-session claims, which serving owns. Only authoring
   * holds this port, and it sends an operation only for an attachment it authorized. A terminal's
   * `claim` refuses a session whose conversation row is an application's or a program's.
   */
  providerClaims(operation: ProviderClaimOperationV1): Promise<ProjectControlProviderSessionResult>;
  /**
   * Requests: the classifier on serving's stores, which `resolve_target` classifies through, and
   * its limits as data. Authoring builds no classifier stores.
   */
  readonly classifier: ServingClassifierV1;
  /**
   * Requests: restart and reset check and end Helm's turns in one step, given whether authoring
   * has claimed runs; `ending` before Helm runs.
   */
  readonly runs: ProjectLifecycleRuns;
  /**
   * `karst start`'s supervisor, which stays on the main thread: `requireReset` is a request and
   * `request` a post. Absent without a supervisor; the lifecycle routes then answer 404.
   */
  readonly lifecycle?: ProjectLifecycleSupervisorV1;
  /**
   * Requests: the generation runner's to Helm's program conversation children, by program id.
   * Authoring sends them only once `startHelm` resolved.
   */
  readonly programChild: ProgramChildRequestV1;
  /**
   * Requests, browser only: the project's SQLite or PGlite store, which serving owns, by member
   * (`browser-store-port.ts`). Authoring's lifecycle sends them after verifying its lease; absent
   * natively, where each host opens the database itself.
   */
  readonly databaseStore?: DatabaseStoreRequestV1;
  /**
   * The composition steps authoring drives, in startup order: requests, except `publishControl`.
   * Listen: the browser listener with the gateway and auth. With auth enabled it carries the
   * opening's user assertion key as data (G15): authoring generates it once it resolved the
   * project instance id, its audience; serving builds its own signer from it and keeps no copy.
   */
  listen(shell: ServingShellV1, userAssertionKey?: UserAssertionKey): Promise<ServingListeningV1>;
  /** Post: accepted history recovered; the control channel opens, `export` early when offered. */
  publishControl(early: { readonly exportProject: boolean }): void;
  /** Helm and its classifier controller, on authoring's Helm ports. */
  startHelm(helm: HelmAuthoringPortsV1): Promise<void>;
  /** The control channel's publication: rejects when it failed or never started. */
  controlServer(): Promise<void>;
  /**
   * Close Helm (Pi first), then the control channel, then the listener, a database store used since
   * the lifecycle's stop, and auth; each retries.
   */
  closeHelm(): Promise<void>;
  closeControl(): Promise<void>;
  closeListener(): Promise<void>;
  /**
   * Request, across a channel only: resolves once serving handled everything authoring sent
   * before it, so a refusal of a posted promotion (`servedRefused`) has arrived (G13). The served
   * release awaits it after each `promoted` post, before the delivery broadcasts and its tail
   * retires the predecessor host (R4). Absent in `direct` mode.
   */
  fence?(): Promise<void>;
}
