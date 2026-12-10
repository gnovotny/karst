import {
  UI_DELIVERY_BOUNDS_V1,
  isReleaseImageId,
  libraryReloadRequired,
  readUiDeliveryFramesV1,
  UiDeliveryProtocolErrorV1,
  type ClientHydrationOutcomeV1,
  type ClientRevealParticipant,
  type ClientRevisionBootDiagnostic,
  type ClientRevisionHydrationV1,
  type ManagedRecoveryReport,
  type UiDeliveryRecordEnvelopeV1,
} from "@karst/atlas";
import { workMark } from "@karst/crypto/work";
import { KARSTBOX_DELIVERY_VERSION_ATTRIBUTE } from "@karst/client-runtime/karstbox-bridge";
import { documentLibraryTrackerFor } from "./client-executor-boot";
import type { ServerEvidenceAttempt } from "@karst/client-runtime/page-observation";
import { deliveryObservationEvidenceV1 } from "./delivery-observation-evidence";
import { HELM_DOCK_ATTRIBUTE, publishHeldStart } from "@karst/client-runtime/helm-document";
import {
  acquireElementInertV1,
  enablePartialPreviewFenceV1,
  exemptShellElementV1,
  markPartialPreviewWritesV1,
  releaseBootstrapElementInertV1,
} from "@karst/client-runtime/partial-preview-interaction";
import {
  createPreviewController,
  previewRefusalDiagnosticV1,
  type PreviewStylePortV1,
} from "./preview-controller";
import { PREVIEW_EVENT_V1 } from "./preview-protocol";
import { type PreviewReleaseFollowV1 } from "./preview-focus";
import { createLocalPreviewPortV1 } from "./local-preview-port";
import type { PageObservationRuntime } from "@karst/client-runtime/page-observation";
import { createLocalPreviewStylesV1 } from "./local-preview-styles";

import {
  PROJECT_ATTACHMENT_SELECTION_EVENT_V1,
  clientStateElapsedMs,
  compareProjectBrowserCursor,
  ownProjectBrowserAttachmentSelectionEventV1,
  ownProjectBrowserBootHoldV1,
  ownProjectBrowserClientIdV1,
  ownProjectBrowserReleaseEventV1,
  ownProjectBrowserSnapshotV1,
  ownProjectShellEventV1,
  PROJECT_HOLD_EVENT_V1,
  PROJECT_SHELL_EVENT_V1,
  PROJECT_SHELL_IDENTITY_HEADER,
  PROJECT_SHELL_IDENTITY_META_NAME,
  sameProjectBrowserCursor,
  type ProjectBrowserAttachmentsV1,
  type ProjectBrowserBootHoldV1,
  type ProjectBrowserClientIdV1,
  type ProjectBrowserClientStateRequestV1,
  type ProjectBrowserCursorV1,
  type ProjectBrowserPublicEnvironmentV1,
  type ProjectBrowserReleaseV1,
  type ProjectBrowserSnapshotV1,
} from "./project-browser-protocol";
import {
  createAttachmentSelectionHolderV1,
  type AttachmentSelectionHolderV1,
} from "./attachment-selection-holder";
import type { AttachmentSupportTablesV1 } from "@karst/client-runtime/program-attachment-activation";
import {
  acceptBootstrapShell,
  awaitShellParsed,
  bootstrapIncompleteDiagnostic,
  bootstrapNotAcceptedDiagnostic,
  discardServerRenderedRoot,
  guardDocumentNavigation,
  installPublicEnvironment,
  installTerminalGuard,
  type DocumentNavigationGuard,
  observeHydrationRecovery,
  transportRecoveryReporter,
  PROJECT_APPLICATION_MOUNT_SELECTOR,
  readProjectBootstrapShell,
  type BootstrapTerminalOutcome,
  type ParsedProjectBootstrapShell,
  type ProjectHydrationRecoveryObservation,
  type ProjectHydrationRecoveryReporter,
  type ProjectPublicEnvironment,
} from "./project-bootstrap";
import { startProjectColorMode } from "./project-color-mode";
import { relayFavicon } from "./project-favicon";
import {
  PROJECT_SIGNED_OUT_USER_TAG,
  type BootstrapShellGrantV1,
} from "./project-bootstrap-protocol";
import {
  createProjectBrowserTransport,
  ProjectUiSettlementTerminalErrorV1,
  readProjectBrowserBootHold,
  readProjectBrowserEventStream,
  uiRecoveryUnavailableDiagnosticV1,
  type ProjectBrowserTransport,
} from "./project-browser-transport";
import type { ProjectDocumentHostDiagnostic } from "./project-document-host";
import { createProjectHelmChrome } from "./project-browser-chrome";
import { createStandaloneHelm, type StandaloneHelmLoader } from "./project-browser-helm";
import {
  createPreservedProjectReload,
  createProjectHistory,
  PROJECT_RELOAD_SETTLE_MS,
  type HistoryPanelMount,
} from "./project-browser-history";
import { createProjectSettings, type SettingsPanelMount } from "./project-browser-settings";
import {
  createProjectUiDeliveryQueue,
  type ProjectUiDeliveryContext,
  type ProjectUiDeliveryQueue,
} from "./project-ui-delivery-queue";
import {
  assertUiDeliveryOpen,
  createUiNativeRecordGuard,
  UI_FAULT_AFTER_APPLICATION_CODES,
  UiNativeGuardErrorV1,
} from "./project-ui-native-guard";
import { createProgramStyleRegistry, type ProgramStyleRegistry } from "./program-style-registry";
import type { StreamMux } from "./stream-mux";
import {
  PAGE_PORT,
  PAGE_STREAM_FETCH,
  resumeHelmPageChannel,
  type PagePort,
  type PageStreamFetch,
} from "@karst/chat/page-channel";
import { createProjectPagePort, type ProjectStreamIndicator } from "./project-page-port";
import { createPreviewFollower, type PreviewFollowV1 } from "./preview-follow";
import { previewIndicatorTargetV1 } from "./preview-indicator";
import { createPreviewReveal } from "./preview-reveal";
import { previewHoldsV1 } from "@karst/client-runtime/preview-hold";
import { createQuestionChannel } from "@karst/chat/program-question";
import { followKarstKeyLinks } from "@karst/chat/karst-provider";
import { createProgramController, type ProgramRuntimeModule } from "./program-controller";
import {
  createAttachmentActivationController,
  type AttachmentRuntimeModule,
} from "./attachment-activation-controller";
import { startAttachmentStatusReportsV1 } from "./attachment-status-report";
import { watchPageUser } from "./page-user-watch";
import { createProgramsProvider } from "./programs-provider";
import {
  PROGRAM_DOCUMENT_EVENT,
  PROGRAM_EVENT_V1,
  PROGRAM_RUNTIME_META_NAME,
  ownProgramChangedEventV1,
} from "./program-protocol";
import { projectNoticeElement, writeProjectNotice } from "./project-notice";
import {
  isProjectShellJavascriptPath,
  loadProjectShellJavascript,
} from "./project-shell-module-loader";
import {
  createProjectUiNavigation,
  type ProjectUiNativeNavigation,
  type ProjectUiNavigation,
  type ProjectUiNavigationPort,
} from "./project-ui-navigation";

/** The page attribute that carries the project client id once the bootstrap is consumed. */
export const PROJECT_BROWSER_CLIENT_ATTRIBUTE = "data-project-client";
/** Set on `<html>` when the bootstrap carries `karstbox` (the `browser-runtime` profile); its value is the karstbox page origin. */
export const PROJECT_KARSTBOX_ATTRIBUTE = "data-karstbox";
/**
 * Set on `<html>` when the bootstrap carries `helmWithheld`, before any release installs. The
 * generated Helm root and the island's panel mount read it (`HELM_WITHHELD_ATTRIBUTE`).
 */
export const PROJECT_BROWSER_HELM_WITHHELD_ATTRIBUTE = "data-helm-withheld";
/** The release currently mounted in this document, for explicit context capture. */
export const PROJECT_BROWSER_RUNNING_VERSION_ATTRIBUTE = "data-project-version";
/** A terminal streamed refusal remains the page's primary diagnostic until replacement. */
export const PROJECT_REFUSAL_NOTICE_ATTRIBUTE = "data-project-refusal-notice";
/** Set on the notice while it shows a boot hold; its value is the hold's fault (`user` or `system`). */
export const PROJECT_BOOT_HOLD_NOTICE_ATTRIBUTE = "data-project-boot-hold";
/** Set on the notice while it says the service does not answer the feed (after a hold's text, if any). */
export const PROJECT_UNREACHABLE_NOTICE_ATTRIBUTE = "data-project-unreachable";
/** The unreachable notice: the page cannot tell a stop from a restart, so it names neither. */
export const PROJECT_UNREACHABLE_NOTICE_TEXT =
  "The project service is not answering. This page keeps showing its last release and reconnects on its own.";
/**
 * How long the standalone Helm waits for the release a reloaded document links before it shows.
 * The release's first install is a feed answer and a few same-origin fetches; on a loopback host
 * that is milliseconds. Ten seconds is long enough that a slow machine under CI contention still
 * hands over to the release's embedded panel, and short enough that a service that answers but
 * never delivers (a failed snapshot, a hung fetch, a silent feed) does not leave the page without
 * Helm, the place the user repairs from.
 */
export const RELEASE_WAIT_DEADLINE_MS = 10_000;
/**
 * Set on a karstbox editor's `<html>` at its first delivery outcome, which the document then
 * displays: `installed` (a release application mounted and active), `refused` (an install or the
 * document's start refused, shown as a notice or failure page) or `held` (a user-fault boot hold).
 * A system-fault boot hold sets nothing. The shell's page bridge reads it
 * (`KARSTBOX_DELIVERY_ATTRIBUTE`) and the page shows the frame; Helm waits for it
 * (`whenFirstDeliveryEnds`). An `installed` mark also names its release
 * (`KARSTBOX_DELIVERY_VERSION_ATTRIBUTE`), against which Settings reads its first history status.
 */
export const PROJECT_BROWSER_DELIVERY_ATTRIBUTE = "data-project-delivery";

function markFirstDelivery(
  document: Document,
  outcome: "installed" | "refused" | "held",
  versionId?: string,
): void {
  const root = document.documentElement;
  if (
    !root.hasAttribute(PROJECT_KARSTBOX_ATTRIBUTE) ||
    root.hasAttribute(PROJECT_BROWSER_DELIVERY_ATTRIBUTE)
  )
    return;
  if (versionId !== undefined) root.setAttribute(KARSTBOX_DELIVERY_VERSION_ATTRIBUTE, versionId);
  root.setAttribute(PROJECT_BROWSER_DELIVERY_ATTRIBUTE, outcome);
}

/** A change of the mounted application's DOM (`onApplicationChange`). */
export type ProjectApplicationChange =
  | { readonly phase: "begin" }
  | { readonly phase: "end"; readonly committed: boolean };

/**
 * `hydrating`: an SSR document's root committed and is interactive while its streamed sections
 * and terminal record are still arriving; nothing is confirmed installed and the feed is not
 * joined. `blocked`: that bootstrap ended refused or incomplete; the hydrated UI stays
 * interactive, held sections stay on their pending surfaces and no successor installs.
 */
export type ProjectBrowserClientPhase =
  | "waiting"
  | "installing"
  | "hydrating"
  | "blocked"
  | "active"
  | "patch-stopped"
  | "held"
  | "resyncing"
  | "rebuilding"
  | "terminal"
  | "disconnected"
  | "stopped";

export type ProjectReleaseRollbackDiagnostic = ClientRevisionBootDiagnostic &
  Readonly<{
    code: "KST_ACTIVATION_TRANSACTION_FAILED";
    fault: "system";
    repairId: "report-system-fault";
  }>;

export type ProjectReleaseDiagnostic =
  | ProjectDocumentHostDiagnostic
  | ProjectReleaseRollbackDiagnostic;

export type ProjectReleaseCommitResult =
  | Readonly<{ outcome: "committed" }>
  | Readonly<{
      outcome: "patch-stopped";
      recovery?: ManagedRecoveryReport;
      /**
       * The predecessor is restored and the update guard's KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE queued an exact reload to
       * install the release fresh; a newer reveal may drop it, and its target may refuse it.
       * `reason` says why.
       */
      replacingDocument?: Readonly<{ reason: string }>;
    }>
  | Readonly<{
      outcome: "retained-last-good";
      diagnostic?: ProjectReleaseDiagnostic;
    }>
  | Readonly<{
      outcome: "rollback-failed";
      diagnostic?: ProjectReleaseDiagnostic;
    }>;

function ownDocumentHostDiagnostic(value: unknown): ProjectDocumentHostDiagnostic {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("project release commit diagnostic must be an object");
  }
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 4 ||
    record.code !== "KST_STYLE_ACTIVATION_FAILED" ||
    record.fault !== "system" ||
    record.reason !== "cssom-apply-failure" ||
    typeof record.message !== "string" ||
    record.message.length === 0
  ) {
    throw new TypeError("project release commit diagnostic has an invalid shape");
  }
  return Object.freeze({
    code: "KST_STYLE_ACTIVATION_FAILED",
    fault: "system",
    reason: "cssom-apply-failure",
    message: record.message,
  });
}

function ownRollbackDiagnostic(value: unknown): ProjectReleaseRollbackDiagnostic {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("project release rollback diagnostic must be an object");
  }
  const record = value as Record<string, unknown>;
  const params = record.params;
  if (
    Object.keys(record).length !== 5 ||
    record.code !== "KST_ACTIVATION_TRANSACTION_FAILED" ||
    record.fault !== "system" ||
    record.repairId !== "report-system-fault" ||
    typeof record.message !== "string" ||
    record.message.length === 0 ||
    params === null ||
    typeof params !== "object" ||
    Array.isArray(params) ||
    Object.values(params).some((member) => typeof member !== "string")
  ) {
    throw new TypeError("project release rollback diagnostic has an invalid shape");
  }
  return Object.freeze({
    code: "KST_ACTIVATION_TRANSACTION_FAILED",
    fault: "system",
    message: record.message,
    params: Object.freeze({ ...(params as Record<string, string>) }),
    repairId: "report-system-fault",
  });
}

/** Terminal rollback uncertainty raised before a commit-result transaction exists. */
export class ProjectReleaseRollbackFailure extends Error {
  constructor(readonly diagnostic: ProjectReleaseRollbackDiagnostic) {
    super(diagnostic.message);
    this.name = "ProjectReleaseRollbackFailure";
  }
}

/** Runtime boundary: only the three exact transaction results may select client state. */
export function ownProjectReleaseCommitResult(value: unknown): ProjectReleaseCommitResult {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("project release commit result must be an object");
  }
  const record = value as Record<string, unknown>;
  if (record.outcome === "patch-stopped") {
    if (
      Object.keys(record).some(
        (key) => key !== "outcome" && key !== "recovery" && key !== "replacingDocument",
      )
    ) {
      throw new TypeError("stopped patch result has an invalid shape");
    }
    const replacing = record.replacingDocument as { reason?: unknown } | null | undefined;
    if (
      replacing !== undefined &&
      (replacing === null ||
        typeof replacing !== "object" ||
        Object.keys(replacing).length !== 1 ||
        typeof replacing.reason !== "string" ||
        replacing.reason.length === 0)
    )
      throw new TypeError("stopped patch replacement is invalid");
    const recovery = record.recovery as ManagedRecoveryReport | undefined;
    if (
      recovery !== undefined &&
      (recovery.revision !== 1 ||
        !isReleaseImageId(recovery.sourceImageId) ||
        !isReleaseImageId(recovery.failedTargetImageId) ||
        recovery.outcome?.kind !== "halted" ||
        recovery.outcome.reason !== "restoration-not-built" ||
        !/^KST_[A-Z0-9_]+$/.test(recovery.outcome.haltCode) ||
        recovery.remaining?.entries.length !== 0 ||
        recovery.remaining.totalKnown !== 0 ||
        recovery.remaining.totalPossible !== 0 ||
        recovery.remaining.truncated !== false)
    )
      throw new TypeError("stopped patch recovery is invalid");
    return Object.freeze({
      outcome: "patch-stopped",
      ...(recovery === undefined ? {} : { recovery }),
      ...(replacing === undefined
        ? {}
        : { replacingDocument: Object.freeze({ reason: replacing.reason as string }) }),
    });
  }
  if (
    !Object.hasOwn(record, "outcome") ||
    Object.keys(record).some((key) => key !== "outcome" && key !== "diagnostic")
  ) {
    throw new TypeError("project release commit result has an invalid shape");
  }
  if (
    record.outcome !== "committed" &&
    record.outcome !== "retained-last-good" &&
    record.outcome !== "rollback-failed"
  ) {
    throw new TypeError("project release commit result outcome is invalid");
  }
  if (record.outcome === "committed") {
    if (Object.hasOwn(record, "diagnostic")) {
      throw new TypeError("a committed project release cannot carry a diagnostic");
    }
    return Object.freeze({ outcome: "committed" });
  }
  return Object.freeze({
    outcome: record.outcome,
    ...(Object.hasOwn(record, "diagnostic")
      ? {
          diagnostic:
            (record.diagnostic as { readonly code?: unknown } | undefined)?.code ===
            "KST_STYLE_ACTIVATION_FAILED"
              ? ownDocumentHostDiagnostic(record.diagnostic)
              : ownRollbackDiagnostic(record.diagnostic),
        }
      : {}),
  });
}

export interface PreparedProjectRelease {
  /**
   * Present only on an in-place successor of the mounted release (a patch): the client image its
   * commit reveals. Program mounts are judged against it before the commit.
   */
  readonly successorClientImageId?: string;
  /**
   * Present when preparation could not install the release in place and already started replacing
   * this document to install it (an exact reload). `reason` says why; nothing commits here.
   */
  readonly replacingDocument?: Readonly<{ reason: string }>;
  /**
   * Closed result from the existing activation transaction. Never infer rollback from a throw.
   * An in-place patch joins `participant` to its one reveal (`ClientRevealParticipant`); any other
   * commit ignores it. Returning synchronously asserts that the DOM is whole and no task-deferred
   * work remains: the client leaves an open document unfenced for such a commit.
   */
  commit(
    participant?: ClientRevealParticipant,
  ): ProjectReleaseCommitResult | Promise<ProjectReleaseCommitResult>;
  /** Retires only candidate-owned work. Idempotent. */
  abort(): void | Promise<void>;
}

/**
 * The server-rendered root an SSR document hands to its first installation: the
 * installer adopts `root` instead of creating a mount and hydrates it exactly once.
 */
export interface ProjectReleaseAdoption {
  readonly root: HTMLElement;
  /** The server document's stylesheet link; removed once the release's own sheet is installed. */
  readonly stylesheet: Element | null;
  readonly hydration: ClientRevisionHydrationV1;
  /**
   * The grant's release: the one publication the server rendered against. Its `versionId` names
   * both the server image the host pinned and the client revision, which is digest-checked and
   * must carry the same `versionId`. Installing any other release refuses before any fetch or
   * import. The grant's `releaseImageId` is the server image; it is never compared with the
   * revision's client image, which is a different identity.
   */
  readonly release: ProjectBrowserReleaseV1;
  /** An island document binds its projected browser plan to the host-issued shell grant before import. */
  readonly uiPlanDigest?: `b3:${string}`;
  readonly releaseImageId?: string;
  /** The server's selected route from the issued bootstrap grant. */
  readonly routeId?: string | null;
  /** Called synchronously once the reveal ran native `hydrate` (or failed trying). */
  readonly rootMounted?: () => void;
  /**
   * After the root pass failed and rolled back: may the same release render fresh instead? A
   * refused or incomplete document must not (its held sections would render in the browser).
   */
  readonly renderFresh?: () => Promise<boolean>;
  /**
   * Once per adoption: the full hydration outcome after the root committed (`ok: false` is a late
   * mismatch in a streamed section, already reported), or `undefined` after the release
   * rendered fresh instead of hydrating.
   */
  readonly onHydrated?: (outcome: ClientHydrationOutcomeV1 | undefined) => void;
}

/**
 * An SSR attempt's completion, which gates what a plain issued installation does at once.
 * `terminal`: the terminal record was accepted (complete or deadline); decides whether a failed
 * hydrated preparation may fall back to rendering the release fresh. `completion`: accepted and
 * hydration ended without a mismatch; gates `installed` confirmation and the feed.
 */
export interface ProjectBootstrapGate {
  readonly terminal: Promise<boolean>;
  readonly completion: Promise<boolean>;
}

