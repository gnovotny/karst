import {
  clientDataUrl,
  ownUiDeliveryUrlV1,
  ownUiNavigationAdmissionV1,
  ownUiNavigationIntentV1,
  ownUiPromotionDiscardV1,
  ownUiPromotionDiscardResultV1,
  type UiPromotionDiscardResultV1,
  ownUiRouteReceiptResultV1,
  ownUiRouteReceiptV1,
  type ClientRevisionBootDiagnostic,
  type UiDeliveryUrlV1,
  type UiNavigationAdmissionV1,
  type UiNavigationIntentV1,
  type UiRouteReceiptResultV1,
  type UiRouteReceiptV1,
} from "@karst/atlas";
import { createTabStorage, TAB_ID_STORAGE_KEY } from "@karst/chat/tab-storage";
import { isCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import {
  createHttpInvocationTransport,
  SUBMISSION_CORRELATION_HEADER,
  type InvocationRefusal,
  type InvocationTransportPort,
} from "@karst/client-runtime/invocation-transport";
import { createHttpQueryRefreshTransport } from "@karst/client-runtime/query-transport";
import { partialPreviewShownV1 } from "@karst/client-runtime/partial-preview-interaction";
import { PARTIAL_PREVIEW_HEADER, REQUESTER_HEADER } from "@karst/server-operation";
import {
  PROJECT_UI_DELIVERY_PATHS_V1,
  ownProjectUiFrameRequestV1,
  ownProjectUiRecoverRequestV1,
  ownProjectUiSettleRequestV1,
  type ProjectUiFrameRequestV1,
  type ProjectUiRecoverRequestV1,
  type ProjectUiSettleRequestV1,
} from "./project-ui-delivery-protocol";

import { readClosedSse, type ClosedSseRecord } from "./closed-sse";
import { createStreamMux, type StreamMux } from "./stream-mux";
import {
  PROGRAM_PATHS_V1,
  PROGRAM_GENERATION_PATHS_V1,
  ProgramGatewayError,
  ownProgramGenerationCancelResponseV1,
  ownProgramGenerationResolveResponseV1,
  ownProgramGenerationResetResponseV1,
  ownProgramGenerationReleaseResponseV1,
  ownProgramGenerationSaveResponseV1,
  ownProgramGenerationStartResponseV1,
  ownProgramGenerationStatusResponseV1,
  ownProgramCallResponseV1,
  ownProgramOpenResponseV1,
  ownProgramRebindResponseV1,
  ownProgramReleaseResponseV1,
  ownProgramStatusResponseV1,
  ownProgramStreamResponseV1,
  ownProgramUpdatedResponseV1,
  ownProgramUpdateResponseV1,
  ownProgramStylesResponseV1,
  ownProgramWireDiagnosticV1,
  programHaveHeaderV1,
  type ProgramGenerationGatewayPort,
  type ProgramCallV1,
  type ProgramGatewayPort,
  type ProgramWireDiagnosticV1,
} from "./program-protocol";
import {
  INTERPRETED_HAVE_HEADER_V1,
  INTERPRETED_SUCCESSOR_PATH_V1,
  ownInterpretedSuccessorRequestV1,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  ownProjectBrowserDiagnosticV1,
  PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX,
  PROJECT_BROWSER_PAGE_EVENTS_PATH,
  PROJECT_BROWSER_ATTACHMENT_STATUS_PATH,
  ownProjectBrowserAttachmentStatusV1,
  type ProjectBrowserAttachmentStatusV1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  ownProjectBrowserClientStateRequestV1,
  ownProjectBrowserClientStateResponseV1,
  ownProjectBrowserEventIdV1,
  ownProjectBrowserReleaseV1,
  ownProjectBrowserSnapshotV1,
  ownProjectBrowserBootHoldV1,
  PROJECT_BROWSER_BOOT_HOLD_MAX_BYTES,
  PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX,
  encodeProjectRenderReportV1,
  encodeProjectPageEventsV1,
  type ProjectPageEventV1,
  type ProjectBrowserAssetV1,
  type ProjectBrowserBootHoldV1,
  type ProjectBrowserClientStateRequestV1,
  type ProjectBrowserClientStateResponseV1,
  type ProjectBrowserDiagnosticV1,
  type ProjectBrowserPushedSuccessorV1,
  type ProjectBrowserReleaseV1,
  type ProjectBrowserSnapshotV1,
  type ProjectRenderReportV1,
} from "./project-browser-protocol";
import { PROJECT_RELOAD_SETTLE_MS } from "./project-browser-history";
import {
  PROJECT_BOOTSTRAP_ATTEMPT_HEADER,
  PROJECT_SIGNED_OUT_USER_TAG,
  PROJECT_USER_TAG_HEADER,
  PROJECT_USER_TAG_PATH,
  PROJECT_RELOAD_TARGET_CANCEL_PATH,
  PROJECT_BOOTSTRAP_RECOVERY_PATH,
  PROJECT_RELOAD_TARGET_PATH,
  ownBootstrapAttemptIdV1,
  ownProjectBootstrapRefusalV1,
  ownProjectBrowserBootstrapV1,
  ownProjectReloadTargetGrantV1,
  ownProjectReloadTargetRequestV1,
  ownProjectBootstrapRecoveryReportV1,
  ownProjectBootstrapRecoveryRecordedV1,
  type BootstrapAttemptIdV1,
  type BootstrapDiagnosticV1,
  type ProjectBrowserBootstrapV1,
  type ProjectReloadTargetGrantV1,
  type ProjectReloadTargetRequestV1,
  type ProjectBootstrapRecoveryReportV1,
} from "./project-bootstrap-protocol";

/** Preserve an immutable data request's HTTP failure for its owning artifact reader. */
export class ProjectClientDataHttpError extends Error {
  constructor(readonly status: number) {
    super(`project browser client data failed with HTTP ${status}`);
    this.name = "ProjectClientDataHttpError";
  }
}

export interface ProjectBrowserTransport {
  /**
   * The fetch the feed and query refresh send through: the tab's stream mux unless injected. The
   * document installs it as the page's stream fetch for the conversation channel.
   */
  readonly streamFetch?: StreamMux["fetch"];
  /** Reads the cookie's user now, which `onPageUserChanged` hears about if it is another one. */
  checkPageUser?(): void;
  openEvents(lastEventId: string | undefined, signal: AbortSignal): Promise<Response>;
  /** `settled`: wait until the host checked the release's attached programs (`attachments=settled`). */
  requestSnapshot(signal?: AbortSignal, settled?: boolean): Promise<ProjectBrowserSnapshotV1>;
  postClientState(
    request: ProjectBrowserClientStateRequestV1,
    release: ProjectBrowserReleaseV1,
    signal?: AbortSignal,
  ): Promise<ProjectBrowserClientStateResponseV1>;
  /**
   * `via.attemptId` reads through a host-authorized reload target instead of the document's
   * own attempt, bypassing the byte cache so the gateway itself answers for that target.
   */
  readImmutableAsset(
    release: ProjectBrowserReleaseV1,
    asset: ProjectBrowserAssetV1,
    signal?: AbortSignal,
    via?: Readonly<{ attemptId: BootstrapAttemptIdV1 }>,
  ): Promise<Uint8Array>;
  /**
   * The bytes of `asset` that a release event of `release` carried: the next `readImmutableAsset`
   * of that asset answers from them, with no request. Bytes whose length is not the asset's are
   * not taken, so that read requests as before.
   */
  offerImmutableAsset?(
    release: ProjectBrowserReleaseV1,
    asset: ProjectBrowserAssetV1,
    bytes: Uint8Array,
  ): void;
  /**
   * The interpreted successor message for `release`, whose manifest names `want`,
   * computed against `have` (the record the page runs, or null). Answered bytes are the issuer's
   * message; the caller decodes them.
   */
  requestInterpretedSuccessor?(
    release: ProjectBrowserReleaseV1,
    request: Readonly<{ have: string | null; want: string }>,
  ): Promise<Uint8Array>;
  /**
   * The successor message a release event carried. The next `requestInterpretedSuccessor`
   * for that release answers from it, with no request, when its `have` and `want` are the pushed
   * `basis` and `want`; any other request uses the exchange. One offer is held (the latest).
   */
  offerInterpretedSuccessor?(
    release: ProjectBrowserReleaseV1,
    pushed: ProjectBrowserPushedSuccessorV1,
  ): void;
  /** Read one content-addressed interpreted client data file (`/m/b3-*.json`); the caller verifies it. */
  readClientData?(ref: Readonly<{ url: string; hash: string }>): Promise<Uint8Array>;
  /** Reserve a host-authorized exact reload target; the response sets the target cookie. */
  reserveReloadTarget?(request: ProjectReloadTargetRequestV1): Promise<ProjectReloadTargetGrantV1>;
  /** Release a reserved, unclaimed reload target after failed reload preparation. Best effort. */
  cancelReloadTarget?(reloadTargetId: BootstrapAttemptIdV1): Promise<void>;
  /**
   * Report one failed server fragment's browser outcome. Sent under the report's own attempt,
   * also after that attempt transferred. `refused` (409) is final and never reloads the page.
   */
  postRecoveryReport?(
    report: ProjectBootstrapRecoveryReportV1,
  ): Promise<
    | Readonly<{ kind: "recorded" }>
    | Readonly<{ kind: "refused"; diagnostic: BootstrapDiagnosticV1 }>
  >;
  /** The issued bootstrap attempt this transport still echoes, if any. */
  readonly attemptId?: BootstrapAttemptIdV1 | undefined;
  /** Stop echoing the attempt: its release did not install, so later exchanges are ordinary. */
  endAttempt?(): void;
  /**
   * Settles once every query-refresh attachment sent under the attempt has been answered (or a
   * bound elapsed), so the host subscribed those retained bindings before the attempt transfers.
   */
  settleAttemptAttachments?(): Promise<void>;
  /**
   * Server operations (actions and browser reads) of a streamed document wait for
   * its bootstrap decision. `null` opens them; a diagnostic closes them for this document: each is
   * refused locally with that code and never reaches the gateway, and query-refresh attachments,
   * which may run while the bootstrap is still arriving, stop too.
   */
  holdOperations?(decision: Promise<ClientRevisionBootDiagnostic | null>): void;
  /** Close new image-bound calls synchronously while a server-only successor is prepared. */
  beginUiTransition?(): ProjectUiOperationTransition;
  /** Route navigation permanently closes this document's operations, even across B commit. */
  closeUiOperationsForNavigation?(): void;
  /** A torn Frame document closes every future action and query before recovery. */
  haltUiOperations?(): void;
  openUiFrames?(
    request: ProjectUiFrameRequestV1,
    release: ProjectBrowserReleaseV1,
    signal: AbortSignal,
  ): Promise<Response>;
  settleUiDelivery?(
    request: ProjectUiSettleRequestV1,
    release: ProjectBrowserReleaseV1,
  ): Promise<void>;
  /**
   * Reserve the host-retained exact predecessor after a terminal UI attempt. The answer names
   * the document URL the host bound the reservation to; only a document at that URL claims it.
   */
  recoverUiDelivery?(
    request: ProjectUiRecoverRequestV1,
    release: ProjectBrowserReleaseV1,
  ): Promise<Readonly<{ url: UiDeliveryUrlV1 }>>;
  /**
   * A newer route intent preempted a promotion after its application began. Reserve the
   * host-selected exact image for a document at `url`; the answer names the bound URL.
   */
  handoffUi?(
    url: UiDeliveryUrlV1,
    release: ProjectBrowserReleaseV1,
  ): Promise<Readonly<{ url: UiDeliveryUrlV1 }>>;
  /** Submit an accepted Router navigation; the host admits or refuses it (a 409 carries the refusal). */
  navigateUi?(
    intent: UiNavigationIntentV1,
    release: ProjectBrowserReleaseV1,
  ): Promise<UiNavigationAdmissionV1>;
  /** Every level of the epoch has its terminal witness and Router presented the target. */
  receiptUi?(
    receipt: UiRouteReceiptV1,
    release: ProjectBrowserReleaseV1,
  ): Promise<UiRouteReceiptResultV1>;
  /** Release a refused promotion admission without retiring A or reserving recovery. */
  discardUiPromotion?(
    epoch: number,
    release: ProjectBrowserReleaseV1,
  ): Promise<UiPromotionDiscardResultV1>;
  retireUiMount?(): Promise<void>;
  invocationFor(
    release: ProjectBrowserReleaseV1,
    currentRelease?: () => ProjectBrowserReleaseV1,
  ): InvocationTransportPort;
  /**
   * Posts `diagnostic`, marked `preview` when `preview` is true (the preview controller's refusal
   * or stop) or it is posted for the release an agent preview step applying or shown sits on
   * (`previewing`); a saved release prepared meanwhile is another release.
   */
  postDiagnostic?(
    release: ProjectBrowserReleaseV1,
    diagnostic: ClientRevisionBootDiagnostic,
    preview?: boolean,
  ): Promise<void>;
  /**
   * An unsaved agent preview step is applying or shown on the page over `base`, the release it sits
   * on, or none is (undefined): meanwhile each diagnostic posted for `base` is marked `preview`, so
   * the agent's log does not read it as the saved code's.
   */
  previewing?(base: ProjectBrowserReleaseV1 | undefined): void;
  /** Whether an agent preview step is applying or shown (`previewing`). */
  previewShown?(): boolean;
  /** The page's latest attachment status snapshot. */
  postAttachmentStatus?(status: ProjectBrowserAttachmentStatusV1): Promise<void>;
  /** Whether the last client-state answer asked for render reports (`report: true`). */
  readonly reportWanted?: boolean;
  /**
   * Calls `wake` once a task has passed with none of the page's server calls (`invocationFor`
   * reads and actions) in flight. Answers its cancel.
   */
  whenIdle?(wake: () => void): () => void;
  /**
   * An agent's app request runs on the page (true) or no longer does (false): meanwhile each POST
   * carries `REQUESTER_HEADER: agent`, so the journal records its call as the agent's.
   */
  acting?(on: boolean): void;
  /** A render report carries only the diagnostics `postDiagnostic` posts after this call. */
  markDiagnostics?(): void;
  /**
   * Post this document's render report, with its page, the server calls in flight now and the
   * diagnostics posted since `markDiagnostics` (at most the last eight).
   */
  postRenderReport?(
    report: Pick<ProjectRenderReportV1, "cursor" | "state" | "reloadedFrom" | "modules">,
  ): Promise<void>;
  /**
   * Post this document's page events (`ProjectPageEventsV1`): at most 20 entries, oldest first,
   * with how many the document left out before them. `keepalive`: the post outlives the document.
   */
  postPageEvents?(
    entries: readonly ProjectPageEventV1[],
    dropped: number,
    keepalive?: boolean,
  ): Promise<void>;
  /**
   * Whether a diagnostic this document posted within {@link PROJECT_CODED_FAULT_MS} reports the
   * fault: its code or cause code is the fault's own `code`, or its cause text is the fault's
   * `message`; or, at any age, the fault's `message` names one of the latest refused authored
   * imports it posted for the latest release it posted one for (KST_DYNAMIC_IMPORT_NOT_ADMITTED, by
   * its `detail`; {@link PROJECT_REFUSED_IMPORTS_MAX}). Such an uncaught error is not posted again
   * as a page event.
   */
  reportedCoded?(fault: { readonly code?: string; readonly message?: string }): boolean;
  queryFor(
    release: ProjectBrowserReleaseV1,
    currentRelease?: () => ProjectBrowserReleaseV1,
  ): ReturnType<typeof createHttpQueryRefreshTransport>;
  /** Program mounts: each request names `installed()` in the release headers. */
  programGateway(installed: () => ProjectBrowserReleaseV1 | undefined): ProgramGatewayPort;
  /** Program generation: no release headers; the gateway binds this browser client. */
  programGenerationGateway?(): ProgramGenerationGatewayPort;
  readonly cachedAssetCount: number;
  readonly cachedAssetBytes: number;
}

export interface ProjectUiOperationTransition {
  /** Wait only for durable host action outcomes, not client awaiting-query settlement. */
  drainHostOutcomes(deadlineMs: number): Promise<boolean>;
  /** Advance the installed release while admission is still closed, then reopen calls. */
  commitInstalledRelease(advance: () => void): void;
  /** Reopen the predecessor after a pre-application refusal. */
  abort(): void;
}

/** The host definitively refused complete settlement and retained predecessor recovery. */
export class ProjectUiSettlementTerminalErrorV1 extends Error {
  constructor(readonly deliveryId: string) {
    super("UI delivery complete settlement was terminally refused");
    this.name = "ProjectUiSettlementTerminalErrorV1";
  }
}

/** KST_RELOAD_TARGET_UNAVAILABLE reasons (`UiBootstrapReloadTargetReason` in `@karst/app-host`). */
const UI_RECOVERY_UNAVAILABLE_REASONS: ReadonlySet<string> = new Set([
  "not-issued",
  "not-successor",
  "missing",
  "terminal",
  "expired",
  "selection-moved",
  "host-unavailable",
]);

/**
 * KST_RELOAD_TARGET_UNAVAILABLE: the host could not reserve exact UI recovery, a promotion handoff
 * or an exact reload's target. `reason` is the gateway's coded reason; an exchange that failed
 * without one is `host-unavailable`.
 */
export class ProjectUiRecoveryUnavailableErrorV1 extends Error {
  constructor(readonly reason: string) {
    super(`KST_RELOAD_TARGET_UNAVAILABLE: no reload target is available (${reason})`);
    this.name = "ProjectUiRecoveryUnavailableErrorV1";
  }
}

async function uiRecoveryRefusal(response: Response): Promise<ProjectUiRecoveryUnavailableErrorV1> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as {
    revision?: unknown;
    kind?: unknown;
    diagnostic?: { code?: unknown; params?: { reason?: unknown } };
  } | null;
  const reason =
    body?.revision === 1 &&
    body.kind === "bootstrap-refused" &&
    body.diagnostic?.code === "KST_RELOAD_TARGET_UNAVAILABLE"
      ? body.diagnostic.params?.reason
      : undefined;
  return new ProjectUiRecoveryUnavailableErrorV1(
    typeof reason === "string" && UI_RECOVERY_UNAVAILABLE_REASONS.has(reason)
      ? reason
      : "host-unavailable",
  );
}

