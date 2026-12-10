import { PARTIAL_PREVIEW_HEADER } from "@karst/server-operation";
import type { ProgramOwnersV1 } from "./program-owners-mirror.js";
import {
  issueInterpretedSuccessorV1,
  publishedIssuedRecordV1,
  type IssuedRecordV1,
} from "./interpreted-successor-issuer.js";
import {
  createIssuedRecordMirrorV1,
  createPublicationReceiverV1,
  receivePreviewRecordV1,
} from "./publication-crossing.js";
import { workCount, workMark } from "@karst/crypto/work";

import { PREVIEW_EVENT_V1, type PreviewV1 } from "@karst/browser-shell/preview-protocol";
import { type PreviewReleaseFollowV1 } from "@karst/browser-shell/preview-focus";
import type { NfOpaqueRefV1 } from "@karst/nf-core";
import { randomToken } from "@karst/crypto";
import type { PlatformRole, ProjectAuth, SessionsEnded } from "@karst/auth";
import type { ProjectAccountsRoute } from "./project-accounts-route.js";
import type { ProjectAuthStatement } from "./project-auth-start.js";
import type { UserAssertionClaims } from "@karst/app-host/user-assertion";
import {
  QUERY_BINDING_CLOSE_PATH_V1,
  type QueryBindingCloseRequestV1,
  USER_ASSERTION_HEADER,
} from "@karst/app-host/user-assertion-protocol";
import {
  ownReplayInvokeResultV1,
  REPLAY_INVOKE_PATH_V1,
  type ReplayInvokeRequestV1,
  type ReplayInvokeResultV1,
} from "@karst/app-host/replay-invoke-protocol";
import type { FetchHandler, HttpClientInfo, HttpEndpoints } from "@karst/os";
import { nodeHttpEndpoints } from "@karst/os/node";
import { isIPv4 } from "node:net";
import {
  INTERPRETED_SUCCESSOR_PATH_V1,
  PROJECT_BROWSER_ATTACHMENT_STATUS_PATH,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  PROJECT_BROWSER_PAGE_EVENTS_PATH,
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  PROJECT_HOLD_EVENT_V1,
  PROJECT_SHELL_EVENT_V1,
  PROJECT_SHELL_IDENTITY_HEADER,
  type ProjectBrowserAttachmentsV1,
  projectBrowserBootHoldV1,
  type ProjectBrowserBootHoldV1,
  type ProjectBrowserClientIdV1,
  type ProjectBrowserCursorV1,
  type ProjectBrowserDiagnosticV1,
  type ProjectBrowserReleaseV1,
  type ProjectShellEventV1,
  sameProjectBrowserCursor,
} from "@karst/browser-shell/project-browser-protocol";
import {
  type BootstrapAttemptIdV1,
  type BootstrapDiagnosticV1,
  mintBootstrapAttemptId,
  PROJECT_BOOTSTRAP_ATTEMPT_HEADER,
  PROJECT_BOOTSTRAP_RECOVERY_PATH,
  PROJECT_RELOAD_TARGET_CANCEL_PATH,
  PROJECT_RELOAD_TARGET_PATH,
  PROJECT_USER_TAG_HEADER,
  PROJECT_USER_TAG_PATH,
  projectReloadTargetCookieName,
} from "@karst/browser-shell/project-bootstrap-protocol";
import {
  type ProjectShellAssetBytesV1,
  ProjectShellAssets,
  projectShellAssetsFromData,
} from "@karst/browser-shell/project-shell-assets";
import {
  isProgramGenerationPathV1,
  isProgramPathV1,
  PROGRAM_PATHS_V1,
} from "@karst/browser-shell/program-protocol";
import { PROJECT_UI_DELIVERY_PATHS_V1 } from "@karst/browser-shell/project-ui-delivery-protocol";
import {
  STREAM_MUX_CONTROL_MAX_BYTES,
  STREAM_MUX_CONTROL_PATH,
} from "@karst/browser-shell/stream-mux-protocol";
import { SERVER_FUNCTION_MAX_BODY_BYTES } from "@karst/app-host/server-function-path";
import {
  HTTP_ENTRY_MAX_BODY_BYTES,
  HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_HEADER,
  httpEntryPublicOriginCredentialV1,
  isKarstPrivateHeader,
} from "@karst/app-host/http-entry-protocol";
import {
  encodeUiCoverageContinuationV1,
  isUiDeliveryHostPathname,
  ownUiDeliveryHostAttachResultV1,
  ownUiDeliveryHostIssueResultV1,
  ownUiDeliveryHostReserveResultV1,
  ownUiDeliveryHostSettleResultV1,
  UI_COVERAGE_CONTINUATION_HEADER,
  UI_COVERAGE_CREDENTIAL_HEADER,
  UI_DELIVERY_HOST_PATHS_V1,
  type UiCoverageContinuationV1,
  uiCoverageCredentialV1,
  type UiDeliveryHostAttachResultV1,
  type UiDeliveryHostAttachV1,
  type UiDeliveryHostDiscardPromotionV1,
  type UiDeliveryHostHandoffV1,
  type UiDeliveryHostIssueResultV1,
  type UiDeliveryHostIssueV1,
  type UiDeliveryHostNavigateV1,
  type UiDeliveryHostOpenV1,
  type UiDeliveryHostRecoverV1,
  type UiDeliveryHostReserveResultV1,
  type UiDeliveryHostRetireV1,
  type UiDeliveryHostRouteReceiptV1,
  type UiDeliveryHostSettleResultV1,
  type UiDeliveryHostSettleV1,
} from "@karst/app-host/ui-delivery-host-protocol";
import {
  ownUiNavigationAdmissionV1,
  ownUiPromotionDiscardResultV1,
  ownUiRouteReceiptResultV1,
  type UiNavigationAdmissionV1,
  type UiPromotionDiscardResultV1,
  type UiRouteReceiptResultV1,
} from "@karst/atlas";
import {
  isUiBootstrapPathname,
  ownUiBootstrapReserveResultV1,
  readUiBootstrapFramesV1,
  UI_BOOTSTRAP_ATTEMPT_HEADER,
  UI_BOOTSTRAP_PATHS_V1,
  type UiBootstrapBoundaryV1,
  type UiBootstrapFailedFragmentV1,
  type UiBootstrapFrameV1,
  type UiBootstrapHandledErrorV1,
  type UiBootstrapOpenRequestV1,
  uiBootstrapRefusalBody,
  type UiBootstrapReserveRequestV1,
  type UiBootstrapReserveResultV1,
  type UiBootstrapSettleRequestV1,
} from "@karst/app-host/ui-bootstrap-protocol";
import {
  CONVERSATION_PATHS_V1,
  HELM_COMMAND_BODY_MAX_BYTES,
  parseConversationCommandsPathV1,
} from "@karst/chat/protocol";
import { SETTINGS_COMMANDS_PATH, SETTINGS_LOGIN_ANSWER_PATH } from "@karst/chat/settings-protocol";
import { CONFIGURATION_COMMANDS_PATH } from "@karst/helm/configuration-protocol";

import { SECRETS_COMMANDS_PATH } from "@karst/helm/secrets-protocol";

import { PROJECT_RESET_PATH, PROJECT_RESTART_PATH } from "@karst/helm/project-protocol";
import { isApplicationProjectionPathV1 } from "@karst/helm/projection-protocol";
import { isAppStylesheetPathV1 } from "@karst/helm/app-stylesheet-protocol";

import { PROJECT_EXPORT_PATH } from "./project-export-route.js";
import { PROJECT_DEPLOY_PATH } from "@karst/helm/project-deploy-protocol";
import type { ProjectLogsRouteV1 } from "./project-logs-route.js";
import type { ProjectResourcesRouteV1 } from "./project-resources.js";
import type { ProjectReplayLoad, ProjectReplaySlot } from "./replay-route.js";
import type { ServingExclusionV1 } from "./serving-exclusion.js";
import type { ProjectStatusRouteV1 } from "./project-status-route.js";
import { isProgramWorkspacePathV1 } from "@karst/helm/workspace-protocol";
import type {
  DependencyChangeResultV2,
  DependencyChangeStatusV2,
  DependencyOperationV1,
} from "@karst/authoring-surface/dependency-change-contract";
import type { ProjectHistoryPortV1 } from "@karst/authoring-surface/project-history-contract";
import type { ProjectHelmPort } from "./helm-port.js";
import { programTier, type ProgramTier } from "./program-reach.js";
import type { ProgramGeneration } from "./program-generation.js";

import type { ProgramLifetimes } from "./program-lifetimes.js";
import type { ProgramSaver } from "./program-save.js";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";

import {
  type ProjectBootstrapClock,
  type ProjectBootstrapLifetime,
  ProjectBootstrapLifetimes,
  systemProjectBootstrapClock,
} from "./project-bootstrap-lifetime.js";
import { FeedSubscribers, PROJECT_BROWSER_CLIENT_GRACE_MS } from "./gateway/feed-subscribers.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import {
  isAuthoringStopped,
  projectEndpointHostFailed,
  projectPublicationHeld,
  ssrPendingUiPlanActivation,
} from "./diagnostics.js";
import {
  openProjectEndpointsWithBinder,
  PROJECT_BROWSER_DEFAULT_PORT,
  PROJECT_LOOPBACK_HOST,
  refuseAnsweredLoopbackPort,
  type LoopbackPortAnswers,
  type ProjectEndpointBinder,
  type ProjectLoopbackEndpoint,
} from "./project-endpoints.js";
import type { BoundProjectPublication } from "./publication-store.js";
import type {
  ProjectPromotionCursor,
  ProjectPromotionRecord,
  ProjectPromotionReplay,
} from "./project-promotion.js";
import {
  type ApplicationPreviewInterpreted,
  publicationInterpretedRecordId,
  publicationRevisionManifest,
  RECENT_RELEASES,
  releaseIdentityKey,
  type ServedRefusalV1,
  type ServedReleasePhaseV1,
  type ServedReleaseUpdateV1,
} from "./served-release.js";
import type { AttachmentStateV1 } from "./attachment-coordinator.js";
import type { AuthoringEventsV1, AuthoringEventV1 } from "./authoring-events.js";
import type {
  ProjectActivityDiagnosticV1,
  ProjectActivityEmit,
  ProjectActivityEventV1,
} from "./activity.js";
import {
  applicationRoutes,
  httpEntryReleaseOf,
  httpEntryRoute,
  storageRoute,
} from "./gateway/application.js";
import {
  bootstrapRecoveryRoute,
  documentRootRoute,
  reloadTargetRoutes,
} from "./gateway/documents.js";
import { feedHold, pageStateRoutes, previewRoutes } from "./gateway/feed.js";
import { helmRoutes } from "./gateway/helm.js";
import { programRoutes } from "./gateway/programs.js";
import { authorRoute } from "./gateway/author.js";
import {
  type AuthorRequestsV1,
  createAuthorRequests,
  DEPENDENCY_COMMANDS_PATH,
  HISTORY_PATHS,
} from "./author-routes.js";
import { publishedFileRoute, shellAssetRoute } from "./gateway/published-files.js";
import { DocumentCarrierTable, type DocumentCarriers } from "./gateway/carriers.js";
import { createStreamMux } from "./gateway/stream-mux.js";
import {
  type ActiveRelease,
  activityBoundary,
  ANONYMOUS_FEED_VIEWER,
  authoringStoppedReply,
  type BrowserClientState,
  cursorKey,
  cursorOf,
  encodeAttachmentEvent,
  encodeEvent,
  encoder,
  eventId,
  exactLocalProcessManifest,
  type GatewayCore,
  type GatewayEvent,
  type GatewayEventKind,
  type GatewayLiveView,
  type GatewayPage,
  type GatewayRequest,
  type GatewayRequestIdentity,
  type GatewayRequestRole,
  httpEntryMatcherOf,
  isHttpEntryPathname,
  isProjectApplicationPathname,
  isProjectStoragePathname,
  isServerFunctionCallPathname,
  json,
  pageUserTag,
  ProjectHostControlRefusedError,
  publicationHasUiPlan,
  type PushedSuccessorBytes,
  rememberIssuedRelease,
  SERVER_CAUGHT_MAX,
  type Subscriber,
  text,
  UI_DELIVERY_USER_BOUND_PATHS,
} from "./gateway/shared.js";
import { uiDeliveryRoutes } from "./gateway/ui-delivery.js";

/**
 * The single switch for the push option: a release
 * event carries the successor message against the previously published record, so a page running
 * that record installs without the request exchange. `ProjectBrowserGatewayOptions.pushInterpretedSuccessor`
 * overrides it. If a measurement of push against request shows push is not faster, remove the option, the event member and
 * `offerInterpretedSuccessor`.
 */
export const PUSH_INTERPRETED_SUCCESSOR_DEFAULT = true;

/**
 * Host half of `UiDelivery.bootstrap` as the gateway reaches it: bearer-authenticated
 * host control routes of the exact application a promotion record names. Never browser-reachable.
 */