/** Adapter point for the existing client-runtime/exact-reload activation transaction. */
export interface TransactionalProjectReleaseInstaller {
  /** `cursor` names the promotion the release was delivered at; reload targets need it. */
  prepare(
    release: ProjectBrowserReleaseV1,
    cursor?: ProjectBrowserCursorV1,
  ): Promise<PreparedProjectRelease>;
  /**
   * The first installation of an SSR document: adopt and hydrate the server-rendered root. On a
   * failed hydration the commit reports it, disposes the adopted root and renders the same
   * release fresh, so a committed result never leaves a dead or mixed page.
   */
  prepareHydrated?(
    release: ProjectBrowserReleaseV1,
    adoption: ProjectReleaseAdoption,
    cursor?: ProjectBrowserCursorV1,
  ): Promise<PreparedProjectRelease>;
  /** Discards the terminal runtime/mount after rollback correspondence failed. */
  discardPoisoned(): void | Promise<void>;
  /**
   * The document's public environment object was replaced under the release the page runs
   * (`ProjectPublicEnvironment.admit` answered `"replaced"`). Synchronous. True: all running
   * client code now runs under the new object, updated in place, or none runs. False, changing
   * nothing: the page cannot follow in place (an update was refused or failed, or it runs native
   * client code) and the caller reloads the document. Absent: false.
   */
  refreshEnvironment?(): boolean;
  /**
   * The server-side value delivered with `release` (a release event's, a snapshot's or the
   * bootstrap's `serverSide`), before the release is prepared. A release with none noted has an
   * unknown server side. Absent: every release's is unknown.
   */
  noteServerSide?(release: ProjectBrowserReleaseV1, serverSide: string | undefined): void;
  /**
   * The release the page runs was delivered again (`release`, the same release under a newer
   * cursor) with the server-side value noted for it: the running code takes it as a switch with no
   * update, and its queries with no live binding read once unless the value is known and equal to
   * the one they were read under. Synchronous; reloads, reinstalls and re-runs nothing.
   */
  followServerSide?(release: ProjectBrowserReleaseV1): void;
  /** Prepares a self-contained snapshot in a new runtime/mount. */
  prepareFresh(release: ProjectBrowserReleaseV1): Promise<PreparedProjectRelease>;
  /** Present only after an island document has committed its one native Frame root. */
  mountedUi?():
    | Readonly<{
        readonly plan: import("@karst/atlas").UiPlanV1;
        /** The mounted revision's issuer plan digest; never re-encoded in the browser. */
        readonly planDigest: string;
        /** The mounted revision's native data string, hashed against the plan once at decode. */
        readonly nativeDataDigest: string;
        /** The mounted revision's complete client module/export set, encoded once at decode. */
        readonly clientModuleSet: string;
        readonly frameHost: unknown;
        readonly release: ProjectBrowserReleaseV1;
        readonly root: HTMLElement;
        readonly imageId: string;
        readonly applyFrameRecords: (records: AsyncIterable<string>) => Promise<void>;
        /** The per-level Router's native navigation side. */
        readonly navigation?: ProjectUiNativeNavigation;
      }>
    | undefined;
  /** The successor's image-bound bindings without rerunning a retained island body. */
  prepareUiSuccessor?(release: ProjectBrowserReleaseV1): Promise<
    Readonly<{
      readonly plan: import("@karst/atlas").UiPlanV1;
      readonly planDigest: string;
      readonly nativeDataDigest: string;
      readonly clientModuleSet: string;
      readonly modules: readonly Readonly<{ readonly url: string; readonly hash: string }>[];
      readonly release: ProjectBrowserReleaseV1;
      readonly predecessorImageId: string;
      /** B's client application image: program mounts are judged against it. */
      readonly clientImageId: string;
      bindServerImage(imageId: string): void;
      commit(): void;
      abort(): void;
    }>
  >;
  /** True once this document selected a revision-4 server-owned root, including a refused boot. */
  serverOwnedDocument?(): boolean;
  /** Synchronous prefix closes operation admission; returned promise drains the active delivery. */
  beforeDocumentNavigation?(): void | boolean | PromiseLike<void | boolean>;
  /** Popstate/BFCache already changed the route; fence operations immediately. */
  beforeDocumentReload?(): void;
  /**
   * True while the mounted application's interpreted instance is stopped (its root unmounted). A
   * stopped instance refuses every in-place update (`instance-inactive`).
   */
  applicationStopped?(): boolean;
  /** The mounted document's agent-preview stylesheet; absent: a styled preview is refused. */
  readonly previewStyle?: PreviewStylePortV1;
}

export interface ProjectDocumentFence {
  setFenced(fenced: boolean): void;
}

export type ProjectBrowserInstallOutcome = "installed" | "held" | "stale" | "terminal" | "blocked";

/** How long an installed document waits for its server calls before it sends its render report. */
export const PROJECT_RENDER_REPORT_WAIT_MS = 1_500;

export interface ProjectBrowserClient {
  readonly phase: ProjectBrowserClientPhase;
  /**
   * The page's installable attachment selection. Adopted
   * with each committed release; live placement consumes it.
   */
  readonly attachments: AttachmentSelectionHolderV1;
  readonly activeRelease: ProjectBrowserReleaseV1 | undefined;
  /**
   * The release whose code the page runs: an in-place patch's release from its reveal's commit
   * until it becomes active, otherwise `activeRelease`. A report raised inside the reveal (an
   * attached program's re-run host) names it, as the host serves it already.
   */
  readonly runningRelease: ProjectBrowserReleaseV1 | undefined;
  readonly activeCursor: ProjectBrowserCursorV1 | undefined;
  readonly lastEventId: string | undefined;
  /**
   * Calls `wake` once, never during this call, when the document has settled `cursor` or a later
   * one of its epoch: `installed` when the installed cursor reached it, `held` when a release at or
   * past it ended held and the document kept its previous one. A cursor of another epoch than the
   * document's wakes nothing. Answers its cancel.
   */
  whenCursor(
    cursor: ProjectBrowserCursorV1,
    wake: (state: "installed" | "held") => void,
  ): () => void;
  installSnapshot(snapshot: ProjectBrowserSnapshotV1): Promise<ProjectBrowserInstallOutcome>;
  /**
   * Install the exact release a document was issued (an SSR or `csr-exact` selection)
   * before the feed starts, through `prepare` instead of the installer's ordinary preparation.
   * On `installed` the feed resumes strictly after that release's cursor. With a `gate` (an SSR
   * attempt), a committed root is `hydrating` until the gate's completion: `installed` after it,
   * `blocked` without it; and a failed hydrated preparation retries only after an accepted terminal.
   */
  installIssued(
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
    prepare: () => Promise<PreparedProjectRelease>,
    gate?: ProjectBootstrapGate,
  ): Promise<ProjectBrowserInstallOutcome>;
  start(): Promise<void>;
  /**
   * The gateway reads who a feed serves at its open, so a page with a new user opens it again, from the
   * same event id. It is no failure: no backoff and no snapshot. Before `start`: nothing.
   */
  reopenFeed(): void;
  /** Host action completion triggers a coalesced same-image server-owned refresh. */
  refreshUi?(): Promise<void>;
  /** A current UI delivery failed after application: close operations, fence, go terminal. */
  haltUi?(): void;
  /**
   * The mounted application stopped with `fault` after its mount settled; `posted` is its stop's
   * report post. A system stop reloads the document (`reloadStopped`); a user stop keeps its notice.
   * `preview`: an unsaved agent preview step applied or showed, so the reload the stop causes is
   * marked `preview`.
   */
  noteApplicationStopped(
    fault: "user" | "system",
    posted: Promise<unknown> | undefined,
    preview?: boolean,
  ): void;
  stop(): Promise<void>;
}

export type ProjectReleaseInstallerFactory = (
  options: Readonly<{
    document: Document;
    container: HTMLElement;
    transport: ProjectBrowserTransport;
    beforeDocumentNavigation?: () => void | boolean | PromiseLike<void | boolean>;
    beforeDocumentReload?: () => void;
    /** The mounted application stopped after its mount settled (`ProjectBrowserClient.noteApplicationStopped`). */
    onApplicationStopped?: (fault: "user" | "system", posted: Promise<unknown> | undefined) => void;
    /** The navigation port the island runtime's per-level Router calls. */
    uiNavigation?: ProjectUiNavigationPort;
    /** Each served client library namespace, once imported and before any application code runs. */
    /** May return an undo, run when that boot does not become the page's runtime (see the glue port). */
    onLibrary?: (namespace: Readonly<Record<string, unknown>>) => void | (() => void);
    /** A client image's attachment support tables. */
    onAttachmentSupport?: (releaseImageId: string, tables: AttachmentSupportTablesV1) => void;
    programStyles?: ProgramStyleRegistry;
    /** A client-rendered document's linked release stylesheet, removed at its first commit. */
    documentStylesheet?: Element;
  }>,
) => TransactionalProjectReleaseInstaller;

function stateRequest(
  kind: ProjectBrowserClientStateRequestV1["kind"],
  cursor: ProjectBrowserCursorV1,
  release: ProjectBrowserReleaseV1,
  detail: Pick<
    ProjectBrowserClientStateRequestV1,
    | "runningVersionId"
    | "reason"
    | "preview"
    | "reloadedFrom"
    | "receivedToAppliedMs"
    | "visibility"
    | "blockedBeforeReceivedMs"
  > = {},
): ProjectBrowserClientStateRequestV1 {
  return Object.freeze({
    revision: 1 as const,
    kind,
    cursor,
    projectId: release.projectId,
    versionId: release.versionId,
    ...(kind === "held" && detail.runningVersionId !== undefined
      ? { runningVersionId: detail.runningVersionId }
      : {}),
    ...(kind === "reloading" ? { reason: detail.reason! } : {}),
    ...(kind === "reloading" && detail.preview === true ? { preview: true as const } : {}),
    ...(kind === "installed" && detail.reloadedFrom !== undefined
      ? { reloadedFrom: detail.reloadedFrom }
      : {}),
    ...(kind === "installed" && detail.receivedToAppliedMs !== undefined
      ? { receivedToAppliedMs: detail.receivedToAppliedMs }
      : {}),
    ...(kind === "installed" && detail.visibility !== undefined
      ? { visibility: detail.visibility }
      : {}),
    ...(kind === "installed" && detail.blockedBeforeReceivedMs !== undefined
      ? { blockedBeforeReceivedMs: detail.blockedBeforeReceivedMs }
      : {}),
  });
}

/** A frame counts as running up to a moment when it ended at most this long before it. */
const LONG_FRAME_BEFORE_MS = 1_000;
/** The newest long frames and tasks kept; older ones cannot be near the next receive stamp. */
const LONG_FRAMES_KEPT = 64;

/**
 * This document's long animation frames and long tasks (the browser's `long-animation-frame` and
 * `longtask` entries: 50 ms and longer, on `performance.now()`'s clock), observed with no timer:
 * the browser queues an entry when a frame or task ends. A task queued while a long task runs
 * (the feed reader taking a cursor) joins that task's animation frame, which ends only at the next
 * rendering, so only the long task's entry has ended when the cursor is taken. `longestAt(at)` is
 * the length of the longest kept entry that was running at `at` or ended within
 * {@link LONG_FRAME_BEFORE_MS} before it, 0 when there is none. Undefined where the browser reports
 * no long animation frames.
 */
function watchLongFrames(): { longestAt(at: number): number; stop(): void } | undefined {
  const Observer = globalThis.PerformanceObserver;
  const supported = Observer?.supportedEntryTypes;
  if (typeof Observer !== "function" || supported?.includes("long-animation-frame") !== true) {
    return undefined;
  }
  const frames: { readonly start: number; readonly end: number }[] = [];
  const keep = (entries: PerformanceEntryList): void => {
    for (const entry of entries) {
      frames.push({ start: entry.startTime, end: entry.startTime + entry.duration });
    }
    if (frames.length > LONG_FRAMES_KEPT) frames.splice(0, frames.length - LONG_FRAMES_KEPT);
  };
  const observer = new Observer((list) => keep(list.getEntries()));
  try {
    observer.observe({ type: "long-animation-frame", buffered: true });
    if (supported.includes("longtask")) observer.observe({ type: "longtask", buffered: true });
  } catch {
    return undefined;
  }
  return {
    longestAt(at) {
      // An entry that ended since the last callback is queued, not yet delivered.
      keep(observer.takeRecords());
      let longest = 0;
      for (const frame of frames) {
        if (frame.start <= at && frame.end >= at - LONG_FRAME_BEFORE_MS) {
          longest = Math.max(longest, frame.end - frame.start);
        }
      }
      return longest;
    },
    stop: () => observer.disconnect(),
  };
}

function sameAsset(
  left: ProjectBrowserReleaseV1["revision"],
  right: ProjectBrowserReleaseV1["revision"],
): boolean {
  return (
    left.path === right.path &&
    left.digest === right.digest &&
    left.bytes === right.bytes &&
    left.mediaType === right.mediaType
  );
}

/** Canonical equality for every release member admitted by the closed codec. */
export function sameProjectBrowserRelease(
  left: ProjectBrowserReleaseV1,
  right: ProjectBrowserReleaseV1,
): boolean {
  return (
    left.projectId === right.projectId &&
    left.versionId === right.versionId &&
    left.publicationRef === right.publicationRef &&
    sameAsset(left.revision, right.revision) &&
    sameAsset(left.stylesheet, right.stylesheet) &&
    (left.styleIndex === undefined
      ? right.styleIndex === undefined
      : right.styleIndex !== undefined &&
        left.styleIndex.path === right.styleIndex.path &&
        left.styleIndex.digest === right.styleIndex.digest &&
        left.styleIndex.bytes === right.styleIndex.bytes)
  );
}

/**
 * The feed refused this document in a way no retry changes (a 4xx answer, or a restarted gateway's
 * refusal whose reload was refused): the page resynchronizes once and stops following.
 */
class ProjectFeedRefusedError extends Error {
  constructor(status: number) {
    super(`project feed refused with HTTP ${status}`);
    this.name = "ProjectFeedRefusedError";
  }
}

/** The feed answered a coded boot hold: a reconnect, never a release or a resync. */
class ProjectBootHeldError extends Error {
  constructor(readonly hold: ProjectBrowserBootHoldV1) {
    super(`${hold.diagnostic.code}: ${hold.diagnostic.message}`);
    this.name = "ProjectBootHeldError";
  }
}