/**
 * The coded report for exact recovery or a handoff that could not be reserved. A terminal document
 * stays fenced; a handoff takes the plain document path on the current release.
 */
export function uiRecoveryUnavailableDiagnosticV1(error: unknown): ClientRevisionBootDiagnostic {
  const reason =
    error instanceof ProjectUiRecoveryUnavailableErrorV1 ? error.reason : "host-unavailable";
  return Object.freeze({
    code: "KST_RELOAD_TARGET_UNAVAILABLE",
    fault: "system",
    repairId: "reload-current-release",
    message: "Exact UI recovery is unavailable",
    params: Object.freeze({ reason }),
  });
}

/**
 * The route gate's coded answer on a program generation route: 401 KST_SIGN_IN_REQUIRED or 403 KST_ROLE_REQUIRED.
 * `undefined` for any other answer, such as the plain `project-origin-refused`.
 */
async function routeGateRefusal(response: Response): Promise<ProgramWireDiagnosticV1 | undefined> {
  if (response.status !== 401 && response.status !== 403) return undefined;
  try {
    return ownProgramWireDiagnosticV1(JSON.parse(await response.text()) as unknown);
  } catch {
    return undefined;
  }
}

function assertReleaseHeaders(response: Response, release: ProjectBrowserReleaseV1): void {
  if (
    response.headers.get(PROJECT_BROWSER_PROJECT_HEADER) !== release.projectId ||
    response.headers.get(PROJECT_BROWSER_VERSION_HEADER) !== release.versionId ||
    response.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER) !== release.publicationRef ||
    response.headers.get(PROJECT_BROWSER_REVISION_HEADER) !== release.revision.digest ||
    response.headers.get(PROJECT_BROWSER_STYLESHEET_HEADER) !== release.stylesheet.digest
  ) {
    throw new TypeError("project browser response does not match the exact release headers");
  }
}