export interface ProjectBrowserBootstrapHostAuthority {
  /**
   * Opens an issued attempt. Rejects only when the host cannot be reached; otherwise yields the
   * answer's frames as the host streams them, owned and sequence-checked. Iteration throws
   * on a malformed or foreign frame and at EOF before the terminal frame; `signal` (and returning
   * early) cancels the host exchange and with it the render.
   */
  open(
    record: ProjectPromotionRecord,
    request: UiBootstrapOpenRequestV1,
    signal: AbortSignal,
    mintAssertion?: MintRequestAssertion,
  ): Promise<AsyncIterable<UiBootstrapFrameV1>>;
  reserve(
    record: ProjectPromotionRecord,
    request: UiBootstrapReserveRequestV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiBootstrapReserveResultV1>;
  settle(record: ProjectPromotionRecord, request: UiBootstrapSettleRequestV1): Promise<void>;
}

/**
 * Signs the browser request's user for one send. Call it immediately before the bytes leave: an
 * assertion lives 30 s, and a request can wait longer than that for its body or its program route.
 */
export type MintRequestAssertion = () => string;

/**
 * Gateway-only control: mount and delivery IDs never become browser image authority. `mintAssertion`
 * states the browser request's user, on every call made while answering one. A fire-and-forget settle
 * or retire has no request's user to state; the host does not compare identity on those two.
 */
export interface ProjectBrowserUiDeliveryHostAuthority {
  attach(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostAttachV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiDeliveryHostAttachResultV1>;
  issue(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostIssueV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiDeliveryHostIssueResultV1>;
  open(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostOpenV1,
    signal: AbortSignal,
    mintAssertion?: MintRequestAssertion,
  ): Promise<ReadableStream<Uint8Array>>;
  settle(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostSettleV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiDeliveryHostSettleResultV1>;
  /** Exact recovery: the host selects the image and, for a route level, the confirmed URL. */
  recover(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostRecoverV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiDeliveryHostReserveResultV1>;
  /** A promotion preempted after application hands the document to `url` on a host-held image. */
  handoff?(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostHandoffV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiDeliveryHostReserveResultV1>;
  retire(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostRetireV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<void>;
  /** The host validates the destination and derives image, scope and level targets itself. */
  navigate(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostNavigateV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiNavigationAdmissionV1>;
  routeReceipt(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostRouteReceiptV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiRouteReceiptResultV1>;
  discardPromotion(
    record: ProjectPromotionRecord,
    request: UiDeliveryHostDiscardPromotionV1,
    mintAssertion?: MintRequestAssertion,
  ): Promise<UiPromotionDiscardResultV1>;
}

/** Narrow authority for forwarding an admitted browser operation to its exact application. */
export interface ProjectBrowserApplicationAuthority {
  /**
   * `attemptId` is present only for an exchange resolved to a live issued bootstrap; the host then
   * serves it from that attempt's lease. Any browser-supplied attempt header is otherwise dropped.
   * `partialPreview`, or the page's own mark, sends {@link PARTIAL_PREVIEW_HEADER}: the host
   * refuses a call that writes.
   */
  forward(
    record: ProjectPromotionRecord,
    request: Request,
    attemptId?: BootstrapAttemptIdV1,
    coverageContinuation?: UiCoverageContinuationV1,
    mintAssertion?: MintRequestAssertion,
    partialPreview?: boolean,
  ): Promise<Response>;
  /**
   * Forward a request at a path outside the host-owned namespaces to the record's host, whose
   * method table answers it: a handler, or the coded 404. The request's
   * public origin crosses as an HMAC-bound header, application credentials pass, and a redirect
   * reaches the client unconsumed.
   */
  forwardHttpEntry?(
    record: ProjectPromotionRecord,
    request: Request,
    mintAssertion?: MintRequestAssertion,
  ): Promise<Response>;
  /**
   * Ends the named bindings on each distinct host child among these records, and rejects naming how
   * many live children did not answer. A child that is gone holds no bindings.
   */
  closeQueryBindings?(
    records: Iterable<ProjectPromotionRecord>,
    request: QueryBindingCloseRequestV1,
  ): Promise<void>;
  /**
   * A replay's recorded call on the record's host (`REPLAY_INVOKE_PATH_V1`), with the host's
   * bearer: its terminal kind, or the refusal's code. Only the service's replay route calls it.
   */
  replayInvoke?(
    record: ProjectPromotionRecord,
    request: ReplayInvokeRequestV1,
  ): Promise<ReplayInvokeResultV1>;
  readonly bootstrap?: ProjectBrowserBootstrapHostAuthority;
  readonly uiDelivery?: ProjectBrowserUiDeliveryHostAuthority;
}

/** Fetch owns body framing; a HEAD response's Content-Length describes the representation. */
function stripForwardedTransportHeaders(headers: Headers, headResponse = false): void {
  for (const name of (headers.get("connection") ?? "").split(",")) {
    if (name.trim() !== "") headers.delete(name.trim());
  }
  for (const name of [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ])
    headers.delete(name);
  if (!headResponse) headers.delete("content-length");
}

/** The scan takes no time, so this waits out only a wedged child, which a sign-out then outlasts. */
const QUERY_BINDING_CLOSE_TIMEOUT_MS = 2_000;

/** The sign-in page and the auth routes, which `@karst/auth` owns with auth enabled. */
const isProjectLoginPathname = (pathname: string): boolean =>
  pathname === "/__karst/sign-in" || pathname.startsWith("/__karst/auth/");

/**
 * The name a browser will send for a `Cookie` pair or a `Set-Cookie` line. It stores `=a=b` or `a` as a
 * nameless cookie and sends back only the value, which a server reads as the named `a`, so the name
 * here is the text past any leading `=`, up to the next `=`.
 */
function cookieName(pair: string): string {
  const text = pair.replace(/^[\s=]+/u, "");
  const separator = text.indexOf("=");
  return (separator === -1 ? text : text.slice(0, separator)).trim();
}

/** A handler never holds the session: its request loses the login cookies and keeps the others. */
function stripLoginCookies(headers: Headers, isLoginCookie: (name: string) => boolean): void {
  const pairs = headers.get("cookie")?.split(";");
  if (pairs === undefined) return;
  const kept = pairs.filter((pair) => !isLoginCookie(cookieName(pair)));
  if (kept.length === pairs.length) return;
  if (kept.length === 0) headers.delete("cookie");
  else headers.set("cookie", kept.join(";").trim());
}

/**
 * A handler cannot replace or clear the session either. FILE (COMMENT, security-finding-triage): its
 * `Clear-Site-Data` can still sign that visitor out, which costs them a sign-in and reveals nothing.
 * Reassess before untrusted authored code, with the reload-target cookie below.
 */
function stripLoginSetCookies(headers: Headers, isLoginCookie: (name: string) => boolean): void {
  const lines = headers.getSetCookie();
  const kept = lines.filter((line) => !isLoginCookie(cookieName(line.split(";", 1)[0]!)));
  if (kept.length === lines.length) return;
  headers.delete("set-cookie");
  for (const line of kept) headers.append("set-cookie", line);
}

/** Resolve only the owned local process named by the admitted promotion record. */
export function createLocalProcessProjectBrowserApplicationAuthority(options: {
  readonly fetch: typeof fetch;
  /** With auth enabled: `ProjectAuth.isLoginCookie`, which forwarding keeps from the application. */
  readonly isLoginCookie?: (name: string) => boolean;
}): ProjectBrowserApplicationAuthority {
  if (typeof options?.fetch !== "function") {
    throw new TypeError(
      "project browser application forwarding requires an injected fetch capability",
    );
  }
  // FILE (COMMENT, security-finding-triage): a host 4xx loses its code; only a stale mint made KST_USER_ASSERTION_INVALID.
  const hostControl = async (
    record: ProjectPromotionRecord,
    path: string,
    body: unknown,
    signal?: AbortSignal,
    mintAssertion?: MintRequestAssertion,
  ): Promise<Response> => {
    const manifest = exactLocalProcessManifest(record);
    const response = await options.fetch(
      `http://${manifest.endpoint.host}:${String(manifest.endpoint.port)}${path}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${manifest.token}`,
          "content-type": "application/json",
          ...(mintAssertion === undefined ? {} : { [USER_ASSERTION_HEADER]: mintAssertion() }),
        },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status >= 400 && response.status < 500)
        throw new ProjectHostControlRefusedError(path, response.status);
      throw new Error(
        `project application bootstrap route ${path} answered HTTP ${String(response.status)}`,
      );
    }
    return response;
  };
  const bootstrap: ProjectBrowserBootstrapHostAuthority = Object.freeze({
    async open(
      record: ProjectPromotionRecord,
      request: UiBootstrapOpenRequestV1,
      signal: AbortSignal,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_BOOTSTRAP_PATHS_V1.open,
        request,
        signal,
        mintAssertion,
      );
      if (response.body === null)
        throw new Error("project application bootstrap open answered no body");
      return readUiBootstrapFramesV1(response.body, request.attemptId);
    },
    async reserve(
      record: ProjectPromotionRecord,
      request: UiBootstrapReserveRequestV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_BOOTSTRAP_PATHS_V1.reserve,
        request,
        undefined,
        mintAssertion,
      );
      return ownUiBootstrapReserveResultV1((await response.json()) as unknown, request.attemptId);
    },
    async settle(record: ProjectPromotionRecord, request: UiBootstrapSettleRequestV1) {
      const response = await hostControl(record, UI_BOOTSTRAP_PATHS_V1.settle, request);
      await response.body?.cancel();
    },
  });
  const uiDelivery: ProjectBrowserUiDeliveryHostAuthority = Object.freeze({
    async attach(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostAttachV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1.attach,
        request,
        undefined,
        mintAssertion,
      );
      return ownUiDeliveryHostAttachResultV1((await response.json()) as unknown);
    },
    async issue(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostIssueV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1.issue,
        request,
        undefined,
        mintAssertion,
      );
      return ownUiDeliveryHostIssueResultV1((await response.json()) as unknown);
    },
    async open(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostOpenV1,
      signal: AbortSignal,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1.open,
        request,
        signal,
        mintAssertion,
      );
      if (response.body === null) throw new TypeError("UI delivery host returned no stream");
      return response.body;
    },
    async settle(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostSettleV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1.settle,
        request,
        undefined,
        mintAssertion,
      );
      return ownUiDeliveryHostSettleResultV1((await response.json()) as unknown);
    },
    async recover(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostRecoverV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1.recover,
        request,
        undefined,
        mintAssertion,
      );
      return ownUiDeliveryHostReserveResultV1(
        (await response.json()) as unknown,
        request.attemptId,
      );
    },
    async handoff(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostHandoffV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1.handoff,
        request,
        undefined,
        mintAssertion,
      );
      return ownUiDeliveryHostReserveResultV1(
        (await response.json()) as unknown,
        request.attemptId,
      );
    },
    async retire(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostRetireV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1.retire,
        request,
        undefined,
        mintAssertion,
      );
      await response.body?.cancel();
    },
    async navigate(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostNavigateV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1.navigate,
        request,
        undefined,
        mintAssertion,
      );
      const admission = ownUiNavigationAdmissionV1((await response.json()) as unknown);
      if (admission.epoch !== request.intent.epoch)
        throw new TypeError("UI navigation admission epoch differs");
      return admission;
    },
    async discardPromotion(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostDiscardPromotionV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1["discard-promotion"],
        request,
        undefined,
        mintAssertion,
      );
      const result = ownUiPromotionDiscardResultV1((await response.json()) as unknown);
      if (result.epoch !== request.epoch) throw new TypeError("UI promotion discard epoch differs");
      return result;
    },
    async routeReceipt(
      record: ProjectPromotionRecord,
      request: UiDeliveryHostRouteReceiptV1,
      mintAssertion?: MintRequestAssertion,
    ) {
      const response = await hostControl(
        record,
        UI_DELIVERY_HOST_PATHS_V1["route-receipt"],
        request,
        undefined,
        mintAssertion,
      );
      const result = ownUiRouteReceiptResultV1((await response.json()) as unknown);
      if (result.epoch !== request.receipt.epoch)
        throw new TypeError("UI route receipt epoch differs");
      return result;
    },
  });
  return Object.freeze({
    bootstrap,
    uiDelivery,
    async replayInvoke(
      record: ProjectPromotionRecord,
      request: ReplayInvokeRequestV1,
    ): Promise<ReplayInvokeResultV1> {
      const response = await hostControl(record, REPLAY_INVOKE_PATH_V1, request);
      const body = (await response.json()) as { readonly value?: unknown };
      const answer = ownReplayInvokeResultV1(body.value);
      if (answer === undefined) throw new Error(`${REPLAY_INVOKE_PATH_V1} answer is malformed`);
      return answer;
    },
    async closeQueryBindings(
      records: Iterable<ProjectPromotionRecord>,
      request: QueryBindingCloseRequestV1,
    ): Promise<void> {
      const children = new Map<string, ProjectPromotionRecord>();
      for (const record of records) {
        const { endpoint, token } = exactLocalProcessManifest(record);
        children.set(`${endpoint.host}:${String(endpoint.port)}:${token}`, record);
      }
      const answers = await Promise.allSettled(
        [...children.values()].map(async (record) => {
          const response = await hostControl(
            record,
            QUERY_BINDING_CLOSE_PATH_V1,
            request,
            AbortSignal.timeout(QUERY_BINDING_CLOSE_TIMEOUT_MS),
          ).catch((error: unknown) => {
            if ((error as { cause?: { code?: unknown } }).cause?.code === "ECONNREFUSED") return;
            throw error;
          });
          await response?.body?.cancel();
        }),
      );
      const failed = answers.filter((answer) => answer.status === "rejected").length;
      if (failed > 0) {
        throw new Error(
          `${String(failed)} of ${String(children.size)} host children did not answer`,
        );
      }
    },
    async forwardHttpEntry(
      record: ProjectPromotionRecord,
      request: Request,
      mintAssertion?: MintRequestAssertion,
    ): Promise<Response> {
      const manifest = exactLocalProcessManifest(record);
      const source = new URL(request.url);
      if (!isHttpEntryPathname(source.pathname)) {
        throw new TypeError("project browser HTTP entry forwarding refused a host-owned path");
      }
      // FILE (COMMENT, security-finding-triage): `cookie` passes whole, so a handler reads the gateway's
      // HttpOnly reload-target cookie (an attempt id), and its `Set-Cookie` can replace or clear it.
      // At worst a handler disturbs its own project's reload handoff. Reassess before untrusted
      // authored code: strip that cookie here and drop a response `Set-Cookie` naming it.
      // The application's own `authorization`, `cookie` and `x-api-key` reach its handler. Every
      // Karst-private header is the gateway's to set. A proxy's `Forwarded` and `X-Forwarded-*`
      // end here: the host perimeter refuses them (`forwarding-present`), and the public origin
      // crosses as the gateway's own carrier.
      const headers = new Headers(request.headers);
      stripForwardedTransportHeaders(headers);
      headers.delete("host");
      const stripped: string[] = [];
      headers.forEach((_value, name) => {
        if (isKarstPrivateHeader(name) || name === "forwarded" || name.startsWith("x-forwarded-"))
          stripped.push(name);
      });
      for (const name of stripped) headers.delete(name);
      // The page's partial preview mark: the host refuses a handler that writes.
      if (request.headers.get(PARTIAL_PREVIEW_HEADER) === "1")
        headers.set(PARTIAL_PREVIEW_HEADER, "1");
      if (options.isLoginCookie !== undefined) stripLoginCookies(headers, options.isLoginCookie);
      headers.set(HTTP_ENTRY_PUBLIC_ORIGIN_HEADER, source.origin);
      headers.set(
        HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
        httpEntryPublicOriginCredentialV1(manifest.token, source.origin),
      );
      const applicationOrigin = `http://${manifest.endpoint.host}:${String(manifest.endpoint.port)}`;
      // The host perimeter admits an absent Origin or its own; the host names the public origin
      // to the handler again.
      if (headers.has("origin")) headers.set("origin", applicationOrigin);
      const referer = headers.get("referer");
      if (referer?.startsWith(`${source.origin}/`) === true) {
        headers.set("referer", `${applicationOrigin}${referer.slice(source.origin.length)}`);
      }
      const body =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : await request.arrayBuffer();
      if (mintAssertion !== undefined) headers.set(USER_ASSERTION_HEADER, mintAssertion());
      const response = await options.fetch(
        `${applicationOrigin}${source.pathname}${source.search}`,
        {
          method: request.method,
          headers,
          ...(body === undefined ? {} : { body }),
          // A handler's redirect is its response: status and Location reach the client.
          redirect: "manual",
          signal: request.signal,
        },
      );
      const responseHeaders = new Headers(response.headers);
      stripForwardedTransportHeaders(responseHeaders, request.method === "HEAD");
      if (options.isLoginCookie !== undefined) {
        stripLoginSetCookies(responseHeaders, options.isLoginCookie);
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      });
    },
    async forward(
      record: ProjectPromotionRecord,
      request: Request,
      attemptId?: BootstrapAttemptIdV1,
      coverageContinuation?: UiCoverageContinuationV1,
      mintAssertion?: MintRequestAssertion,
      partialPreview?: boolean,
    ): Promise<Response> {
      const manifest = exactLocalProcessManifest(record);
      const source = new URL(request.url);
      if (
        !isProjectApplicationPathname(source.pathname) &&
        !isProjectStoragePathname(source.pathname)
      ) {
        throw new TypeError("project browser application forwarding refused a non-operation path");
      }
      const headers = new Headers(request.headers);
      stripForwardedTransportHeaders(headers);
      const grantAuthorization = /^Grant\s+(\S+)$/iu.exec(headers.get("authorization") ?? "");
      headers.delete("authorization");
      if (
        isProjectStoragePathname(source.pathname) &&
        grantAuthorization !== null &&
        (headers.get("x-karst-grant") ?? "") === ""
      ) {
        headers.set("x-karst-grant", grantAuthorization[1]!);
      }
      headers.delete("host");
      headers.delete(PROJECT_BROWSER_CLIENT_HEADER);
      headers.delete(PROJECT_BROWSER_PROJECT_HEADER);
      headers.delete(PROJECT_BROWSER_VERSION_HEADER);
      headers.delete(PROJECT_BROWSER_PUBLICATION_HEADER);
      headers.delete(PROJECT_BROWSER_REVISION_HEADER);
      headers.delete(PROJECT_BROWSER_STYLESHEET_HEADER);
      headers.delete(UI_BOOTSTRAP_ATTEMPT_HEADER);
      headers.delete(UI_COVERAGE_CONTINUATION_HEADER);
      headers.delete(UI_COVERAGE_CREDENTIAL_HEADER);
      // The page's own mark passes on with the gateway's: either only takes authority away.
      const marked = partialPreview === true || headers.get(PARTIAL_PREVIEW_HEADER) === "1";
      headers.delete(PARTIAL_PREVIEW_HEADER);
      if (options.isLoginCookie !== undefined) stripLoginCookies(headers, options.isLoginCookie);
      if (attemptId !== undefined) headers.set(UI_BOOTSTRAP_ATTEMPT_HEADER, attemptId);
      if (marked) headers.set(PARTIAL_PREVIEW_HEADER, "1");
      if (coverageContinuation !== undefined) {
        const encoded = encodeUiCoverageContinuationV1(coverageContinuation);
        if (encoded === undefined)
          throw new TypeError("mounted coverage continuation exceeds bound");
        headers.set(UI_COVERAGE_CONTINUATION_HEADER, encoded);
        headers.set(
          UI_COVERAGE_CREDENTIAL_HEADER,
          uiCoverageCredentialV1(manifest.token, coverageContinuation.mountId),
        );
      }
      // A server function's request event names the public origin, as an HTTP entry's request does.
      headers.set(HTTP_ENTRY_PUBLIC_ORIGIN_HEADER, source.origin);
      headers.set(
        HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
        httpEntryPublicOriginCredentialV1(manifest.token, source.origin),
      );
      const applicationOrigin = `http://${manifest.endpoint.host}:${String(manifest.endpoint.port)}`;
      headers.set("origin", applicationOrigin);
      // The host matches the page's route from the Referer path, so keep the
      // path and search. A Referer from another origin is not forwarded.
      const referer = headers.get("referer");
      if (referer !== null) {
        let page: URL | undefined;
        try {
          page = new URL(referer);
        } catch {
          page = undefined;
        }
        if (page?.origin === source.origin) {
          headers.set("referer", `${applicationOrigin}${page.pathname}${page.search}`);
        } else {
          headers.delete("referer");
        }
      }
      const storageUpload = source.pathname === "/storage" && request.method === "POST";
      const body =
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : storageUpload
            ? request.body
            : await request.arrayBuffer();
      if (mintAssertion !== undefined) headers.set(USER_ASSERTION_HEADER, mintAssertion());
      const response = await options.fetch(
        `${applicationOrigin}${source.pathname}${source.search}`,
        {
          method: request.method,
          headers,
          ...(body === undefined ? {} : { body }),
          ...(storageUpload ? { duplex: "half" as const } : {}),
          signal: request.signal,
        },
      );
      const responseHeaders = new Headers(response.headers);
      stripForwardedTransportHeaders(responseHeaders, request.method === "HEAD");
      if (options.isLoginCookie !== undefined) {
        stripLoginSetCookies(responseHeaders, options.isLoginCookie);
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      });
    },
  });
}