function wait(delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** What a reloading document leaves for its replacement in the same tab. */
export type ProjectBrowserReloadCarryV1 = Readonly<{
  clientId: ProjectBrowserClientIdV1;
  projectId: ProjectBrowserReleaseV1["projectId"];
  versionId: ProjectBrowserReleaseV1["versionId"];
}>;

/** Document-memory feed/install coordinator. Semantic activation remains behind the installer. */
export function createProjectBrowserClient(options: {
  readonly transport: ProjectBrowserTransport;
  readonly installer: TransactionalProjectReleaseInstaller;
  readonly fence: ProjectDocumentFence;
  readonly bounds: Parameters<typeof readProjectBrowserEventStream>[1];
  readonly uiQueue?: ProjectUiDeliveryQueue;
  /** Streamed navigation of a levelled document; refresh and promotion follow it when active. */
  readonly navigation?: ProjectUiNavigation;
  readonly browserClientId?: string;
  readonly route?: Readonly<{ pathname: string; search: string }>;
  /** Navigation for explicit viewing switches; the next document starts a fresh application. */
  readonly reloadDocument?: () => boolean | void;
  /**
   * This tab's previous document when it reported `reloading` to install a release. Named as
   * `reloadedFrom` only when this document's first `installed` report is that release.
   */
  readonly reloadedFrom?: ProjectBrowserReloadCarryV1;
  /**
   * The tab-scoped carry: `mark` is called synchronously when this document reports `reloading`
   * (before it unloads); `clear` when the document is still running after the settle window.
   */
  readonly reloadCarry?: Readonly<{
    mark(carry: ProjectBrowserReloadCarryV1): void;
    clear(): void;
  }>;
  /** How long a reported reload may take before the document reports `held` instead. */
  readonly reloadSettleMs?: number;
  /** This tab's record of reloads after a stopped application (`projectStopReloads`). */
  readonly stopReloads?: ProjectStopReloads;
  /**
   * Delay before reconnecting after a connection failure, a 5xx answer or an ended stream; `null`
   * stops following. Defaults to {@link projectFeedReconnectDelay}, which never gives up.
   */
  readonly reconnectDelay?: (attempt: number) => number | null;
  /**
   * While the page holds its programs for a requalification (a bare in-place release), the delay
   * before its settled selection read is retried after an attempt that left it holding; `null`
   * ends the hold: the page drops its selection, reported. Default: 0.5 s, 2 s, 8 s, then `null`.
   */
  readonly requalificationRetry?: (attempt: number) => number | null;
  /**
   * The shell identity this document was served with. An events answer or
   * `shell` event naming another one reloads the document exactly.
   */
  readonly shellIdentity?: string;
  /**
   * Every phase transition. `applicationMounted` is false while no release application is
   * mounted: before the first commit, while held or resyncing without one, and while rebuilding
   * or terminal (the poisoned mount is being or has been discarded). `stopped` reports the
   * mount as it was.
   */
  readonly onPhase?: (phase: ProjectBrowserClientPhase, applicationMounted: boolean) => void;
  /**
   * A `program` event named this program. `streamed`: the event is this
   * browser client's declaration-stream notice, not a saved change.
   */
  readonly onProgramQuestionChange?: (name: string) => void;
  readonly onProgramNameChange?: (
    name: string,
    kind: "program-name-bound" | "program-name-freed",
    programId: string,
  ) => void;
  readonly onProgramChange?: (programId: string, streamed: boolean) => void;
  /** A `program-generation-changed` event: a run of this program started or changed. */
  readonly onProgramGenerationChange?: (
    change: Readonly<{ programId: string; runId: string; status: string }>,
  ) => void;
  /**
   * The gateway's preview changed (`changed`) or ended without a notice (`invalidated`: the page
   * reverts its own and asks again), or the page must revert its preview now and ask nothing
   * (`reverted`, before an in-place environment update). After `reverted`, a page that followed
   * gets `invalidated` once it confirmed its cursor. A page that could not follow gets none: it
   * reloads, or ends `held` on its saved code until the next preview notice, as a page whose
   * release did not commit does.
   */
  readonly onPreviewChange?: (reason: "changed" | "invalidated" | "reverted") => void;
  /** The events stream answered and is about to be read: every (re)connect. */
  readonly onFeedOpen?: () => void;
  /**
   * The installed release changed to another release (after it is readable as `activeRelease`);
   * `follow`, the live release event's own, when that event installed it.
   */
  readonly onReleaseInstalled?: (follow?: PreviewReleaseFollowV1) => void;
  /**
   * Called before committing an in-place successor (patch, UI-island and levelled
   * promotion) so live program mounts follow its reveal; nothing waits on it.
   * A throw is ignored and never fails the install.
   */
  readonly announceReveal?: (
    successor: ProjectBrowserReleaseV1,
    successorClientImageId: string,
  ) => void;
  /**
   * The page's attachment activation joins each in-place
   * reveal. It commits before the holder adopts the release's selection, settles after the
   * reveal, and aborts after the holder restored its predecessor selection.
   */
  readonly attachmentReveal?: () => ClientRevealParticipant;
  /**
   * Brackets an in-place release commit, which can change the mounted application's DOM: `begin`
   * before it, one `end` after it, `committed` when the release was revealed. A throw is ignored.
   */
  readonly onApplicationChange?: (change: ProjectApplicationChange) => void;
  /**
   * The feed answered with a coded hold (no served release and delivery held, or authoring stopped
   * beside the served release: its 503 answer or a `hold` event on the open stream), then
   * `undefined` once the feed opens, or once a gateway that forgot this client refuses it and the
   * document stays. The client keeps following meanwhile.
   */
  readonly onBootHold?: (hold: ProjectBrowserBootHoldV1 | undefined) => void;
  /**
   * The feed's last open did not reach the gateway (true): its fetch failed, or it answered a 5xx
   * without a hold and without the gateway's shell identity header, as the browser runtime's
   * service worker does while no guest server listens. False once an open reaches it. Called while
   * a hold is known too: the stream that carried it has ended, and its gateway may not return.
   */
  readonly onUnreachable?: (unreachable: boolean) => void;
  /**
   * Admits each release's carried `PUBLIC_` environment
   * before its first module import; changed values reload the document and unknown values hold the
   * release. Absent: nothing is admitted.
   */
  readonly publicEnvironment?: ProjectPublicEnvironment;
  /**
   * The distinct module paths of the page's mounted project component instances, read when a
   * render report is sent; undefined when the page tracks nothing.
   */
  readonly renderedModules?: () => readonly string[] | undefined;
}): ProjectBrowserClient {
  let phase: ProjectBrowserClientPhase = "waiting";
  let activeRelease: ProjectBrowserReleaseV1 | undefined;
  let activeCursor: ProjectBrowserCursorV1 | undefined;
  /**
   * The selection each owned release event or snapshot
   * carried, by release, until that release commits; `attachmentsKnown` is false for a release
   * installed without one (an issued document), whose selection is read from the next snapshot.
   */
  const attachments = createAttachmentSelectionHolderV1();
  const pendingAttachments = new Map<string, ProjectBrowserAttachmentsV1 | undefined>();
  let attachmentsKnown = false;
  /** The release whose carried selection the holder adopted inside its in-place reveal. */
  let revealedAttachments: ProjectBrowserReleaseV1 | undefined;
  /**
   * A release this page committed without its selection while it ran one: ask for it once the
   * release is active. The host requalifies attached programs only then,
   * so a patch never waits for them.
   */
  let refreshAfterCommit = false;
  /**
   * Adopt the selection `key`'s release carried, as it commits. A release that went out bare
   * while the page follows selections is followed by a settled read (`noteAttachments`). Inside
   * its reveal (`inPlace`) the page keeps its selection and holds its programs until that read
   * answers (`requalify`): they neither run on the new base unchecked nor lose their state. A cold
   * or island commit re-mounts the application, so its selection drops, reported. Answers the
   * undo a failed reveal runs.
   */
  const adoptCommitted = (key: string | undefined, inPlace: boolean): (() => void) => {
    attachmentsKnown = key !== undefined && pendingAttachments.has(key);
    if (key !== undefined && !attachmentsKnown && followsSelections()) {
      refreshAfterCommit = true;
      return inPlace ? attachments.requalify() : attachments.adoptRelease(undefined, true);
    }
    return attachments.adoptRelease(key === undefined ? undefined : pendingAttachments.get(key));
  };
  /**
   * The host runs attachment hooks (the page ran a selection, or a snapshot said one is pending),
   * so every release the page commits without one is followed by a read. A hooks-off host sends
   * neither, so its pages never read.
   */
  let hostRunsHooks = false;
  const followsSelections = (): boolean => {
    if (attachments.basis !== null) hostRunsHooks = true;
    return hostRunsHooks;
  };
  const releaseKey = (release: ProjectBrowserReleaseV1): string =>
    `${release.publicationRef}\u0000${release.versionId}`;
  /**
   * An in-place patch adopts the selection its release
   * carried inside the native reveal, in the reveal's own synchronous continuation, and a reveal
   * that fails restores the predecessor selection before its failure is raised. The attachment
   * activation joins the same reveal around it (`attachmentReveal`). Any other commit never calls
   * it, and the selection is adopted when the release becomes active.
   */
  const attachmentParticipant = (release: ProjectBrowserReleaseV1): ClientRevealParticipant => {
    let undo: (() => void) | undefined;
    let previous:
      | { readonly known: boolean; readonly revealed: ProjectBrowserReleaseV1 | undefined }
      | undefined;
    const activation = options.attachmentReveal?.();
    const join = (side: "commit" | "settle" | "abort"): void => {
      try {
        activation?.[side]?.();
      } catch {
        /* the activation contains its own failures */
      }
    };
    return Object.freeze({
      commit() {
        if (undo !== undefined) return;
        join("commit");
        const key = releaseKey(release);
        previous = { known: attachmentsKnown, revealed: revealedAttachments };
        revealedAttachments = release;
        try {
          undo = adoptCommitted(key, true);
        } catch {
          undo = () => undefined;
        }
      },
      settle() {
        join("settle");
      },
      abort() {
        const restore = undo;
        if (restore === undefined || previous === undefined) return;
        undo = undefined;
        attachmentsKnown = previous.known;
        revealedAttachments = previous.revealed;
        refreshAfterCommit = false;
        try {
          restore();
        } catch {
          /* never fails a rollback */
        }
        join("abort");
      },
    });
  };
  /**
   * Every change of the installed release goes through here (the program controller reopens on it).
   * `follow`: the release event's, passed only by the install of the event that carried it.
   */
  const setActiveRelease = (
    release: ProjectBrowserReleaseV1 | undefined,
    follow?: PreviewReleaseFollowV1,
  ): void => {
    const changed =
      release !== undefined &&
      (activeRelease === undefined || !sameProjectBrowserRelease(release, activeRelease));
    if (release === undefined || changed) {
      const key = release === undefined ? undefined : releaseKey(release);
      if (
        release !== undefined &&
        revealedAttachments !== undefined &&
        sameProjectBrowserRelease(release, revealedAttachments)
      ) {
        // Adopted inside this release's reveal already.
      } else {
        // Cold and island commits adopt here, in the same continuation as the committed release;
        // a refused native reveal never reaches here and keeps the predecessor selection.
        try {
          adoptCommitted(key, false);
        } catch {
          /* never fails an install */
        }
      }
      revealedAttachments = undefined;
      if (key !== undefined) pendingAttachments.delete(key);
    }
    activeRelease = release;
    if (refreshAfterCommit && release !== undefined) {
      refreshAfterCommit = false;
      void refreshAttachments();
    }
    if (changed && options.onReleaseInstalled !== undefined) {
      const notify = options.onReleaseInstalled;
      queueMicrotask(() => {
        try {
          notify(follow);
        } catch {
          /* an observer cannot affect the install */
        }
      });
    }
  };
  const applicationChange = (change: ProjectApplicationChange): void => {
    try {
      options.onApplicationChange?.(change);
    } catch {
      /* the install goes on */
    }
  };
  /** Live program mounts follow an in-place successor's reveal; never throws. */
  const announceReveal = (
    successor: ProjectBrowserReleaseV1,
    successorClientImageId: string | undefined,
  ): void => {
    if (successorClientImageId === undefined || options.announceReveal === undefined) return;
    try {
      options.announceReveal(successor, successorClientImageId);
    } catch {
      /* mounts stop at the reveal */
    }
  };
  /**
   * Note the selection a release or snapshot carried. For the running release it is offered at
   * once; a refusal (another base, host or a stale epoch) refetches the current snapshot once.
   */
  const noteAttachments = (
    release: ProjectBrowserReleaseV1,
    value: ProjectBrowserAttachmentsV1 | undefined,
    refetch = true,
    pending = false,
  ): void => {
    if (pending) {
      // Not yet checked at this release's base: whatever arrived is provisional, and a settled
      // read follows (once; a settled answer that is still pending waits for the broadcast). A
      // release not yet active reads once it commits.
      hostRunsHooks = true;
      const running = revealedAttachments ?? activeRelease;
      if (running !== undefined && sameProjectBrowserRelease(release, running)) {
        // A requalifying page waits for the settled answer: a provisional one changes nothing.
        if (value !== undefined && !attachments.requalifying) {
          try {
            if (attachments.basis === null || !attachmentsKnown) attachments.adoptRelease(value);
            else attachments.offer(value);
          } catch {
            /* never fails delivery */
          }
        }
        attachmentsKnown = false;
      } else {
        pendingAttachments.delete(releaseKey(release));
      }
      if (refetch) void refreshAttachments();
      return;
    }
    // The release the page runs: an in-place patch's from its reveal's commit, so an answer for
    // its predecessor arriving before it becomes active is not adopted for it.
    const running = revealedAttachments ?? activeRelease;
    if (running !== undefined && sameProjectBrowserRelease(release, running)) {
      if (value === undefined) {
        // Only snapshots reach here without a selection: the host has none for this release. A
        // release committed bare kept its predecessor's selection until now: drop it, reported.
        if (!attachmentsKnown) {
          try {
            attachments.adoptRelease(undefined, true);
          } catch {
            /* never fails delivery */
          }
        }
        attachmentsKnown = true;
        return;
      }
      if (
        !attachmentsKnown ||
        attachments.basis === null ||
        attachments.basis.hostIncarnation !== value.hostIncarnation
      ) {
        // The running release was installed without its selection (an issued document, or the
        // host's opening selection settled after the release), or the host restarted under a new
        // incarnation: adopt it as the running basis.
        attachmentsKnown = true;
        try {
          attachments.adoptRelease(value);
        } catch {
          /* never fails delivery */
        }
        return;
      }
      let offered;
      try {
        offered = attachments.offer(value);
      } catch {
        return;
      }
      if (offered.kind === "refetch" && refetch) void refreshAttachments();
      return;
    }
    pendingAttachments.set(releaseKey(release), value);
    while (pendingAttachments.size > 8)
      pendingAttachments.delete(pendingAttachments.keys().next().value!);
  };
  /**
   * The public environment each owned release event or snapshot carried, by the owned release
   * object it delivered (`null`: it carried none, so the values are unknown). An issued release
   * (the document's own) has no entry: its values came with the bootstrap.
   */
  const carriedEnvironments = new WeakMap<
    ProjectBrowserReleaseV1,
    ProjectBrowserPublicEnvironmentV1 | null
  >();
  const noteEnvironment = (
    owned: Readonly<{
      release: ProjectBrowserReleaseV1;
      publicEnvironment?: ProjectBrowserPublicEnvironmentV1;
      serverSide?: string;
    }>,
  ): void => {
    carriedEnvironments.set(owned.release, owned.publicEnvironment ?? null);
    options.installer.noteServerSide?.(owned.release, owned.serverSide);
  };
  /**
   * When this document's code first took its newest cursor (the feed reader taking the event, a
   * snapshot answer or an issued release), on the monotonic clock: the `installed` post's
   * `receivedToAppliedMs` starts here. A blocked thread delays it, and so does the feed reader's
   * previous install until it settles; `blockedBeforeReceivedMs` reports the first of the two.
   */
  const longFrames = watchLongFrames();
  let received: { readonly cursor: ProjectBrowserCursorV1; readonly at: number } | undefined;
  const noteReceived = (cursor: ProjectBrowserCursorV1): void => {
    if (received === undefined || !sameProjectBrowserCursor(received.cursor, cursor))
      received = { cursor, at: performance.now() };
  };
  /** `settled`: the attachment read, which waits for the host's check of the release's base. */
  const requestSnapshot = async (
    refetch = true,
    settled = false,
  ): Promise<ProjectBrowserSnapshotV1> => {
    const snapshot = ownProjectBrowserSnapshotV1(
      await options.transport.requestSnapshot(undefined, settled),
    );
    noteReceived(snapshot.cursor);
    noteEnvironment(snapshot);
    noteAttachments(
      snapshot.release,
      snapshot.attachments,
      refetch,
      snapshot.attachmentsPending === true,
    );
    return snapshot;
  };
  /** Read the current selection for the running release (reconnect, refusal, issued release). */
  const refreshAttachments = async (): Promise<void> => {
    if (activeRelease === undefined) return;
    try {
      await requestSnapshot(false, true);
    } catch {
      /* the next reconnect retries; a requalifying page retries below */
    }
    followRequalification();
  };
  /**
   * A requalification never holds the page's programs unbounded: a read that failed, answered
   * pending or answered another release is retried with a backoff, and past the bound the page
   * drops its selection, reported (each held program closes with KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun`); a later
   * answer adopts it again.
   */
  let requalifyAttempt = 0;
  let requalifyTimer: ReturnType<typeof setTimeout> | undefined;
  const followRequalification = (): void => {
    if (!attachments.requalifying) {
      requalifyAttempt = 0;
      return;
    }
    if (requalifyTimer !== undefined || stopping) return;
    const delay = (options.requalificationRetry ?? requalificationRetry)(requalifyAttempt);
    requalifyAttempt += 1;
    if (delay === null) {
      requalifyAttempt = 0;
      try {
        attachments.adoptRelease(undefined, true);
      } catch {
        /* never fails delivery */
      }
      return;
    }
    requalifyTimer = setTimeout(() => {
      requalifyTimer = undefined;
      if (attachments.requalifying) void refreshAttachments();
    }, delay);
  };
  let lastEventId: string | undefined;
  /** The coded hold the feed last answered; cleared when the feed opens. */
  let bootHold: ProjectBrowserBootHoldV1 | undefined;
  const noteBootHold = (hold: ProjectBrowserBootHoldV1 | undefined): void => {
    if (JSON.stringify(hold) === JSON.stringify(bootHold)) return;
    bootHold = hold;
    options.onBootHold?.(hold);
  };
  /** Whether the feed's last open failed to reach the gateway ({@link onUnreachable}). */
  let unreachable = false;
  const noteReachable = (reached: boolean): void => {
    // Also while a hold is known: the gateway that announced it may be gone for good (a failed
    // restart, a stop), and its hold alone would then say `restarting` forever.
    const next = !reached;
    if (next === unreachable) return;
    unreachable = next;
    options.onUnreachable?.(next);
  };
  let stoppedPatch:
    | { cursor: ProjectBrowserCursorV1; release: ProjectBrowserReleaseV1 }
    | undefined;
  let stopping = false;
  let stopped = false;
  let controller: AbortController | undefined;
  let installTail = Promise.resolve<ProjectBrowserInstallOutcome>("stale");
  let stopFlight: Promise<void> | undefined;
  const uiQueue = options.uiQueue ?? createProjectUiDeliveryQueue();
  let nextRefreshSnapshot = 0;
  let stopRequested!: () => void;
  const stopSignal = new Promise<false>((resolve) => {
    stopRequested = () => resolve(false);
  });
  /** A bootstrap gate, released early (as not accepted) when the client stops. */
  const gated = (verdict: Promise<boolean>): Promise<boolean> =>
    Promise.race([verdict, stopSignal]);

  /**
   * Waits for a cursor (`whenCursor`). A waiter wakes `installed` once the installed cursor has
   * reached its own, or `held` once a release at or past it ended held. Cursors of another epoch
   * are not ordered, so they wake nothing: the caller's bound ends such a wait.
   */
  const cursorWaiters = new Set<{
    readonly cursor: ProjectBrowserCursorV1;
    readonly wake: (state: "installed" | "held") => void;
  }>();
  /** The newest cursor whose release ended held. */
  let heldCursor: ProjectBrowserCursorV1 | undefined;
  const reached = (
    at: ProjectBrowserCursorV1 | undefined,
    asked: ProjectBrowserCursorV1,
  ): boolean => {
    const order = at === undefined ? null : compareProjectBrowserCursor(at, asked);
    return order !== null && order >= 0;
  };
  const wakeCursorWaiters = (): void => {
    for (const waiter of [...cursorWaiters]) {
      const state = reached(activeCursor, waiter.cursor)
        ? "installed"
        : reached(heldCursor, waiter.cursor)
          ? "held"
          : undefined;
      if (state === undefined) continue;
      cursorWaiters.delete(waiter);
      try {
        waiter.wake(state);
      } catch {
        /* a waiter's failure stays its own */
      }
    }
  };

  /**
   * `open`: an interactive document's commit (`installing`), which stays unfenced while it runs
   * in its task and while the gateway confirms it (see the install's commit step).
   */
  const transition = (next: ProjectBrowserClientPhase, open = false): void => {
    if ((stopping || stopped) && next !== "stopped") return;
    phase = next;
    // A mounted release stays interactive while stopped on a patch, while its bootstrap is still
    // arriving (`hydrating`) and after its bootstrap was refused or incomplete (`blocked`).
    const interactive =
      open ||
      next === "active" ||
      (activeRelease !== undefined &&
        (next === "patch-stopped" || next === "hydrating" || next === "blocked"));
    options.fence.setFenced(!interactive);
    options.onPhase?.(
      next,
      activeRelease !== undefined && next !== "rebuilding" && next !== "terminal",
    );
    // Every install path sets the installed cursor before its next transition.
    wakeCursorWaiters();
  };
  transition("waiting");

  /**
   * Render reports. The gateway's last client-state answer says whether one is wanted
   * (`report: true`); a document never told so builds and posts nothing. One per cursor:
   * `held` at once, `installed` once no server call is in flight or
   * {@link PROJECT_RENDER_REPORT_WAIT_MS} after the install; a held cursor that installs later still
   * reports `installed` once. A report carries the diagnostics posted since handling of its cursor
   * began (`markedCursor`), retries of that cursor included.
   */
  let reported: { cursor: ProjectBrowserCursorV1; state: "installed" | "held" } | undefined;
  let pendingReport: (() => void) | undefined;
  let markedCursor: ProjectBrowserCursorV1 | undefined;
  /** Handling of `cursor` begins; an older or the same cursor changes nothing. */
  const beginCursor = (cursor: ProjectBrowserCursorV1): void => {
    const order =
      markedCursor === undefined ? null : compareProjectBrowserCursor(cursor, markedCursor);
    if (order !== null && order <= 0) return;
    markedCursor = cursor;
    // The older cursor's report still waiting would carry this cursor's diagnostics.
    pendingReport?.();
    pendingReport = undefined;
    options.transport.markDiagnostics?.();
  };
  const renderReport = (
    state: "installed" | "held",
    cursor: ProjectBrowserCursorV1,
    reloadedFrom?: ProjectBrowserClientIdV1,
  ): void => {
    const transport = options.transport;
    if (state === "held") {
      // Every final hold of a release passes here, whether or not a report is wanted.
      heldCursor = cursor;
      wakeCursorWaiters();
    }
    if (
      reported !== undefined &&
      sameProjectBrowserCursor(reported.cursor, cursor) &&
      (reported.state === "installed" || state === "held")
    )
      return;
    // Another cursor's report still waiting is dropped, whether or not this one is wanted.
    pendingReport?.();
    pendingReport = undefined;
    if (transport.reportWanted !== true) return;
    reported = { cursor, state };
    const send = (): void => {
      pendingReport = undefined;
      const modules = options.renderedModules?.();
      void transport
        .postRenderReport?.({
          cursor,
          state,
          ...(reloadedFrom === undefined ? {} : { reloadedFrom }),
          ...(modules === undefined ? {} : { modules }),
        })
        .catch(() => undefined);
    };
    if (state === "held") {
      send();
      return;
    }
    const timer = setTimeout(() => {
      cancelIdle?.();
      send();
    }, PROJECT_RENDER_REPORT_WAIT_MS);
    const cancelIdle = transport.whenIdle?.(() => {
      clearTimeout(timer);
      send();
    });
    pendingReport = () => {
      clearTimeout(timer);
      cancelIdle?.();
    };
  };

  /**
   * The release this document's own replacement is in flight to install; `held` is not reported
   * for it meanwhile (any other release still reports). A document still running after the settle
   * window (the navigation was cancelled) clears it.
   */
  let replacing:
    | Readonly<{ cursor: ProjectBrowserCursorV1; release: ProjectBrowserReleaseV1 }>
    | undefined;
  let replacingTimer: ReturnType<typeof setTimeout> | undefined;
  /** The predecessor document, considered once, by the first `installed` report. */
  let reloadedFrom = options.reloadedFrom;
  /**
   * This document is being replaced to install `release` at `cursor`: a transient state, never a
   * `held` one. The replacement document reports `installed` naming this client as `reloadedFrom`.
   * If this document is still running after the settle window, the reload did not happen: the
   * carry is cleared and the release is reported `held` on the running release. `preview`: a stop
   * during an unsaved agent preview step caused the reload.
   */
  const reportReloading = (
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
    reason: string,
    preview = false,
  ): void => {
    replacing = Object.freeze({ cursor, release });
    if (options.browserClientId !== undefined) {
      try {
        options.reloadCarry?.mark(
          Object.freeze({
            clientId: options.browserClientId as ProjectBrowserClientIdV1,
            projectId: release.projectId,
            versionId: release.versionId,
          }),
        );
      } catch {
        /* the replacement then installs uncorrelated */
      }
    }
    void options.transport
      .postClientState(
        stateRequest("reloading", cursor, release, { reason, ...(preview ? { preview } : {}) }),
        release,
      )
      .catch(() => undefined);
    clearTimeout(replacingTimer);
    replacingTimer = setTimeout(() => {
      replacingTimer = undefined;
      if (stopping || stopped) return;
      replacing = undefined;
      try {
        options.reloadCarry?.clear();
      } catch {
        /* a stale carry names only this tab */
      }
      // A newer cursor's handling began meanwhile (the queued reload was dropped for it): a `held`
      // now would be stale, and its render report would cancel that cursor's waiting one.
      const order =
        markedCursor === undefined ? null : compareProjectBrowserCursor(markedCursor, cursor);
      if (order !== null && order > 0) return;
      void reportHeld(cursor, release);
    }, options.reloadSettleMs ?? PROJECT_RELOAD_SETTLE_MS);
  };
  /**
   * The browser timeline's document reload choice. Marked before the reload,
   * which may unload this document; a harness exports marks as they are made. With the target
   * `cursor`, a started reload reports `reloading` for that release.
   */
  /**
   * A cold preparation the client executor refused because this document already evaluated a
   * conflicting library: only a fresh document can install it. The error
   * comes from the served library module, so it is recognized by its code, not its class.
   */
  const libraryReloadRefusal = (error: unknown): boolean => {
    const row = error as { code?: unknown; params?: { kind?: unknown } } | null;
    return (
      typeof row === "object" &&
      row !== null &&
      row.code === "KST_CLIENT_REVISION_DELIVERY_REFUSED" &&
      row.params?.kind === "reload-required"
    );
  };
  const reloadDocumentFor = (
    reason: string,
    release: ProjectBrowserReleaseV1 | undefined,
    cursor?: ProjectBrowserCursorV1,
    preview = false,
  ): boolean | void => {
    const reload = options.reloadDocument;
    if (reload === undefined) return undefined;
    workMark("browser.reload-chosen", {
      reason,
      versionId: release?.versionId,
      revisionDigest: release?.revision.digest,
    });
    const started = reload();
    if (started !== false && release !== undefined && cursor !== undefined)
      reportReloading(cursor, release, reason, preview);
    return started;
  };
  /** The application's last stop happened while an unsaved agent preview step applied or showed. */
  let stopPreview = false;
  /**
   * The application stopped (its root unmounted, so the page shows nothing): reload this document
   * to run `release`, once the gate closed operation admission and drained the active delivery
   * (`beforeDocumentNavigation`). True when this document is being replaced, by this reload or by
   * one already in flight.
   *
   * `stop` is the stop's own reload, which a stop on every load of `release` would repeat: it
   * waits for the stop's report (`posted`, at most `STOP_REPORT_WAIT_MS`) and runs once per
   * release per tab (`stopReloads`, recorded once the gate passed), so a recurring stop keeps the
   * page with its notice until a newer release arrives. Without it, a release reached a stopped
   * page: the next page runs that release, so its reload cannot loop; one that finds a replacement
   * in flight retargets it to the release (`reloading` for it, the carry naming it), so a document
   * that survives its reload reports that release `held` rather than losing it. Either `reloading`
   * is marked `preview` when the stop came during an unsaved agent preview step (`stopPreview`).
   */
  const reloadStopped = async (
    release: ProjectBrowserReleaseV1,
    cursor: ProjectBrowserCursorV1,
    stop?: Readonly<{ posted: Promise<unknown> | undefined }>,
  ): Promise<boolean> => {
    const ended = (): boolean => stopping || stopped || replacing !== undefined;
    /** A replacement is in flight: this document is being replaced, to run `release` too. */
    const joined = (): boolean => {
      if (replacing === undefined) return false;
      const order = compareProjectBrowserCursor(cursor, replacing.cursor);
      if (stop === undefined && !stopping && !stopped && (order === null || order > 0))
        reportReloading(cursor, release, "application-stopped", stopPreview);
      return true;
    };
    if (ended()) return joined();
    if (options.reloadDocument === undefined) return false;
    if (stop !== undefined && options.stopReloads?.allowed(release.versionId) !== true)
      return false;
    const posted = stop?.posted;
    if (posted !== undefined) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        posted,
        new Promise((done) => (timer = setTimeout(done, STOP_REPORT_WAIT_MS))),
      ]);
      clearTimeout(timer);
    }
    if (ended()) return joined();
    let proceed: void | boolean;
    try {
      proceed = await options.installer.beforeDocumentNavigation?.();
    } catch {
      return false;
    }
    if (ended()) return joined();
    if (proceed === false) return false;
    if (stop !== undefined && options.stopReloads?.record(release.versionId) !== true) return false;
    return reloadDocumentFor("application-stopped", release, cursor, stopPreview) !== false;
  };
  /**
   * A system stop the installer reported while a commit was in flight (a cold boot's stop between
   * its reveal and its commit is reported as it commits): the release it belongs to is not the
   * page's yet. `committingRelease` brackets that commit; `heldStop` is followed for the release
   * the page runs once the commit settled (`followHeldStop`). Every commit starts without one, so
   * a stop held by a commit nothing follows (it threw or rolled its boot back, the page blocked,
   * an exact reload replaces the document) is dropped.
   */
  let committingRelease = false;
  let heldStop: Readonly<{ posted: Promise<unknown> | undefined }> | undefined;
  /** Run `commit` with the page's stops held; a stop it reported is followed or dropped after. */
  const committingWith = async <T>(commit: () => T | PromiseLike<T>): Promise<T> => {
    heldStop = undefined;
    committingRelease = true;
    try {
      return await commit();
    } finally {
      committingRelease = false;
    }
  };
  const followHeldStop = (
    release: ProjectBrowserReleaseV1 | undefined,
    cursor: ProjectBrowserCursorV1 | undefined,
  ): void => {
    const held = heldStop;
    heldStop = undefined;
    if (held !== undefined && release !== undefined && cursor !== undefined)
      void reloadStopped(release, cursor, held);
  };
  /**
   * The gateway serves another shell than this document's. The reload keeps composer, History
   * and Settings buffers; when it is refused (a buffer could not be saved) the document stays.
   * True when the reload started.
   */
  const shellReplaced = (identity: string | null): boolean =>
    identity !== null &&
    options.shellIdentity !== undefined &&
    identity !== options.shellIdentity &&
    options.reloadDocument !== undefined &&
    reloadDocumentFor("shell-changed", undefined) !== false;
  const markReceived = (
    source: string,
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
  ): void => {
    noteReceived(cursor);
    workMark("browser.revision-received", {
      source,
      versionId: release.versionId,
      revisionDigest: release.revision.digest,
      epoch: cursor.epoch,
      seq: cursor.seq,
    });
  };

  /** Final: the release did not install and no retry or replacement remains for it. */
  const reportHeld = async (
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
  ): Promise<void> => {
    // Only the release this document is reloading to is not held; any other release reports.
    if (
      replacing !== undefined &&
      sameProjectBrowserCursor(cursor, replacing.cursor) &&
      sameProjectBrowserRelease(release, replacing.release)
    )
      return;
    workMark("browser.revision-held", {
      versionId: release.versionId,
      revisionDigest: release.revision.digest,
      runningVersionId: activeRelease?.versionId,
    });
    try {
      await options.transport.postClientState(
        stateRequest("held", cursor, release, { runningVersionId: activeRelease?.versionId }),
        release,
      );
    } catch {
      /* held remains closed */
    }
    renderReport("held", cursor);
  };
  /**
   * Admit `release`'s carried public environment before its first module import, once per
   * delivery: the admission installs the values. `"admitted"`: the release may be prepared here.
   * `"replaced"`: a release was admitted in this page under other values (an edited `.env`), and
   * the new object is installed. A delivery of the release the page runs then updates the running
   * code in place (`followEnvironment`); any other, or a page that cannot follow, reloads the
   * document to run the release with its values (`environmentRefused`). `"unknown"`: the delivery
   * carried no values (its host child is gone); the release holds without a reload, since a
   * reloaded document cannot know them either, and the next delivery with known values installs.
   */
  const admitEnvironment = (
    release: ProjectBrowserReleaseV1,
  ): "admitted" | "replaced" | "unknown" =>
    options.publicEnvironment === undefined
      ? "admitted"
      : options.publicEnvironment.admit(carriedEnvironments.get(release));
  /**
   * The release the page runs, delivered with other public values, which are installed: revert
   * the page's preview, as a release does, then update every running instance in place. False
   * when the page cannot follow (`TransactionalProjectReleaseInstaller.refreshEnvironment`); its
   * preview stays reverted.
   */
  const followEnvironment = (): boolean => {
    options.onPreviewChange?.("reverted");
    try {
      return options.installer.refreshEnvironment?.() === true;
    } catch {
      return false;
    }
  };
  const environmentRefused = async (
    admission: "replaced" | "unknown",
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
  ): Promise<ProjectBrowserInstallOutcome> => {
    if (admission === "replaced") {
      // This document's code holds the object the admission replaced, also while a started
      // reload is pending or blocked (`beforeunload`): install it again first. The reloaded
      // document reads its own bootstrap.
      options.publicEnvironment?.restore();
      if (
        options.reloadDocument !== undefined &&
        reloadDocumentFor("public-environment-changed", release, cursor) !== false
      )
        return "stale";
    }
    transition("held");
    await reportHeld(cursor, release);
    return "held";
  };
  const uiPrepaintDiagnostic: ClientRevisionBootDiagnostic = Object.freeze({
    code: "KST_UI_DELIVERY_REFUSED_BEFORE_APPLY",
    fault: "system",
    repairId: "retry-after",
    message: "UI delivery was refused before visible application",
    params: Object.freeze({ reason: "preapplication-refusal" }),
  });
  const reportUiRefusal = (release: ProjectBrowserReleaseV1): void => {
    workMark("browser.revision-refused", {
      versionId: release.versionId,
      code: uiPrepaintDiagnostic.code,
      source: "ui-delivery",
    });
    void options.transport.postDiagnostic?.(release, uiPrepaintDiagnostic).catch(() => undefined);
  };
  const reportUiSuperseded = (release: ProjectBrowserReleaseV1): void => {
    workMark("browser.revision-refused", {
      versionId: release.versionId,
      code: "KST_UI_DELIVERY_SUPERSEDED",
      source: "ui-delivery",
    });
    void options.transport
      .postDiagnostic?.(
        release,
        Object.freeze({
          code: "KST_UI_DELIVERY_SUPERSEDED",
          fault: "system",
          repairId: "retry-after",
          message: "UI delivery was superseded before its view became current",
          params: Object.freeze({ reason: "superseded" }),
        }),
      )
      .catch(() => undefined);
  };
  const reportUiFault = (
    release: ProjectBrowserReleaseV1,
    error: unknown,
    terminal: boolean,
  ): void => {
    const protocol = error instanceof UiDeliveryProtocolErrorV1 ? error : undefined;
    const native = error instanceof UiNativeGuardErrorV1 ? error : undefined;
    const coded = protocol?.code ?? native?.code;
    const diagnostic: ClientRevisionBootDiagnostic = Object.freeze({
      code:
        coded === undefined
          ? terminal
            ? "KST_UI_DELIVERY_FAILED_AFTER_APPLY"
            : "KST_UI_DELIVERY_REFUSED_BEFORE_APPLY"
          : terminal
            ? UI_FAULT_AFTER_APPLICATION_CODES[coded]
            : coded,
      fault: "system",
      repairId: terminal
        ? "reload-exact-predecessor"
        : protocol === undefined && native === undefined
          ? "retry-after"
          : "report-system-fault",
      message:
        protocol !== undefined
          ? "UI delivery protocol refused"
          : native !== undefined
            ? "UI native record crossed its admitted ownership boundary"
            : terminal
              ? "UI delivery stopped after visible application"
              : "UI delivery was refused before visible application",
      params:
        protocol?.params ??
        Object.freeze({
          reason: native?.reason ?? (terminal ? "terminal-ui-delivery" : "preapplication-refusal"),
        }),
    });
    workMark("browser.revision-refused", {
      versionId: release.versionId,
      code: diagnostic.code,
      source: "ui-delivery",
      terminal,
    });
    void options.transport.postDiagnostic?.(release, diagnostic).catch(() => undefined);
  };

  let install: (
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
    source: "event" | "snapshot",
    safeRetryRemaining: boolean,
    prepareWith?: () => Promise<PreparedProjectRelease>,
    gate?: ProjectBootstrapGate,
    reload?: "document",
    follow?: PreviewReleaseFollowV1,
  ) => Promise<ProjectBrowserInstallOutcome>;
  let rebuildFresh: (gate?: ProjectBootstrapGate) => Promise<ProjectBrowserInstallOutcome>;

  const retainLastGood = async (
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
    safeRetryRemaining: boolean,
    prepared?: PreparedProjectRelease,
    gate?: ProjectBootstrapGate,
  ): Promise<ProjectBrowserInstallOutcome> => {
    try {
      await prepared?.abort();
    } catch {
      // A failed candidate abort cannot prove that last-good still corresponds
      // to the broker head. Rebuild in a fresh runtime instead of reporting held.
      return rebuildFresh(gate);
    }
    transition("held");
    // `held` is reported only once it is final: the retry below reports its own outcome.
    const held = async (): Promise<"held"> => {
      await reportHeld(cursor, release);
      return "held";
    };
    if (!safeRetryRemaining || stopping) return held();
    // A refused or incomplete SSR attempt never renders its release fresh.
    if (gate !== undefined && !(await gated(gate.terminal))) return held();
    try {
      const snapshot = await requestSnapshot();
      if (
        sameProjectBrowserCursor(snapshot.cursor, cursor) &&
        sameProjectBrowserRelease(snapshot.release, release)
      ) {
        return install(
          snapshot.cursor,
          snapshot.release,
          "snapshot",
          false,
          undefined,
          undefined,
          snapshot.reload,
        );
      }
    } catch {
      // The feed reconnect remains a second retry edge; the client stays fenced.
    }
    return held();
  };

  const terminal = (): "terminal" => {
    workMark("browser.revision-terminal", { versionId: activeRelease?.versionId });
    activeCursor = undefined;
    setActiveRelease(undefined);
    transition("terminal");
    return "terminal";
  };

  const installLatestSnapshot = async (
    latestCursor: ProjectBrowserCursorV1,
    predecessorCursor: ProjectBrowserCursorV1,
  ): Promise<ProjectBrowserInstallOutcome> => {
    transition("resyncing");
    let snapshot: ProjectBrowserSnapshotV1;
    try {
      snapshot = await requestSnapshot();
    } catch {
      transition("held");
      return "held";
    }
    if (!sameProjectBrowserCursor(snapshot.cursor, latestCursor)) {
      transition("held");
      return "held";
    }
    const order = compareProjectBrowserCursor(snapshot.cursor, predecessorCursor);
    if (order !== null && order <= 0) {
      transition("held");
      return "held";
    }
    return install(
      snapshot.cursor,
      snapshot.release,
      "snapshot",
      true,
      undefined,
      undefined,
      snapshot.reload,
    );
  };

  const confirmInstalled = async (
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
  ): Promise<ProjectBrowserInstallOutcome> => {
    if (stopping || stopped) return "stale";
    // Applied now: the time since this cursor was received, and whether the tab was visible.
    const appliedMs =
      received !== undefined && sameProjectBrowserCursor(received.cursor, cursor)
        ? clientStateElapsedMs(Math.round(performance.now() - received.at))
        : undefined;
    const visibility =
      appliedMs === undefined || typeof document === "undefined"
        ? undefined
        : document.visibilityState;
    const blockedMs =
      appliedMs === undefined || longFrames === undefined
        ? undefined
        : clientStateElapsedMs(Math.round(longFrames.longestAt(received!.at)));
    const applied =
      appliedMs === undefined
        ? {}
        : {
            receivedToAppliedMs: appliedMs,
            ...(visibility === "visible" || visibility === "hidden" ? { visibility } : {}),
            ...(blockedMs === undefined ? {} : { blockedBeforeReceivedMs: blockedMs }),
          };
    // An issued attempt transfers its retained query bindings on this report: the
    // hydrated queries' attachments must have reached the host first.
    try {
      await options.transport.settleAttemptAttachments?.();
    } catch {
      /* bounded, best effort */
    }
    if (stopping || stopped) return "stale";
    let response;
    // The carry names this document's predecessor only when this is the release it reloaded for.
    const predecessor =
      reloadedFrom !== undefined &&
      reloadedFrom.projectId === release.projectId &&
      reloadedFrom.versionId === release.versionId
        ? reloadedFrom.clientId
        : undefined;
    reloadedFrom = undefined;
    try {
      response = await options.transport.postClientState(
        stateRequest(
          "installed",
          cursor,
          release,
          predecessor === undefined ? applied : { reloadedFrom: predecessor, ...applied },
        ),
        release,
      );
    } catch {
      transition("held");
      return "held";
    }
    if (stopping || stopped) return "stale";
    if (
      response.kind === "installed-eligible" &&
      sameProjectBrowserCursor(response.cursor, cursor) &&
      response.projectId === release.projectId &&
      response.versionId === release.versionId
    ) {
      transition("active");
      renderReport("installed", cursor, predecessor);
      return "installed";
    }
    if (response.kind === "client-syncing") {
      if (options.installer.mountedUi?.() !== undefined) {
        // B is locally committed, but the gateway has already selected a later head.
        // Keep B fenced until its feed successor or a resync snapshot is delivered.
        transition("held");
        return "held";
      }
      return installLatestSnapshot(response.latestCursor, cursor);
    }
    transition("held");
    return "held";
  };

  const uiDelivery = async (
    input: Readonly<{
      kind: "refresh" | "promotion";
      cursor: ProjectBrowserCursorV1;
      release: ProjectBrowserReleaseV1;
      eventId?: string;
      follow?: PreviewReleaseFollowV1;
      context: ProjectUiDeliveryContext;
    }>,
  ): Promise<"committed" | "refused" | "retained" | "terminal"> => {
    const mounted = options.installer.mountedUi?.();
    const transport = options.transport;
    if (
      mounted === undefined ||
      transport.openUiFrames === undefined ||
      transport.settleUiDelivery === undefined ||
      options.browserClientId === undefined ||
      options.route === undefined ||
      activeRelease === undefined ||
      activeCursor === undefined
    ) {
      return "refused";
    }
    let operation:
      | ReturnType<NonNullable<ProjectBrowserTransport["beginUiTransition"]>>
      | undefined;
    let staged:
      | Awaited<ReturnType<NonNullable<TransactionalProjectReleaseInstaller["prepareUiSuccessor"]>>>
      | undefined;
    let deliveryId: string | undefined;
    let applicationStarted = false;
    let evidence: ServerEvidenceAttempt | undefined;
    let hostSettled = false;
    let dependencyDigest: string | undefined;
    const predecessor = activeRelease;
    const expectedImage = input.kind === "promotion" ? undefined : mounted.imageId;
    try {
      input.context.assertCurrent();
      if (input.kind === "promotion") {
        if (
          options.installer.prepareUiSuccessor === undefined ||
          transport.beginUiTransition === undefined
        ) {
          return "refused";
        }
        operation = transport.beginUiTransition();
        if (!(await operation.drainHostOutcomes(UI_DELIVERY_BOUNDS_V1.deadlineMs))) {
          operation.abort();
          return "retained";
        }
        input.context.assertCurrent();
        try {
          staged = await options.installer.prepareUiSuccessor(input.release);
        } catch {
          operation.abort();
          reloadDocumentFor("ui-successor-refused", input.release, input.cursor);
          return "refused";
        }
        if (
          staged.predecessorImageId !== mounted.imageId ||
          !sameProjectBrowserRelease(staged.release, input.release)
        ) {
          throw new TypeError("UI successor stage differs from mounted predecessor");
        }
      }
      const selectedPlan = staged?.plan ?? mounted.plan;
      const selectedPlanDigest = staged?.planDigest ?? mounted.planDigest;
      const selectedNativeData = staged?.nativeDataDigest ?? mounted.nativeDataDigest;
      const selectedClientModules = staged?.clientModuleSet ?? mounted.clientModuleSet;
      const nativeGuard = createUiNativeRecordGuard(selectedPlan, mounted.root);
      input.context.assertCurrent();
      const response = await transport.openUiFrames(
        input.kind === "refresh"
          ? { revision: 1, kind: "refresh" }
          : { revision: 1, kind: "promotion", cursor: input.cursor },
        input.release,
        input.context.signal,
      );
      if (!response.ok) {
        if (
          response.status === 409 &&
          (
            (await response
              .clone()
              .json()
              .catch(() => null)) as { reason?: unknown } | null
          )?.reason === "mount-retired"
        ) {
          staged?.abort();
          operation?.abort();
          if (reloadDocumentFor("ui-mount-retired", input.release, input.cursor) === false)
            transition("held");
          return "refused";
        }
        if (
          input.kind === "promotion" &&
          response.status === 409 &&
          (
            (await response
              .clone()
              .json()
              .catch(() => null)) as { kind?: unknown } | null
          )?.kind === "reload-required"
        ) {
          staged?.abort();
          operation?.abort();
          reloadDocumentFor("ui-reload-required", input.release, input.cursor);
          return "refused";
        }
        throw new TypeError(`UI delivery was refused with HTTP ${response.status}`);
      }
      if (response.body === null) throw new TypeError("UI delivery response has no body");
      const issuedDeliveryId = response.headers.get("x-karst-ui-delivery-id");
      if (issuedDeliveryId === null || !/^udd1_[0-9a-f]{32}$/u.test(issuedDeliveryId)) {
        throw new TypeError("UI delivery response has no issued identity");
      }
      deliveryId = issuedDeliveryId;
      const frames = readUiDeliveryFramesV1(response.body)[Symbol.asyncIterator]();
      const first = await frames.next();
      if (first.done || first.value.kind !== "delivery-open")
        throw new TypeError("UI delivery has no open record");
      if (first.value.deliveryId !== issuedDeliveryId)
        throw new TypeError("UI delivery open names another issue");
      assertUiDeliveryOpen({
        open: first.value,
        clientId: options.browserClientId,
        imageId: staged === undefined ? expectedImage! : first.value.releaseImageId,
        release: input.release,
        cursor: input.cursor,
        plan: selectedPlan,
        planDigest: selectedPlanDigest,
        nativeDataDigest: selectedNativeData,
        clientModuleSet: selectedClientModules,
        predecessorImageId: mounted.imageId,
        pathname: options.route.pathname,
        search: options.route.search,
      });
      if (staged !== undefined) {
        staged.bindServerImage(first.value.releaseImageId);
        // Live program mounts follow B's reveal. Keyed by B's client image, the id
        // the island's reveal passes to program bindings (a program successor names the client
        // image, not the host image).
        announceReveal(input.release, staged.clientImageId);
      }
      let completed = false;
      let pending: UiDeliveryRecordEnvelopeV1 | undefined;
      evidence = deliveryObservationEvidenceV1(
        first.value.deliveryId,
        first.value.versionId,
        first.value.cursor,
      );
      const records = async function* (): AsyncGenerator<string> {
        for (;;) {
          input.context.assertCurrent();
          const next = await frames.next();
          if (next.done) break;
          const frame = next.value;
          if (frame.kind === "record-envelope") {
            if (pending !== undefined) throw new TypeError("UI delivery has an unpaired envelope");
            if (
              dependencyDigest !== undefined &&
              dependencyDigest !== frame.dependencyAcceptanceDigest
            ) {
              throw new TypeError("UI delivery changed its accepted dependency snapshot");
            }
            dependencyDigest = frame.dependencyAcceptanceDigest;
            pending = frame;
            continue;
          }
          if (frame.kind === "native-record") {
            if (pending === undefined)
              throw new TypeError("UI delivery has an unpaired native record");
            nativeGuard.accept(frame.payload, pending);
            // The rows this record's HTML names, before Frames applies it; a refused table
            // downgrades observation only (KST_SSR_EVIDENCE_MALFORMED), never the delivery.
            if (pending.observation !== undefined) evidence?.accept(pending.observation);
            pending = undefined;
            input.context.markApplicationStarted();
            applicationStarted = true;
            yield frame.payload;
            continue;
          }
          if (frame.kind === "delivery-complete") {
            completed = true;
            continue;
          }
          if (frame.kind === "delivery-abort")
            throw new TypeError(`UI delivery aborted: ${frame.reason}`);
          throw new TypeError("UI delivery repeated its open record");
        }
        if (!completed || pending !== undefined)
          throw new TypeError("UI delivery lacked its terminal proof");
        nativeGuard.closeRecords();
      };
      await mounted.applyFrameRecords(records());
      if (!completed) throw new TypeError("UI native application stopped before terminal proof");
      nativeGuard.complete();
      evidence?.applied(mounted.root);
      // Every native record applied to the live document, so a promotion's
      // successor B is what the page shows (the host settle and local commit follow).
      if (staged !== undefined) {
        workMark("browser.revision-applied", {
          path: "ui-successor",
          versionId: input.release.versionId,
          revisionDigest: input.release.revision.digest,
          releaseImageId: first.value.releaseImageId,
        });
      } else {
        workMark("browser.ui-refresh-applied", { versionId: input.release.versionId });
      }
      const settleDeadline = Date.now() + 5_000;
      for (;;) {
        try {
          await transport.settleUiDelivery(
            { revision: 1, kind: "settle", deliveryId: deliveryId!, outcome: "complete" },
            input.release,
          );
          hostSettled = true;
          break;
        } catch (error) {
          if (error instanceof ProjectUiSettlementTerminalErrorV1) throw error;
          if (Date.now() >= settleDeadline) throw error;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
      if (staged !== undefined && operation !== undefined) {
        // The gateway must already route B operations to B before the local gate reopens.
        operation.commitInstalledRelease(() => {
          staged!.commit();
          setActiveRelease(input.release, input.follow);
          activeCursor = input.cursor;
          lastEventId = input.eventId ?? `pbe1.${input.cursor.epoch}.${String(input.cursor.seq)}`;
        });
      }
      if (staged !== undefined) {
        await confirmInstalled(input.cursor, input.release);
      }
      return "committed";
    } catch (error) {
      let abortFailed = false;
      // Partly applied HTML mixes two renders: none of its server rows stays selectable.
      if (applicationStarted) evidence?.failed(mounted.root);
      try {
        staged?.abort();
      } catch {
        abortFailed = true;
      }
      reportUiFault(input.release, error, applicationStarted || hostSettled || abortFailed);
      if (!applicationStarted && !hostSettled && !abortFailed) {
        operation?.abort();
        if (deliveryId !== undefined) {
          await transport
            .settleUiDelivery?.(
              { revision: 1, kind: "settle", deliveryId, outcome: "released" },
              input.release,
            )
            .catch(() => undefined);
        }
        return "retained";
      }
      transport.haltUiOperations?.();
      options.fence.setFenced(true);
      transition("terminal");
      if (deliveryId !== undefined) {
        try {
          if (!hostSettled && transport.settleUiDelivery !== undefined) {
            const settleDeadline = Date.now() + 5_000;
            for (;;) {
              try {
                await transport.settleUiDelivery(
                  { revision: 1, kind: "settle", deliveryId, outcome: "terminal" },
                  input.release,
                );
                break;
              } catch (settleError) {
                if (
                  settleError instanceof ProjectUiSettlementTerminalErrorV1 ||
                  Date.now() >= settleDeadline
                )
                  break;
                await new Promise((resolve) => setTimeout(resolve, 200));
              }
            }
          }
          // A complete reply can be lost after the host adopts B. Recovery resolves the exact
          // issued predecessor for pending, terminal, and already completed settlement alike.
          if (transport.recoverUiDelivery === undefined)
            throw new TypeError("UI exact recovery is unavailable");
          await transport.recoverUiDelivery(
            { revision: 1, kind: "recover", deliveryId },
            predecessor,
          );
        } catch (error) {
          // The terminal document stays fenced; the unavailable exact predecessor is reported.
          void transport
            .postDiagnostic?.(predecessor, uiRecoveryUnavailableDiagnosticV1(error))
            .catch(() => undefined);
          return "terminal";
        }
        reloadDocumentFor("ui-recovered", predecessor);
      }
      return "terminal";
    }
  };

  rebuildFresh = async (gate?: ProjectBootstrapGate): Promise<ProjectBrowserInstallOutcome> => {
    transition("rebuilding");
    activeCursor = undefined;
    setActiveRelease(undefined);
    try {
      await options.installer.discardPoisoned();
      // A refused or incomplete SSR attempt never renders its release fresh.
      if (gate !== undefined && !(await gated(gate.terminal))) return terminal();
      const snapshot = await requestSnapshot();
      beginCursor(snapshot.cursor);
      const admission = admitEnvironment(snapshot.release);
      if (admission !== "admitted")
        return environmentRefused(admission, snapshot.cursor, snapshot.release);
      let prepared: PreparedProjectRelease;
      try {
        prepared = await options.installer.prepareFresh(snapshot.release);
      } catch (error) {
        if (
          libraryReloadRefusal(error) &&
          options.reloadDocument !== undefined &&
          reloadDocumentFor("library-changed", snapshot.release, snapshot.cursor) !== false
        ) {
          return "stale";
        }
        throw error;
      }
      if (stopping) {
        await prepared.abort();
        return "stale";
      }
      const result = ownProjectReleaseCommitResult(await committingWith(() => prepared.commit()));
      if (result.outcome !== "committed") {
        try {
          await prepared.abort();
        } catch {
          /* terminal either way */
        }
        return terminal();
      }
      if (stopping || stopped) return "stale";
      activeCursor = snapshot.cursor;
      setActiveRelease(snapshot.release);
      const confirmed = await confirmInstalled(snapshot.cursor, snapshot.release);
      followHeldStop(snapshot.release, snapshot.cursor);
      return confirmed;
    } catch {
      return terminal();
    }
  };

  install = async (
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
    source: "event" | "snapshot",
    safeRetryRemaining: boolean,
    prepareWith?: () => Promise<PreparedProjectRelease>,
    gate?: ProjectBootstrapGate,
    reload?: "document",
    follow?: PreviewReleaseFollowV1,
  ): Promise<ProjectBrowserInstallOutcome> => {
    if (stopping || stopped) return "stale";
    beginCursor(cursor);
    if (
      stoppedPatch !== undefined &&
      sameProjectBrowserCursor(cursor, stoppedPatch.cursor) &&
      sameProjectBrowserRelease(release, stoppedPatch.release)
    )
      return "held";
    if (activeCursor !== undefined) {
      const order = compareProjectBrowserCursor(cursor, activeCursor);
      if (order !== null && order < 0) return "stale";
      if (sameProjectBrowserCursor(cursor, activeCursor)) {
        if (!sameProjectBrowserRelease(release, activeRelease!)) {
          transition("held");
          await reportHeld(cursor, release);
          return "held";
        }
        if (phase === "active") return "installed";
        return confirmInstalled(cursor, release);
      }
      if (reload === "document") {
        if (options.reloadDocument === undefined) {
          transition("held");
          renderReport("held", cursor);
          return "held";
        }
        if (reloadDocumentFor("release-reload", release, cursor) === false) {
          transition("held");
          await reportHeld(cursor, release);
          return "held";
        }
        return "stale";
      }
      // The running release under a newer cursor (the gateway rebinding a relaunched host, or a
      // restarted browser service settling its recovered record again) changes nothing this
      // document runs: adopt the cursor and confirm, never prepare it as its own successor, also
      // when a resync fetched it (its installed report met `client-syncing`). Any other release,
      // however small its change, installs below. The gateway ended its preview without a notice,
      // as for any release: revert the page's too. Carried with other public values (an edited
      // `.env`), the running code updates in place before the cursor is adopted; a page that
      // cannot follow reloads. Unknown values hold below. The delivery's server side (renewed by
      // an applied environment change) is a switch for the running code.
      if (
        order !== null &&
        (phase === "active" || phase === "resyncing") &&
        activeRelease !== undefined &&
        sameProjectBrowserRelease(release, activeRelease)
      ) {
        const admission = admitEnvironment(release);
        if (admission === "replaced" && !followEnvironment())
          return environmentRefused(admission, cursor, release);
        if (admission !== "unknown") {
          options.installer.followServerSide?.(release);
          activeCursor = cursor;
          const confirmed = await confirmInstalled(cursor, release);
          options.onPreviewChange?.("invalidated");
          return confirmed;
        }
      }
      if (order === null && source !== "snapshot") {
        transition("resyncing");
        try {
          const snapshot = await requestSnapshot();
          return install(
            snapshot.cursor,
            snapshot.release,
            "snapshot",
            true,
            undefined,
            undefined,
            snapshot.reload,
          );
        } catch {
          transition("held");
          return "held";
        }
      }
    }

    const admission = admitEnvironment(release);
    if (admission !== "admitted") return environmentRefused(admission, cursor, release);
    // Preparation imports candidate modules without revealing them. Keep a healthy predecessor
    // interactive so its latest writes are captured by the synchronous commit. Cold, held and
    // resynchronizing documents stay fenced throughout preparation.
    // A stopped application refuses every in-place update: the release loads in a new document.
    if (options.installer.applicationStopped?.() === true && (await reloadStopped(release, cursor)))
      return "stale";
    if (phase !== "active" && phase !== "patch-stopped") transition("installing");
    let prepared: PreparedProjectRelease;
    try {
      prepared = await (prepareWith?.() ?? options.installer.prepare(release, cursor));
    } catch (error) {
      if (error instanceof ProjectReleaseRollbackFailure) return rebuildFresh(gate);
      if (
        libraryReloadRefusal(error) &&
        options.reloadDocument !== undefined &&
        reloadDocumentFor("library-changed", release, cursor) !== false
      )
        return "stale";
      return retainLastGood(cursor, release, safeRetryRemaining, undefined, gate);
    }
    if (stopping) {
      try {
        await prepared.abort();
      } catch {
        /* stop remains closed */
      }
      return "stale";
    }
    if (prepared.replacingDocument !== undefined) {
      // The installer already started replacing this document to install the release (an exact
      // reload): report it before the document unloads; the replacement reports `installed`.
      reportReloading(cursor, release, prepared.replacingDocument.reason);
      try {
        await prepared.abort();
      } catch {
        /* the document is being replaced */
      }
      return "stale";
    }
    // Live program mounts follow the successor's reveal; only an in-place successor
    // names a client image.
    if (activeRelease !== undefined) announceReveal(release, prepared.successorClientImageId);
    // An interactive document commits unfenced. The browser dispatches input between tasks, so
    // input meets the predecessor or the committed successor whole while a commit runs in its task
    // (an in-place patch). A commit that awaits fences the mount before its first await, so no
    // input reaches a half-applied DOM; documents fenced already (cold, held, resyncing) stay so.
    const open = phase === "active" || phase === "patch-stopped";
    transition("installing", open);
    let rawCommitResult: unknown;
    const participant = attachmentParticipant(release);
    applicationChange({ phase: "begin" });
    try {
      rawCommitResult = await committingWith(() => {
        const committing = prepared.commit(participant);
        if (open && typeof (committing as PromiseLike<unknown> | undefined)?.then === "function")
          options.fence.setFenced(true);
        return committing;
      });
    } catch {
      applicationChange({ phase: "end", committed: false });
      participant.abort();
      // An unclosed commit result cannot prove rollback correspondence.
      return rebuildFresh(gate);
    }
    let committed: ProjectReleaseCommitResult;
    try {
      committed = ownProjectReleaseCommitResult(rawCommitResult);
    } catch {
      // The abort and discard below await: an open document is fenced before them.
      options.fence.setFenced(true);
      applicationChange({ phase: "end", committed: false });
      participant.abort();
      try {
        await prepared.abort();
      } catch {
        /* invalid result remains closed */
      }
      try {
        await options.installer.discardPoisoned();
      } catch {
        /* terminal either way */
      }
      return terminal();
    }
    applicationChange({ phase: "end", committed: committed.outcome === "committed" });
    // Only a committed release keeps the selection its reveal adopted (the loader already restored
    // it when the reveal failed; idempotent).
    if (committed.outcome !== "committed") participant.abort();
    if (committed.outcome === "patch-stopped") {
      stoppedPatch = { cursor, release };
      transition("patch-stopped");
      // The stop queued this document's replacement into the release: as when a preparation
      // started one, it reports `reloading` and the replacement reports `installed`.
      if (committed.replacingDocument !== undefined) {
        reportReloading(cursor, release, committed.replacingDocument.reason);
        return "stale";
      }
      await reportHeld(cursor, release);
      // A patch runs in the page's own instance, which a stop it reported leaves stopped: the
      // release cannot install in place, and the next page boots the gateway's current one. The
      // reload is for this release, so that page's `installed` names this one `reloadedFrom`.
      followHeldStop(release, cursor);
      return "held";
    }
    if (committed.outcome === "retained-last-good") {
      return retainLastGood(cursor, release, safeRetryRemaining, prepared, gate);
    }
    if (committed.outcome === "rollback-failed") {
      return rebuildFresh(gate);
    }

    if (stopping || stopped) return "stale";
    stoppedPatch = undefined;
    activeCursor = cursor;
    setActiveRelease(release, follow);
    if (gate !== undefined) {
      // The root committed while its bootstrap may still be arriving: interactive, but neither
      // confirmed installed nor on the feed until the attempt completed.
      transition("hydrating");
      const completed = await gated(gate.completion);
      if (stopping || stopped) return "stale";
      if (!completed) {
        transition("blocked");
        return "blocked";
      }
    }
    const confirmed = await confirmInstalled(cursor, release);
    // A stop the commit reported is the committed release's, reported installed first.
    followHeldStop(release, cursor);
    return confirmed;
  };

  /**
   * Promote a levelled document to a certified server-only successor B. The island binding gate,
   * durable host-outcome drain and staged B bindings are unchanged; the coordinator streams every
   * destination level under B and commits B (bindings, installed release and cursor, then reopened
   * operations) only at B's route confirmation. A newer route intent never waits for it.
   */
  const levelledPromotion = async (
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
    eventId: string | undefined,
    follow: PreviewReleaseFollowV1 | undefined,
  ): Promise<ProjectBrowserInstallOutcome> => {
    const navigation = options.navigation!;
    const transport = options.transport;
    const prepare = options.installer.prepareUiSuccessor?.bind(options.installer);
    if (prepare === undefined || transport.beginUiTransition === undefined) {
      return reloadDocumentFor("levelled-unsupported", release, cursor) === false
        ? "held"
        : "stale";
    }
    const outcome = await navigation.promote({
      release,
      cursor,
      async stage(signal) {
        const mounted = options.installer.mountedUi?.();
        if (mounted === undefined) return "reload";
        const operation = transport.beginUiTransition!();
        const preempted = new Promise<false>((resolve) => {
          if (signal.aborted) resolve(false);
          signal.addEventListener("abort", () => resolve(false), { once: true });
        });
        const drained = await Promise.race([
          operation.drainHostOutcomes(UI_DELIVERY_BOUNDS_V1.deadlineMs),
          preempted,
        ]);
        if (signal.aborted) {
          operation.abort();
          throw new DOMException("preempted", "AbortError");
        }
        if (!drained) {
          operation.abort();
          return "retained";
        }
        // Staging B is raced against preemption too: A's operations reopen as soon as a newer route
        // intent arrives, and a late staged B is aborted when it resolves.
        const preparing = prepare(release);
        let raced: Awaited<ReturnType<typeof prepare>> | false;
        try {
          raced = await Promise.race([preparing, preempted]);
        } catch {
          operation.abort();
          return "reload";
        }
        if (raced === false) {
          operation.abort();
          void preparing.then(
            (late) => late.abort(),
            () => undefined,
          );
          throw new DOMException("preempted", "AbortError");
        }
        const staged = raced;
        if (
          signal.aborted ||
          staged.predecessorImageId !== mounted.imageId ||
          !sameProjectBrowserRelease(staged.release, release)
        ) {
          try {
            staged.abort();
          } finally {
            operation.abort();
          }
          if (signal.aborted) throw new DOMException("preempted", "AbortError");
          return "reload";
        }
        let open = true;
        // Live program mounts follow B's reveal. Keyed by B's client image, the id
        // the island's reveal passes to program bindings.
        return Object.freeze({
          plan: staged.plan,
          planDigest: staged.planDigest,
          nativeDataDigest: staged.nativeDataDigest,
          clientModuleSet: staged.clientModuleSet,
          bindServerImage: (imageId: string) => {
            staged.bindServerImage(imageId);
            announceReveal(release, staged.clientImageId);
          },
          commit() {
            if (!open) throw new TypeError("UI promotion stage is closed");
            open = false;
            // The gateway already routes B operations to B (the host committed B at confirmation).
            operation.commitInstalledRelease(() => {
              staged.commit();
              setActiveRelease(release, follow);
              activeCursor = cursor;
              lastEventId = eventId ?? `pbe1.${cursor.epoch}.${String(cursor.seq)}`;
            });
          },
          abort() {
            if (!open) return;
            open = false;
            try {
              staged.abort();
            } finally {
              operation.abort();
            }
          },
        });
      },
    });
    if (outcome === "committed") return confirmInstalled(cursor, release);
    if (outcome === "terminal") return "terminal";
    if (outcome === "handoff" || outcome === "superseded") return "stale";
    if (outcome === "reload")
      return reloadDocumentFor("levelled-reload", release, cursor) === false ? "held" : "stale";
    transition("active");
    reportUiRefusal(release);
    await reportHeld(cursor, release);
    return "held";
  };

  const enqueueInstall = (
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
    source: "event" | "snapshot",
    reload?: "document",
    eventId?: string,
    follow?: PreviewReleaseFollowV1,
  ): Promise<ProjectBrowserInstallOutcome> => {
    if (stopping || stopped) return Promise.resolve("stale");
    markReceived(source, cursor, release);
    const mounted = options.installer.mountedUi?.();
    if (mounted !== undefined && activeRelease !== undefined && activeCursor !== undefined) {
      const order = compareProjectBrowserCursor(cursor, activeCursor);
      if (order !== null && order < 0) return Promise.resolve("stale");
      if (sameProjectBrowserCursor(cursor, activeCursor)) {
        return Promise.resolve(
          sameProjectBrowserRelease(release, activeRelease) ? "installed" : "held",
        );
      }
      beginCursor(cursor);
      const admission = reload === "document" ? "admitted" : admitEnvironment(release);
      if (admission !== "admitted") return environmentRefused(admission, cursor, release);
      if (reload !== "document" && options.navigation?.active === true) {
        // A levelled document has no root Frame; its promotion re-issues the current
        // destination's levels under B through the navigation coordinator.
        return levelledPromotion(cursor, release, eventId, follow);
      }
      if (reload === "document") {
        return Promise.resolve(
          reloadDocumentFor("release-reload", release, cursor) === false ? "held" : "stale",
        );
      }
      return uiQueue
        .enqueue({
          kind: "promotion",
          predecessorImageId: mounted.imageId,
          run: (context) =>
            uiDelivery({
              kind: "promotion",
              cursor,
              release,
              context,
              eventId,
              ...(follow === undefined ? {} : { follow }),
            }),
        })
        .then(async (outcome) => {
          if (outcome === "committed") return "installed";
          if (outcome === "terminal") return "terminal";
          if (outcome === "superseded") {
            reportUiSuperseded(release);
            return "stale";
          }
          // A refusal that started this document's replacement (reload-required, a retired mount,
          // a refused successor stage) is no held release and no retryable refusal.
          if (
            replacing !== undefined &&
            sameProjectBrowserCursor(cursor, replacing.cursor) &&
            sameProjectBrowserRelease(release, replacing.release)
          )
            return "stale";
          transition(outcome === "retained" ? "active" : "held");
          reportUiRefusal(release);
          await reportHeld(cursor, release);
          return "held";
        });
    }
    const flight = installTail.then(() =>
      install(cursor, release, source, true, undefined, undefined, reload, follow),
    );
    installTail = flight.catch(() => "held");
    return flight;
  };

  const resync = async (): Promise<void> => {
    try {
      const snapshot = await requestSnapshot();
      await enqueueInstall(snapshot.cursor, snapshot.release, "snapshot", snapshot.reload);
    } catch {
      /* reconnect remains authoritative */
    }
  };

  const consume = async (signal: AbortSignal): Promise<boolean> => {
    let response: Response;
    try {
      response = await options.transport.openEvents(lastEventId, signal);
    } catch (error) {
      // Nothing answered: the service is down, or restarting in its process.
      if (!signal.aborted) noteReachable(false);
      throw error;
    }
    const shellIdentity = response.headers.get(PROJECT_SHELL_IDENTITY_HEADER);
    if (shellReplaced(shellIdentity)) return false;
    if (!response.ok) {
      const hold = await readProjectBrowserBootHold(response);
      // Every feed answer of the gateway to a known client names its shell; a 5xx without it and
      // without a hold came from in front of the gateway (the browser runtime's service worker).
      noteReachable(hold !== undefined || shellIdentity !== null || response.status < 500);
      if (hold !== undefined) {
        noteBootHold(hold);
        throw new ProjectBootHeldError(hold);
      }
      // A restarted gateway no longer knows this client, including its installed release/cursor.
      // A fresh document rejoins the service; the reload callback may veto to preserve local input.
      if (response.status === 403 && (await response.text()) === "project-client-refused") {
        if (
          options.reloadDocument !== undefined &&
          reloadDocumentFor("client-refused", undefined) !== false
        )
          return false;
        // The document stays: a hold the gateway that knew this client answered holds no longer.
        noteBootHold(undefined);
      }
      // Only an unavailable service (5xx: down, waiting, activating) may answer differently later.
      if (response.status < 500) throw new ProjectFeedRefusedError(response.status);
    }
    if (response.ok) {
      noteReachable(true);
      noteBootHold(undefined);
    }
    // A program change event missed while disconnected is never replayed: every open mount
    // re-reads its status once the stream is connected again.
    if (response.ok) options.onFeedOpen?.();
    // A selection succession missed while disconnected is never replayed: re-read it.
    if (
      response.ok &&
      activeRelease !== undefined &&
      (attachments.basis !== null || !attachmentsKnown)
    )
      void refreshAttachments();
    for await (const event of readProjectBrowserEventStream(response, options.bounds)) {
      if (event.event === PROJECT_SHELL_EVENT_V1) {
        if (shellReplaced(ownProjectShellEventV1(JSON.parse(event.data)).identity)) return false;
        continue;
      }
      if (event.event === PROJECT_HOLD_EVENT_V1) {
        // Authoring stopped: shown at once, before a restart can close the gateway under a
        // reconnect. The page keeps its release; the stream stays open.
        noteBootHold(ownProjectBrowserBootHoldV1(JSON.parse(event.data)));
        continue;
      }
      if (event.event === PREVIEW_EVENT_V1) {
        const reason =
          event.data === '{"revision":1,"kind":"preview-changed"}'
            ? "changed"
            : event.data === '{"revision":1,"kind":"preview-invalidated"}'
              ? "invalidated"
              : undefined;
        if (reason === undefined) throw new TypeError("preview notice is invalid");
        options.onPreviewChange?.(reason);
        continue;
      }
      if (event.event === PROGRAM_EVENT_V1) {
        // Its id repeats the stream's release position; it never becomes the resume cursor.
        const program = ownProgramChangedEventV1(JSON.parse(event.data));
        if (
          program.kind === "program-question-opened" ||
          program.kind === "program-question-resolved"
        ) {
          options.onProgramQuestionChange?.(program.name);
        } else if (program.kind === "program-name-bound" || program.kind === "program-name-freed") {
          options.onProgramNameChange?.(program.name, program.kind, program.programId);
        } else if (program.kind === "program-generation-changed") {
          options.onProgramGenerationChange?.(
            Object.freeze({
              programId: program.programId,
              runId: program.runId,
              status: program.status,
            }),
          );
        } else {
          options.onProgramChange?.(program.programId, program.kind === "program-streamed");
        }
        continue;
      }
      if (event.event === PROJECT_ATTACHMENT_SELECTION_EVENT_V1) {
        // Its id repeats the stream's release position; it never becomes the resume cursor.
        const owned = ownProjectBrowserAttachmentSelectionEventV1(JSON.parse(event.data));
        if (activeRelease !== undefined) {
          let offered;
          try {
            offered = attachments.offer(owned.attachments);
          } catch {
            offered = undefined;
          }
          if (offered?.kind === "refetch") void refreshAttachments();
        }
        continue;
      }
      if (event.event !== "release")
        throw new TypeError(`project browser event ${event.event} is not allowed`);
      const payload = JSON.parse(event.data) as Record<string, unknown>;
      const owned = ownProjectBrowserReleaseEventV1({ ...payload, eventId: event.id });
      noteEnvironment(owned);
      // A release event without a selection may be the bare half of a split (its selection follows
      // as an `attachment-selection` event), so only a snapshot settles that a release has none.
      if (owned.attachments !== undefined) noteAttachments(owned.release, owned.attachments);
      // The successor message a release carried; the install uses it only if
      // this page runs its basis, else it requests as before.
      if (owned.interpreted !== undefined)
        options.transport.offerInterpretedSuccessor?.(owned.release, owned.interpreted);
      // The manifest it carried: the install reads it from there instead of requesting it.
      if (owned.revisionManifest !== undefined)
        options.transport.offerImmutableAsset?.(
          owned.release,
          owned.release.revision,
          new TextEncoder().encode(owned.revisionManifest),
        );
      const outcome = await enqueueInstall(
        owned.cursor,
        owned.release,
        "event",
        owned.reload,
        owned.eventId,
        owned.follow,
      );
      if (outcome === "installed") lastEventId = owned.eventId;
    }
    return !signal.aborted;
  };

  return Object.freeze({
    get phase() {
      return phase;
    },
    attachments,
    get activeRelease() {
      return activeRelease;
    },
    get runningRelease() {
      return revealedAttachments ?? activeRelease;
    },
    get activeCursor() {
      return activeCursor;
    },
    get lastEventId() {
      return lastEventId;
    },
    whenCursor(cursor: ProjectBrowserCursorV1, wake: (state: "installed" | "held") => void) {
      const waiter = { cursor, wake };
      cursorWaiters.add(waiter);
      // Never during this call: the caller holds no cancel yet.
      queueMicrotask(wakeCursorWaiters);
      return () => {
        cursorWaiters.delete(waiter);
      };
    },
    installSnapshot(snapshot: ProjectBrowserSnapshotV1) {
      const owned = ownProjectBrowserSnapshotV1(snapshot);
      noteEnvironment(owned);
      noteAttachments(owned.release, owned.attachments, true, owned.attachmentsPending === true);
      return enqueueInstall(owned.cursor, owned.release, "snapshot", owned.reload);
    },
    async installIssued(
      cursor: ProjectBrowserCursorV1,
      release: ProjectBrowserReleaseV1,
      prepare: () => Promise<PreparedProjectRelease>,
      gate?: ProjectBootstrapGate,
    ): Promise<ProjectBrowserInstallOutcome> {
      const owned = ownProjectBrowserSnapshotV1({ revision: 1, kind: "snapshot", cursor, release });
      if (stopping || stopped) return "stale";
      markReceived("issued", owned.cursor, owned.release);
      const flight = installTail.then(() =>
        install(owned.cursor, owned.release, "snapshot", true, prepare, gate),
      );
      installTail = flight.catch(() => "held");
      let outcome: ProjectBrowserInstallOutcome;
      try {
        outcome = await flight;
      } catch {
        outcome = "held";
      }
      const installedAt = activeCursor;
      if (outcome === "installed" && installedAt !== undefined) {
        // Join the feed strictly after the installed release: its successors replay in order.
        lastEventId = `pbe1.${installedAt.epoch}.${String(installedAt.seq)}`;
      } else if (outcome !== "blocked") {
        // The issued attempt did not install: every later exchange resolves against the active
        // release, never the attempt's (its gateway lifetime ends on its own deadline).
        options.transport.endAttempt?.();
      }
      return outcome;
    },
    async start() {
      if (stopping || stopped) throw new Error("project browser client is stopped");
      controller = new AbortController();
      // The page follows the feed until the service answers again, however long an automatic
      // restart takes; the restarted gateway refuses this client and the document reloads.
      const delayFor = options.reconnectDelay ?? projectFeedReconnectDelay;
      for (let attempt = 0; !controller.signal.aborted;) {
        const before = lastEventId;
        const { signal } = controller;
        try {
          if (!(await consume(signal)) && signal === controller.signal) return;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (signal === controller.signal) {
            // A held boot has no release to resynchronize to; only the feed reports its end.
            if (!(error instanceof ProjectBootHeldError)) await resync();
            if (error instanceof ProjectFeedRefusedError) {
              if (activeRelease === undefined) transition("disconnected");
              return;
            }
          }
        }
        if (signal !== controller.signal) {
          attempt = 0;
          continue;
        }
        attempt = lastEventId === before ? attempt + 1 : 1;
        const delay = delayFor(attempt);
        if (delay === null) {
          if (activeRelease === undefined) transition("disconnected");
          return;
        }
        if (!(await wait(delay, signal)) && signal === controller.signal) return;
      }
    },
    reopenFeed() {
      if (controller === undefined || stopping || stopped) return;
      const replaced = controller;
      controller = new AbortController();
      replaced.abort();
    },
    async refreshUi() {
      const mounted = options.installer.mountedUi?.();
      if (
        stopping ||
        stopped ||
        mounted === undefined ||
        activeRelease === undefined ||
        activeCursor === undefined
      )
        return;
      // Re-render the current destination's server levels in place (same addresses, newer versions).
      if (options.navigation?.refresh() === true) return;
      const cursor = activeCursor;
      const release = activeRelease;
      const outcome = await uiQueue.enqueue({
        kind: "refresh",
        imageId: mounted.imageId,
        snapshot: ++nextRefreshSnapshot,
        run: (context) =>
          uiDelivery({
            kind: "refresh",
            cursor,
            release,
            context,
          }),
      });
      if (outcome === "refused") reportUiRefusal(release);
      if (outcome === "superseded") reportUiSuperseded(release);
    },
    haltUi() {
      options.transport.haltUiOperations?.();
      options.fence.setFenced(true);
      transition("terminal");
    },
    noteApplicationStopped(
      fault: "user" | "system",
      posted: Promise<unknown> | undefined,
      preview = false,
    ) {
      stopPreview = preview;
      if (fault !== "system") return;
      if (committingRelease) {
        heldStop = Object.freeze({ posted });
        return;
      }
      if (activeRelease === undefined || activeCursor === undefined) return;
      void reloadStopped(activeRelease, activeCursor, { posted });
    },
    stop() {
      if (stopFlight !== undefined) return stopFlight;
      stopping = true;
      longFrames?.stop();
      clearTimeout(replacingTimer);
      pendingReport?.();
      clearTimeout(requalifyTimer);
      stopRequested();
      options.navigation?.dispose();
      options.fence.setFenced(true);
      controller?.abort();
      const drained = uiQueue.drainForNavigation();
      stopFlight = Promise.all([installTail, drained]).then(async () => {
        if (!uiQueue.terminal) await options.transport.retireUiMount?.().catch(() => undefined);
        stopped = true;
        transition("stopped");
      });
      return stopFlight;
    },
  });
}

/**
 * Fences the application mount with `inert`. Making an ancestor inert blurs the element focused
 * inside it, so the fence records that element (and its text selection) when it closes and, when
 * it reopens, refocuses it if it is still mounted and nothing else took focus meanwhile. A source
 * reveal that keeps the DOM therefore keeps focus too.
 */
export function elementProjectDocumentFence(mount: HTMLElement): ProjectDocumentFence {
  let fencedNow = false;
  let restoreFocus: (() => void) | undefined;
  let releaseInert: (() => void) | undefined;
  let bootstrapInert = true;
  return Object.freeze({
    setFenced(fenced: boolean): void {
      if (fenced && !fencedNow) restoreFocus = captureMountFocus(mount);
      fencedNow = fenced;
      if (fenced) releaseInert ??= acquireElementInertV1(mount);
      else {
        if (bootstrapInert) {
          releaseBootstrapElementInertV1(mount);
          bootstrapInert = false;
        }
        releaseInert?.();
        releaseInert = undefined;
      }
      if (!fenced) {
        const restore = restoreFocus;
        restoreFocus = undefined;
        if (!mount.hasAttribute("inert")) restore?.();
      }
    },
  });
}

function captureMountFocus(mount: HTMLElement): (() => void) | undefined {
  const document = mount.ownerDocument;
  const active = document.activeElement as HTMLElement | null;
  if (
    active === null ||
    active === mount ||
    !mount.contains(active) ||
    typeof active.focus !== "function"
  )
    return undefined;
  let text: { start: number; end: number; direction: "forward" | "backward" | "none" } | undefined;
  const field = active as Partial<HTMLInputElement>;
  try {
    if (typeof field.selectionStart === "number" && typeof field.selectionEnd === "number") {
      text = {
        start: field.selectionStart,
        end: field.selectionEnd,
        direction: field.selectionDirection ?? "none",
      };
    }
  } catch {
    /* an input type without a text selection */
  }
  const selection = document.getSelection();
  const ranges =
    text === undefined &&
    selection !== null &&
    selection.rangeCount > 0 &&
    active.contains(selection.getRangeAt(0).commonAncestorContainer)
      ? Array.from({ length: selection.rangeCount }, (_, index) =>
          selection.getRangeAt(index).cloneRange(),
        )
      : [];
  return () => {
    const current = document.activeElement;
    if (
      !active.isConnected ||
      !mount.contains(active) ||
      (current !== null && current !== document.body && current !== active)
    )
      return;
    if (current !== active) active.focus({ preventScroll: true });
    if (document.activeElement !== active) return;
    try {
      if (text !== undefined) field.setSelectionRange!(text.start, text.end, text.direction);
      else if (ranges.length > 0 && selection !== null) {
        selection.removeAllRanges();
        for (const range of ranges) selection.addRange(range);
      }
    } catch {
      /* the field changed type or its value shrank */
    }
  };
}

/** The pre-render failure document: it installs nothing and only waits for a newer promotion. */
export interface ProjectBootstrapFailureFollower {
  readonly kind: "bootstrap-failure";
  /** Settles `"reloading"` after `reload()` was called, `"stopped"` after {@link stop}. */
  readonly done: Promise<"reloading" | "stopped">;
  stop(): void;
}

/** The default {@link createProjectBrowserClient} `requalificationRetry`: three retries, then drop. */
function requalificationRetry(attempt: number): number | null {
  return attempt < 3 ? 500 * 4 ** attempt : null;
}

/** Feed reconnect backoff for every project page: doubling from 250 ms, capped at 4 s, never giving up. */
export const projectFeedReconnectDelay = (attempt: number): number =>
  Math.min(250 * 2 ** (Math.max(attempt, 1) - 1), 4_000);

/**
 * Follow the release feed from the failed attempt's cursor and reload on the first release
 * promoted after it. No installer exists, so no authored or release module is ever
 * imported. A cursor of another epoch is newer by definition (the gateway restarted its feed).
 * Reconnects never give up: the page has nothing else to do.
 */
export function followProjectBootstrapFailure(options: {
  readonly transport: Pick<ProjectBrowserTransport, "openEvents">;
  readonly cursor: ProjectBrowserCursorV1;
  readonly bounds: Parameters<typeof readProjectBrowserEventStream>[1];
  readonly reload: () => boolean | void;
  readonly reconnectDelay?: (attempt: number) => number;
  /** The document's shell identity; a different served one reloads like a newer release. */
  readonly shellIdentity?: string;
}): ProjectBootstrapFailureFollower {
  const controller = new AbortController();
  const lastEventId = `pbe1.${options.cursor.epoch}.${String(options.cursor.seq)}`;
  const delayFor = options.reconnectDelay ?? projectFeedReconnectDelay;
  const otherShell = (identity: string | null): boolean =>
    identity !== null && options.shellIdentity !== undefined && identity !== options.shellIdentity;
  const reload = (): boolean => {
    workMark("browser.reload-chosen", { reason: "bootstrap-failure-follow" });
    if (options.reload() === false) return false;
    controller.abort();
    return true;
  };
  const follow = async (): Promise<"reloading" | "stopped"> => {
    for (let attempt = 1; !controller.signal.aborted; attempt += 1) {
      try {
        const response = await options.transport.openEvents(lastEventId, controller.signal);
        // The gateway no longer knows this client (it reset), or serves another shell: only a
        // fresh document can recover.
        if (
          (response.status === 403 && (await response.text()) === "project-client-refused") ||
          otherShell(response.headers.get(PROJECT_SHELL_IDENTITY_HEADER))
        ) {
          if (reload()) return "reloading";
          throw new Error("document reload is waiting for preserved input");
        }
        for await (const event of readProjectBrowserEventStream(response, options.bounds)) {
          if (event.event === PROJECT_SHELL_EVENT_V1) {
            if (!otherShell(ownProjectShellEventV1(JSON.parse(event.data)).identity)) continue;
            if (reload()) return "reloading";
            break;
          }
          // A failure page mounts no program and waits through a hold.
          if (
            event.event === PROGRAM_EVENT_V1 ||
            event.event === PREVIEW_EVENT_V1 ||
            event.event === PROJECT_HOLD_EVENT_V1
          )
            continue;
          if (event.event !== "release")
            throw new TypeError(`project browser event ${event.event} is not allowed`);
          const payload = JSON.parse(event.data) as Record<string, unknown>;
          const owned = ownProjectBrowserReleaseEventV1({ ...payload, eventId: event.id });
          const order = compareProjectBrowserCursor(owned.cursor, options.cursor);
          if (order === null || order > 0) {
            if (reload()) return "reloading";
            break;
          }
          attempt = 0;
        }
      } catch {
        // Reconnect below; a malformed or refused feed never installs anything.
      }
      if (!(await wait(delayFor(Math.max(attempt, 1)), controller.signal))) break;
    }
    return "stopped";
  };
  return Object.freeze({
    kind: "bootstrap-failure" as const,
    done: follow(),
    stop() {
      controller.abort();
    },
  });
}

/**
 * Tab-scoped carry of the client id of a document that reported `reloading`. The replacement
 * document reads and removes it once and names that id in its first `installed` report.
 */
export const PROJECT_BROWSER_RELOADED_FROM_KEY = "karst.project-browser.reloaded-from.v2";

/** How long a stop's reload waits for its report's post. */
const STOP_REPORT_WAIT_MS = 2_000;
/** The release this tab last reloaded into after its application stopped. */
const STOP_RELOAD_KEY = "karst:stop-reload";

/**
 * This tab's record of reloads after a stopped application: one per release. The key is the tab's,
 * so all its documents share it (a nested frame's too): after one stop reload into a release, a
 * stop in any of them on that release keeps its notice.
 */
export interface ProjectStopReloads {
  /** False when this tab already reloaded into `versionId` after a stop, or cannot record it. */
  allowed(versionId: string): boolean;
  /** Record a reload into `versionId`; false when it cannot be recorded (then no reload). */
  record(versionId: string): boolean;
}

/** The tab-scoped record in `storage`; without storage there is no loop guard, so no reload. */
export function projectStopReloads(
  storage: Pick<Storage, "getItem" | "setItem">,
): ProjectStopReloads {
  return Object.freeze({
    allowed(versionId: string) {
      try {
        return storage.getItem(STOP_RELOAD_KEY) !== versionId;
      } catch {
        return false;
      }
    },
    record(versionId: string) {
      try {
        storage.setItem(STOP_RELOAD_KEY, versionId);
        return true;
      } catch {
        return false;
      }
    },
  });
}

function takeReloadedFrom(view: Window): ProjectBrowserReloadCarryV1 | undefined {
  try {
    const carried = view.sessionStorage.getItem(PROJECT_BROWSER_RELOADED_FROM_KEY);
    if (carried === null) return undefined;
    view.sessionStorage.removeItem(PROJECT_BROWSER_RELOADED_FROM_KEY);
    const record = JSON.parse(carried) as Record<string, unknown>;
    if (
      Object.keys(record).length !== 3 ||
      typeof record.projectId !== "string" ||
      !record.projectId.startsWith("npr2_b3:") ||
      typeof record.versionId !== "string" ||
      !record.versionId.startsWith("b3:")
    )
      return undefined;
    return Object.freeze({
      clientId: ownProjectBrowserClientIdV1(record.clientId),
      projectId: record.projectId as ProjectBrowserReleaseV1["projectId"],
      versionId: record.versionId as ProjectBrowserReleaseV1["versionId"],
    });
  } catch {
    return undefined;
  }
}

/** Show a coded diagnostic beside the mount (the page's one notice element). */
function showProjectNotice(
  document: Document,
  mount: HTMLElement,
  diagnostic: Pick<ClientRevisionBootDiagnostic, "code" | "message" | "params">,
  terminalRefusal = false,
): void {
  const notice = projectNoticeElement(document, mount);
  endUnreachableNotice(notice);
  if (notice.hasAttribute(PROJECT_BOOT_HOLD_NOTICE_ATTRIBUTE)) {
    notice.removeAttribute(PROJECT_BOOT_HOLD_NOTICE_ATTRIBUTE);
    notice.setAttribute("role", "status");
  }
  if (terminalRefusal) notice.setAttribute(PROJECT_REFUSAL_NOTICE_ATTRIBUTE, "");
  writeProjectNotice(
    notice,
    `${diagnostic.code}: ${diagnostic.message} ${JSON.stringify(diagnostic.params)}`,
  );
}

/** The notice an unreachable notice covers, restored when the service answers again. */
const coveredNotices = new WeakMap<Element, { readonly text: string; readonly role: string }>();

/** A notice written over the unreachable one ends it: what it covered is superseded too. */
function endUnreachableNotice(notice: Element): void {
  notice.removeAttribute(PROJECT_UNREACHABLE_NOTICE_ATTRIBUTE);
  coveredNotices.delete(notice);
}

/**
 * Say the service does not answer the feed. A terminal refusal stays the page's primary notice, so
 * it is not covered. A hold keeps its text, followed by this wording: the hold's gateway may never
 * return. Any other notice is covered, until the service answers.
 */
function showUnreachableNotice(document: Document, mount: HTMLElement): void {
  const shown = document.querySelector("output[data-project-diagnostic]");
  if (
    shown?.hasAttribute(PROJECT_REFUSAL_NOTICE_ATTRIBUTE) === true ||
    shown?.hasAttribute(PROJECT_UNREACHABLE_NOTICE_ATTRIBUTE) === true
  )
    return;
  const notice = projectNoticeElement(document, mount);
  const text = notice.textContent ?? "";
  if (shown !== null)
    coveredNotices.set(notice, { text, role: notice.getAttribute("role") ?? "status" });
  notice.setAttribute(PROJECT_UNREACHABLE_NOTICE_ATTRIBUTE, "");
  notice.setAttribute("role", "alert");
  writeProjectNotice(
    notice,
    notice.hasAttribute(PROJECT_BOOT_HOLD_NOTICE_ATTRIBUTE)
      ? `${text} ${PROJECT_UNREACHABLE_NOTICE_TEXT}`
      : PROJECT_UNREACHABLE_NOTICE_TEXT,
  );
}

/** Remove the unreachable notice, or give back the notice it covered. */
function clearUnreachableNotice(document: Document): void {
  const notice = document.querySelector(
    `output[data-project-diagnostic][${PROJECT_UNREACHABLE_NOTICE_ATTRIBUTE}]`,
  );
  if (notice === null) return;
  const covered = coveredNotices.get(notice);
  endUnreachableNotice(notice);
  if (covered === undefined) {
    notice.remove();
    return;
  }
  notice.setAttribute("role", covered.role);
  writeProjectNotice(notice, covered.text);
}

/**
 * Show a boot hold in the page's notice: code, fault, stage, message and typed repair. The
 * attribute carries the fault, so the page and its tests can tell a failed start (`system`) from
 * one waiting for a code repair (`user`).
 */
function showBootHoldNotice(
  document: Document,
  mount: HTMLElement,
  hold: ProjectBrowserBootHoldV1,
): void {
  const notice = projectNoticeElement(document, mount);
  endUnreachableNotice(notice);
  const { code, fault, message, repair } = hold.diagnostic;
  notice.setAttribute(PROJECT_BOOT_HOLD_NOTICE_ATTRIBUTE, fault);
  notice.setAttribute("role", "alert");
  writeProjectNotice(
    notice,
    `${code} (${fault} fault, held at ${hold.stage}): ${message}` +
      (repair === undefined ? "" : ` Repair: ${repair.id} ${JSON.stringify(repair.params)}`),
  );
}

/** Remove a boot-hold notice once the feed opens; any other notice stays. */
function clearBootHoldNotice(document: Document): void {
  document
    .querySelector(`output[data-project-diagnostic][${PROJECT_BOOT_HOLD_NOTICE_ATTRIBUTE}]`)
    ?.remove();
}

/** Report a document-level diagnostic against the current release. Best effort. */
async function reportDocumentDiagnostic(
  transport: ProjectBrowserTransport,
  diagnostic: ClientRevisionBootDiagnostic,
): Promise<void> {
  try {
    const snapshot = await transport.requestSnapshot();
    await transport.postDiagnostic?.(snapshot.release, diagnostic);
  } catch {
    /* the notice on the page remains */
  }
}

export interface ProjectBrowserDocumentOptions {
  /**
   * Recovery seam: every failed server fragment the browser recovered at its native boundary
   * is observed once, after the hydrated release committed. `reportRecovery` replaces the default
   * reporter, which posts one `bootstrap-recovery` report per confirmed fragment.
   */
  readonly observeRecovery?: (observation: ProjectHydrationRecoveryObservation) => void;
  readonly reportRecovery?: ProjectHydrationRecoveryReporter;
  /** Loads the standalone Helm module; defaults to a dynamic import. */
  readonly loadStandaloneHelm?: StandaloneHelmLoader;
  /** Current history presenter, independent of the retained application's Helm. */
  readonly loadHistoryPanel?: StandaloneHelmLoader;
  /** Current settings presenter, independent of the retained application's Helm. */
  readonly loadSettingsPanel?: StandaloneHelmLoader;
  /** How long a started reload is presumed in flight; defaults to `PROJECT_RELOAD_SETTLE_MS`. */
  readonly reloadSettleMs?: number;
  /** Loads the program runtime module; defaults to a dynamic import. */
  readonly loadProgramRuntime?: StandaloneHelmLoader;
  /** The feed's and query refresh's stream fetch; defaults to the transport's stream mux. */
  readonly streamFetch?: StreamMux["fetch"];
}

/**
 * The hydrated installation of an accepted SSR shell.
 *
 * Before native `hydrate` can run: the terminal guard (it holds unsettled fragments of a refused
 * or incomplete document) and the navigation guard. The root commits un-fenced as soon as
 * its pass succeeded; `installed` confirmation, the feed and recovery reports wait for an accepted
 * terminal and the end of hydration. A refused or incomplete bootstrap shows its code without an
 * overlay, reports once (the gateway itself reports a refusal), never installs a successor
 * and only follows the feed to reload on a newer promotion; its navigations stay document
 * navigations.
 */
async function installHydratedIssued(
  input: Readonly<{
    document: Document;
    view: Window;
    mount: HTMLElement;
    parsed: ParsedProjectBootstrapShell;
    grant: BootstrapShellGrantV1;
    transport: ProjectBrowserTransport;
    installer: TransactionalProjectReleaseInstaller;
    client: ProjectBrowserClient;
    reloadCurrent: () => void;
    /** The document's shell identity, for the failure follower. */
    shellIdentity: string | undefined;
    /** Called once with the bootstrap decision: `true` once accepted, `false` when it never will be. */
    decided: (accepted: boolean) => void;
    documentOptions: ProjectBrowserDocumentOptions;
    /** Streams supported route changes once the bootstrap installed; everything else stays a document. */
    navigation: ProjectUiNavigation;
    /** Receives the guard so the navigation coordinator can take its document path. */
    guarded: (guard: DocumentNavigationGuard) => void;
  }>,
): Promise<void> {
  const { document, view, mount, parsed, grant, transport, installer, client, navigation } = input;
  const guard = installTerminalGuard(document, grant);
  // Bootstrap without its terminal witness, or a non-streamable destination, keeps the document
  // path; after the bootstrap installed, levelled destinations stream natively.
  const releaseNavigation = guardDocumentNavigation(view, {
    lifetime: "document",
    hostPaths: parsed.bootstrap.karstbox !== undefined,
    onBeforeNavigation: () => installer.beforeDocumentNavigation?.(),
    onBeforeReload: () => installer.beforeDocumentReload?.(),
    streamed: (target) => navigation.streamable(target),
    passHistoryWrite: () => navigation.writingHistory,
  });
  input.guarded(releaseNavigation);
  // Server operations wait for this document's bootstrap decision and never run for a refused or
  // incomplete one: decided once, below, where the page's course is fixed.
  let closeOrOpen!: (closed: ClientRevisionBootDiagnostic | null) => void;
  transport.holdOperations?.(
    new Promise((resolve) => {
      closeOrOpen = resolve;
    }),
  );
  const decideOperations = (closed: ClientRevisionBootDiagnostic | null): void => {
    closeOrOpen(closed);
    input.decided(closed === null);
  };
  let settleHydrated!: (outcome: ClientHydrationOutcomeV1 | undefined) => void;
  /** The adoption's own report; stays pending when an accepted document installed some other way. */
  let hydratedOutcome: ClientHydrationOutcomeV1 | undefined;
  const hydrated = new Promise<ClientHydrationOutcomeV1 | undefined>((resolve) => {
    settleHydrated = (outcome) => {
      hydratedOutcome = outcome;
      resolve(outcome);
    };
  });
  const terminal = guard.outcome.then((outcome) => outcome.kind === "accepted");
  const gate: ProjectBootstrapGate = Object.freeze({
    terminal,
    // A late mismatch after the root committed classifies the bootstrap incomplete.
    completion: terminal.then(async (accepted) => {
      if (!accepted) return false;
      const outcome = await hydrated;
      return outcome === undefined || outcome.ok;
    }),
  });
  const prepareHydrated = installer.prepareHydrated?.bind(installer);
  const adoption: ProjectReleaseAdoption | undefined =
    parsed.ssrRoot === null
      ? undefined
      : Object.freeze({
          root: parsed.ssrRoot,
          stylesheet: parsed.releaseStylesheet,
          // The document's server observation evidence names the grant's attempt, release and cursor.
          hydration: Object.freeze({
            ...grant.hydration,
            observation: Object.freeze({
              attempt: grant.attemptId,
              versionId: grant.release.versionId,
              cursor: grant.cursor,
            }),
          }),
          release: grant.release,
          uiPlanDigest: grant.uiPlanDigest,
          releaseImageId: grant.releaseImageId,
          routeId: grant.route.routeId,
          rootMounted: () => guard.rootMounted(),
          renderFresh: () => terminal,
          onHydrated: (outcome: ClientHydrationOutcomeV1 | undefined) => settleHydrated(outcome),
        });
  const prepare = async (): Promise<PreparedProjectRelease> => {
    try {
      if (prepareHydrated === undefined || adoption === undefined) {
        throw new TypeError("the release installer cannot hydrate the server-rendered root");
      }
      return await prepareHydrated(grant.release, adoption, grant.cursor);
    } catch (error) {
      guard.abandon();
      if (error instanceof Error && error.name === "ProjectBootstrapReleaseMismatch") {
        const diagnostic = bootstrapNotAcceptedDiagnostic("release-mismatch");
        showProjectNotice(document, mount, diagnostic);
        void transport.postDiagnostic?.(grant.release, diagnostic).catch(() => undefined);
      } else if (error instanceof Error && error.name === "ProjectUiDocumentShapeRefusal") {
        // A levelled route in a single-root document, or the reverse, is never hydrated.
        const diagnostic = (error as Error & { readonly diagnostic: ClientRevisionBootDiagnostic })
          .diagnostic;
        showProjectNotice(document, mount, diagnostic);
        void transport.postDiagnostic?.(grant.release, diagnostic).catch(() => undefined);
      }
      // A root that was never adopted must not stay beside an accepted document's fallback render.
      if (await terminal) discardServerRenderedRoot(parsed);
      throw error;
    }
  };
  const outcome = await client.installIssued(grant.cursor, grant.release, prepare, gate);
  if (outcome === "stale") {
    decideOperations(null);
    return;
  }
  guard.abandon();
  const final: BootstrapTerminalOutcome = await guard.outcome;
  if (outcome === "installed") {
    if (installer.serverOwnedDocument?.() !== true) releaseNavigation();
    else
      navigation.enable(
        Object.freeze({
          url: Object.freeze({ pathname: grant.route.pathname, search: grant.route.search }),
          releaseImageId: grant.releaseImageId,
          versionId: grant.release.versionId,
        }),
      );
    const complete = hydratedOutcome;
    if (complete?.ok === true && final.kind === "accepted") {
      const observation: ProjectHydrationRecoveryObservation = Object.freeze({
        attemptId: grant.attemptId,
        release: grant.release,
        witnessFailedBoundaries: final.witness.failedBoundaries,
        failedBoundaries: complete.failedBoundaries,
        recovered: (boundary: string) => complete.recovered(boundary),
      });
      input.documentOptions.observeRecovery?.(observation);
      const reporter = input.documentOptions.reportRecovery ?? transportRecoveryReporter(transport);
      if (reporter !== undefined) observeHydrationRecovery(observation, reporter);
    }
    decideOperations(null);
    void client.start();
    return;
  }
  if (
    outcome !== "blocked" &&
    final.kind === "accepted" &&
    installer.serverOwnedDocument?.() !== true
  ) {
    // An accepted document whose hydrated installation did not install: the client-render fallback.
    if (installer.serverOwnedDocument?.() !== true) releaseNavigation();
    decideOperations(null);
    void client.start();
    return;
  }
  if (final.kind === "refused") {
    const refusal = final.refusal.diagnostic;
    decideOperations(
      Object.freeze({
        code: refusal.code,
        fault: refusal.fault,
        repairId: refusal.repairId,
        params: refusal.params,
        message: "this document's bootstrap was refused",
      }),
    );
    showProjectNotice(
      document,
      mount,
      {
        ...refusal,
        message: "the server refused part of this document; its pending sections stay unrendered",
      },
      true,
    );
  } else if (final.kind === "incomplete") {
    const diagnostic = bootstrapIncompleteDiagnostic(final.reason);
    decideOperations(diagnostic);
    showProjectNotice(document, mount, diagnostic);
    void transport.postDiagnostic?.(grant.release, diagnostic).catch(() => undefined);
  } else if (
    final.kind === "accepted" &&
    installer.serverOwnedDocument?.() === true &&
    outcome !== "blocked"
  ) {
    // An island document has no client-owned root to render fresh. Keep it fenced and
    // reload only after a newer host-selected promotion.
    const diagnostic = Object.freeze({
      code: "KST_HYDRATION_FAILED",
      fault: "system" as const,
      repairId: "report-system-fault",
      params: Object.freeze({ reason: "no-hydration-document", renderId: "t" }),
      message: "KST_HYDRATION_FAILED: the admitted UI islands did not claim the server Frame",
    });
    decideOperations(diagnostic);
    showProjectNotice(document, mount, diagnostic);
  } else {
    // An accepted terminal with a late mismatch, reported by the installer (KST_HYDRATION_FAILED).
    decideOperations(
      hydratedOutcome?.ok === false
        ? hydratedOutcome.diagnostic
        : bootstrapIncompleteDiagnostic("witness-invalid"),
    );
  }
  followProjectBootstrapFailure({
    transport,
    cursor: grant.cursor,
    bounds: input.parsed.bootstrap.bounds,
    reload: input.reloadCurrent,
    ...(input.shellIdentity === undefined ? {} : { shellIdentity: input.shellIdentity }),
  });
}

/**
 * Start the document. It first applies the app's color mode (`project-color-mode.ts`), then waits
 * until the server-rendered root is parsed (the shell module is
 * `async` and may run while the document still streams). An SSR shell is admitted
 * (`acceptBootstrapShell`) before any revision fetch or authored import; the issued release then
 * installs first — hydrating an accepted root once — and the feed resumes strictly after it. Every
 * attempt-scoped exchange echoes the attempt until that release is confirmed installed; a coded
 * 410 reloads the current release.
 *
 * The standalone Helm follows the client: it shows while no application is mounted (except while
 * a release installs, whose embedded panel replaces it), while the mounted application carries
 * no embedded panel (an SSR project), on a failure page, and when the document cannot start at
 * all. In a karstbox editor it first waits for the first delivery mark or the frame's showing.
 */
export async function startProjectBrowserDocument(
  document: Document,
  installerFactory: ProjectReleaseInstallerFactory,
  documentOptions: ProjectBrowserDocumentOptions = {},
): Promise<ProjectBrowserClient | ProjectBootstrapFailureFollower> {
  // A Karst key link's key leaves the address before any application module can read it; Helm's
  // chat panel adds it (`takeLinkedKarstKey`).
  const page = document.defaultView;
  if (page !== null) followKarstKeyLinks(page);
  startProjectColorMode(document);
  const helm = createStandaloneHelm(document, documentOptions.loadStandaloneHelm);
  let chromeStarted = false;
  const startChrome = (): void => {
    if (chromeStarted) return;
    chromeStarted = true;
    createProjectHelmChrome(document, documentOptions.loadStandaloneHelm);
  };
  let history: HistoryPanelMount | undefined;
  let settings: SettingsPanelMount | undefined;
  try {
    await awaitShellParsed(document);
    const parsed = readProjectBootstrapShell(document);
    const bootstrap = parsed.bootstrap;
    // The panels read the client id here once the bootstrap script is gone.
    document.documentElement.setAttribute(
      PROJECT_BROWSER_CLIENT_ATTRIBUTE,
      bootstrap.browserClientId,
    );
    if (bootstrap.karstbox !== undefined) {
      document.documentElement.setAttribute(
        PROJECT_KARSTBOX_ATTRIBUTE,
        bootstrap.karstbox.pageOrigin,
      );
      document.documentElement.setAttribute(
        "data-karstbox-client",
        bootstrap.karstbox.browserClientId,
      );
      // The first color-mode apply ran before the origin was known.
      relayFavicon(document);
    }
    // Before any release installs, so every partial preview lease of this document sees it.
    if (bootstrap.partialPreviewFence === true) enablePartialPreviewFenceV1(document);
    // The dock's host, before any lease: a registration made under a fence waits for its next sync.
    const dockHost = document.querySelector(`body > [${HELM_DOCK_ATTRIBUTE}]`);
    if (dockHost !== null) exemptShellElementV1(dockHost);
    if (bootstrap.helmWithheld === true) {
      document.documentElement.setAttribute(PROJECT_BROWSER_HELM_WITHHELD_ATTRIBUTE, "");
    }
    startChrome();
    history = createProjectHistory(
      document,
      documentOptions.loadHistoryPanel ?? documentOptions.loadStandaloneHelm,
    );
    settings = createProjectSettings(
      document,
      documentOptions.loadSettingsPanel ?? documentOptions.loadStandaloneHelm,
    );
    const mount = document.querySelector<HTMLElement>(PROJECT_APPLICATION_MOUNT_SELECTOR);
    if (mount === null) throw new TypeError("project browser application mount is missing");
    const view = document.defaultView;
    if (view === null || typeof view.fetch !== "function") {
      throw new TypeError("project browser document requires a fetch capability");
    }
    const publicEnvironment = installPublicEnvironment(view, bootstrap);
    const shell = acceptBootstrapShell(parsed);
    const selection = bootstrap.selection;
    // Read before any application code runs; authored head markup follows this element.
    const shellIdentity =
      document
        .querySelector(`meta[name="${PROJECT_SHELL_IDENTITY_META_NAME}"]`)
        ?.getAttribute("content") ?? undefined;
    const reloadCurrent = createPreservedProjectReload(
      document,
      {
        prepareReload() {
          const historyReady = history!.prepareReload();
          const settingsReady = settings!.prepareReload();
          return historyReady && settingsReady;
        },
      },
      () => view.location.reload(),
    );
    const followFailure = (cursor: ProjectBrowserCursorV1): ProjectBootstrapFailureFollower => {
      history?.setInstalled({ phase: "failed", versionId: null });
      markFirstDelivery(document, "refused");
      const follower = followProjectBootstrapFailure({
        transport,
        cursor,
        bounds: bootstrap.bounds,
        reload: reloadCurrent,
        ...(shellIdentity === undefined ? {} : { shellIdentity }),
      });
      return Object.freeze({
        ...follower,
        stop() {
          history?.dispose();
          settings?.dispose();
          follower.stop();
        },
      });
    };
    // For a streamed document, an attempt-scoped exchange the gateway refuses (410) reloads the
    // current release only once its bootstrap was accepted. A refused or incomplete document keeps
    // its typed input and reloads on the next promotion instead; the gateway ends such an attempt
    // itself, so its later exchanges can be refused before the page has read its terminal.
    let decided!: (accepted: boolean) => void;
    const bootstrapAccepted = new Promise<boolean>((resolve) => {
      decided = resolve;
    });
    const attemptRefused = (): void => {
      if (shell?.kind !== "hydrating") {
        reloadCurrent();
        return;
      }
      void bootstrapAccepted.then((accepted) => {
        if (accepted) reloadCurrent();
      });
    };
    const issued =
      shell?.kind === "hydrating"
        ? {
            attemptId: shell.grant.attemptId,
            cursor: shell.grant.cursor,
            release: shell.grant.release,
          }
        : selection?.kind === "csr-exact"
          ? { attemptId: selection.attemptId, cursor: selection.cursor, release: selection.release }
          : undefined;
    const uiQueue = createProjectUiDeliveryQueue();
    let client: ProjectBrowserClient | undefined;
    // Read before any application code runs; authored head markup follows this element.
    const programRuntimePath =
      document
        .querySelector(`meta[name="${PROGRAM_RUNTIME_META_NAME}"]`)
        ?.getAttribute("content") ?? "";
    let documentPath: DocumentNavigationGuard | undefined;
    const gateNavigation = (): void => {
      transport.closeUiOperationsForNavigation?.();
    };
    /** Every library this document imported; a boot that failed holds no query to refetch. */
    const routerQueryRefreshes = new Set<() => void>();
    const transport = createProjectBrowserTransport({
      bootstrap,
      fetch: view.fetch.bind(view),
      ...(documentOptions.streamFetch === undefined
        ? {}
        : { streamFetch: documentOptions.streamFetch }),
      reloadDocument: reloadCurrent,
      onDurableHostAction: () => {
        void client?.refreshUi?.();
      },
      onUiUserChanged: reloadCurrent,
      onPageUserChanged: () => {
        // Outside the response's caller, whose answer does not depend on the refetch.
        queueMicrotask(() => {
          for (const refresh of routerQueryRefreshes) refresh();
          client?.reopenFeed();
        });
      },
      onPageUserPresent: resumeHelmPageChannel,
      pagePath: () => view.location.pathname,
      ...(documentOptions.reloadSettleMs === undefined
        ? {}
        : { reloadSettleMs: documentOptions.reloadSettleMs }),
      ...(issued === undefined
        ? {}
        : { attempt: { attemptId: issued.attemptId, onRefused: attemptRefused } }),
    });
    // The page's conversation channel sends its events through the same carrier. Only the
    // document's transport installs it, on the document's own window.
    (view as { [PAGE_STREAM_FETCH]?: PageStreamFetch })[PAGE_STREAM_FETCH] = transport.streamFetch;
    if (bootstrap.userTag !== undefined) watchPageUser(view, () => transport.checkPageUser?.());
    // The app's own writes (an HTTP handler's fetch) carry the partial preview mark too.
    markPartialPreviewWritesV1(view);
    if (selection?.kind === "failure") {
      // A pre-render failure is decided before any installer exists, so the failure page never loads release code.
      helm.setApplicationMounted(false);
      return followFailure(selection.failure.cursor);
    }
    // The program host. The served library receives it when imported
    // (`onLibrary`), before the application renders a `Program` mount. A failure document
    // installs no release and mounts no program.
    const programStyles = createProgramStyleRegistry({
      report: (diagnostic) => {
        // Raised inside a reveal too: name the release the page runs, which the host serves.
        const release = client?.runningRelease;
        if (release !== undefined)
          void transport.postDiagnostic?.(release, diagnostic).catch(() => undefined);
      },
    });
    const generation = transport.programGenerationGateway?.();
    const programs = createProgramController({
      styles: programStyles,
      questions: createQuestionChannel({
        fetch: view.fetch.bind(view),
        clientId: () => bootstrap.browserClientId,
      }),
      gateway: transport.programGateway(() => client?.activeRelease),
      ...(generation === undefined ? {} : { generation }),
      loadRuntime: async () => {
        if (!isProjectShellJavascriptPath(programRuntimePath)) {
          throw new TypeError("this document names no program runtime module");
        }
        const load = documentOptions.loadProgramRuntime ?? loadProjectShellJavascript;
        return (await load(programRuntimePath)) as ProgramRuntimeModule;
      },
    });
    view.addEventListener("pagehide", () => {
      programs.releaseAll();
    });
    // Attached programs follow the page's selection. The
    // program runtime loads for them only once a selection with entries is installed.
    const attachmentActivation = createAttachmentActivationController({
      styles: programStyles,
      gateway: transport.programGateway(() => client?.activeRelease),
      loadRuntime: async () => {
        if (!isProjectShellJavascriptPath(programRuntimePath)) {
          throw new TypeError("this document names no program runtime module");
        }
        const load = documentOptions.loadProgramRuntime ?? loadProjectShellJavascript;
        return (await load(programRuntimePath)) as Partial<AttachmentRuntimeModule>;
      },
      report: (diagnostic) => {
        const release = client?.runningRelease;
        if (release === undefined || transport.postDiagnostic === undefined) return;
        const params =
          "params" in diagnostic ? diagnostic.params : (diagnostic.repair.params ?? {});
        void transport
          .postDiagnostic(
            release,
            Object.freeze({
              code: diagnostic.code,
              fault: diagnostic.fault,
              message: diagnostic.message ?? diagnostic.code,
              // A notice names no repair (KST_ATTACHED_PROGRAM_CONTINUITY_LOST): the transport then sends none.
              repairId:
                "repairId" in diagnostic ? (diagnostic.repairId ?? "") : diagnostic.repair.id,
              params: Object.freeze(
                Object.fromEntries(
                  Object.entries(params).filter(
                    ([, value]) =>
                      typeof value === "string" ||
                      typeof value === "number" ||
                      typeof value === "boolean" ||
                      (Array.isArray(value) && value.every((item) => typeof item === "string")),
                  ),
                ),
              ) as ClientRevisionBootDiagnostic["params"],
            }),
          )
          .catch(() => undefined);
      },
    });
    view.addEventListener("pagehide", () => {
      attachmentActivation.releaseAll();
    });
    // The host aggregates each page's latest status per program for the product agent. With auth
    // enabled the route needs a signed-in user, so a signed-out page does not post.
    const postAttachmentStatus = transport.postAttachmentStatus?.bind(transport);
    if (postAttachmentStatus !== undefined && bootstrap.userTag !== PROJECT_SIGNED_OUT_USER_TAG) {
      startAttachmentStatusReportsV1({
        subscribe: (listener) => attachmentActivation.subscribe(listener),
        status: () => attachmentActivation.status(),
        post: postAttachmentStatus,
      });
    }
    // Helm workspace re-reads its program list on these document events.
    const announceProgram = (detail: Readonly<Record<string, string>>): void => {
      try {
        document.dispatchEvent(
          new (view as unknown as { CustomEvent: typeof CustomEvent }).CustomEvent(
            PROGRAM_DOCUMENT_EVENT,
            { detail: Object.freeze({ ...detail }) },
          ),
        );
      } catch {
        /* a listener's failure stays its own */
      }
    };
    // Helm's chat handoff (`chat/src/chat-handoff.ts`) follows these brackets; the event name is its contract.
    const announceApplicationChange = (change: ProjectApplicationChange): void => {
      try {
        document.dispatchEvent(
          new (view as unknown as { CustomEvent: typeof CustomEvent }).CustomEvent(
            "host:application-change",
            { detail: change },
          ),
        );
      } catch {
        /* a listener's failure stays its own */
      }
    };
    // The `karst/programs` provider, installed on this page's
    // global in the same library step as the host, so the application's first render finds it.
    const programsProvider = createProgramsProvider({
      gateway: generation,
      target: view,
    });
    // A preview's update or revert failed: the store's state is unknown, so the UI halts.
    const previewStopped = (error: unknown): void => {
      client?.haltUi?.();
      void Promise.resolve(installer.discardPoisoned()).catch(() => undefined);
      const diagnostic = Object.freeze({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        fault: "system" as const,
        repairId: "reload-exact-predecessor",
        message: error instanceof Error ? error.message : "preview update failed",
        params: Object.freeze({ reason: "preview-update" }),
      });
      showProjectNotice(document, mount, diagnostic);
      if (client?.activeRelease !== undefined)
        void transport
          .postDiagnostic?.(client.activeRelease, diagnostic, true)
          .catch(() => undefined);
    };
    /**
     * An agent preview step is applying or shown: from its install's begin until it reverts, its
     * install does not commit, or a release's apply begins. What the page reports meanwhile of the
     * release the step sits on, and a reload a stop then causes, is marked `preview`.
     */
    let previewShown = false;
    const showPreview = (shown: boolean): void => {
      previewShown = shown;
      transport.previewing?.(shown ? client?.activeRelease : undefined);
    };
    let previewAfterInstall = false;
    const previewStyle = (): PreviewStylePortV1 => {
      if (installer.previewStyle === undefined)
        throw new TypeError("this page cannot adopt a preview's stylesheet");
      return installer.previewStyle;
    };
    // The page port's follower and stream indicator, created with the port below, before any
    // preview is fetched.
    let follower: PreviewFollowV1 | undefined;
    let streamIndicator: ProjectStreamIndicator | undefined;
    // The reveal's hold record is installed here, before the application mounts and reads it.
    let following: (() => boolean) | undefined;
    let revealing: ((held: boolean) => void) | undefined;
    const previewReveal = createPreviewReveal({
      holds: previewHoldsV1(),
      following: () => following?.() === true,
      shown: (held) => revealing?.(held),
    });
    const applicationPreview = createPreviewController({
      fetch: view.fetch.bind(view),
      browserClientId: bootstrap.browserClientId,
      installed: () => client?.activeRelease,
      // The feed tells every page a preview changed; only Helm's readers may fetch one.
      eligible: () => bootstrap.helmWithheld !== true && client?.phase === "active",
      status: (status) => {
        mount.dataset.sourceStatus = status;
        if (status === "saved") showPreview(false);
      },
      change: (change) => {
        if (change.phase === "begin" || !change.committed) showPreview(change.phase === "begin");
        announceApplicationChange(change);
      },
      // The installer is created below, before any preview is fetched.
      style: {
        parse: (css) => previewStyle().parse(css),
        adopted: () => installer.previewStyle?.adopted(),
        adopt: (id, sheet) => previewStyle().adopt(id, sheet),
        rollback: () => installer.previewStyle?.rollback() ?? { ok: true },
      },
      libraryLoads: (binding) => {
        const evaluated = documentLibraryTrackerFor(document).current();
        return (
          evaluated === undefined ||
          !libraryReloadRequired(evaluated, { ...binding, base: evaluated.base })
        );
      },
      refused: (error) => {
        const diagnostic = previewRefusalDiagnosticV1(error);
        showProjectNotice(document, mount, diagnostic);
        if (client?.activeRelease !== undefined)
          void transport
            .postDiagnostic?.(client.activeRelease, diagnostic, true)
            .catch(() => undefined);
      },
      stopped: (error) => previewStopped(error),
      follow: {
        painted: (callId, focus, overlay) => follower?.painted(callId, focus, overlay),
        scrolls: () => follower?.scrolls?.() === true,
        overlaid: () => follower?.overlaid?.() === true,
        ended: (saved, follow) => follower?.ended(saved, follow),
      },
      indicator: {
        target: (focus) => {
          const page = (globalThis as Record<symbol, unknown>)[
            Symbol.for("karst.runtime-observation.page")
          ] as PageObservationRuntime | undefined;
          return page?.tracking === true
            ? previewIndicatorTargetV1((node) => page.sitesOf(node), mount, focus)
            : undefined;
        },
        point: (element, label, scroll) => streamIndicator?.point(element, label, scroll),
        rest: () => streamIndicator?.rest(),
      },
      reveal: previewReveal,
    });
    view.addEventListener("pagehide", () => applicationPreview.dispose());
    // Helm's local literal previews (`Symbol.for("karst.local-preview.v1")`), on a
    // interpreted page only. Class candidates are styled against the installed release.
    const localPreviewStyles = createLocalPreviewStylesV1({
      registry: programStyles,
      report: (diagnostic) => {
        if (client?.activeRelease !== undefined)
          void transport.postDiagnostic?.(client.activeRelease, diagnostic).catch(() => undefined);
      },
    });
    const localPreview = createLocalPreviewPortV1({
      frame: (callback) => {
        const id = view.requestAnimationFrame(callback);
        return () => view.cancelAnimationFrame(id);
      },
      versionId: () => client?.activeRelease?.versionId,
      change: announceApplicationChange,
      styles: {
        styles: localPreviewStyles,
        release: () => {
          const release = client?.activeRelease;
          const epochId = programStyles.adoptedEpochId();
          if (release === undefined || epochId === undefined) return undefined;
          const gateway = transport.programGateway(() => release);
          const styles = gateway.styles?.bind(gateway);
          return styles === undefined ? undefined : { epochId, send: styles };
        },
      },
      observation: () =>
        (globalThis as Record<symbol, unknown>)[Symbol.for("karst.runtime-observation.page")] as
          | PageObservationRuntime
          | undefined,
      report: (diagnostic) => {
        if (client?.activeRelease !== undefined)
          void transport.postDiagnostic?.(client.activeRelease, diagnostic).catch(() => undefined);
      },
      stopped: (error) => previewStopped(error),
    });
    view.addEventListener("pagehide", () => localPreview.dispose());
    let notAccepted: ClientRevisionBootDiagnostic | undefined;
    if (shell?.kind === "rejected") {
      // Nothing ran on the server nodes yet; remove them so the client render never sits beside them.
      discardServerRenderedRoot(parsed);
      notAccepted = bootstrapNotAcceptedDiagnostic(shell.reason);
      showProjectNotice(document, mount, notAccepted);
    }
    const navigation = createProjectUiNavigation({
      transport,
      karstbox: bootstrap.karstbox !== undefined,
      browserClientId: bootstrap.browserClientId,
      mounted: () => installer.mountedUi?.(),
      cursor: () => client?.activeCursor,
      documentNavigate: (url, replace) => {
        const target = new URL(`${url.pathname}${url.search}`, view.location.href);
        if (documentPath !== undefined) documentPath.assign(target, replace);
        else if (replace) view.location.replace(target.href);
        else view.location.assign(target.href);
      },
      documentReload: () => {
        if (documentPath !== undefined) documentPath.reload();
        else view.location.reload();
      },
      halt: () => {
        client?.haltUi?.();
      },
      recover: (url) => {
        view.location.replace(new URL(`${url.pathname}${url.search}`, view.location.href).href);
      },
      // The host bound this document request to `url`; a traversal already moved there.
      handoff: (url, replace, traversal) => {
        const target = new URL(`${url.pathname}${url.search}`, view.location.href);
        if (traversal) view.location.reload();
        else if (replace) view.location.replace(target.href);
        else view.location.assign(target.href);
      },
    });
    if (bootstrap.karstbox !== undefined && shell?.kind !== "hydrating") {
      documentPath = guardDocumentNavigation(view, {
        lifetime: "host-paths",
        onBeforeNavigation: () => installer.beforeDocumentNavigation?.(),
        onBeforeReload: () => installer.beforeDocumentReload?.(),
      });
    }
    let reloadInert: (() => void) | undefined;
    // A client-rendered document that selected a release links its stylesheet, so the first paint
    // has the application's styles; the first installation's commit removes the link.
    const documentStylesheet = shell?.kind === "hydrating" ? null : parsed.releaseStylesheet;
    // The standalone Helm waits for that release only until a deadline: a service that answers
    // but never delivers it must not leave the page without Helm. When the deadline passes, or the
    // service stops answering, while the client still waits, the release's styles go and the
    // standalone panel shows. The release can still install later and hand over to its embedded
    // panel.
    const abandonLinkedRelease = (): void => {
      clearTimeout(releaseWait);
      releaseWait = undefined;
      if (client?.phase === "waiting" && documentStylesheet?.isConnected === true) {
        documentStylesheet.remove();
        helm.setApplicationMounted(false);
      }
    };
    let releaseWait: ReturnType<typeof setTimeout> | undefined =
      documentStylesheet === null
        ? undefined
        : setTimeout(abandonLinkedRelease, RELEASE_WAIT_DEADLINE_MS);
    const installer = installerFactory({
      document,
      container: mount,
      transport,
      ...(documentStylesheet === null ? {} : { documentStylesheet }),
      uiNavigation: navigation.port,
      programStyles,
      onAttachmentSupport: (releaseImageId, tables) =>
        attachmentActivation.noteSupport(releaseImageId, tables),
      onLibrary: (namespace) => {
        const { revalidateRouterQueries } = namespace;
        if (typeof revalidateRouterQueries === "function") {
          routerQueryRefreshes.add(revalidateRouterQueries as () => void);
        }
        const undoAttachments = attachmentActivation.bindLibrary(namespace);
        const undoHost = programs.bindLibrary(namespace);
        const undoProvider = programsProvider.bindLibrary(namespace);
        const undoPreview = applicationPreview.bindLibrary(namespace);
        const undoLocalPreview = localPreview.bindLibrary(namespace);
        return () => {
          undoLocalPreview();
          undoPreview();
          undoProvider();
          undoHost();
          undoAttachments();
        };
      },
      beforeDocumentNavigation: () => {
        gateNavigation();
        return uiQueue.drainForNavigation().then(async () => {
          if (uiQueue.terminal) return false;
          await transport.retireUiMount?.().catch(() => undefined);
          return true;
        });
      },
      onApplicationStopped: (fault, posted) =>
        client?.noteApplicationStopped(fault, posted, previewShown),
      beforeDocumentReload: () => {
        gateNavigation();
        reloadInert ??= acquireElementInertV1(mount);
        mount.style.visibility = "hidden";
        void uiQueue.drainForNavigation().then(() => {
          if (!uiQueue.terminal) void transport.retireUiMount?.().catch(() => undefined);
        });
      },
    });
    if (issued !== undefined) installer.noteServerSide?.(issued.release, bootstrap.serverSide);
    view.addEventListener("pagehide", () => {
      void transport.retireUiMount?.().catch(() => undefined);
    });
    const reloadedFrom = takeReloadedFrom(view);
    client = createProjectBrowserClient({
      transport,
      installer,
      fence: elementProjectDocumentFence(mount),
      bounds: bootstrap.bounds,
      uiQueue,
      navigation,
      browserClientId: bootstrap.browserClientId,
      route: { pathname: view.location.pathname, search: view.location.search },
      reloadDocument: reloadCurrent,
      publicEnvironment,
      renderedModules: () => {
        const slot = globalThis as Record<symbol, unknown>;
        const page = (slot[Symbol.for("karst.runtime-observation.page")] ??
          slot[Symbol.for("karst.runtime-observation.page-off")]) as
          | PageObservationRuntime
          | undefined;
        if (page?.tracking !== true) return undefined;
        const paths = new Set<string>();
        for (const row of page.instances())
          if (row.component.basis.kind === "project")
            paths.add(row.component.declaration.modulePath);
        return [...paths];
      },
      ...(shellIdentity === undefined ? {} : { shellIdentity }),
      ...(reloadedFrom === undefined ? {} : { reloadedFrom }),
      stopReloads: projectStopReloads({
        getItem: (key) => view.sessionStorage.getItem(key),
        setItem: (key, value) => view.sessionStorage.setItem(key, value),
      }),
      reloadCarry: {
        mark: (carry) => {
          view.sessionStorage.setItem(PROJECT_BROWSER_RELOADED_FROM_KEY, JSON.stringify(carry));
        },
        clear: () => {
          view.sessionStorage.removeItem(PROJECT_BROWSER_RELOADED_FROM_KEY);
        },
      },
      onProgramQuestionChange: (name) => programs.nameChanged(name),
      onProgramNameChange: (name, kind, programId) => {
        programs.nameChanged(name);
        announceProgram({ kind, name, programId });
      },
      onProgramChange: (programId, streamed) => {
        if (streamed) {
          programs.programStreamed(programId);
          return;
        }
        programs.programChanged(programId);
        announceProgram({ kind: "program-changed", programId });
      },
      onProgramGenerationChange: (change) => {
        programs.generationChanged(change.programId);
        announceProgram({ kind: "program-generation-changed", ...change });
      },
      onFeedOpen: () => {
        programs.feedOpened();
        void applicationPreview.refresh();
        announceProgram({ kind: "feed-open" });
      },
      onReleaseInstalled: (follow) => {
        programs.releaseInstalled();
        attachmentActivation.releaseInstalled();
        // The gateway serves a preview only to a client whose `installed` report it recorded. A
        // levelled promotion stays `active` across that report, so it fetches on the next `active`;
        // other installs are not `active` here and the feed's open fetches after confirmation.
        previewAfterInstall = client?.phase === "active";
        // Only a page that paints previews follows a save it painted nothing of.
        applicationPreview.released(bootstrap.helmWithheld === true ? undefined : follow);
        localPreview.releaseInstalled();
      },
      onPreviewChange: (reason) => {
        if (reason === "reverted") applicationPreview.invalidate();
        else void applicationPreview.refresh(reason);
      },
      announceReveal: (successor, successorClientImageId) =>
        programs.announceReveal(successor, successorClientImageId),
      attachmentReveal: () => attachmentActivation.revealParticipant(),
      onApplicationChange: (change) => {
        // A release renders, and reports what it rendered, with no element held open; its apply
        // ends an open preview, so what the page reports from here is the release's.
        if (change.phase === "begin") {
          previewReveal.release();
          showPreview(false);
        }
        // A release commit that did not commit may have rolled the preview's sheet back, and its
        // own apply never ended the candidate: revert the candidate too, so the page is saved.
        if (change.phase === "end" && !change.committed) applicationPreview.invalidate();
        announceApplicationChange(change);
      },
      onBootHold: (hold) => {
        // Helm reads the hold's rows: a held start's notice and its repair button (helm.md).
        try {
          publishHeldStart(
            document,
            hold === undefined ? null : [hold.diagnostic, ...(hold.causes ?? [])],
          );
        } catch {
          /* a document whose window has no events keeps the rows unannounced */
        }
        if (hold === undefined) {
          clearBootHoldNotice(document);
          history?.setInstalled({ phase: client?.phase ?? "waiting", versionId: null });
          return;
        }
        showBootHoldNotice(document, mount, hold);
        // A system fault is a failed start. A user fault waits for a code repair, which the
        // Helm and editor (never gated on a served release) can still make.
        if (hold.diagnostic.fault !== "system") markFirstDelivery(document, "held");
        history?.setInstalled({
          phase: hold.diagnostic.fault === "system" ? "failed" : "held",
          versionId: null,
        });
      },
      onUnreachable: (unreachable) => {
        if (unreachable) showUnreachableNotice(document, mount);
        else clearUnreachableNotice(document);
        // The selected release cannot install while the service does not answer: its styles go
        // and the standalone Helm stops waiting for it.
        if (unreachable) abandonLinkedRelease();
      },
      onPhase: (phase, applicationMounted) => {
        if (phase === "active" && previewAfterInstall) {
          previewAfterInstall = false;
          // Reverted at install: a candidate a notice applied since stays shown while this loads.
          void applicationPreview.refresh("changed");
        }
        const runningVersionId = applicationMounted ? client?.activeRelease?.versionId : undefined;
        if (runningVersionId === undefined)
          mount.removeAttribute(PROJECT_BROWSER_RUNNING_VERSION_ATTRIBUTE);
        else mount.setAttribute(PROJECT_BROWSER_RUNNING_VERSION_ATTRIBUTE, runningVersionId);
        if (phase === "active" && applicationMounted)
          markFirstDelivery(document, "installed", runningVersionId);
        else if (
          phase === "held" ||
          phase === "blocked" ||
          phase === "terminal" ||
          phase === "patch-stopped"
        )
          markFirstDelivery(document, "refused");
        // No installation is under way and nothing is mounted: the selected release's styles go.
        if (!applicationMounted && phase !== "waiting" && phase !== "installing")
          documentStylesheet?.remove();
        if (phase === "stopped" || documentStylesheet?.isConnected !== true) {
          clearTimeout(releaseWait);
          releaseWait = undefined;
        }
        // The standalone Helm waits for an installation's embedded panel, and before the first
        // one for the release this document selected (its stylesheet link is still there) until
        // the wait's deadline.
        const releaseComing =
          phase === "installing" ||
          (phase === "waiting" && documentStylesheet?.isConnected === true);
        if (phase !== "stopped") helm.setApplicationMounted(applicationMounted, releaseComing);
        if (phase === "stopped") {
          history?.dispose();
          settings?.dispose();
        } else history?.setInstalled({ phase, versionId: runningVersionId ?? null });
      },
    });
    attachmentActivation.follow(client.attachments);
    // The page port: an app request's executor (`@karst/chat`) reaches this document's delivery,
    // Router and app mount through it. Installed as the stream fetch is, on the document's window.
    const pagePort = createProjectPagePort({
      view,
      document,
      mount,
      transport,
      client,
      navigation,
      refreshQueries: () => {
        for (const refresh of routerQueryRefreshes) refresh();
      },
      framed: (shown) => previewReveal.observing(shown),
      // The follower is made below, before any request can run.
      acting: (on) => followerOfPage.appRequestRuns(on),
    });
    (view as { [PAGE_PORT]?: PagePort })[PAGE_PORT] = pagePort;
    streamIndicator = pagePort.indicator;
    // Every page that paints previews follows the stream through the port's link click.
    const followerOfPage = createPreviewFollower({
      view,
      document,
      navigate: (url) => pagePort.navigate(url),
      layer: pagePort.layer,
      cover: () => mount,
      // The person took the page back: nothing stays held open.
      stopped: () => previewReveal.release(),
      mounted: (path) => {
        const slot = globalThis as Record<symbol, unknown>;
        const page = slot[Symbol.for("karst.runtime-observation.page")] as
          | PageObservationRuntime
          | undefined;
        if (page?.tracking !== true) return undefined;
        for (const row of page.instances())
          if (
            row.component.basis.kind === "project" &&
            row.component.declaration.modulePath === path
          )
            return true;
        return false;
      },
    });
    follower = followerOfPage;
    following = () => followerOfPage.following();
    revealing = (held) => followerOfPage.revealing(held);
    view.addEventListener("pagehide", () => followerOfPage.dispose());
    if (notAccepted !== undefined) void reportDocumentDiagnostic(transport, notAccepted);
    if (shell?.kind === "hydrating") {
      await installHydratedIssued({
        document,
        view,
        mount,
        parsed,
        grant: shell.grant,
        transport,
        installer,
        client,
        reloadCurrent,
        shellIdentity,
        decided,
        documentOptions,
        navigation,
        guarded: (guard) => {
          documentPath = guard;
        },
      });
      return client;
    }
    if (issued !== undefined) {
      await client.installIssued(issued.cursor, issued.release, () =>
        installer.prepare(issued.release, issued.cursor),
      );
    }
    void client.start();
    return client;
  } catch (error) {
    history?.setInstalled({ phase: "failed", versionId: null });
    markFirstDelivery(document, "refused");
    startChrome();
    // Current settings remain usable on a failed application bootstrap.
    helm.setApplicationMounted(false);
    throw error;
  }
}