/**
 * The coded boot hold a waiting route answers (HTTP 503, JSON), or `undefined` for any other
 * response, including the bare `project-waiting` text. Reads the body only for that shape.
 */
export async function readProjectBrowserBootHold(
  response: Response,
): Promise<ProjectBrowserBootHoldV1 | undefined> {
  if (
    response.status !== 503 ||
    response.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return undefined;
  }
  try {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > PROJECT_BROWSER_BOOT_HOLD_MAX_BYTES) return undefined;
    return ownProjectBrowserBootHoldV1(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return undefined;
  }
}

async function successfulJson(response: Response, at: string): Promise<unknown> {
  if (!response.ok) throw new Error(`${at} failed with HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new TypeError(`${at} returned invalid JSON`);
  }
}

function assertProjectVersionHeaders(
  response: Response,
  release: Pick<ProjectBrowserReleaseV1, "projectId" | "versionId">,
): void {
  if (
    response.headers.get(PROJECT_BROWSER_PROJECT_HEADER) !== release.projectId ||
    response.headers.get(PROJECT_BROWSER_VERSION_HEADER) !== release.versionId
  ) {
    throw new TypeError(
      "project browser response does not match the exact project/version headers",
    );
  }
}

/** Bound on waiting for attempt-scoped query attachments before the attempt transfers. */
export const PROJECT_ATTEMPT_ATTACHMENT_WAIT_MS = 5_000;
/**
 * How long after a posted diagnostic an uncaught error counts as the one it reports
 * (`reportedCoded`). The runtime posts a fault's diagnostic before it rethrows the fault, in the
 * same task; the bound only keeps an old diagnostic from hiding a later error of the same text.
 */
export const PROJECT_CODED_FAULT_MS = 1_000;
/**
 * How many refused authored imports of one release `reportedCoded` knows at any age: each page
 * fault is compared with every one, and a computed `import()` can be refused for any number of
 * specifiers.
 */
export const PROJECT_REFUSED_IMPORTS_MAX = 32;
/** How much of a fault's message is compared with a diagnostic's cause text, which is cut. */
const CODED_FAULT_TEXT_HEAD = 200;
/**
 * A query refresh can be requested inside a memo Solid replays under `subFetch`, which swaps the
 * global `Promise` for an inert mock; its refusal must still reject.
 */
const NativePromise = Promise;
const UI_DELIVERY_PATHS: ReadonlySet<string> = new Set(Object.values(PROJECT_UI_DELIVERY_PATHS_V1));

/** Resolves when a started reload should have replaced this document, or on `signal`. */
function reloadWindow(settleMs: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new NativePromise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, settleMs);
    signal?.addEventListener("abort", done);
  });
}

/**
 * The document's issued bootstrap attempt. Attempt-scoped exchanges echo it until the
 * attempt's release is confirmed installed (`installed-eligible`) or the gateway refuses it with a
 * coded 410; `onRefused` then runs once (the caller reloads the current active release).
 */
export interface ProjectBrowserTransportAttempt {
  readonly attemptId: BootstrapAttemptIdV1;
  readonly onRefused: (diagnostic: BootstrapDiagnosticV1) => void;
}

/** A coded bootstrap refusal (`bootstrap-refused`) carried by an HTTP 410, read from a clone. */
async function bootstrapRefusalOf(response: Response): Promise<BootstrapDiagnosticV1 | undefined> {
  if (
    response.status !== 410 ||
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
      "application/json"
  ) {
    return undefined;
  }
  try {
    return ownProjectBootstrapRefusalV1(await response.clone().json()).diagnostic;
  } catch {
    return undefined;
  }
}

/**
 * This document's tab id for its carrier, read through tab storage so a tab copied from its opener
 * gets its own first. Undefined when storage is blocked or the stored value is no header value.
 */
function documentTabId(): string | undefined {
  const tabId = createTabStorage([]).read(TAB_ID_STORAGE_KEY);
  return tabId !== null && /^[\x21-\x7e]{1,128}$/u.test(tabId) ? tabId : undefined;
}

/** One same-origin fetch carrier plus a bounded content-addressed byte cache. */
export function createProjectBrowserTransport(options: {
  readonly bootstrap: ProjectBrowserBootstrapV1;
  readonly fetch: typeof fetch;
  /**
   * The feed's and query refresh's long-lived requests. Defaults to a stream mux over `fetch`,
   * which opens its carrier on the first stream request.
   */
  readonly streamFetch?: StreamMux["fetch"];
  /** Reloads the document: the default stream mux's carrier speaks another protocol version. */
  readonly reloadDocument?: () => void;
  readonly attempt?: ProjectBrowserTransportAttempt;
  /** Trusted host action answer, after the host has assigned an invocation id. */
  readonly onDurableHostAction?: () => void;
  /** A page's request was refused KST_PAGE_USER_CHANGED: reload the document. False if it could not start. */
  readonly onUiUserChanged?: () => boolean;
  /** A response named another user than the last one this page knew: refetch its queries. */
  readonly onPageUserChanged?: () => void;
  /**
   * A response named a user, changed or not. A page's tag can miss a sign-out, so a return of the same
   * user is no change, yet what stopped on the sign-out may ask again.
   */
  readonly onPageUserPresent?: () => void;
  /** How long a started reload is presumed in flight; defaults to `PROJECT_RELOAD_SETTLE_MS`. */
  readonly reloadSettleMs?: number;
  /**
   * The document's `location.pathname`, read when a diagnostic is posted. Only the path: a query
   * can hold tokens, and the report's text reaches the authoring agent.
   */
  readonly pagePath?: () => string;
}): ProjectBrowserTransport {
  if (typeof options?.fetch !== "function")
    throw new TypeError("project browser transport requires an injected fetch capability");
  const bootstrap = ownProjectBrowserBootstrapV1(options.bootstrap);
  const tabId = options.streamFetch === undefined ? documentTabId() : undefined;
  const streamFetch =
    options.streamFetch ??
    createStreamMux({
      fetch: options.fetch,
      origin: bootstrap.browserOrigin,
      clientId: bootstrap.browserClientId,
      ...(tabId === undefined ? {} : { tabId }),
      reload: () => options.reloadDocument?.(),
    }).fetch;
  const cache = new Map<string, Uint8Array>();
  let pushedSuccessor:
    | { readonly key: string; readonly pushed: ProjectBrowserPushedSuccessorV1 }
    | undefined;
  let cacheBytes = 0;
  let attemptId =
    options.attempt === undefined ? undefined : ownBootstrapAttemptIdV1(options.attempt.attemptId);
  let refused = false;
  let pageUserTag = bootstrap.userTag;
  let sends = 0;
  let pageUserTagSend = 0;
  let userCheck: Promise<unknown> | undefined;
  let userCheckAgain = false;
  const attachments = new Set<Promise<unknown>>();
  let operationDecision: Promise<ClientRevisionBootDiagnostic | null> | undefined;
  let operationsClosed: ClientRevisionBootDiagnostic | undefined;
  let uiTransition: { state: "closed" | "committed" | "aborted" } | undefined;
  let uiQueryGeneration = new AbortController();
  const pendingHostActions = new Set<Promise<void>>();
  const unknownHostActions = new Set<string>();
  let nextUncorrelatedAction = 0;
  /** Server calls in flight, and who waits for none. Every page counts, reporting or not. */
  let loading = 0;
  const idleWaiters = new Set<() => void>();
  const counted = <T>(call: Promise<T>): Promise<T> => {
    loading += 1;
    const settled = (): void => {
      if (--loading === 0) for (const wake of [...idleWaiters]) wake();
    };
    void call.then(settled, settled);
    return call;
  };
  let reportWanted = false;
  /** The last diagnostics posted: number `n` is at `n % PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX`. */
  const posted: ProjectBrowserDiagnosticV1[] = [];
  /** When each of `posted` was posted, at the same index. */
  const postedAt: number[] = [];
  /**
   * The `detail` of the latest {@link PROJECT_REFUSED_IMPORTS_MAX} refused authored imports this
   * document posted for `refusedImportsVersion`. The installer posts one once per release, so an
   * uncaught error naming it is that post whenever it arrives; a refusal posted for another
   * release starts the set again.
   */
  const refusedImports = new Set<string>();
  let refusedImportsVersion: string | undefined;
  let postedCount = 0;
  let marked = 0;
  const outcomeWaiters = new Set<() => void>();
  const notifyOutcome = (): void => {
    for (const wake of outcomeWaiters) wake();
  };
  const transitionDiagnostic = Object.freeze({
    code: "KST_IMAGE_TRANSITION_PENDING",
    fault: "system",
    repairId: "retry-after",
    message: "UI successor transition is pending",
    params: Object.freeze({ reason: "transition-pending" }),
  }) satisfies ClientRevisionBootDiagnostic;
  const terminalUiDiagnostic = Object.freeze({
    code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY",
    fault: "system",
    repairId: "reload-exact-predecessor",
    message: "UI delivery failed after visible application",
    params: Object.freeze({ reason: "terminal-ui-delivery" }),
  }) satisfies ClientRevisionBootDiagnostic;
  const transitionRefusal = Object.freeze({
    ok: false,
    code: transitionDiagnostic.code,
    fault: transitionDiagnostic.fault,
    message: `server operations are closed: ${transitionDiagnostic.message} (${transitionDiagnostic.code})`,
    repair: Object.freeze({
      id: transitionDiagnostic.repairId,
      params: transitionDiagnostic.params,
    }),
  }) satisfies InvocationRefusal;
  const terminalUiRefusal = Object.freeze({
    ok: false,
    code: terminalUiDiagnostic.code,
    fault: terminalUiDiagnostic.fault,
    message: `server operations are closed: ${terminalUiDiagnostic.message} (${terminalUiDiagnostic.code})`,
    repair: Object.freeze({
      id: terminalUiDiagnostic.repairId,
      params: terminalUiDiagnostic.params,
    }),
  }) satisfies InvocationRefusal;
  /**
   * A closed operation's answer, built locally: the host's coded pre-accept refusal envelope (no
   * invocation id), which the invocation transport reads as "refused before acceptance". A
   * correlation resolve reads the same answer as `refused`.
   */
  const closedOperation = (diagnostic: ClientRevisionBootDiagnostic): Response =>
    new Response(
      JSON.stringify(
        diagnostic === transitionDiagnostic
          ? transitionRefusal
          : diagnostic === terminalUiDiagnostic
            ? terminalUiRefusal
            : {
                ok: false,
                code: diagnostic.code,
                fault: diagnostic.fault,
                message: `server operations are closed: ${diagnostic.message} (${diagnostic.code})`,
                repair: { id: diagnostic.repairId, params: diagnostic.params },
              },
      ),
      {
        status: 409,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "x-server-function-error": "true",
          "x-server-function-format": "8",
          "x-karst-correlation-state": "refused",
        },
      },
    );

  const endAttempt = (): void => {
    attemptId = undefined;
  };
  /** Whether an agent's app request runs on the page (`acting`). */
  let agentActing = false;
  /** The release an agent preview step applying or shown sits on (`previewing`). */
  let previewBase: ProjectBrowserReleaseV1 | undefined;
  /** Echo mode: `"attempt"` sends the live document attempt, an id sends that exact target. */
  type Echo = "none" | "attempt" | BootstrapAttemptIdV1;
  const carrier = async (
    path: string,
    init: RequestInit = {},
    release?: Pick<ProjectBrowserReleaseV1, "projectId" | "versionId"> &
      Partial<ProjectBrowserReleaseV1>,
    echo: Echo = "none",
    sender: StreamMux["fetch"] = options.fetch,
  ): Promise<Response> => {
    const url = new URL(path, bootstrap.browserOrigin);
    if (url.origin !== bootstrap.browserOrigin)
      throw new TypeError("project browser transport refused a foreign origin");
    const headers = new Headers(init.headers);
    headers.set(PROJECT_BROWSER_CLIENT_HEADER, bootstrap.browserClientId);
    // A server-function or program call while the page shows a partial preview: the host and the
    // program owner refuse it if it writes.
    if (init.method === "POST" && partialPreviewShownV1(globalThis.document))
      headers.set(PARTIAL_PREVIEW_HEADER, "1");
    if (init.method === "POST" && agentActing) headers.set(REQUESTER_HEADER, "agent");
    else headers.delete(REQUESTER_HEADER);
    const sentAttempt = echo === "attempt" ? attemptId : echo === "none" ? undefined : echo;
    if (sentAttempt === undefined) headers.delete(PROJECT_BOOTSTRAP_ATTEMPT_HEADER);
    else headers.set(PROJECT_BOOTSTRAP_ATTEMPT_HEADER, sentAttempt);
    if (release === undefined) {
      headers.delete(PROJECT_BROWSER_PROJECT_HEADER);
      headers.delete(PROJECT_BROWSER_VERSION_HEADER);
      headers.delete(PROJECT_BROWSER_PUBLICATION_HEADER);
      headers.delete(PROJECT_BROWSER_REVISION_HEADER);
      headers.delete(PROJECT_BROWSER_STYLESHEET_HEADER);
    } else {
      headers.set(PROJECT_BROWSER_PROJECT_HEADER, release.projectId);
      headers.set(PROJECT_BROWSER_VERSION_HEADER, release.versionId);
      if (release.publicationRef !== undefined)
        headers.set(PROJECT_BROWSER_PUBLICATION_HEADER, release.publicationRef);
      if (release.revision !== undefined)
        headers.set(PROJECT_BROWSER_REVISION_HEADER, release.revision.digest);
      if (release.stylesheet !== undefined)
        headers.set(PROJECT_BROWSER_STYLESHEET_HEADER, release.stylesheet.digest);
    }
    const send = ++sends;
    const response = await sender(url, { ...init, headers });
    // An auth-disabled document has no tag and reads none. An answer to a request older than the last one
    // read took its cookie earlier, so it cannot move the tag back.
    const userTag =
      pageUserTag === undefined ? null : response.headers.get(PROJECT_USER_TAG_HEADER);
    if (userTag !== null && send > pageUserTagSend) {
      pageUserTagSend = send;
      if (userTag !== PROJECT_SIGNED_OUT_USER_TAG) options.onPageUserPresent?.();
      if (userTag !== pageUserTag) {
        pageUserTag = userTag;
        options.onPageUserChanged?.();
      }
    }
    // Only the document's own attempt ends here; a reload target's refusal is its caller's.
    if (echo === "attempt" && sentAttempt !== undefined && response.status === 410) {
      const diagnostic = await bootstrapRefusalOf(response);
      if (diagnostic !== undefined && attemptId === sentAttempt) {
        endAttempt();
        if (!refused) {
          refused = true;
          options.attempt?.onRefused(diagnostic);
        }
      }
    }
    if (
      options.onUiUserChanged !== undefined &&
      response.status === 409 &&
      // Only a UI delivery route or an attempt-scoped exchange, which covers a mount's attach.
      (sentAttempt !== undefined || UI_DELIVERY_PATHS.has(url.pathname)) &&
      (
        (await response
          .clone()
          .json()
          .catch(() => null)) as { code?: unknown } | null
      )?.code === "KST_PAGE_USER_CHANGED" &&
      options.onUiUserChanged()
    ) {
      // The document is going away, so no caller reports this refusal unless the reload was
      // cancelled (an authored `beforeunload` guard); then the next such request reloads again.
      await reloadWindow(options.reloadSettleMs ?? PROJECT_RELOAD_SETTLE_MS, init.signal);
    }
    return response;
  };

  const touch = (key: string, value: Uint8Array): Uint8Array => {
    cache.delete(key);
    cache.set(key, value);
    return new Uint8Array(value);
  };
  const admit = (key: string, value: Uint8Array): Uint8Array => {
    const owned = new Uint8Array(value);
    cache.set(key, owned);
    cacheBytes += owned.byteLength;
    while (
      cache.size > bootstrap.bounds.immutableCacheEntries ||
      cacheBytes > bootstrap.bounds.immutableCacheBytes
    ) {
      const oldest = cache.entries().next();
      if (oldest.done) break;
      cache.delete(oldest.value[0]);
      cacheBytes -= oldest.value[1].byteLength;
    }
    return new Uint8Array(owned);
  };

  const checkPageUser = (): void => {
    // A trigger during a read may follow a cookie change that read did not carry, so it reads again.
    if (userCheck !== undefined) {
      userCheckAgain = true;
      return;
    }
    const check = carrier(PROJECT_USER_TAG_PATH, { method: "GET", credentials: "same-origin" });
    userCheck = check;
    const done = (): void => {
      userCheck = undefined;
      if (!userCheckAgain) return;
      userCheckAgain = false;
      checkPageUser();
    };
    // A failed read learns nothing, and the next trigger or response tells the page.
    void check.then(done, done);
  };

  return Object.freeze({
    streamFetch,
    checkPageUser,
    get cachedAssetCount() {
      return cache.size;
    },
    get cachedAssetBytes() {
      return cacheBytes;
    },
    invocationFor(
      release: ProjectBrowserReleaseV1,
      currentRelease?: () => ProjectBrowserReleaseV1,
    ) {
      const ownedRelease = ownProjectBrowserReleaseV1(release);
      const port = createHttpInvocationTransport({
        preflight: () =>
          operationsClosed === terminalUiDiagnostic
            ? terminalUiRefusal
            : uiTransition?.state === "closed" || operationsClosed === transitionDiagnostic
              ? transitionRefusal
              : null,
        queryPublicationGuard: () => {
          const generation = uiQueryGeneration;
          return () =>
            generation === uiQueryGeneration &&
            !generation.signal.aborted &&
            uiTransition?.state !== "closed" &&
            operationsClosed === undefined;
        },
        fetch: async (path, init) => {
          const closed = operationDecision === undefined ? null : await operationDecision;
          if (closed !== null) return closedOperation(closed);
          const headers = new Headers(init.headers);
          const token = headers.get(SUBMISSION_CORRELATION_HEADER);
          const resolving = headers.get("x-karst-correlation-resolve") === "1";
          if (
            uiTransition?.state === "closed" &&
            !(resolving && token !== null && unknownHostActions.has(token))
          ) {
            return closedOperation(transitionDiagnostic);
          }
          const queryGeneration =
            init.method === "GET" && !resolving ? uiQueryGeneration : undefined;
          const request = carrier(
            path,
            queryGeneration === undefined
              ? init
              : {
                  ...init,
                  signal:
                    init.signal == null
                      ? queryGeneration.signal
                      : AbortSignal.any([init.signal, queryGeneration.signal]),
                },
            currentRelease === undefined
              ? ownedRelease
              : ownProjectBrowserReleaseV1(currentRelease()),
            "attempt",
          ).then(async (response) => {
            if (queryGeneration === undefined) return response;
            // The invocation decoder and its query hooks run after this fetch returns. Buffer
            // this one GET so a body that resolves after B starts cannot publish A data.
            const bytes = await response.arrayBuffer();
            if (queryGeneration !== uiQueryGeneration || queryGeneration.signal.aborted) {
              throw new TypeError("stale UI query answer was fenced");
            }
            return new Response(bytes, {
              status: response.status,
              statusText: response.statusText,
              headers: response.headers,
            });
          });
          if (init.method === "POST" || resolving) {
            const actionKey = token ?? `uncorrelated:${++nextUncorrelatedAction}`;
            const observed = request.then(
              (response) => {
                const state = response.headers.get("x-karst-correlation-state");
                if (response.headers.has("x-karst-invocation-id")) options.onDurableHostAction?.();
                if (state === "unknown") unknownHostActions.add(actionKey);
                else if (
                  response.headers.has("x-karst-invocation-id") ||
                  response.status === 409 ||
                  state === "refused"
                )
                  unknownHostActions.delete(actionKey);
                else unknownHostActions.add(actionKey);
              },
              () => {
                unknownHostActions.add(actionKey);
              },
            );
            pendingHostActions.add(observed);
            void observed.finally(() => {
              pendingHostActions.delete(observed);
              notifyOutcome();
            });
          }
          return request;
        },
      });
      // A call counts until its decoded answer is handed back: what the page does with it runs in
      // that turn's microtasks, so `whenIdle` one task later sees its diagnostics posted. HTTP
      // `accept` refuses at once and never fetches.
      return Object.freeze({
        ...port,
        acceptServerReference: <Args extends readonly unknown[], Result>(
          input: Parameters<NonNullable<typeof port.acceptServerReference<Args, Result>>>[0],
        ) => counted(port.acceptServerReference!<Args, Result>(input)),
        resolveServerReference: <Args extends readonly unknown[], Result>(
          input: Parameters<NonNullable<typeof port.resolveServerReference<Args, Result>>>[0],
        ) => counted(port.resolveServerReference!<Args, Result>(input)),
        countInFlight: (work: Promise<unknown>) => void counted(work),
        operationsEnded: () => operationsClosed !== undefined,
      });
    },
    beginUiTransition() {
      if (uiTransition?.state === "closed")
        throw new TypeError("a UI successor transition is already pending");
      const transition: { state: "closed" | "committed" | "aborted" } = { state: "closed" };
      uiTransition = transition;
      // Late A query answers cannot publish after B starts painting or after B's binding commit.
      uiQueryGeneration.abort();
      uiQueryGeneration = new AbortController();
      return Object.freeze({
        async drainHostOutcomes(deadlineMs: number): Promise<boolean> {
          if (transition.state !== "closed" || !Number.isFinite(deadlineMs) || deadlineMs <= 0)
            return false;
          const deadline = Date.now() + deadlineMs;
          while (transition.state === "closed") {
            if (pendingHostActions.size === 0 && unknownHostActions.size === 0) return true;
            const remaining = deadline - Date.now();
            if (remaining <= 0) return false;
            await new Promise<void>((resolve) => {
              const wake = (): void => {
                clearTimeout(timer);
                outcomeWaiters.delete(wake);
                resolve();
              };
              const timer = setTimeout(wake, remaining);
              outcomeWaiters.add(wake);
            });
          }
          return false;
        },
        commitInstalledRelease(advance: () => void): void {
          if (transition.state !== "closed" || uiTransition !== transition)
            throw new TypeError("UI transition is closed");
          const result: unknown = advance();
          if (
            result !== undefined &&
            result !== null &&
            typeof (result as { then?: unknown }).then === "function"
          ) {
            throw new TypeError("UI transition release advance must be synchronous");
          }
          transition.state = "committed";
          uiTransition = undefined;
          uiQueryGeneration = new AbortController();
          notifyOutcome();
        },
        abort(): void {
          if (transition.state !== "closed" || uiTransition !== transition) return;
          transition.state = "aborted";
          uiTransition = undefined;
          uiQueryGeneration = new AbortController();
          notifyOutcome();
        },
      });
    },
    haltUiOperations() {
      operationsClosed = terminalUiDiagnostic;
      operationDecision = Promise.resolve(terminalUiDiagnostic);
      uiQueryGeneration.abort();
      notifyOutcome();
    },
    closeUiOperationsForNavigation() {
      if (operationsClosed !== undefined) return;
      operationsClosed = transitionDiagnostic;
      operationDecision = Promise.resolve(transitionDiagnostic);
      uiQueryGeneration.abort();
      notifyOutcome();
    },
    async openUiFrames(
      request: ProjectUiFrameRequestV1,
      release: ProjectBrowserReleaseV1,
      signal: AbortSignal,
    ) {
      const selected = ownProjectBrowserReleaseV1(release);
      const response = await carrier(
        PROJECT_UI_DELIVERY_PATHS_V1.frames,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(ownProjectUiFrameRequestV1(request)),
          signal,
        },
        selected,
      );
      if (response.ok) {
        assertReleaseHeaders(response, selected);
        if (response.headers.get("content-type")?.split(";", 1)[0] !== "application/x-ndjson") {
          throw new TypeError("UI delivery response has an invalid media type");
        }
      }
      return response;
    },
    async settleUiDelivery(request: ProjectUiSettleRequestV1, release: ProjectBrowserReleaseV1) {
      const selected = ownProjectBrowserReleaseV1(release);
      const response = await carrier(
        PROJECT_UI_DELIVERY_PATHS_V1.settle,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(ownProjectUiSettleRequestV1(request)),
        },
        selected,
      );
      if (response.status === 409) {
        const refusal = (await response
          .clone()
          .json()
          .catch(() => null)) as Record<string, unknown> | null;
        if (
          refusal?.revision === 1 &&
          refusal.kind === "terminal" &&
          refusal.deliveryId === request.deliveryId
        ) {
          throw new ProjectUiSettlementTerminalErrorV1(request.deliveryId);
        }
      }
      if (!response.ok)
        throw new Error(`UI delivery settlement failed with HTTP ${response.status}`);
      assertReleaseHeaders(response, selected);
      const value = (await response.json()) as {
        readonly revision?: unknown;
        readonly kind?: unknown;
        readonly deliveryId?: unknown;
      };
      if (
        value.revision !== 1 ||
        value.kind !== "settled" ||
        value.deliveryId !== request.deliveryId
      ) {
        throw new TypeError("UI delivery settlement answer is invalid");
      }
    },
    async recoverUiDelivery(request: ProjectUiRecoverRequestV1, release: ProjectBrowserReleaseV1) {
      const owned = ownProjectUiRecoverRequestV1(request);
      const selected = ownProjectBrowserReleaseV1(release);
      const response = await carrier(
        PROJECT_UI_DELIVERY_PATHS_V1.recover,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(owned),
        },
        selected,
      );
      if (!response.ok) throw await uiRecoveryRefusal(response);
      const answer = (await response.json()) as Record<string, unknown>;
      if (
        answer.revision !== 1 ||
        answer.kind !== "reload-target-reserved" ||
        !("deliveryId" in owned
          ? answer.deliveryId === owned.deliveryId
          : answer.epoch === owned.epoch) ||
        Object.keys(answer).length !== 7
      ) {
        throw new TypeError("UI exact predecessor recovery answer is invalid");
      }
      ownProjectReloadTargetGrantV1({
        revision: answer.revision,
        kind: answer.kind,
        reloadTargetId: answer.reloadTargetId,
        cursor: answer.cursor,
        release: answer.release,
      });
      return Object.freeze({ url: ownUiDeliveryUrlV1(answer.url) });
    },
    async handoffUi(url: UiDeliveryUrlV1, release: ProjectBrowserReleaseV1) {
      const selected = ownProjectBrowserReleaseV1(release);
      const response = await carrier(
        PROJECT_UI_DELIVERY_PATHS_V1.recover,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ revision: 1, kind: "handoff", url: ownUiDeliveryUrlV1(url) }),
        },
        selected,
      );
      if (!response.ok) throw await uiRecoveryRefusal(response);
      const answer = (await response.json()) as Record<string, unknown>;
      if (
        answer.revision !== 1 ||
        answer.kind !== "reload-target-reserved" ||
        Object.keys(answer).length !== 6
      ) {
        throw new TypeError("UI promotion handoff answer is invalid");
      }
      ownProjectReloadTargetGrantV1({
        revision: answer.revision,
        kind: answer.kind,
        reloadTargetId: answer.reloadTargetId,
        cursor: answer.cursor,
        release: answer.release,
      });
      return Object.freeze({ url: ownUiDeliveryUrlV1(answer.url) });
    },
    async navigateUi(intent: UiNavigationIntentV1, release: ProjectBrowserReleaseV1) {
      const selected = ownProjectBrowserReleaseV1(release);
      const response = await carrier(
        PROJECT_UI_DELIVERY_PATHS_V1.navigate,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(ownUiNavigationIntentV1(intent)),
        },
        selected,
      );
      if (!response.ok && response.status !== 409)
        throw new Error(`UI navigation failed with HTTP ${response.status}`);
      // The admission names its image and version; the navigation coordinator checks them.
      const answer = ownUiNavigationAdmissionV1(await response.json());
      // A refusal is answered 409; an admission is never.
      if (
        (answer.kind === "navigation-refused") !== (response.status === 409) ||
        answer.epoch !== intent.epoch
      ) {
        throw new TypeError("UI navigation answer is invalid");
      }
      return answer;
    },
    async receiptUi(receipt: UiRouteReceiptV1, release: ProjectBrowserReleaseV1) {
      const selected = ownProjectBrowserReleaseV1(release);
      const response = await carrier(
        PROJECT_UI_DELIVERY_PATHS_V1.receipt,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(ownUiRouteReceiptV1(receipt)),
        },
        selected,
      );
      if (!response.ok && response.status !== 409)
        throw new Error(`UI route receipt failed with HTTP ${response.status}`);
      const answer = ownUiRouteReceiptResultV1(await response.json());
      if (
        (answer.kind === "route-receipt-refused") !== (response.status === 409) ||
        answer.epoch !== receipt.epoch
      ) {
        throw new TypeError("UI route receipt answer is invalid");
      }
      return answer;
    },
    async discardUiPromotion(epoch: number, release: ProjectBrowserReleaseV1) {
      const response = await carrier(
        PROJECT_UI_DELIVERY_PATHS_V1.discardPromotion,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            ownUiPromotionDiscardV1({ revision: 1, kind: "discard-promotion", epoch }),
          ),
        },
        ownProjectBrowserReleaseV1(release),
      );
      if (!response.ok && response.status !== 409)
        throw new Error(`UI promotion discard failed with HTTP ${response.status}`);
      const answer = ownUiPromotionDiscardResultV1(await response.json());
      if (
        (answer.kind === "promotion-discard-refused") !== (response.status === 409) ||
        answer.epoch !== epoch
      ) {
        throw new TypeError("UI promotion discard answer is invalid");
      }
      return answer;
    },
    async retireUiMount() {
      const response = await carrier(PROJECT_UI_DELIVERY_PATHS_V1.retire, {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: 1, kind: "retire" }),
      });
      if (!response.ok)
        throw new Error(`UI document retirement failed with HTTP ${response.status}`);
      await response.body?.cancel();
    },
    holdOperations(decision: Promise<ClientRevisionBootDiagnostic | null>) {
      const owned = decision.then(
        (closed) => {
          if (closed !== null) operationsClosed = closed;
          return closed;
        },
        () => null,
      );
      operationDecision = owned;
    },
    async postDiagnostic(
      release: ProjectBrowserReleaseV1,
      diagnostic: ClientRevisionBootDiagnostic,
      preview?: boolean,
    ) {
      const owned = ownProjectBrowserDiagnosticV1({
        code: diagnostic.code,
        fault: diagnostic.fault,
        message: diagnostic.message,
        params: diagnostic.params,
        ...(diagnostic.repairId === "" ? {} : { repair: { id: diagnostic.repairId } }),
        ...(options.pagePath === undefined
          ? {}
          : { page: options.pagePath().slice(0, PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX) }),
        ...(preview === true ||
        (previewBase !== undefined &&
          release.projectId === previewBase.projectId &&
          release.versionId === previewBase.versionId &&
          release.publicationRef === previewBase.publicationRef)
          ? { preview: true }
          : {}),
      });
      if (
        owned.code === "KST_DYNAMIC_IMPORT_NOT_ADMITTED" &&
        typeof owned.params.detail === "string"
      ) {
        if (release.versionId !== refusedImportsVersion) {
          refusedImports.clear();
          refusedImportsVersion = release.versionId;
        }
        if (refusedImports.size === PROJECT_REFUSED_IMPORTS_MAX)
          refusedImports.delete(refusedImports.values().next().value!);
        refusedImports.add(owned.params.detail);
      }
      postedAt[postedCount % PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX] = Date.now();
      posted[postedCount++ % PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX] = owned;
      const response = await carrier(
        PROJECT_BROWSER_DIAGNOSTIC_PATH,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(owned),
        },
        release,
        "attempt",
      );
      if (!response.ok)
        throw new Error(`project browser diagnostic failed with HTTP ${response.status}`);
      assertReleaseHeaders(response, release);
    },
    get reportWanted() {
      return reportWanted;
    },
    acting(on: boolean) {
      agentActing = on;
    },
    previewing(base: ProjectBrowserReleaseV1 | undefined) {
      previewBase = base;
    },
    previewShown() {
      return previewBase !== undefined;
    },
    whenIdle(wake: () => void) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Each time no call is in flight, wait one task, then look again: a call may have begun.
      const idle = (): void => {
        idleWaiters.delete(idle);
        timer = setTimeout(() => {
          timer = undefined;
          if (loading === 0) wake();
          else idleWaiters.add(idle);
        }, 0);
      };
      if (loading === 0) idle();
      else idleWaiters.add(idle);
      return () => {
        clearTimeout(timer);
        idleWaiters.delete(idle);
      };
    },
    markDiagnostics() {
      marked = postedCount;
    },
    async postRenderReport(
      report: Pick<ProjectRenderReportV1, "cursor" | "state" | "reloadedFrom" | "modules">,
    ) {
      const from = Math.max(marked, postedCount - PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX);
      const diagnostics: ProjectBrowserDiagnosticV1[] = [];
      for (let n = from; n < postedCount; n++)
        diagnostics.push(posted[n % PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX]!);
      const body = encodeProjectRenderReportV1({
        ...report,
        ...(options.pagePath === undefined ? {} : { page: options.pagePath() }),
        loading,
        diagnostics,
      });
      const response = await carrier(bootstrap.paths.renderReport, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      if (!response.ok)
        throw new Error(`project render report failed with HTTP ${response.status}`);
      await response.body?.cancel();
    },
    async postPageEvents(
      entries: readonly ProjectPageEventV1[],
      dropped: number,
      keepalive = false,
    ) {
      const body = encodeProjectPageEventsV1(entries, dropped);
      if (body === undefined) return;
      const response = await carrier(PROJECT_BROWSER_PAGE_EVENTS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        // A post on `pagehide` is sent while this document is being replaced; it must outlive it.
        ...(keepalive ? { keepalive: true } : {}),
      });
      if (!response.ok) throw new Error(`project page events failed with HTTP ${response.status}`);
      await response.body?.cancel();
    },
    reportedCoded(fault: { readonly code?: string; readonly message?: string }) {
      const { message } = fault;
      if (message !== undefined)
        for (const detail of refusedImports) if (message.includes(detail)) return true;
      const now = Date.now();
      const head = fault.message?.slice(0, CODED_FAULT_TEXT_HEAD);
      for (
        let n = Math.max(0, postedCount - PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX);
        n < postedCount;
        n++
      ) {
        const at = n % PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX;
        if (now - postedAt[at]! > PROJECT_CODED_FAULT_MS) continue;
        const { code, params } = posted[at]!;
        if (fault.code !== undefined && (fault.code === code || fault.code === params.causeCode))
          return true;
        if (
          head !== undefined &&
          head.length > 0 &&
          [params.causeMessage, params.detail].some(
            (text) => typeof text === "string" && text.slice(0, CODED_FAULT_TEXT_HEAD) === head,
          )
        )
          return true;
      }
      return false;
    },
    async postAttachmentStatus(status: ProjectBrowserAttachmentStatusV1) {
      const response = await carrier(PROJECT_BROWSER_ATTACHMENT_STATUS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ownProjectBrowserAttachmentStatusV1(status)),
      });
      if (!response.ok)
        throw new Error(`project browser attachment status failed with HTTP ${response.status}`);
      await response.body?.cancel();
    },
    queryFor(release: ProjectBrowserReleaseV1, currentRelease?: () => ProjectBrowserReleaseV1) {
      const ownedRelease = ownProjectBrowserReleaseV1(release);
      const refresh = createHttpQueryRefreshTransport({
        // UI closures abort the generation. A bootstrap decision only refuses new attachments:
        // an attachment sent while hydrating still delivers its answer to the hydrated root.
        queryPublicationGuard: () => {
          const generation = uiQueryGeneration;
          return () =>
            generation === uiQueryGeneration &&
            !generation.signal.aborted &&
            uiTransition?.state !== "closed";
        },
        fetch: (body, signal) => {
          if (uiTransition?.state === "closed") {
            return NativePromise.reject(new TypeError(transitionDiagnostic.message));
          }
          if (operationsClosed !== undefined) {
            return NativePromise.reject(
              new TypeError(
                `query refresh is closed: this document's bootstrap was not accepted (${operationsClosed.code})`,
              ),
            );
          }
          // An attachment sent under the attempt transfers the host's retained binding;
          // the attempt's transfer waits for it to be answered.
          const underAttempt = attemptId !== undefined;
          const generation = uiQueryGeneration;
          const response = carrier(
            "/_server/query-refresh",
            {
              method: "POST",
              credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body,
              signal:
                signal === undefined
                  ? generation.signal
                  : AbortSignal.any([signal, generation.signal]),
            },
            currentRelease === undefined
              ? ownedRelease
              : ownProjectBrowserReleaseV1(currentRelease()),
            "attempt",
            streamFetch,
          );
          if (underAttempt) {
            attachments.add(response);
            void response.then(
              () => attachments.delete(response),
              () => attachments.delete(response),
            );
          }
          return response.then((answer) => {
            if (generation !== uiQueryGeneration || generation.signal.aborted) {
              throw new TypeError("stale UI query answer was fenced");
            }
            return answer;
          });
        },
      });
      return Object.freeze({
        // An attempt transfers its bindings once their attachments are sent, so none of those waits.
        beginRead: () => (attemptId === undefined ? refresh.beginRead() : () => undefined),
        open(
          request: Parameters<typeof refresh.open>[0],
          sink: Parameters<typeof refresh.open>[1],
        ) {
          if (operationsClosed !== undefined) {
            sink.publish(
              Object.freeze({
                type: "failure" as const,
                generation: 1,
                failure: Object.freeze({
                  code: operationsClosed.code,
                  fault: "system" as const,
                  message: operationsClosed.message,
                  retryable: false,
                  repair: Object.freeze({
                    id: operationsClosed.repairId,
                    params: operationsClosed.params,
                  }),
                }),
              }),
            );
            return Object.freeze({ dispose() {} });
          }
          if (uiTransition?.state === "closed") {
            sink.publish(
              Object.freeze({
                type: "failure" as const,
                generation: 1,
                failure: Object.freeze({
                  code: transitionDiagnostic.code,
                  fault: "system" as const,
                  message: transitionDiagnostic.message,
                  retryable: true,
                  repair: Object.freeze({
                    id: transitionDiagnostic.repairId,
                    params: transitionDiagnostic.params,
                  }),
                }),
              }),
            );
            return Object.freeze({ dispose() {} });
          }
          return refresh.open(request, sink);
        },
      });
    },
    programGateway(installed: () => ProjectBrowserReleaseV1 | undefined): ProgramGatewayPort {
      const detail = (error: unknown): string =>
        error instanceof Error ? error.message : String(error);
      /**
       * One exchange; `refusable` admits the owner's coded 409 answer beside 200. A release answer
       * names no release: the gateway admits it for any issued client, whatever release it holds.
       * `have` names the NF record the page runs, on requests answered with a successor message.
       */
      const exchange = async (
        path: string,
        body: unknown,
        refusable: boolean,
        keepalive = false,
        namesRelease = true,
        have?: string,
      ) => {
        const current = installed();
        if (current === undefined) {
          throw new ProgramGatewayError(
            "no-installed-release",
            "the page has no installed release",
          );
        }
        const release = ownProjectBrowserReleaseV1(current);
        let response: Response;
        try {
          response = await carrier(
            path,
            {
              method: "POST",
              credentials: "same-origin",
              keepalive,
              headers: {
                "content-type": "application/json",
                ...(have === undefined ? {} : { [INTERPRETED_HAVE_HEADER_V1]: have }),
              },
              body: JSON.stringify(body),
            },
            release,
          );
        } catch (error) {
          throw new ProgramGatewayError("gateway-unavailable", detail(error));
        }
        if (response.status !== 200 && !(refusable && response.status === 409)) {
          await response.body?.cancel().catch(() => undefined);
          throw new ProgramGatewayError(
            "gateway-unavailable",
            `${path} answered HTTP ${response.status}`,
          );
        }
        try {
          if (namesRelease) assertReleaseHeaders(response, release);
          return { refused: response.status === 409, value: (await response.json()) as unknown };
        } catch (error) {
          throw new ProgramGatewayError("gateway-unavailable", `${path}: ${detail(error)}`);
        }
      };
      const own = <T>(path: string, read: () => T): T => {
        try {
          return read();
        } catch (error) {
          throw new ProgramGatewayError("gateway-unavailable", `${path}: ${detail(error)}`);
        }
      };
      return Object.freeze({
        async styles(epochId: string, classes: readonly string[]) {
          const path = PROGRAM_PATHS_V1.styles;
          const answer = await exchange(path, { epochId, classes }, true);
          const owned = own(path, () => ownProgramStylesResponseV1(answer.value));
          if (owned.ok === answer.refused)
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer and status disagree`,
            );
          return owned;
        },
        async open(programId: string, waitMs?: number) {
          const path = PROGRAM_PATHS_V1.open;
          const answer = await exchange(
            path,
            { revision: 1, programId, ...(waitMs === undefined ? {} : { waitMs }) },
            true,
            false,
            true,
            programHaveHeaderV1(undefined),
          );
          const owned = own(path, () => ownProgramOpenResponseV1(answer.value));
          if ((owned.kind === "refused") !== answer.refused) {
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer and status disagree`,
            );
          }
          return owned;
        },
        async openRevision(programId: string, revisionId: string, have?: string) {
          const path = PROGRAM_PATHS_V1.openRevision;
          const answer = await exchange(
            path,
            { revision: 1, programId, revisionId },
            true,
            false,
            true,
            programHaveHeaderV1(have),
          );
          const owned = own(path, () => ownProgramOpenResponseV1(answer.value));
          if ((owned.kind === "refused") !== answer.refused) {
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer and status disagree`,
            );
          }
          return owned;
        },
        async call(call: ProgramCallV1) {
          const target =
            call.querySourceId === undefined
              ? { entryId: call.entryId }
              : { querySourceId: call.querySourceId };
          const path = PROGRAM_PATHS_V1.call;
          const answer = await exchange(
            path,
            {
              revision: 1,
              activationId: call.activationId,
              ...target,
              encodedArgs: call.encodedArgs,
            },
            true,
          );
          const owned = own(path, () => ownProgramCallResponseV1(answer.value));
          if ((owned.kind === "failed") !== answer.refused) {
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer and status disagree`,
            );
          }
          return owned;
        },
        async release(activationIds: readonly string[], keepalive = false) {
          const path = PROGRAM_PATHS_V1.release;
          const answer = await exchange(
            path,
            { revision: 1, activationIds },
            false,
            keepalive,
            false,
          );
          own(path, () => ownProgramReleaseResponseV1(answer.value));
        },
        async status(programIds: readonly string[]) {
          const path = PROGRAM_PATHS_V1.status;
          const answer = await exchange(path, { revision: 1, programIds }, false);
          const owned = own(path, () => ownProgramStatusResponseV1(answer.value));
          const asked = new Set(programIds);
          if (owned.statuses.some((row) => !asked.has(row.programId))) {
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer names an unrequested program`,
            );
          }
          return owned.statuses;
        },
        async rebind(activationId: string, successor: ProjectBrowserReleaseV1) {
          const path = PROGRAM_PATHS_V1.rebind;
          const answer = await exchange(
            path,
            {
              revision: 1,
              activationId,
              successor: own(path, () => ownProjectBrowserReleaseV1(successor)),
            },
            true,
          );
          const owned = own(path, () => ownProgramRebindResponseV1(answer.value));
          if ((owned.kind === "refused") !== answer.refused) {
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer and status disagree`,
            );
          }
          return owned;
        },
        async update(activationId: string, have: string) {
          const path = PROGRAM_PATHS_V1.update;
          const answer = await exchange(
            path,
            { revision: 1, activationId },
            true,
            false,
            true,
            programHaveHeaderV1(have),
          );
          const owned = own(path, () => ownProgramUpdateResponseV1(answer.value));
          if ((owned.kind === "refused") !== answer.refused) {
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer and status disagree`,
            );
          }
          return owned;
        },
        async updated(activationId: string, revisionId: string) {
          const path = PROGRAM_PATHS_V1.updated;
          const answer = await exchange(path, { revision: 1, activationId, revisionId }, true);
          const owned = own(path, () => ownProgramUpdatedResponseV1(answer.value));
          if ((owned.kind === "refused") !== answer.refused) {
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer and status disagree`,
            );
          }
          return owned;
        },
        async stream(activationId: string, have: string) {
          const path = PROGRAM_PATHS_V1.stream;
          const answer = await exchange(
            path,
            { revision: 1, activationId },
            true,
            false,
            true,
            programHaveHeaderV1(have),
          );
          const owned = own(path, () => ownProgramStreamResponseV1(answer.value));
          if ((owned.kind === "refused") !== answer.refused) {
            throw new ProgramGatewayError(
              "gateway-unavailable",
              `${path}: answer and status disagree`,
            );
          }
          return owned;
        },
      });
    },
    programGenerationGateway(): ProgramGenerationGatewayPort {
      const detail = (error: unknown): string =>
        error instanceof Error ? error.message : String(error);
      /**
       * One exchange: 200 answers, 409 is the runner's coded refusal, and the route gate's coded
       * refusal reads the same way. Anything else is no answer.
       */
      const exchange = async <T extends { readonly kind: string }>(
        path: string,
        body: object,
        read: (value: unknown) => T,
        signal: AbortSignal | undefined,
      ): Promise<T> => {
        let response: Response;
        try {
          response = await carrier(path, {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ revision: 1, ...body }),
            ...(signal === undefined ? {} : { signal }),
          });
        } catch (error) {
          throw new ProgramGatewayError("gateway-unavailable", detail(error));
        }
        const refusal = await routeGateRefusal(response);
        if (refusal === undefined && response.status !== 200 && response.status !== 409) {
          await response.body?.cancel().catch(() => undefined);
          throw new ProgramGatewayError(
            "gateway-unavailable",
            `${path} answered HTTP ${response.status}`,
          );
        }
        let owned: T;
        try {
          const { programId } = body as { readonly programId?: string };
          owned = read(
            refusal === undefined
              ? ((await response.json()) as unknown)
              : {
                  revision: 1,
                  kind: "refused",
                  programId: programId ?? null,
                  diagnostic: refusal,
                  run: null,
                },
          );
        } catch (error) {
          throw new ProgramGatewayError("gateway-unavailable", `${path}: ${detail(error)}`);
        }
        if ((owned.kind === "refused") !== (refusal !== undefined || response.status === 409)) {
          throw new ProgramGatewayError(
            "gateway-unavailable",
            `${path}: answer and status disagree`,
          );
        }
        return owned;
      };
      return Object.freeze({
        resolveName: (name, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.resolveName,
            { name },
            ownProgramGenerationResolveResponseV1,
            signal,
          ),
        reset: (request, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.reset,
            request,
            ownProgramGenerationResetResponseV1,
            signal,
          ),
        generate: (request, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.generate,
            request,
            ownProgramGenerationStartResponseV1,
            signal,
          ),
        generation: (programId, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.generation,
            { programId },
            ownProgramGenerationStatusResponseV1,
            signal,
          ),
        cancel: (request, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.cancel,
            request,
            ownProgramGenerationCancelResponseV1,
            signal,
          ),
        repair: (request, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.repair,
            request,
            ownProgramGenerationStartResponseV1,
            signal,
          ),
        retry: (request, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.retry,
            request,
            ownProgramGenerationStartResponseV1,
            signal,
          ),
        save: (request, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.save,
            request,
            ownProgramGenerationSaveResponseV1,
            signal,
          ),
        release: (programId, signal) =>
          exchange(
            PROGRAM_GENERATION_PATHS_V1.release,
            { programId },
            ownProgramGenerationReleaseResponseV1,
            signal,
          ),
      } satisfies ProgramGenerationGatewayPort);
    },
    openEvents(lastEventId: string | undefined, signal: AbortSignal) {
      const headers = new Headers({ accept: "text/event-stream" });
      if (lastEventId !== undefined)
        headers.set("last-event-id", ownProjectBrowserEventIdV1(lastEventId));
      return carrier(
        bootstrap.paths.events,
        { method: "GET", headers, signal },
        undefined,
        "none",
        streamFetch,
      );
    },
    async requestSnapshot(signal?: AbortSignal, settled = false) {
      const path = settled
        ? `${bootstrap.paths.snapshot}?attachments=settled`
        : bootstrap.paths.snapshot;
      const response = await carrier(path, { method: "GET", signal });
      const snapshot = ownProjectBrowserSnapshotV1(
        await successfulJson(response, "project browser snapshot"),
      );
      assertReleaseHeaders(response, snapshot.release);
      return snapshot;
    },
    async postClientState(
      request: ProjectBrowserClientStateRequestV1,
      release: ProjectBrowserReleaseV1,
      signal?: AbortSignal,
    ) {
      const owned = ownProjectBrowserClientStateRequestV1(request);
      const ownedRelease = ownProjectBrowserReleaseV1(release);
      if (
        owned.projectId !== ownedRelease.projectId ||
        owned.versionId !== ownedRelease.versionId
      ) {
        throw new TypeError("project browser client state does not match the selected release");
      }
      const echoed = attemptId;
      const response = await carrier(
        bootstrap.paths.clientState,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(owned),
          signal,
          // A `reloading` report is sent while this document is being replaced; it must outlive it.
          ...(owned.kind === "reloading" ? { keepalive: true } : {}),
        },
        ownedRelease,
        "attempt",
      );
      assertProjectVersionHeaders(response, ownedRelease);
      const state = ownProjectBrowserClientStateResponseV1(
        await successfulJson(response, "project browser client state"),
      );
      reportWanted = state.report === true;
      // The installed browser now owns the attempt's resources; later exchanges are ordinary.
      if (echoed !== undefined && attemptId === echoed && state.kind === "installed-eligible")
        endAttempt();
      return state;
    },
    async readImmutableAsset(
      release: ProjectBrowserReleaseV1,
      asset: ProjectBrowserAssetV1,
      signal?: AbortSignal,
      via?: Readonly<{ attemptId: BootstrapAttemptIdV1 }>,
    ) {
      // The document's own service issued these digests and serves the bytes: they
      // are not re-hashed or re-checked here. The service answers the
      // stable revision path only for a request carrying that release's exact headers. Retained
      // bytes are keyed by project id, path and digest. The project id moves with every accepted
      // revision, so the entry serves repeated reads of one release, not a later release's read
      // of an unchanged asset. `no-store`: the revision path is stable across releases, so an
      // HTTP cache entry could hold another release's bytes.
      const ownedRelease = ownProjectBrowserReleaseV1(release);
      const key = `${ownedRelease.projectId}\n${asset.path}\n${asset.digest}`;
      if (via === undefined) {
        const cached = cache.get(key);
        if (cached !== undefined) {
          workCount("browser.read-immutable-asset.cache-hit");
          return touch(key, cached);
        }
        workCount("browser.read-immutable-asset.cache-miss");
        const response = await carrier(
          asset.path,
          { method: "GET", cache: "no-store", signal },
          ownedRelease,
          "attempt",
        );
        if (!response.ok)
          throw new Error(`project browser immutable asset failed with HTTP ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const known = cache.get(key);
        return known !== undefined ? touch(key, known) : admit(key, bytes);
      }
      // A reload target's read is the host binding check that the reserved target serves this
      // release: the gateway answers for that target, and its release headers
      // are the proof. It bypasses the retained bytes.
      workCount("browser.read-immutable-asset.via");
      const response = await carrier(
        asset.path,
        { method: "GET", cache: "no-store", signal },
        ownedRelease,
        ownBootstrapAttemptIdV1(via.attemptId),
      );
      if (!response.ok)
        throw new Error(`project browser immutable asset failed with HTTP ${response.status}`);
      assertReleaseHeaders(response, ownedRelease);
      return new Uint8Array(await response.arrayBuffer());
    },
    offerImmutableAsset(
      release: ProjectBrowserReleaseV1,
      asset: ProjectBrowserAssetV1,
      bytes: Uint8Array,
    ) {
      if (bytes.byteLength !== asset.bytes) return;
      const ownedRelease = ownProjectBrowserReleaseV1(release);
      const key = `${ownedRelease.projectId}\n${asset.path}\n${asset.digest}`;
      if (cache.has(key)) return;
      workCount("browser.read-immutable-asset.offered");
      admit(key, bytes);
    },
    offerInterpretedSuccessor(
      release: ProjectBrowserReleaseV1,
      pushed: ProjectBrowserPushedSuccessorV1,
    ) {
      const owned = ownProjectBrowserReleaseV1(release);
      pushedSuccessor = { key: `${owned.projectId}\n${owned.versionId}`, pushed };
    },
    async requestInterpretedSuccessor(
      release: ProjectBrowserReleaseV1,
      request: Readonly<{ have: string | null; want: string }>,
    ) {
      const ownedRelease = ownProjectBrowserReleaseV1(release);
      const offered = pushedSuccessor;
      if (
        offered !== undefined &&
        offered.key === `${ownedRelease.projectId}\n${ownedRelease.versionId}` &&
        offered.pushed.basis === request.have &&
        offered.pushed.want === request.want
      ) {
        // Issuer data over the release event; the caller decodes it as it would an answer.
        const bytes = new TextEncoder().encode(JSON.stringify(offered.pushed.message));
        workCount("browser.interpreted-successor.pushed.bytes", bytes.byteLength);
        return bytes;
      }
      const body = ownInterpretedSuccessorRequestV1({
        revision: 1,
        have: request.have,
        want: request.want,
      });
      const response = await carrier(
        INTERPRETED_SUCCESSOR_PATH_V1,
        {
          method: "POST",
          cache: "no-store",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(body),
        },
        ownedRelease,
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(
          `project browser interpreted successor failed with HTTP ${response.status}`,
        );
      }
      assertReleaseHeaders(response, ownedRelease);
      const bytes = new Uint8Array(await response.arrayBuffer());
      workCount("browser.interpreted-successor.bytes", bytes.byteLength);
      return bytes;
    },
    async readClientData(ref: Readonly<{ url: string; hash: string }>) {
      if (!isCanonicalId("b3:", ref.hash) || ref.url !== clientDataUrl(ref.hash)) {
        throw new TypeError("project browser client data reference is not canonical");
      }
      const response = await carrier(ref.url, {
        method: "GET",
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ProjectClientDataHttpError(response.status);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      workCount("browser.client-data.bytes", bytes.byteLength);
      return bytes;
    },
    get attemptId() {
      return attemptId;
    },
    endAttempt,
    async settleAttemptAttachments() {
      if (attachments.size === 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled([...attachments]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, PROJECT_ATTEMPT_ATTACHMENT_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    },
    async reserveReloadTarget(request: ProjectReloadTargetRequestV1) {
      const owned = ownProjectReloadTargetRequestV1(request);
      const response = await carrier(PROJECT_RELOAD_TARGET_PATH, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(owned),
      });
      if (!response.ok) throw await uiRecoveryRefusal(response);
      const grant = ownProjectReloadTargetGrantV1(
        await successfulJson(response, "project reload target"),
      );
      if (
        grant.cursor.epoch !== owned.cursor.epoch ||
        grant.cursor.seq !== owned.cursor.seq ||
        grant.release.versionId !== owned.versionId
      ) {
        throw new TypeError("project reload target names another release");
      }
      assertReleaseHeaders(response, grant.release);
      return grant;
    },
    async postRecoveryReport(report: ProjectBootstrapRecoveryReportV1) {
      const owned = ownProjectBootstrapRecoveryReportV1(report);
      // The explicit attempt id is sent even after the document stopped echoing its attempt; an
      // explicit echo never ends the document attempt, and a refusal here is a 409, not a 410.
      const response = await carrier(
        PROJECT_BOOTSTRAP_RECOVERY_PATH,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(owned),
        },
        undefined,
        owned.attemptId,
      );
      if (response.status === 409) {
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new TypeError("project bootstrap recovery refusal is not JSON");
        }
        return Object.freeze({
          kind: "refused" as const,
          diagnostic: ownProjectBootstrapRefusalV1(body).diagnostic,
        });
      }
      const recorded = ownProjectBootstrapRecoveryRecordedV1(
        await successfulJson(response, "project bootstrap recovery"),
      );
      if (
        recorded.attemptId !== owned.attemptId ||
        recorded.boundary !== owned.boundary ||
        recorded.outcome !== owned.outcome
      ) {
        throw new TypeError("project bootstrap recovery answer names another report");
      }
      return Object.freeze({ kind: "recorded" as const });
    },
    async cancelReloadTarget(reloadTargetId: BootstrapAttemptIdV1) {
      await carrier(PROJECT_RELOAD_TARGET_CANCEL_PATH, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          revision: 1,
          kind: "reload-target-cancel",
          reloadTargetId: ownBootstrapAttemptIdV1(reloadTargetId),
        }),
      });
    },
  });
}

export async function* readProjectBrowserEventStream(
  response: Response,
  bounds: ProjectBrowserBootstrapV1["bounds"],
): AsyncGenerator<ClosedSseRecord> {
  yield* readClosedSse(
    response,
    { maxEventBytes: bounds.sseMaxEventBytes, maxFieldBytes: bounds.sseMaxFieldBytes },
    ownProjectBrowserEventIdV1,
    "project browser",
  );
}