/**
 * The browser port's gateway. What it serves is a projection of the served release
 * (`served-release.ts`), applied from that owner's update stream in order; nothing here writes it.
 */
export interface ProjectBrowserGateway {
  readonly endpoint: ProjectLoopbackEndpoint;
  /** IPv4 address the browser listener binds; the loopback endpoint stays the printed identity. */
  readonly bindHost: string;
  /** Exact public preview origin selected by the browser runtime composition. */
  readonly advertisedOrigin?: string;
  readonly phase: ServedReleasePhaseV1;
  readonly activeRecord: ProjectPromotionRecord | null;
  readonly diagnostics: readonly ProjectBrowserDiagnosticV1[];
  /**
   * Authoring's request: what live pages (clients with an open event stream) report for
   * `programId` while running `selectionId`; `unknown` when no live page reports it.
   */
  attachmentPageStatus(
    programId: string,
    selectionId: string,
  ): Promise<ProjectBrowserAttachmentPageStatusV1>;
  /** The clients with an open feed stream now: the pages render evidence can count. */
  feedClients(): ReadonlySet<string>;
  /** The service is shutting down: no client ends from now, and every client clock stops. */
  close(): void;
  /** Each issued document's carrier: the tab it named, its connect order, whether it is open. */
  readonly carriers: DocumentCarriers;
  /**
   * The buffered request-body bound of `pathname` when the active release's method table has
   * entries there: the host's HTTP-entry ceiling. Undefined elsewhere.
   */
  httpEntryRequestBodyLimit(pathname: string): number | undefined;
  /** How many open feeds listen to authoring events of `kind`: a closed feed holds none. */
  listeners(kind: GatewayEventKind): number;
  handle(request: Request, client?: HttpClientInfo): Promise<Response>;
}

/** One program's page status aggregated over live clients. */
export type ProjectBrowserAttachmentPageStatusV1 =
  | { readonly status: "unknown" }
  | {
      readonly status: "reported";
      /** Live pages running `selectionId`. */
      readonly clients: number;
      /** Of those, pages where the program runs in at least one owner. */
      readonly running: number;
      /** Failing owners summed per (code, phase, cause). */
      readonly failing: readonly {
        readonly code: string;
        readonly phase: string;
        readonly cause: string;
        readonly owners: number;
      }[];
      /** Calls in flight on predecessor activations of the program, over every live page. */
      readonly draining: number;
    };

export interface RunningProjectBrowserService {
  readonly endpoint: ProjectLoopbackEndpoint;
  readonly browserUrl: string;
  close(): Promise<void>;
}

/** The current shell identity. Before any release its id is `pbe1.shell.0`. */
function encodeShellEvent(
  record: ProjectPromotionRecord | undefined,
  identity: `b3:${string}`,
): Uint8Array {
  const event: ProjectShellEventV1 = Object.freeze({ revision: 1, kind: "shell", identity });
  return encoder.encode(
    `id: ${record === undefined ? "pbe1.shell.0" : eventId(record.promotionCursor)}\n` +
      `event: ${PROJECT_SHELL_EVENT_V1}\ndata: ${JSON.stringify(event)}\n\n`,
  );
}

/** A delivery hold on an open stream; its id repeats the stream's release position. */
function encodeHoldEvent(
  record: ProjectPromotionRecord | undefined,
  hold: ProjectBrowserBootHoldV1,
): Uint8Array {
  return encoder.encode(
    `id: ${record === undefined ? "pbe1.shell.0" : eventId(record.promotionCursor)}\n` +
      `event: ${PROJECT_HOLD_EVENT_V1}\ndata: ${JSON.stringify(hold)}\n\n`,
  );
}

/**
 * A bootstrap diagnostic as an activity diagnostic. Bootstrap records carry no message; the
 * closed params are the message, so terminal, log and agent read the same coded facts.
 */
function activityDiagnostic(diagnostic: BootstrapDiagnosticV1): ProjectActivityDiagnosticV1 {
  const params = Object.entries(diagnostic.params)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(" ");
  return Object.freeze({
    code: diagnostic.code,
    message: params.length === 0 ? `${diagnostic.fault} fault` : params,
    repair: Object.freeze({ id: diagnostic.repairId, params: diagnostic.params }),
  });
}

export interface ProjectBrowserHistoryPort {
  readonly history: ProjectHistoryPortV1;
  /** Whether a service conversation's turn holds the agent writer; the browser status names it. Absent: false. */
  agentEditing?(): boolean;
  /** The recorded starter's name while no revision since the opening changed content; the browser status names it. Absent: null. */
  untouchedStarter?(): string | null;
  /** Whether every revision since the opening kept its content (`openingContentKept`); the browser status names it. Absent: false. */
  starterContent?(): boolean;
}

export interface ProjectBrowserDependencyPortV1 {
  run(operation: DependencyOperationV1): Promise<DependencyChangeResultV2>;
  confirm(changeId: string, accept: boolean): Promise<DependencyChangeResultV2>;
  status(): Pick<DependencyChangeStatusV2, "pending" | "last" | "ended" | "waiting">;
  /** The latest accepted revision's direct dependencies. */
  direct(): Promise<DependencyChangeStatusV2["direct"]>;
}

// ---------------------------------------------------------------------------------------------
// The application's generation routes. They name no
// release. The requesting browser client is the verified issued client, never a body field, and
// a repair through `repair` is always the `application` origin; Helm workspace's
// `helm-repair` is always `helm-repair` and must name the displayed head. A
// runner refusal is an answer (409, its coded diagnostic); a run record crosses without its
// requesting client id.
// ---------------------------------------------------------------------------------------------

/** The slice of the generation runner (`program-generation.ts`) the gateway serves. */
export type ProjectProgramGenerationPort = Pick<
  ProgramGeneration,
  "generate" | "repair" | "retry" | "cancel" | "cancelStartedBy" | "releaseClient" | "status"
>;

/**
 * The runtime's saver and lifetime records behind the provider's `save` and
 * `release` routes and Helm workspace's Save and Discard.
 */
export interface ProjectProgramLifetimePort {
  readonly save: ProgramSaver["save"];
  readonly end: ProgramLifetimes["end"];
}

/**
 * What the gateway needs of auth: the mounted routes, the session read, this opening's
 * signer and the route table, which only an auth-enabled composition loads (`loadProjectRouteGate`).
 */
export interface ProjectGatewayAuth extends Pick<ProjectAuth, "handle" | "readSession"> {
  mintUserAssertion(claims: UserAssertionClaims, nowMs: number): string;
  /**
   * What auth covers in this build, with the accepted project's collections as they are now. The
   * service composition always sets it; a gateway composed without it adds nothing to settings.
   */
  statement?(): Promise<ProjectAuthStatement>;
  /** The admin's account routes. The service composition always sets it. */
  readonly accountsRoute?: ProjectAccountsRoute;
  readonly routeGate: Pick<
    typeof import("./project-route-gate.js"),
    "classifyRoute" | "routeRefusal"
  >;
}

const sessionsEndedCover = (ended: SessionsEnded, userId: string, sessionId: string): boolean =>
  ended.userId === userId &&
  (ended.sessions === "all" ||
    ("only" in ended.sessions
      ? ended.sessions.only === sessionId
      : ended.sessions.except !== sessionId));

const ANONYMOUS_REQUEST: GatewayRequestIdentity = Object.freeze({ kind: "anonymous" });

/**
 * A store fault on a server function, in the coded pre-accept refusal the page's transport decodes: as
 * a bare 503 it would read as KST_SERVER_OPERATION_OUTCOME_UNKNOWN (unknown outcome), although nothing ran. A correlation
 * resolve asks about an earlier send this request learned nothing about, so that stays unknown.
 */
async function serverFunctionStoreFault(fault: Response, request: Request): Promise<Response> {
  const headers = new Headers(fault.headers);
  headers.set("x-server-function-error", "true");
  headers.set("x-server-function-format", "8");
  headers.set(
    "x-karst-correlation-state",
    request.headers.get("x-karst-correlation-resolve") === "1" ? "unknown" : "refused",
  );
  const diagnostic = (await fault.json()) as object;
  return new Response(JSON.stringify({ ok: false, ...diagnostic }), {
    status: fault.status,
    headers,
  });
}

/**
 * Routes at a fixed path whose every request carries the user to the host. HTTP entries, documents,
 * reload targets and a mount's attach resolve where they are decided, since most requests that reach
 * those branches are something else.
 */
const carriesUserAtPath = (pathname: string): boolean =>
  isProjectStoragePathname(pathname) ||
  isProjectApplicationPathname(pathname) ||
  pathname === PROGRAM_PATHS_V1.call ||
  UI_DELIVERY_USER_BOUND_PATHS.has(pathname);

export interface ProjectBrowserGatewayOptions {
  readonly browserOrigin: string;
  /** Admit this one preview origin alongside loopback, and use it for preview bootstrap URLs. */
  readonly advertisedOrigin?: string;
  /** The gateway runs under the `browser-runtime` profile: the shell bootstrap carries `karstbox` with the karstbox page origin. */
  readonly karstbox?: { readonly pageOrigin: string };
  /** The project's `execution.partialPreviewFence`: every document's bootstrap states it. */
  readonly partialPreviewFence?: true;
  /**
   * The project has never opened and records the `empty` starter (`unopenedStarter`): until the
   * first promotion, each document marks the dock's host as over an empty page.
   */
  readonly startsEmpty?: true;
  /**
   * Read per document: the service sees no model credential source (`noProviderCredentialSource`),
   * so Helm's aside is marked and Helm shows its login step before the launch reply lands.
   */
  readonly loginRequired?: () => boolean;
  /**
   * With auth enabled, answers {@link isProjectLoginPathname} paths in every phase. Absent, those
   * paths are like any other, and no request reads a session.
   */
  readonly auth?: ProjectGatewayAuth;
  /** Invocation-only `--host`; omitted binds loopback and admits only loopback Host names. */
  readonly bindHost?: string;
  /**
   * Every authoring event, in one order (`createAuthoringEvents`): served-release updates the gateway
   * applies, and the activity, history and program changes its feeds carry. Subscribed once.
   */
  readonly events: AuthoringEventsV1;
  readonly application?: ProjectBrowserApplicationAuthority;
  readonly shell: ProjectShellAssets;
  readonly mintClientId?: () => ProjectBrowserClientIdV1;
  readonly mintAttemptId?: () => BootstrapAttemptIdV1;
  /**
   * Deadline clock for issued bootstrap lifetimes (render and retention deadlines) and client ends;
   * tests inject a controlled one.
   */
  readonly clock?: ProjectBootstrapClock;
  /**
   * A client with no open feed for this long ends: from its document's serve, or from its last
   * feed's close. Default {@link PROJECT_BROWSER_CLIENT_GRACE_MS}; tests shorten it.
   */
  readonly clientGraceMs?: number;
  /** Activity bus; emits `browser-release-broadcast` after each broadcast. */
  readonly emit?: ProjectActivityEmit;
  /**
   * Effective `delivery.ssr`. With SSR enabled and an active image that
   * binds a UI plan, a document GET issues a bootstrap attempt and opens it on the exact host;
   * otherwise the CSR shell is served and the pending-activation observation (KST_SSR_ACTIVATION_PENDING) applies.
   */
  readonly ssr?: boolean;
  /**
   * The conversations port. Late-bound because the runtime builds
   * the gateway before the session set exists. Absent (or resolving to `undefined` once
   * `portsWired` settled) means the `/__karst/conversations*` and `/__karst/settings*` routes are
   * not installed: they return 404, exactly like any other unrecognized path.
   */
  readonly helm?: ProjectHelmPort | (() => ProjectHelmPort | undefined);
  /**
   * The author routes (`isAuthorRoute`): past the perimeter each crosses to authoring as data.
   * Absent, each answers as its unbound port does (404).
   */
  readonly authorRequests?: AuthorRequestsV1;
  /** Helm's Logs tab behind `/__karst/project/logs`; absent (karstbox) answers 404. */
  readonly projectLogs?: ProjectLogsRouteV1;
  /** Helm's Resources tab behind `/__karst/project/resources`; absent (karstbox) answers 404. */
  readonly projectResources?: ProjectResourcesRouteV1;
  /**
   * The project's replay slot behind `PROJECT_REPLAY_PATH` (`replay-route.ts`), read per request;
   * while it serves none, a read answers 204, a command 404.
   */
  readonly projectReplay?: Pick<ProjectReplaySlot, "current">;
  /**
   * The in-place load behind a `load` command on `PROJECT_REPLAY_PATH` (`replay-load.ts`); absent
   * (natively) a `load` answers 404.
   */
  readonly projectReplayLoad?: ProjectReplayLoad;
  /**
   * The exclusive section an in-place load runs in: conversation creates and commands, and the
   * author routes that change the project (`gateway/author.ts`), run shared, so they wait while a
   * load runs and a load waits for those in flight (`serving-exclusion.ts`). Absent, nothing waits.
   */
  readonly mutations?: ServingExclusionV1;
  /** Whether a replacement loses an app database or `.env` keys, behind `/__karst/project/status`; absent answers 404. */
  readonly projectStatus?: ProjectStatusRouteV1;
  /**
   * A request to authoring: the first and last authored lines of top-level statement `statement`
   * (its index among the module node's statements) of module `modulePath` in the sources `record`
   * serves; undefined when those sources are not at hand. A browser report naming a module-scope
   * `slot` and a `statement` is quoted with that location.
   */
  readonly locateStatement?: (
    record: Pick<ProjectPromotionRecord, "acceptedRevisionId" | "acceptedRecordId">,
    modulePath: string,
    statement: number,
  ) => Promise<{ readonly first: number; readonly last: number } | undefined>;
  /**
   * Serving's mirror of authoring's program owner index (`createProgramOwnersMirror`), which the
   * reach rule and the feed read with auth enabled: undefined until the owners are known. Unbound
   * after `portsWired`, nothing is reached.
   */
  readonly programOwners?: () => ProgramOwnersV1 | undefined;
  /**
   * A request to the attachment coordinator: check attached programs at `base`, the accepted
   * revision of the release a page asked about. Never rejects; the state it changes is posted on
   * `events` before it settles. Undefined while no coordinator runs. The selection itself arrives
   * only on `events`: without a posted one (or with `execution.attachmentHooks` off) releases and
   * snapshots carry no `attachments` field and their bytes are unchanged.
   */
  readonly checkAttachments?: (
    base: AcceptedProjectRevisionSelectorV2,
  ) => Promise<unknown> | undefined;
  /**
   * Settles once the service's open has bound every late-bound port above, or has failed. Until
   * then a route whose port is still unbound waits for it and answers from what the open bound, so
   * a page loaded while the service opens gets the answers a page loaded after it gets; and every
   * events stream opened before it ends then, so its page reconnects onto the bound ports' events
   * and re-reads their status. Absent: the ports are final, and an unbound one answers at once.
   */
  readonly portsWired?: Promise<unknown>;
  /**
   * Post: the gateway refused a posted promotion (it kept its release and holds delivery) or an
   * issued record; authoring posts the next one whole.
   */
  readonly refused?: (refusal: ServedRefusalV1) => void;
  /** Push the successor message in release events. Default {@link PUSH_INTERPRETED_SUCCESSOR_DEFAULT}. */
  readonly pushInterpretedSuccessor?: boolean;
}

export function createProjectBrowserGateway(
  options: ProjectBrowserGatewayOptions,
): ProjectBrowserGateway {
  const origin = new URL(options.browserOrigin);
  if (
    origin.protocol !== "http:" ||
    origin.hostname !== PROJECT_LOOPBACK_HOST ||
    origin.port === "" ||
    origin.pathname !== "/" ||
    origin.search !== "" ||
    origin.hash !== ""
  ) {
    throw new TypeError("project browser origin must be an exact loopback HTTP origin");
  }
  const endpoint: ProjectLoopbackEndpoint = Object.freeze({
    host: PROJECT_LOOPBACK_HOST,
    port: Number(origin.port),
  });
  const bindHost = options.bindHost ?? PROJECT_LOOPBACK_HOST;
  if (!isIPv4(bindHost)) throw new TypeError("project browser bind host must be an IPv4 address");
  const advertised =
    options.advertisedOrigin === undefined ? undefined : new URL(options.advertisedOrigin);
  if (
    advertised !== undefined &&
    ((advertised.protocol !== "http:" && advertised.protocol !== "https:") ||
      advertised.origin !== options.advertisedOrigin)
  ) {
    throw new TypeError("advertised project browser origin must be an exact HTTP or HTTPS origin");
  }
  if (options.karstbox !== undefined) {
    const page = URL.canParse(options.karstbox.pageOrigin)
      ? new URL(options.karstbox.pageOrigin)
      : undefined;
    if (
      page === undefined ||
      (page.protocol !== "http:" && page.protocol !== "https:") ||
      page.origin !== options.karstbox.pageOrigin
    ) {
      throw new TypeError("page origin must be an exact HTTP or HTTPS origin");
    }
  }
  // A non-loopback bind is an explicit operator exposure with no
  // authentication, so any Host on the port is admitted. The loopback bind keeps the closed
  // Host set, which refuses a DNS-rebinding page's domain name. A selected preview origin
  // also keeps this closed set, regardless of the internal listener's bind address.
  const exposed = bindHost !== PROJECT_LOOPBACK_HOST;
  const admittedOrigin = (host: string | null): string | undefined => {
    if (host === null) return undefined;
    if (advertised !== undefined && host.toLowerCase() === advertised.host)
      return advertised.origin;
    let parsed: URL;
    try {
      parsed = new URL(`http://${host}/`);
    } catch {
      return undefined;
    }
    if (parsed.host !== host.toLowerCase() || parsed.port !== origin.port) return undefined;
    if (
      (!exposed || advertised !== undefined) &&
      parsed.hostname !== PROJECT_LOOPBACK_HOST &&
      parsed.hostname !== "localhost"
    ) {
      return undefined;
    }
    return parsed.origin;
  };
  const mintClientId =
    options.mintClientId ?? (() => `pbc1_${randomToken(16, "hex")}` as ProjectBrowserClientIdV1);
  const mintAttemptId =
    options.mintAttemptId ??
    (() =>
      mintBootstrapAttemptId((length) =>
        globalThis.crypto.getRandomValues(new Uint8Array(length)),
      ));
  const ssr = options.ssr === true;
  const reloadCookie = projectReloadTargetCookieName(endpoint.port);
  const clearReloadCookie = Object.freeze({
    "set-cookie": `${reloadCookie}=; Path=/; Max-Age=0; SameSite=Strict; HttpOnly`,
  });
  // The projection of the served release; only `apply` below writes it.
  let phase: ProjectBrowserGateway["phase"] = "waiting";
  let active: ActiveRelease | null = null;
  /** `options.startsEmpty` until the first promotion; then each document's record decides. */
  let startsEmpty = options.startsEmpty === true;
  /** The served shell (a `shell` update). */
  let shell = options.shell;
  /**
   * Bytes of every replaced shell by content-addressed path, one copy per path, until `reset`:
   * a document that has not reloaded yet still loads its panel modules and lazy shell modules.
   */
  const replacedShellAssets = new Map<string, ProjectShellAssetBytesV1>();
  const replacedPanelModules = new Map<string, Uint8Array>();
  /** Every events answer to a known client names the current shell. */
  const withShellIdentity = (response: Response): Response => {
    response.headers.set(PROJECT_SHELL_IDENTITY_HEADER, shell.identity);
    return response;
  };
  /**
   * The current delivery hold (or startup serving hold), until delivery progress or an activation
   * supersedes it. Answered only while no release is active: a held edit of a served project keeps
   * its served release.
   */
  let held: Readonly<{ body: ProjectBrowserBootHoldV1 }> | undefined;
  let wired = options.portsWired === undefined;
  /** A late-bound port; while unbound before the open bound its ports, read again once it has. */
  const boundPort = async <T>(read: (() => T | undefined) | undefined): Promise<T | undefined> => {
    const port = read?.();
    if (port !== undefined || wired) return port;
    await options.portsWired!.catch(() => undefined);
    return read?.();
  };
  const author = options.authorRequests ?? createAuthorRequests({});
  const readHelm = (): ProjectHelmPort | undefined =>
    typeof options.helm === "function" ? options.helm() : options.helm;
  /**
   * The Helm port an authorised conversation request fetched, and the clients those requests named.
   * What a page sends outside Helm's gate (a carrier event, a render report, page events) reaches
   * Helm only through this, and only for such a client: it never fetches the port itself, so a
   * visitor's page touches no Helm state.
   */
  let reachedHelm: ProjectHelmPort | undefined;
  const helmClients = new Set<string>();
  const helmReached = (clientId: string, helm: ProjectHelmPort): void => {
    reachedHelm = helm;
    helmClients.add(clientId);
  };
  const helmReachedBy = (...clientIds: readonly (string | undefined)[]) =>
    clientIds.some((clientId) => clientId !== undefined && helmClients.has(clientId))
      ? reachedHelm
      : undefined;
  /** Every issued document's carrier; Helm's app requests read it (`ProjectBrowserGateway.carriers`). */
  const carriers = new DocumentCarrierTable();
  /** A route that needs an active release, while none is: the coded hold, else plain waiting. */
  const notServing = (): Response =>
    active === null && held !== undefined ? json(held.body, 503) : text(`project-${phase}`, 503);
  let admissionRevision = 0;
  /** Requests waiting for the next admission change ({@link GatewayCore.awaitAdmissionChange}). */
  const admissionWaiters = new Set<() => void>();
  const admissionChanged = (): void => {
    admissionRevision += 1;
    for (const wake of admissionWaiters) wake();
  };
  const awaitAdmissionChange = (
    since: number,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<boolean> => {
    if (admissionRevision !== since || signal.aborted)
      return Promise.resolve(admissionRevision !== since);
    return new Promise<boolean>((resolve) => {
      const settle = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", settle);
        admissionWaiters.delete(settle);
        resolve(admissionRevision !== since);
      };
      const timer = setTimeout(settle, timeoutMs);
      timer.unref?.();
      signal.addEventListener("abort", settle, { once: true });
      admissionWaiters.add(settle);
    });
  };
  const clients = new Map<ProjectBrowserClientIdV1, BrowserClientState>();
  /** A failed transition follows its exact predecessor reload target into the new document. */
  const failedTransitionByTarget = new Map<BootstrapAttemptIdV1, string>();
  const subscribers = new FeedSubscribers(
    options.clock ?? systemProjectBootstrapClock,
    options.clientGraceMs ?? PROJECT_BROWSER_CLIENT_GRACE_MS,
    (clientId) => endClient(clientId),
  );
  let applicationPreview: PreviewV1 | undefined;
  /** The preview's successor form; its candidate units live exactly as long as the preview. */
  let applicationPreviewInterpreted: ApplicationPreviewInterpreted | undefined;
  /**
   * Authoring's issued client records, by its `issued-record` events. The release successor route
   * looks a basis or target up here first, then in the retained releases' publications.
   */
  const issuedMirror = createIssuedRecordMirrorV1();
  const issuedRecords = issuedMirror.retention;
  /** Each promoted publication, merged from its posted delta. */
  const publications = createPublicationReceiverV1();
  /** Hand authoring a refusal as data. */
  const refuse = (
    cursor: ServedRefusalV1["cursor"],
    error: unknown,
    staged?: true,
  ): ServedRefusalV1 => {
    const coded = error as Partial<Readonly<Record<"code" | "fault" | "message", string>>> & {
      readonly repair?: Readonly<{ id: string; params?: unknown }>;
    };
    const refusal: ServedRefusalV1 = Object.freeze({
      cursor,
      ...(staged === undefined ? {} : { staged }),
      diagnostic: Object.freeze({
        code: typeof coded.code === "string" ? coded.code : "KST_PUBLICATION_HELD",
        fault: coded.fault === "user" ? "user" : "system",
        message: error instanceof Error ? error.message : String(error),
        ...(coded.repair === undefined ? {} : { repair: coded.repair }),
      }),
    });
    options.refused?.(refusal);
    return refusal;
  };
  const previewEligible = (client: BrowserClientState | undefined): boolean =>
    active !== null &&
    phase === "active" &&
    client?.installed !== undefined &&
    sameProjectBrowserCursor(client.installed, cursorOf(active.record.promotionCursor)) &&
    (client.uiMount === undefined || client.uiMount.selected === active) &&
    client.uiFailedDelivery === undefined &&
    client.uiRecoveryIssued !== true &&
    (active.record.selection === undefined || active.record.selection.mode === "latest");
  const previewNotice = (
    subscriber: Subscriber,
    kind: "preview-changed" | "preview-invalidated",
  ): void => {
    if (active === null) return;
    try {
      subscriber.controller.enqueue(
        encoder.encode(
          `id: ${eventId(active.record.promotionCursor)}\nevent: ${PREVIEW_EVENT_V1}\ndata: ${JSON.stringify({ revision: 1, kind })}\n\n`,
        ),
      );
    } catch {
      subscribers.delete(subscriber);
      subscriber.release?.();
    }
  };
  /** `notify`: pages are told; otherwise the release that follows replaces the preview. */
  const revertPreview = (notify: boolean): void => {
    if (applicationPreview === undefined) return;
    applicationPreview = undefined;
    applicationPreviewInterpreted = undefined;
    if (notify)
      for (const subscriber of [...subscribers]) previewNotice(subscriber, "preview-invalidated");
  };
  /** Recent promoted releases by cursor; the only releases a reload target may select. */
  const recent = new Map<string, ActiveRelease>();
  /**
   * End a host lease. One retry covers a transient failure; a settle lost after that is bounded by
   * the host's own idle-lease deadline, so it cannot leak the exact-image pin.
   */
  const settleHost = (
    record: ProjectPromotionRecord,
    attemptId: BootstrapAttemptIdV1,
    outcome: "transferred" | "released",
  ): void => {
    const host = options.application?.bootstrap;
    if (host === undefined) return;
    const request = Object.freeze({
      revision: 1 as const,
      kind: "settle" as const,
      attemptId,
      outcome,
    });
    void host
      .settle(record, request)
      .catch(() => host.settle(record, request))
      .catch(() => undefined);
  };
  /** Activity observation. A raw injected emit cannot affect the gateway. */
  const observe = (event: ProjectActivityEventV1): void => {
    try {
      options.emit?.(event);
    } catch {
      /* observation only */
    }
  };
  /**
   * The bootstrap, release-event and snapshot members naming what `record`'s host child serves:
   * its `PUBLIC_` environment (`record.publicEnvironment`), present (`{}` when it has no names)
   * whenever the values are known, and its server-side value (`record.serverSide`), present when
   * known; each is omitted when unknown (no record, or its host child was gone at promotion).
   *
   * Security (FILE, COMMENT): an environment save of an image with server code, a secret-only one
   * too, renews `serverSide` and re-promotes under a new cursor, so an unauthenticated page sees
   * when a save happened, though no value crosses (the live-query refresh at an apply already
   * showed the same timing). Reassess before admitting external users.
   */
  const servedFactsOfRecord = (
    record: ProjectPromotionRecord | undefined,
  ): {
    readonly publicEnvironment?: Readonly<Record<string, string>>;
    readonly serverSide?: string;
  } => ({
    ...(record?.publicEnvironment === undefined
      ? {}
      : { publicEnvironment: record.publicEnvironment }),
    ...(record?.serverSide === undefined ? {} : { serverSide: record.serverSide }),
  });
  const lifetimes = new ProjectBootstrapLifetimes({
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    settle(lifetime, outcome) {
      settleHost(lifetime.record, lifetime.attemptId, outcome);
    },
    // The window closed before the browser confirmed these fragments: neither success nor failure.
    unconfirmed(lifetime, fragments) {
      for (const fragment of fragments) {
        observe({
          kind: "ui-bootstrap-recovery",
          attemptId: lifetime.attemptId,
          boundary: activityBoundary(fragment.boundary),
          fragmentId: fragment.hydrationId,
          outcome: "unconfirmed",
        });
      }
    },
  });
  const bootstrapFailed = (
    lifetime: ProjectBootstrapLifetime,
    outcome: "failure-document" | "csr-fallback" | "refused-after-shell" | "incomplete",
    diagnostic: BootstrapDiagnosticV1,
    boundary: UiBootstrapBoundaryV1 | null,
  ): void =>
    observe({
      kind: "ui-bootstrap-failed",
      attemptId: lifetime.attemptId,
      outcome,
      boundary: boundary === null ? null : activityBoundary(boundary),
      diagnostic: activityDiagnostic(diagnostic),
    });

  const bootstrapRenderErrors = (
    lifetime: ProjectBootstrapLifetime,
    fragments: readonly UiBootstrapFailedFragmentV1[],
    handledErrors: readonly UiBootstrapHandledErrorV1[],
  ): void => {
    for (const fragment of fragments) {
      observe({
        kind: "ui-bootstrap-fragment-failed",
        attemptId: lifetime.attemptId,
        boundary: activityBoundary(fragment.boundary),
        fragmentId: fragment.hydrationId,
        diagnostic: activityDiagnostic(fragment.diagnostic),
      });
    }
    for (const handled of handledErrors) {
      observe({
        kind: "ui-bootstrap-handled-error",
        attemptId: lifetime.attemptId,
        boundary: handled.boundary === null ? null : activityBoundary(handled.boundary),
        diagnostic: activityDiagnostic(handled.diagnostic),
      });
    }
    // The browser keeps an `Errored`'s server fallback and reports nothing of it (`held`): the
    // document's render report at this cursor carries these to Helm instead. One authored code
    // caught (no boundary) names no component and is left to the activity event.
    const caught = handledErrors
      .flatMap(({ boundary, diagnostic }) => {
        if (boundary === null) return [];
        const { message } = activityDiagnostic(diagnostic);
        return [
          Object.freeze({
            code: diagnostic.code,
            fault: diagnostic.fault,
            repairId: diagnostic.repairId,
            params: Object.freeze({ ...diagnostic.params, slot: boundary.declarationSlot }),
            message,
          }),
        ];
      })
      .slice(0, SERVER_CAUGHT_MAX);
    const client = clients.get(lifetime.clientId);
    if (client !== undefined && caught.length > 0)
      client.serverCaught = Object.freeze({ cursor: lifetime.cursor, diagnostics: caught });
  };

  const issued = (
    clientId: ProjectBrowserClientIdV1,
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
  ): void => {
    const client = clients.get(clientId);
    if (client === undefined) return;
    const key = cursorKey(cursor);
    if (!client.issued.has(key)) client.issued.set(key, performance.now());
    rememberIssuedRelease(client, release);
  };
  /** The active release and the recent promotions, each once. */
  const retainedReleases = (): readonly ActiveRelease[] => [
    ...new Set([...(active === null ? [] : [active]), ...recent.values()]),
  ];
  const retainedPublications = (): readonly BoundProjectPublication[] => [
    ...new Set(retainedReleases().map((selected) => selected.publication)),
  ];
  const liveViews = new Set<{
    readonly userId: string;
    readonly sessionId: string;
    readonly admits: (role: PlatformRole | null) => boolean;
    readonly end: () => void;
  }>();
  /**
   * With auth enabled, holds one role-gated long response against its caller until their session's expiry.
   * Its frames carry conversation and history content, so unlike a query binding it cannot outlive that:
   * ending it there sends the client back to the gate, and a session `get-session` extended meanwhile
   * passes. It is recorded and then read once, because a close that ran after the gate's read and before
   * this record never saw it. A store that cannot answer ends it too, and the gate answers KST_ACCOUNT_STORE_UNAVAILABLE.
   */
  const holdLiveView = (
    auth: ProjectGatewayAuth,
    headers: Headers,
    admits: (role: PlatformRole | null) => boolean,
    { userId, sessionId, expiresAt }: Extract<GatewayRequestIdentity, { kind: "user" }>,
  ): GatewayLiveView => {
    const abort = new AbortController();
    const release = (): void => {
      clearTimeout(expiry);
      liveViews.delete(view);
    };
    const view = {
      userId,
      sessionId,
      admits,
      end: () => {
        release();
        abort.abort();
      },
    };
    const expiry = setTimeout(view.end, expiresAt - Date.now());
    expiry.unref?.();
    liveViews.add(view);
    void (async () => {
      const session = await auth.readSession(headers);
      if (
        session?.kind === "session" &&
        session.sessionId === sessionId &&
        admits(session.platformRole)
      )
        return;
      view.end();
    })().catch(view.end);
    return { signal: abort.signal, release };
  };
  /**
   * With auth enabled, who last sent each conversation a prompt, steer, follow-up or send, and from which
   * page. A turn runs on the authority of its last sender, so another author's message keeps it going.
   */
  const turnSenders = new Map<string, { readonly userId: string; readonly clientId: string }>();
  /** Cancels what `userId` last sent. Waits at most 2 s per conversation; the cancel still runs. */
  const cancelTurnsSentBy = async (userId: string): Promise<void> => {
    const helm = typeof options.helm === "function" ? options.helm() : options.helm;
    if (helm === undefined) return;
    const failed: string[] = [];
    await Promise.all(
      [...turnSenders]
        .filter(([, sender]) => sender.userId === userId)
        .map(async ([conversationId, sender]) => {
          turnSenders.delete(conversationId);
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const answer = await Promise.race([
              helm.command(sender.clientId, conversationId, {
                id: `demotion-${crypto.randomUUID()}`,
                command: { type: "cancel" },
              }),
              new Promise<undefined>((resolve) => {
                timer = setTimeout(resolve, 2_000, undefined);
              }),
            ]);
            if (answer?.ok === false) failed.push(conversationId);
          } catch {
            failed.push(conversationId);
          } finally {
            clearTimeout(timer);
          }
        }),
    );
    if (failed.length > 0) throw new Error(`turns did not cancel: ${failed.join(", ")}`);
  };
  /** Every host child a query binding can be on: the active release, a recent one, an attempt or a mount. */
  const liveBindingRecords = (): ReadonlySet<ProjectPromotionRecord> => {
    const records = new Set(retainedReleases().map((selected) => selected.record));
    for (const client of clients.values()) {
      if (client.attempt !== undefined) records.add(client.attempt.record);
      if (client.uiMount !== undefined) records.add(client.uiMount.selected.record);
    }
    return records;
  };
  /**
   * An app role change closes this user's query bindings and nothing else, so a refetch reads under the
   * new roles. `closeEndedSessionLiveViews` cannot serve it: without a role it reads as ending sessions,
   * which ends their views, and with `null` it reads as a demotion, which cancels their turns and generations.
   */
  const closeUserQueryBindings = async (userId: string): Promise<void> => {
    await options.application?.closeQueryBindings?.(liveBindingRecords(), {
      userId,
      sessions: "all",
    });
  };
  /**
   * Ending sessions ends each role-gated long response of theirs at once; changing the role they hold
   * ends those the new role no longer admits. Either closes their live query bindings wherever a stream
   * can be: on the active release, a recent one, or the release a page's attempt or mount still runs
   * against. A role below author also cancels the turns that person last sent and the generations
   * they started on project programs; ending sessions alone does not, since signing out is not a
   * withdrawal of authority. A page's feed keeps running under who it may now name.
   */
  const closeEndedSessionLiveViews = async (
    ended: SessionsEnded,
    newRole?: PlatformRole | null,
  ): Promise<void> => {
    for (const subscriber of subscribers) {
      const viewer = subscriber.viewer;
      if (viewer?.userId == null || !sessionsEndedCover(ended, viewer.userId, viewer.sessionId!))
        continue;
      subscriber.viewer =
        newRole === undefined
          ? ANONYMOUS_FEED_VIEWER
          : Object.freeze({ ...viewer, tier: programTier(newRole) });
    }
    for (const view of [...liveViews]) {
      if (
        sessionsEndedCover(ended, view.userId, view.sessionId) &&
        (newRole === undefined || !view.admits(newRole))
      ) {
        view.end();
      }
    }
    const demoted =
      newRole !== undefined &&
      options.auth?.routeGate.routeRefusal("author", { role: newRole }) !== undefined;
    // Each runs to its end whatever another does, and a failure of any of them reaches the caller.
    const settled = await Promise.allSettled([
      ...(demoted
        ? [cancelTurnsSentBy(ended.userId), author.program("cancelStartedBy", ended.userId)]
        : []),
      options.application?.closeQueryBindings?.(liveBindingRecords(), ended),
    ]);
    const failures = settled.flatMap((result) =>
      result.status === "rejected"
        ? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
        : [],
    );
    if (failures.length > 0) throw new Error(failures.join("; "));
  };
  const rememberRecent = (selected: ActiveRelease): void => {
    const key = cursorKey(cursorOf(selected.record.promotionCursor));
    recent.delete(key);
    recent.set(key, selected);
    while (recent.size > RECENT_RELEASES) recent.delete(recent.keys().next().value!);
  };
  /** The attachment coordinator's state as last posted on `events`; null while none runs. */
  let attachmentState: AttachmentStateV1 | null = null;
  /** The posted selection when it is built for exactly this promotion's accepted base. */
  const attachmentsFor = (
    record: ProjectPromotionRecord,
  ): ProjectBrowserAttachmentsV1 | undefined => {
    if (attachmentState?.kind !== "selection") return undefined;
    const selection = attachmentState.selection;
    const base = selection.composition.base;
    if (
      base.acceptedRevisionId !== record.acceptedRevisionId ||
      base.acceptedRecordId !== record.acceptedRecordId
    )
      return undefined;
    // The incarnation is the selection's own, so the pair a page checks cannot tear.
    return Object.freeze({ hostIncarnation: selection.scope.hostIncarnation, selection });
  };
  const attachmentsPending = (record: ProjectPromotionRecord): boolean =>
    attachmentState !== null &&
    attachmentState.kind !== "hooks-off" &&
    !(
      attachmentState.kind === "selection" &&
      attachmentState.settled &&
      attachmentsFor(record) !== undefined
    );
  /**
   * Each posted selection goes to every page as an `attachment-selection` event, whatever base it
   * is built for: a page running another base keeps its own selection and refetches.
   */
  const broadcastAttachments = (): void => {
    const position = active;
    if (position === null || attachmentState?.kind !== "selection") return;
    const selection = attachmentState.selection;
    const bytes = encodeAttachmentEvent(
      position.record,
      Object.freeze({ hostIncarnation: selection.scope.hostIncarnation, selection }),
    );
    for (const subscriber of [...subscribers]) {
      try {
        subscriber.controller.enqueue(bytes);
      } catch {
        subscribers.delete(subscriber);
        subscriber.release?.();
      }
    }
  };
  /** The interpreted successor of `selected`'s manifest record against `have`, or undefined when it publishes none. */
  const releaseSuccessor = (selected: ActiveRelease, want: string, have: string | null) => {
    // A publication publishes only its manifest's record. The retained record is this issuer's own,
    // so the publication's bytes are read and verified only without it.
    const retained =
      want === publicationInterpretedRecordId(selected.publication)
        ? issuedRecords.record(want)
        : undefined;
    const target = retained ?? publishedIssuedRecordV1(selected.publication, want);
    if (target === undefined) return undefined;
    return issueInterpretedSuccessorV1({
      target,
      basis: issuedRecords.resolveBasis(have, retainedPublications()),
      transition: issuedRecords.transition(want) ?? null,
      binding: Object.freeze({
        kind: "release" as const,
        revision: selected.release as unknown as NfOpaqueRefV1,
      }),
    });
  };
  const pushSuccessor = options.pushInterpretedSuccessor ?? PUSH_INTERPRETED_SUCCESSOR_DEFAULT;
  /**
   * Releases only: the message for `selected`'s record against the record of
   * the previously published release, which most pages run. Program messages bind a per-activation
   * and per-browser basis, so they are never pushed. Any fault leaves the event bare: the page then
   * requests, and the request reports it.
   */
  const pushedSuccessorFor = (
    selected: ActiveRelease,
    previous: ActiveRelease | null,
  ): PushedSuccessorBytes | undefined => {
    if (!pushSuccessor || previous === null || selected.record.selection !== undefined)
      return undefined;
    try {
      const want = publicationInterpretedRecordId(selected.publication);
      const basis = publicationInterpretedRecordId(previous.publication);
      if (want === null || basis === null) return undefined;
      const issued = releaseSuccessor(selected, want, basis);
      if (issued === undefined || issued.basis !== basis) return undefined;
      return Object.freeze({ basis, want, message: issued.bytes });
    } catch {
      return undefined;
    }
  };
  /**
   * Releases only: the manifest text the revision route answers for `selected` (`revisionManifest`),
   * so a page installs without reading it. Absent for a viewing switch, which reloads the document.
   */
  const revisionManifestFor = (selected: ActiveRelease): string | undefined => {
    if (selected.record.selection !== undefined) return undefined;
    try {
      const manifest = publicationRevisionManifest(selected.publication);
      return manifest.digest === selected.release.revision.digest ? manifest.text : undefined;
    } catch {
      // Any fault leaves the event bare: the page reads the manifest.
      return undefined;
    }
  };
  const broadcast = (
    selected: ActiveRelease,
    previous: ActiveRelease | null = null,
    follow?: PreviewReleaseFollowV1,
  ): void => {
    const bytes = encodeEvent(
      selected.record,
      selected.release,
      servedFactsOfRecord(selected.record),
      false,
      attachmentsFor(selected.record),
      pushedSuccessorFor(selected, previous),
      revisionManifestFor(selected),
      follow,
    );
    workMark("project-service.release-broadcast", {
      seq: selected.record.acceptedHead.seq,
      browsers: subscribers.size,
    });
    workCount("project-service.release-event.bytes", bytes.byteLength);
    for (const subscriber of [...subscribers]) {
      if (
        clients.get(subscriber.clientId)?.uiHeldTransition ===
        cursorKey(cursorOf(selected.record.promotionCursor))
      )
        continue;
      issued(subscriber.clientId, cursorOf(selected.record.promotionCursor), selected.release);
      try {
        subscriber.controller.enqueue(bytes);
      } catch {
        subscribers.delete(subscriber);
        subscriber.release?.();
      }
    }
    try {
      options.emit?.({ kind: "browser-release-broadcast", browsers: subscribers.size });
    } catch {
      // A raw injected emit cannot affect the gateway.
    }
  };
  const closeSubscribers = (): void => {
    for (const subscriber of subscribers) {
      subscriber.release?.();
      try {
        subscriber.controller.close();
      } catch {
        /* already closed */
      }
    }
    subscribers.clear();
  };
  // A feed opened before the ports were bound ends, so its page reconnects and reads them.
  void options.portsWired
    ?.catch(() => undefined)
    .then(() => {
      wired = true;
      closeSubscribers();
    });
  // KST_SSR_ACTIVATION_PENDING (`docs/specs/client-delivery.md#server-rendering`): called once per
  // genuine activation/promotion transition (never per request). Silent
  // while SSR is off or the activated publication carries a UI plan, by the
  // same test that chooses its documents; stops on its own once one does.
  const maybeEmitSsrPendingActivation = (selected: ActiveRelease): void => {
    if (!ssr) return;
    if (publicationHasUiPlan(selected.publication)) return;
    const diagnostic = ssrPendingUiPlanActivation();
    try {
      options.emit?.({
        kind: "ssr-pending-activation",
        diagnostic: Object.freeze({
          code: diagnostic.code,
          message: diagnostic.message,
          repair: diagnostic.repair,
        }),
      });
    } catch {
      // A raw injected emit cannot affect the gateway.
    }
  };

  // Only releases actually admitted in this service incarnation can be replayed. A cursor
  // outside this retained window resynchronizes to the current in-memory release.
  const replayAfter = (cursor: ProjectPromotionCursor): ProjectPromotionReplay => {
    const latest = active?.record;
    if (latest === undefined) return { kind: "replay", records: [] };
    const records = [...recent.values()].map((selected) => selected.record);
    const floor = records[0]?.promotionCursor;
    if (
      cursor.epoch !== latest.promotionCursor.epoch ||
      floor === undefined ||
      cursor.seq < floor.seq
    ) {
      return { kind: "resync", latest };
    }
    return {
      kind: "replay",
      records: records.filter((record) => record.promotionCursor.seq > cursor.seq),
    };
  };

  /** One step of a client's release: its throw skips no other step and reaches no caller. */
  const releaseStep = (run: () => void): void => {
    try {
      run();
    } catch {
      // The step's owner is gone or broken; the client ends regardless.
    }
  };
  /**
   * The client's document is gone: its UI delivery settles and its mount retires on the host, its
   * program activations are released, and its conversation stream ends and its set clears. Each
   * step runs on its own, so it never throws (a timer runs it for an ended client).
   */
  const releaseClient = (clientId: ProjectBrowserClientIdV1, client: BrowserClientState): void => {
    const delivery = client.uiDelivery;
    if (delivery !== undefined) {
      releaseStep(() => delivery.cancelDeadline());
      releaseStep(() => {
        void options.application?.uiDelivery
          ?.settle(
            delivery.hostRecord,
            Object.freeze({
              revision: 1,
              kind: "settle",
              deliveryId: delivery.deliveryId,
              outcome: "released",
            }),
          )
          .catch(() => undefined);
      });
    }
    for (const level of client.uiLevels?.values() ?? []) releaseStep(() => level.cancel());
    client.uiLevels?.clear();
    const mount = client.uiMount;
    if (mount !== undefined) {
      releaseStep(() => {
        void options.application?.uiDelivery
          ?.retire(
            mount.selected.record,
            Object.freeze({
              revision: 1,
              kind: "retire",
              mountId: mount.mountId,
            }),
          )
          .catch(() => undefined);
      });
    }
    void Promise.resolve()
      .then(() => author.program("releaseClient", clientId))
      .catch(() => undefined);
    releaseStep(() => readHelm()?.releaseClient?.(clientId));
  };
  /**
   * A client with no open feed for the client grace ends; its page, if it wakes, is refused
   * (`project-client-refused`) and reloads.
   */
  const endClient = (clientId: ProjectBrowserClientIdV1): void => {
    const client = clients.get(clientId);
    if (client === undefined) return;
    clients.delete(clientId);
    helmClients.delete(clientId);
    carriers.forget(clientId);
    releaseClient(clientId, client);
  };
  /** Every client is refused from now on and reloads onto the current shell. */
  const forgetClients = (): void => {
    lifetimes.retireAll();
    recent.clear();
    failedTransitionByTarget.clear();
    replacedShellAssets.clear();
    replacedPanelModules.clear();
    for (const [clientId, client] of clients) releaseClient(clientId, client);
    clients.clear();
    helmClients.clear();
    carriers.clear();
    closeSubscribers();
    subscribers.forgetAll();
  };

  /** Apply one served-release update, in the order the owner posted it. */
  const apply = (update: ServedReleaseUpdateV1): void => {
    switch (update.kind) {
      case "promoted": {
        let publication: BoundProjectPublication;
        try {
          publication = publications.receive(update.publication);
        } catch (error) {
          // Keep the served release, hold delivery and tell authoring: never wrong files.
          const refusal = refuse(update.record.promotionCursor, error);
          revertPreview(true);
          held = Object.freeze({
            body: projectBrowserBootHoldV1("promotion-pending", refusal.diagnostic),
          });
          if (active === null) closeSubscribers();
          return;
        }
        const record: ProjectPromotionRecord = Object.freeze({
          ...update.record,
          publication,
          publicationReceipt: publication.receipt,
        });
        const selected: ActiveRelease = Object.freeze({
          record,
          publication,
          release: update.release,
        });
        // The release broadcast below replaces each page's preview in the task that installs it;
        // a revert notice now would paint the old saved page until that install.
        revertPreview(false);
        const previous = active;
        active = selected;
        startsEmpty = false;
        rememberRecent(selected);
        phase = "active";
        held = undefined;
        admissionChanged();
        maybeEmitSsrPendingActivation(selected);
        broadcast(selected, previous, update.follow);
        return;
      }
      case "staged": {
        try {
          publications.stage(update.publication);
        } catch (error) {
          // Nothing is served from it. Serving holds no list, so authoring resets its codec and
          // its promotion posts whole; a promotion naming the stage that crossed before that
          // reset is refused as a crossing mismatch.
          publications.reset();
          refuse(null, error, true);
          return;
        }
        // Read now, while the host activates, not in the broadcast; each is kept per publication.
        // A fault here is the broadcast's own to meet, which then leaves the event bare.
        const staged = publications.staged()!;
        try {
          publicationInterpretedRecordId(staged);
          publicationRevisionManifest(staged);
        } catch {
          // The broadcast reads them again.
        }
        return;
      }
      case "closed":
        phase = update.phase;
        admissionChanged();
        return;
      case "reset":
        phase = "waiting";
        active = null;
        admissionChanged();
        forgetClients();
        return;
      case "held":
        held = update.body === undefined ? undefined : Object.freeze({ body: update.body });
        // Authoring stopped: no host will bind again, so a server call waiting for one answers
        // now. Every open stream carries the hold and stays open, so its page shows the hold
        // beside the release it keeps at once: `karst start` closes this gateway right after a
        // `restarting` hold, before a reconnect could read it. Only a restarted service lifts it.
        if (
          held?.body.diagnostic.code === "KST_AUTHORING_STOPPED" ||
          held?.body.diagnostic.code === "KST_AUTHORING_STOPPED_NOT_RESTARTED"
        ) {
          admissionChanged();
          const bytes = encodeHoldEvent(active?.record, held.body);
          for (const subscriber of [...subscribers]) {
            try {
              subscriber.controller.enqueue(bytes);
            } catch {
              subscribers.delete(subscriber);
              subscriber.release?.();
            }
          }
          return;
        }
        // A page on a pre-publication stream reconnects and reads the coded hold.
        if (held !== undefined && active === null) closeSubscribers();
        return;
      case "preview": {
        // A preview of a release this projection does not serve (one it refused) is not shown.
        if (
          active === null ||
          releaseIdentityKey(update.preview.release) !== releaseIdentityKey(active.release)
        )
          return;
        // The candidate crossed without what its saved record holds: that record is a leased copy
        // or the active release's own. Any other is refused, coded, and the page keeps the saved
        // release; an earlier preview is replaced, so it ends too.
        const { next: posted, ...served } = update.interpreted;
        let saved: IssuedRecordV1 | undefined;
        let next: IssuedRecordV1;
        try {
          saved =
            issuedRecords.record(posted.basis) ??
            (publicationInterpretedRecordId(active.publication) === posted.basis
              ? publishedIssuedRecordV1(active.publication, posted.basis)
              : undefined);
          if (saved === undefined)
            throw projectPublicationHeld(
              `preview record ${posted.id} names saved record ${posted.basis}, which serving does not hold`,
              undefined,
              "crossing-mismatch",
            );
          next = receivePreviewRecordV1(posted, saved);
        } catch (error) {
          revertPreview(true);
          throw error;
        }
        applicationPreview = update.preview;
        applicationPreviewInterpreted = Object.freeze({
          ...served,
          saved: Object.freeze({ id: saved.id, roster: saved.roster }),
          next,
        });
        for (const subscriber of [...subscribers])
          if (previewEligible(clients.get(subscriber.clientId)))
            previewNotice(subscriber, "preview-changed");
        return;
      }
      case "preview-reverted":
        revertPreview(true);
        return;
      case "shell": {
        if (update.shell.identity === shell.identity) return;
        const next = projectShellAssetsFromData(update.shell);
        const retired = shell.retiredBytes();
        for (const [path, bytes] of retired.assets) replacedShellAssets.set(path, bytes);
        for (const [url, bytes] of retired.panelModules) replacedPanelModules.set(url, bytes);
        shell = next;
        if (!update.notify) return;
        const bytes = encodeShellEvent(active?.record, shell.identity);
        for (const subscriber of [...subscribers]) {
          try {
            subscriber.controller.enqueue(bytes);
          } catch {
            subscribers.delete(subscriber);
            subscriber.release?.();
          }
        }
        return;
      }
    }
  };
  // Every authoring event arrives here, in one order; route modules listen to their kinds.
  const listening: { [K in GatewayEventKind]: Set<(event: GatewayEvent<K>) => void> } = {
    activity: new Set(),
    "history-changed": new Set(),
    program: new Set(),
    "program-generation": new Set(),
    "program-name": new Set(),
    "program-question": new Set(),
  };
  options.events.subscribe((event) => {
    if (event.kind === "served") {
      apply(event.update);
      return;
    }
    if (event.kind === "issued-record" || event.kind === "issued-record-released") {
      try {
        issuedMirror.apply(event);
      } catch (error) {
        // The record is not held: a successor reads its published bytes instead.
        refuse(null, error);
        throw error;
      }
      return;
    }
    if (event.kind === "attachments") {
      attachmentState = event.state;
      broadcastAttachments();
      return;
    }
    // Helm, its mirror and serving's owner mirror (`program-owners-mirror.ts`) apply these.
    if (
      event.kind === "catalog-values" ||
      event.kind === "agent-attachments" ||
      event.kind === "program-links" ||
      event.kind === "program-owners" ||
      event.kind === "created-programs"
    )
      return;
    const kind: GatewayEventKind = event.kind;
    // One feed's failure costs no other feed the event; the port reports what was thrown.
    const errors: unknown[] = [];
    for (const listener of [...listening[kind]]) {
      try {
        (listener as (event: AuthoringEventV1) => void)(event);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, `${kind} listeners failed`);
  });
  const listen: GatewayCore["listen"] = (kind, listener) => {
    const set = listening[kind] as Set<typeof listener>;
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  };

  /**
   * What the route modules read of this gateway. The getters read the projection only `apply`
   * writes, live at each read.
   */
  const core: GatewayCore = Object.freeze({
    options,
    author,
    get phase() {
      return phase;
    },
    get active() {
      return active;
    },
    get startsEmpty() {
      return startsEmpty;
    },
    get shell() {
      return shell;
    },
    get held() {
      return held;
    },
    get admissionRevision() {
      return admissionRevision;
    },
    awaitAdmissionChange,
    listen,
    get applicationPreview() {
      return applicationPreview;
    },
    get applicationPreviewInterpreted() {
      return applicationPreviewInterpreted;
    },
    ssr,
    reloadCookie,
    clearReloadCookie,
    mintClientId,
    mintAttemptId,
    clients,
    subscribers,
    recent,
    lifetimes,
    failedTransitionByTarget,
    replacedShellAssets,
    replacedPanelModules,
    turnSenders,
    issuedRecords,
    notServing,
    boundPort,
    readHelm,
    helmReached,
    helmReachedBy,
    withShellIdentity,
    servedFactsOfRecord,
    bootstrapFailed,
    bootstrapRenderErrors,
    issued,
    settleHost,
    observe,
    replayAfter,
    attachmentsFor,
    attachmentsPending,
    previewEligible,
    previewNotice,
    retainedReleases,
    retainedPublications,
    releaseSuccessor,
  });
  // Inner requests re-enter `handle`, so each passes the whole perimeter on its own path.
  const streamMux = createStreamMux({
    handle: (request, socket) => gateway.handle(request, socket),
    // A carrier needs no role, so its events stop at the gateway's own record. Helm hears of one
    // only for a document that already reached it, and reads the record for the rest.
    opened: (clientId, tabId) => {
      if (!clients.has(clientId as ProjectBrowserClientIdV1)) return;
      carriers.opened(clientId, tabId);
      helmReachedBy(clientId)?.carrierOpened?.(clientId);
    },
    ended: (clientId) => {
      if (carriers.ended(clientId)) helmReachedBy(clientId)?.carrierEnded?.(clientId);
    },
  });
  const gateway: ProjectBrowserGateway = {
    endpoint,
    bindHost,
    ...(advertised === undefined ? {} : { advertisedOrigin: advertised.origin }),
    get phase() {
      return phase;
    },
    get activeRecord() {
      return active?.record ?? null;
    },
    listeners: (kind) => listening[kind].size,
    httpEntryRequestBodyLimit(pathname: string): number | undefined {
      if (phase !== "active" || active === null || !isHttpEntryPathname(pathname)) return undefined;
      const matcher = httpEntryMatcherOf(active);
      return matcher !== null && matcher(pathname, "POST").kind !== "none"
        ? HTTP_ENTRY_MAX_BODY_BYTES
        : undefined;
    },
    feedClients: () => new Set([...subscribers].map((subscriber) => subscriber.clientId)),
    close: () => subscribers.close(),
    carriers,
    async attachmentPageStatus(programId, selectionId) {
      const live = gateway.feedClients();
      let pages = 0;
      let running = 0;
      let draining = 0;
      const failing = new Map<
        string,
        { code: string; phase: string; cause: string; owners: number }
      >();
      for (const [clientId, client] of clients) {
        const status = client.attachmentStatus;
        if (status === undefined || !live.has(clientId)) continue;
        for (const row of status.draining) if (row.programId === programId) draining += row.calls;
        if (status.runningSelectionId !== selectionId) continue;
        pages += 1;
        const program = status.programs.find((row) => row.programId === programId);
        if (program === undefined) continue;
        if (program.phase === "running" && program.environments > 0) running += 1;
        for (const failure of program.failures) {
          const key = JSON.stringify([failure.code, failure.phase, failure.cause]);
          const row = failing.get(key) ?? {
            code: failure.code,
            phase: failure.phase,
            cause: failure.cause,
            owners: 0,
          };
          row.owners += failure.owners;
          failing.set(key, row);
        }
      }
      if (pages === 0 && draining === 0) return Object.freeze({ status: "unknown" as const });
      return Object.freeze({
        status: "reported" as const,
        clients: pages,
        running,
        draining,
        failing: Object.freeze([...failing.values()].map((row) => Object.freeze(row))),
      });
    },
    get diagnostics() {
      return Object.freeze(
        [...clients.values()].flatMap((client) => (client.diagnostic ? [client.diagnostic] : [])),
      );
    },
    async handle(incoming: Request, socket?: HttpClientInfo): Promise<Response> {
      // Auth enabled or disabled, ahead of every route, so no carrier below can pass a client's value on.
      let request = incoming;
      if (incoming.headers.has(USER_ASSERTION_HEADER)) {
        const headers = new Headers(incoming.headers);
        headers.delete(USER_ASSERTION_HEADER);
        request = new Request(incoming, { headers });
      }
      let url: URL;
      try {
        url = new URL(request.url);
      } catch {
        return text("project-bad-request", 400);
      }
      const servedOrigin = admittedOrigin(request.headers.get("host"));
      const requestOrigin = request.headers.get("origin");
      if (
        servedOrigin === undefined ||
        url.origin !== servedOrigin ||
        (requestOrigin !== null && requestOrigin !== servedOrigin)
      ) {
        return text("project-origin-refused", 403);
      }
      const pathname = url.pathname;
      // Host bootstrap control routes are bearer-only host routes; browsers never reach them.
      if (
        isUiBootstrapPathname(pathname) ||
        isUiDeliveryHostPathname(pathname) ||
        pathname === QUERY_BINDING_CLOSE_PATH_V1 ||
        pathname === REPLAY_INVOKE_PATH_V1
      ) {
        return text("project-host-control-route-refused", 404);
      }
      if (
        (pathname === PROJECT_BROWSER_PATHS_V1.clientState ||
          pathname === PROJECT_BROWSER_PATHS_V1.renderReport ||
          pathname === PROJECT_BROWSER_PAGE_EVENTS_PATH ||
          pathname === PROJECT_BROWSER_DIAGNOSTIC_PATH ||
          pathname === PROJECT_BROWSER_ATTACHMENT_STATUS_PATH ||
          pathname === PROJECT_RELOAD_TARGET_PATH ||
          pathname === PROJECT_RELOAD_TARGET_CANCEL_PATH ||
          pathname === PROJECT_BOOTSTRAP_RECOVERY_PATH ||
          pathname === CONVERSATION_PATHS_V1.subscriptions ||
          pathname === CONVERSATION_PATHS_V1.collection ||
          parseConversationCommandsPathV1(pathname) !== null ||
          pathname === INTERPRETED_SUCCESSOR_PATH_V1 ||
          pathname === PROJECT_UI_DELIVERY_PATHS_V1.frames ||
          pathname === PROJECT_UI_DELIVERY_PATHS_V1.settle ||
          pathname === PROJECT_UI_DELIVERY_PATHS_V1.recover ||
          pathname === PROJECT_UI_DELIVERY_PATHS_V1.retire ||
          pathname === PROJECT_UI_DELIVERY_PATHS_V1.navigate ||
          pathname === PROJECT_UI_DELIVERY_PATHS_V1.receipt ||
          pathname === PROJECT_UI_DELIVERY_PATHS_V1.discardPromotion ||
          pathname === HISTORY_PATHS.commands ||
          pathname === SETTINGS_COMMANDS_PATH ||
          pathname === DEPENDENCY_COMMANDS_PATH ||
          pathname === CONFIGURATION_COMMANDS_PATH ||
          pathname === SECRETS_COMMANDS_PATH ||
          pathname === PROJECT_RESTART_PATH ||
          pathname === PROJECT_RESET_PATH ||
          pathname === PROJECT_EXPORT_PATH ||
          pathname === PROJECT_DEPLOY_PATH ||
          pathname === SETTINGS_LOGIN_ANSWER_PATH ||
          pathname === STREAM_MUX_CONTROL_PATH ||
          isApplicationProjectionPathV1(pathname) ||
          isAppStylesheetPathV1(pathname) ||
          isProgramPathV1(pathname) ||
          isProgramGenerationPathV1(pathname) ||
          isProgramWorkspacePathV1(pathname) ||
          pathname.startsWith("/__karst/program/questions/") ||
          (options.auth !== undefined && isProjectLoginPathname(pathname))) &&
        request.method === "POST" &&
        requestOrigin !== servedOrigin
      ) {
        return text("project-origin-refused", 403);
      }
      // Before any phase check: a visitor signs in with the application down or broken.
      if (options.auth !== undefined && isProjectLoginPathname(pathname)) {
        if (pathname === PROJECT_USER_TAG_PATH && request.method === "GET") {
          const read = await options.auth.readSession(request.headers);
          if (read?.kind === "fault") return read.response;
          return new Response(null, {
            status: 204,
            headers: {
              [PROJECT_USER_TAG_HEADER]: pageUserTag(read?.userId ?? null),
              "cache-control": "no-store",
            },
          });
        }
        return options.auth.handle(request, socket, closeEndedSessionLiveViews);
      }
      /** Set by {@link resolveIdentity}; every host carrier below calls it as it sends. */
      let mintAssertion: MintRequestAssertion | undefined;
      /** The claims {@link mintAssertion} signs, set with it. */
      let assertionClaims: UserAssertionClaims | undefined;
      /** Set with it; null is anonymous, and stays null with auth disabled. */
      let requestUserId: string | null = null;
      let identityRead: Promise<GatewayRequestIdentity> | undefined;
      /**
       * This request's identity, read at most once. A state-changing request with no same-origin
       * Origin stays anonymous without reading: a webhook runs as nobody, and a cross-site POST
       * cannot act as the user whose cookie it arrived with (a foreign Origin is refused above).
       * FILE (COMMENT, security-finding-triage): a cross-site top-level GET carries the `SameSite=Lax`
       * cookie and acts as the user, so a GET handler that changes state is open to that link.
       */
      const requestIdentity = (auth: ProjectGatewayAuth): Promise<GatewayRequestIdentity> =>
        (identityRead ??=
          request.method !== "GET" && request.method !== "HEAD" && requestOrigin !== servedOrigin
            ? Promise.resolve(ANONYMOUS_REQUEST)
            : auth.readSession(request.headers).then((read) => {
                if (read === null) return ANONYMOUS_REQUEST;
                if (read.kind === "fault") return read;
                const { userId, name, email, sessionId, expiresAt, platformRole, roles } = read;
                return Object.freeze({
                  kind: "user" as const,
                  userId,
                  name,
                  email,
                  sessionId,
                  expiresAt,
                  platformRole,
                  roles,
                });
              }));
      /** Readies {@link mintAssertion}, or answers the store fault this request must end with. */
      const resolveIdentity = async (auth: ProjectGatewayAuth): Promise<Response | undefined> => {
        const identity = await requestIdentity(auth);
        if (identity.kind === "fault") return identity.response;
        if (identity.kind === "user") {
          const claims = Object.freeze({
            sub: identity.userId,
            sid: identity.sessionId,
            name: identity.name,
            email: identity.email,
            platformRole: identity.platformRole,
            roles: identity.roles,
          });
          requestUserId = identity.userId;
          assertionClaims = claims;
          mintAssertion = () => auth.mintUserAssertion(claims, Date.now());
        }
        return undefined;
      };
      /** This request's role, from the one session read above. */
      const requestRole = (auth: ProjectGatewayAuth): Promise<GatewayRequestRole> =>
        requestIdentity(auth).then<GatewayRequestRole>((identity) =>
          identity.kind === "user" ? { kind: "role", role: identity.platformRole } : identity,
        );
      /**
       * Set once the gate admits a caller to a route a role holds. `tier`: what the view shows depends
       * on it, so it ends once the caller's role leaves that tier, though the route may still admit them.
       */
      let holdAdmittedView: ((tier?: ProgramTier) => GatewayLiveView) | undefined;
      /** The signed-in caller the gate admitted to a route a role holds. */
      let admittedUserId: string | undefined;
      // Ahead of every route below, on the pathname each of them matches, so a refused route's
      // handler and its port are never reached.
      if (options.auth !== undefined) {
        const { auth } = options;
        const { requires } = auth.routeGate.classifyRoute(pathname);
        if (requires !== "none") {
          const caller = await requestRole(auth);
          if (caller.kind === "fault") return caller.response;
          const refused = auth.routeGate.routeRefusal(
            requires,
            caller.kind === "role" ? caller : null,
          );
          if (refused !== undefined) return refused;
          const identity = await requestIdentity(auth);
          if (identity.kind === "user") {
            if (pathname === auth.accountsRoute?.path) {
              return auth.accountsRoute.handle(
                request,
                identity.userId,
                closeEndedSessionLiveViews,
                closeUserQueryBindings,
              );
            }
            holdAdmittedView = (tier) =>
              holdLiveView(
                auth,
                request.headers,
                tier === undefined
                  ? (role) => auth.routeGate.routeRefusal(requires, { role }) === undefined
                  : (role) => programTier(role) === tier,
                identity,
              );
            admittedUserId = identity.userId;
          }
        }
      }
      // Past the Origin checks and the gate (its `none` row): the carrier carries no user, and each
      // inner request meets both again on its own path.
      const muxed = streamMux.route(request, socket);
      if (muxed !== undefined) return muxed;
      if (options.auth !== undefined && carriesUserAtPath(pathname)) {
        const fault = await resolveIdentity(options.auth);
        if (fault !== undefined)
          return isProjectApplicationPathname(pathname)
            ? serverFunctionStoreFault(fault, request)
            : fault;
      }
      const rq: GatewayRequest = {
        request,
        url,
        pathname,
        servedOrigin,
        requestOrigin,
        get mintAssertion() {
          return mintAssertion;
        },
        get assertionClaims() {
          return assertionClaims;
        },
        get requestUserId() {
          return requestUserId;
        },
        requestIdentity,
        resolveIdentity,
        requestRole,
        holdAdmittedView,
        admittedUserId,
      };
      const stored = storageRoute(core, rq);
      if (stored !== undefined) return stored;
      const httpEntryRelease = httpEntryReleaseOf(core, rq);
      const answered =
        httpEntryRoute(core, rq, httpEntryRelease) ??
        documentRootRoute(core, rq) ??
        shellAssetRoute(core, rq);
      if (answered !== undefined) return answered;
      const clientId = request.headers.get(
        PROJECT_BROWSER_CLIENT_HEADER,
      ) as ProjectBrowserClientIdV1 | null;
      const client = clientId === null ? undefined : clients.get(clientId);
      const page: GatewayPage = { clientId, client };
      const delivered = uiDeliveryRoutes(core, rq, page) ?? bootstrapRecoveryRoute(core, rq, page);
      if (delivered !== undefined) return delivered;
      // An attempt-scoped exchange resolves to its issued lifetime's release, not `active`.
      // A foreign, ended or expired attempt refuses with its code; it never falls back to `active`.
      let attempt: ProjectBootstrapLifetime | undefined;
      const attemptHeader = request.headers.get(PROJECT_BOOTSTRAP_ATTEMPT_HEADER);
      if (attemptHeader !== null) {
        if (client === undefined) return text("project-client-refused", 403);
        const exchange = lifetimes.resolveExchange(attemptHeader, clientId!);
        if (exchange.kind === "refused")
          return json(uiBootstrapRefusalBody(exchange.diagnostic), 410);
        if (exchange.kind === "attempt") attempt = exchange.lifetime;
      }
      const attemptScoped =
        attempt !== undefined &&
        (pathname === PROJECT_BROWSER_PATHS_V1.clientState ||
          pathname === PROJECT_BROWSER_DIAGNOSTIC_PATH);
      const routed =
        previewRoutes(core, rq, page) ??
        feedHold(core, rq, page, attemptScoped) ??
        helmRoutes(core, rq, page) ??
        authorRoute(core, rq, page) ??
        programRoutes(core, rq, page) ??
        applicationRoutes(core, rq, page, attempt) ??
        reloadTargetRoutes(core, rq, page) ??
        pageStateRoutes(core, rq, page, attempt);
      if (routed !== undefined) return routed;
      return publishedFileRoute(core, rq, attempt, httpEntryRelease);
    },
  };
  return Object.freeze(gateway);
}

/**
 * The gateway as a transport-neutral fetch handler: both the native listener and the browser
 * transport apply the request-body bounds and resolve the request URL from `Host` here.
 *
 * A conversation commands route owns a coded KST_HELM_COMMAND_REFUSED `oversize` refusal. Its body is cut
 * one byte past that route's bound and handed to the gateway, which refuses it after the Host and
 * Origin guards; the rest is drained unbuffered. A path the active method table has entries at is
 * bounded by the host's HTTP-entry ceiling the same way: the host refuses the cut body with its
 * coded KST_HTTP_BODY_TOO_LARGE. A server-function call (`/_server/<id>`) is cut one byte past the host's JSON
 * body ceiling, which the host refuses with its coded KST_REQUEST_BODY_TOO_LARGE. Every cut is one byte past the
 * receiving bound, so a cut body is never read as whole: a form body `a=1&b=hello` cut to
 * `a=1&b=hel` would run with the wrong value. Storage uploads stream to the host, which owns grant
 * validation, byte limits and coded refusals. A stream mux control batch is refused over 64 KiB, never
 * cut. Other paths keep a 32 KiB transport bound.
 */
export function projectBrowserHttpHandler(gateway: ProjectBrowserGateway): FetchHandler {
  return async (incoming, client) => {
    try {
      const target = new URL(incoming.url);
      const commandsRoute = parseConversationCommandsPathV1(target.pathname) !== null;
      const storageUpload = target.pathname === "/storage" && incoming.method === "POST";
      const serverFunctionCall = isServerFunctionCallPathname(target.pathname);
      const muxControl = target.pathname === STREAM_MUX_CONTROL_PATH;
      // FILE (COMMENT, security-finding-triage): a method-table path and a `/_server` call buffer up
      // to 8 MiB, and a Helm command up to its body bound (about 6.1 MiB with four images), before
      // the gateway's Host/Origin guard runs in `handle`, and the bytes are copied
      // more than once on the way to the host, so each concurrent request, cross-origin or
      // wrong-Host included, costs a multiple of that in memory. Reassess before external users:
      // checking Host/Origin on the request head before buffering stops only browsers; a
      // non-browser client sets both, so a real bound needs a per-client or global byte budget.
      const hostLimit =
        commandsRoute || storageUpload || muxControl
          ? undefined
          : serverFunctionCall
            ? SERVER_FUNCTION_MAX_BODY_BYTES
            : gateway.httpEntryRequestBodyLimit(target.pathname);
      const cut = commandsRoute || hostLimit !== undefined;
      const cap = commandsRoute
        ? HELM_COMMAND_BODY_MAX_BYTES + 1
        : hostLimit !== undefined
          ? hostLimit + 1
          : muxControl
            ? STREAM_MUX_CONTROL_MAX_BYTES
            : 32 * 1024;
      let body: BodyInit | null = incoming.body;
      if (!storageUpload) {
        const chunks: Uint8Array[] = [];
        let total = 0;
        for await (const bytes of incoming.body ?? []) {
          const kept = Math.max(0, Math.min(bytes.byteLength, cap - total));
          total += bytes.byteLength;
          if (total > cap && !cut) {
            throw Object.assign(new Error("request body too large"), { status: 413 });
          }
          if (kept > 0) chunks.push(kept === bytes.byteLength ? bytes : bytes.subarray(0, kept));
        }
        body = chunks.length === 0 ? null : Buffer.concat(chunks);
      }
      // The gateway decides Host admission; an unparseable Host falls back to the loopback URL so
      // it is refused there instead of failing Request construction.
      const requestHost = incoming.headers.get("host") ?? undefined;
      const authority =
        requestHost !== undefined && URL.canParse(`http://${requestHost}/`)
          ? requestHost
          : `${gateway.endpoint.host}:${gateway.endpoint.port}`;
      const advertised = gateway.advertisedOrigin;
      const requestBase =
        advertised !== undefined && requestHost?.toLowerCase() === new URL(advertised).host
          ? advertised
          : `http://${authority}`;
      // A client that goes away before the response completes cancels the request's work (an SSR
      // render in particular) through `Request.signal`.
      return await gateway.handle(
        new Request(`${requestBase}${target.pathname}${target.search}`, {
          method: incoming.method,
          headers: incoming.headers,
          signal: incoming.signal,
          body,
          ...(storageUpload ? { duplex: "half" as const } : {}),
        }),
        client,
      );
    } catch (error) {
      if (isAuthoringStopped(error)) return authoringStoppedReply(error);
      return new Response("project-browser-failed", {
        status:
          typeof error === "object" && error !== null && "status" in error
            ? Number(error.status)
            : 500,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
  };
}

export function startProjectBrowserService(options: {
  readonly gateway: ProjectBrowserGateway;
  readonly port?: number;
  /** Where the gateway is served; defaults to node:http. */
  readonly endpoints?: HttpEndpoints;
  /** Selects the macOS loopback probe (`refuseAnsweredLoopbackPort`); defaults to the host's. */
  readonly platform?: NodeJS.Platform;
  readonly loopbackPortAnswers?: LoopbackPortAnswers;
}): Promise<RunningProjectBrowserService> {
  const endpoints = options.endpoints ?? nodeHttpEndpoints;
  const handler = projectBrowserHttpHandler(options.gateway);
  const binder: ProjectEndpointBinder = Object.freeze({
    async listen(endpoint: ProjectLoopbackEndpoint) {
      if (
        options.gateway.endpoint.host !== endpoint.host ||
        options.gateway.endpoint.port !== endpoint.port
      ) {
        throw projectEndpointHostFailed(
          endpoint,
          "bind-failed",
          `gateway origin endpoint ${options.gateway.endpoint.host}:${String(options.gateway.endpoint.port)} ` +
            "differs from the requested exact browser endpoint",
        );
      }
      // Before the bind, which would answer the probe itself.
      if (options.gateway.bindHost === PROJECT_LOOPBACK_HOST)
        await refuseAnsweredLoopbackPort(
          endpoint.port,
          options.platform,
          options.loopbackPortAnswers,
        );
      const serving = await endpoints.serve(
        { host: options.gateway.bindHost, port: endpoint.port },
        handler,
        { keepsProcessAlive: false },
      );
      if (serving.host !== options.gateway.bindHost || serving.port !== endpoint.port) {
        try {
          await serving.close();
        } catch (error) {
          throw projectEndpointHostFailed(
            endpoint,
            "cleanup-failed",
            `browser bind disagreed with the requested exact endpoint; cleanup failed: ${errorDetail(error)}`,
            error,
          );
        }
        throw projectEndpointHostFailed(
          endpoint,
          "bind-failed",
          "browser bind disagreed with the requested exact endpoint",
        );
      }
      return Object.freeze({
        endpoint,
        close: () => serving.close(),
      });
    },
  });
  return openProjectEndpointsWithBinder(
    { port: options.port ?? PROJECT_BROWSER_DEFAULT_PORT },
    binder,
  ).then((running) =>
    Object.freeze({
      endpoint: Object.freeze({ host: running.host, port: running.port }),
      browserUrl: options.gateway.advertisedOrigin ?? running.browserUrl,
      close: () => running.close(),
    }),
  );
}
