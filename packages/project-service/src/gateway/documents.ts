/**
 * The gateway's documents: the bootstrap document of `/` and every page navigation (CSR shell or
 * a streamed SSR attempt), the reload targets a page reserves before it reloads, and the SSR
 * fragment recovery reports.
 */
import { projectLibraryPreloads, projectModulePreloadHtml } from "../project-library-preloads.js";
import {
  PROJECT_BROWSER_PATHS_V1,
  type ProjectBrowserClientIdV1,
  type ProjectBrowserCursorV1,
} from "@karst/browser-shell/project-browser-protocol";
import {
  type BootstrapDiagnosticV1,
  ownBootstrapFailureV1,
  ownProjectBootstrapRecoveryReportV1,
  ownProjectReloadTargetCancelRequestV1,
  ownProjectReloadTargetRequestV1,
  PROJECT_BOOTSTRAP_ATTEMPT_HEADER,
  PROJECT_BOOTSTRAP_RECOVERY_MAX_BYTES,
  PROJECT_BOOTSTRAP_RECOVERY_PATH,
  PROJECT_RELOAD_TARGET_CANCEL_PATH,
  PROJECT_RELOAD_TARGET_PATH,
  type ProjectBootstrapRecoveryRecordedV1,
  type ProjectBrowserBootstrapSelectionV1,
  type ProjectBrowserBootstrapV1,
} from "@karst/browser-shell/project-bootstrap-protocol";
import {
  UI_BOOTSTRAP_RETENTION_MS,
  type UiBootstrapBoundaryV1,
  type UiBootstrapFailedFragmentV1,
  type UiBootstrapFrameV1,
  uiBootstrapRefusalBody,
  uiBootstrapRefusedAfterShell,
  uiBootstrapReloadTargetUnavailable,
  uiBootstrapRenderDeadline,
  type UiBootstrapReserveResultV1,
  uiBootstrapUnavailable,
} from "@karst/app-host/ui-bootstrap-protocol";
import type { ProjectBootstrapLifetime } from "../project-bootstrap-lifetime.js";
import {
  bootstrapFailureDocument,
  bootstrapRefusedDocument,
  releaseStylesheetLinkHtml,
  ssrDocumentEnd,
  ssrDocumentStart,
  type SsrDocumentStart,
  ssrEvidenceBlockHtml,
} from "../project-bootstrap-document.js";
import {
  activityBoundary,
  cursorKey,
  cursorOf,
  encoder,
  type GatewayCore,
  type GatewayPage,
  type GatewayRequest,
  type GatewayRouted,
  json,
  pageUserTag,
  PROJECT_BROWSER_BOUNDS_V1,
  publicationHasUiPlan,
  raiseFloor,
  responseBody,
  text,
} from "./shared.js";

function strictlyAfter(
  cursor: ProjectBrowserCursorV1,
  floor: ProjectBrowserCursorV1 | undefined,
): boolean {
  return floor === undefined || (cursor.epoch === floor.epoch && cursor.seq > floor.seq);
}

function cookieValue(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (header === null) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}

/** The bootstrap's statement for a document a signed-out visitor or a no-role account receives. */
const HELM_WITHHELD = Object.freeze({ helmWithheld: true as const });
/** The bootstrap's statement of the project's `execution.partialPreviewFence`. */
const PARTIAL_PREVIEW_FENCE = Object.freeze({ partialPreviewFence: true as const });

/**
 * The document this request gets: an exact reload target its cookie names, an SSR attempt on the
 * active release, or the CSR shell.
 */
export function serveDocument(core: GatewayCore, rq: GatewayRequest): Promise<Response> {
  const {
    options,
    mintClientId,
    clients,
    subscribers,
    lifetimes,
    servedFactsOfRecord,
    bootstrapFailed,
    bootstrapRenderErrors,
    clearReloadCookie,
    failedTransitionByTarget,
    issued,
    ssr,
    reloadCookie,
    mintAttemptId,
  } = core;
  const { request, url, servedOrigin, resolveIdentity, requestRole } = rq;
  const newClient = (): ProjectBrowserClientIdV1 => {
    const clientId = mintClientId();
    clients.set(clientId, {
      issued: new Map(),
      documentUrl: `${servedOrigin}${url.pathname}${url.search}`,
    });
    // A client ends after the client grace without an open feed, so a document that never connects
    // is forgotten too.
    subscribers.noFeed(clientId);
    return clientId;
  };
  /**
   * What every document of this request states about auth. Helm stays withheld until
   * {@link bootstrapDocument} reads an author or owner, so a path that misses that read offers no
   * panel. Presentation only: the route gate above holds every route Helm calls. That read also
   * states the user's tag; a path that misses it states none, and its page compares nothing.
   */
  let documentAuth: { readonly helmWithheld?: true; readonly userTag?: string } =
    options.auth === undefined ? {} : HELM_WITHHELD;
  const documentFence = options.partialPreviewFence === true ? PARTIAL_PREVIEW_FENCE : {};
  const shellDocument = (
    clientId: ProjectBrowserClientIdV1,
    selection?: ProjectBrowserBootstrapSelectionV1,
    headers: Readonly<Record<string, string>> = {},
  ): Response => {
    const selected =
      selection?.kind === "csr-exact" ? lifetimes.get(selection.attemptId)?.selected : core.active;
    const bootstrap: ProjectBrowserBootstrapV1 = Object.freeze({
      revision: 2,
      browserOrigin: servedOrigin,
      browserClientId: clientId,
      paths: PROJECT_BROWSER_PATHS_V1,
      bounds: PROJECT_BROWSER_BOUNDS_V1,
      ...(selection === undefined ? {} : { selection }),
      ...(options.karstbox === undefined
        ? {}
        : {
            karstbox: {
              pageOrigin: options.karstbox.pageOrigin,
              browserClientId: clientId,
            },
          }),
      ...servedFactsOfRecord(selected?.record),
      ...documentAuth,
      ...documentFence,
    });
    const body = core.shell.document({
      bootstrap,
      inert: true,
      // Before the first promotion no record answers: the project's start does.
      emptyPage:
        selected === undefined || selected === null
          ? core.startsEmpty
          : selected.record.emptyPage === true,
      loginRequired: options.loginRequired?.() === true,
      ...(selected === undefined || selected === null
        ? {}
        : {
            headHtml:
              projectModulePreloadHtml(projectLibraryPreloads(selected.publication)) +
              releaseStylesheetLinkHtml(selected.release),
          }),
    });
    return new Response(request.method === "HEAD" ? null : responseBody(body), {
      headers: {
        ...headers,
        "content-type": "text/html; charset=utf-8",
        "content-length": String(body.byteLength),
        "cache-control": "no-store",
      },
    });
  };
  const csrExact = (lifetime: ProjectBootstrapLifetime): ProjectBrowserBootstrapSelectionV1 =>
    Object.freeze({
      kind: "csr-exact",
      attemptId: lifetime.attemptId,
      cursor: lifetime.cursor,
      release: lifetime.release,
    });
  const refusedDocument = (
    diagnostic: BootstrapDiagnosticV1,
    status: number,
    headers: Readonly<Record<string, string>> = {},
  ): Response => bootstrapRefusedDocument(uiBootstrapRefusalBody(diagnostic), status, headers);
  /**
   * Open an issued attempt on its exact host and turn its answer into a document. A pre-shell
   * answer is a buffered document; a shell streams: HTTP 200 as soon as the shell frame
   * arrives, each later chunk as the browser reads, and the terminal carrier last. Every
   * outcome either completes the document (starting the retention deadline) or ends the lifetime.
   */
  const openAttempt = async (
    lifetime: ProjectBootstrapLifetime,
    reserved: boolean,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<Response> => {
    // The complete failure document with the code; the lifetime ends (its host lease is
    // settled) and the shell only follows the feed from the attempt's cursor.
    const failed = (
      diagnostic: BootstrapDiagnosticV1,
      boundary: UiBootstrapBoundaryV1 | null = null,
    ): Response => {
      lifetimes.fail(lifetime);
      bootstrapFailed(lifetime, "failure-document", diagnostic, boundary);
      return bootstrapFailureDocument(
        Object.freeze({
          revision: 2,
          browserOrigin: servedOrigin,
          browserClientId: lifetime.clientId,
          ...(options.karstbox === undefined
            ? {}
            : {
                karstbox: {
                  pageOrigin: options.karstbox.pageOrigin,
                  browserClientId: lifetime.clientId,
                },
              }),
          paths: PROJECT_BROWSER_PATHS_V1,
          bounds: PROJECT_BROWSER_BOUNDS_V1,
          selection: Object.freeze({
            kind: "failure",
            failure: ownBootstrapFailureV1({
              revision: 1,
              kind: "bootstrap-failure",
              attemptId: lifetime.attemptId,
              cursor: lifetime.cursor,
              release: lifetime.release,
              diagnostic,
            }),
          }),
          ...documentAuth,
          ...documentFence,
        }),
        core.shell,
        headers,
      );
    };
    // The browser left: nothing is delivered, so nothing is retained for it.
    const abandoned = (): Response => {
      lifetimes.cancel(lifetime);
      return text("project-document-cancelled", 503);
    };
    const host = options.application?.bootstrap;
    if (host === undefined) return failed(uiBootstrapUnavailable("host-unavailable"));
    if (request.signal.aborted) return abandoned();
    lifetimes.rendering(lifetime);
    // The host exchange ends with the browser (disconnect), the lifetime (render-deadline backstop, reset,
    // host loss) or the gateway itself once it has read the terminal frame.
    const exchange = new AbortController();
    let frames: AsyncIterator<UiBootstrapFrameV1>;
    try {
      frames = (
        await host.open(
          lifetime.record,
          Object.freeze({
            revision: 1,
            kind: "open",
            attemptId: lifetime.attemptId,
            versionId: lifetime.release.versionId,
            url: `${servedOrigin}${url.pathname}${url.search}`,
            reserved,
            renderBudgetMs: lifetimes.renderBudgetMs(lifetime),
          }),
          AbortSignal.any([lifetime.signal, request.signal, exchange.signal]),
          rq.mintAssertion,
        )
      )[Symbol.asyncIterator]();
    } catch {
      // The render-deadline backstop aborts the open and has already ended the lifetime with KST_SSR_RENDER_TIMEOUT.
      if (lifetime.terminal) return failed(lifetime.refusal!);
      if (request.signal.aborted) return abandoned();
      return failed(uiBootstrapUnavailable("host-unavailable"));
    }
    const stopFrames = (): void => {
      exchange.abort();
      void frames.return?.()?.catch(() => undefined);
    };
    let first: IteratorResult<UiBootstrapFrameV1>;
    try {
      first = await frames.next();
    } catch {
      stopFrames();
      if (lifetime.terminal) return failed(lifetime.refusal!);
      if (request.signal.aborted) return abandoned();
      // A malformed, foreign or truncated answer is never rendered.
      return failed(uiBootstrapUnavailable("invalid-host-answer"));
    }
    if (first.done === true || first.value.kind !== "shell") stopFrames();
    if (lifetime.terminal) return failed(lifetime.refusal!);
    if (request.signal.aborted) {
      stopFrames();
      return abandoned();
    }
    if (first.done === true) return failed(uiBootstrapUnavailable("invalid-host-answer"));
    const frame = first.value;
    switch (frame.kind) {
      case "csr":
        if (reserved) {
          // A host-authorized reload target stays exact: CSR of the retained release.
          lifetimes.documentComplete(lifetime);
          return shellDocument(lifetime.clientId, csrExact(lifetime), headers);
        }
        // Unmatched route: the ordinary CSR shell; the attempt retains nothing.
        lifetimes.cancel(lifetime);
        return shellDocument(lifetime.clientId, undefined, headers);
      case "unavailable":
        return failed(frame.diagnostic);
      case "failure":
        // Authority refusals and invalid bindings are never eligible: the failure document, no
        // exact-image CSR and no recoverable fragment, so the browser never retries them.
        if (!frame.eligible) return failed(frame.diagnostic, frame.boundary);
        // Eligible failure outside every recoverable boundary: exact-image CSR fallback. The
        // original failure is recorded; the client render is not a recovery report.
        lifetimes.documentComplete(lifetime);
        bootstrapFailed(lifetime, "csr-fallback", frame.diagnostic, frame.boundary);
        return shellDocument(lifetime.clientId, csrExact(lifetime), headers);
      case "shell":
        break;
      default:
        // The frame reader admits no other first frame.
        return failed(uiBootstrapUnavailable("invalid-host-answer"));
    }
    let start: SsrDocumentStart;
    try {
      start = ssrDocumentStart({
        base: Object.freeze({
          revision: 2,
          browserOrigin: servedOrigin,
          browserClientId: lifetime.clientId,
          ...(options.karstbox === undefined
            ? {}
            : {
                karstbox: {
                  pageOrigin: options.karstbox.pageOrigin,
                  browserClientId: lifetime.clientId,
                },
              }),
          paths: PROJECT_BROWSER_PATHS_V1,
          bounds: PROJECT_BROWSER_BOUNDS_V1,
          ...servedFactsOfRecord(lifetime.selected.record),
          ...documentAuth,
          ...documentFence,
        }),
        attemptId: lifetime.attemptId,
        release: lifetime.release,
        cursor: lifetime.cursor,
        route: { pathname: url.pathname, search: url.search },
        ...(lifetime.releaseImageId === undefined
          ? {}
          : { releaseImageId: lifetime.releaseImageId }),
        shell: frame,
        assets: core.shell,
        modulePreloads: projectLibraryPreloads(lifetime.selected.publication),
        emptyPage: lifetime.selected.record.emptyPage === true,
        loginRequired: options.loginRequired?.() === true,
      });
    } catch {
      stopFrames();
      return failed(uiBootstrapUnavailable("invalid-host-answer"));
    }
    const issuedClient = clients.get(lifetime.clientId);
    if (issuedClient !== undefined) {
      issuedClient.uiReleaseImageId = frame.releaseImageId;
      issuedClient.uiPlanDigest = frame.uiPlanDigest;
    }
    lifetimes.shellSent(lifetime);
    return new Response(streamedDocument(lifetime, start, frames, stopFrames), {
      status: 200,
      headers: {
        ...headers,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  };
  /**
   * The body of a streamed SSR document: the shell write, then one host frame per
   * browser read (pull-based, so a slow reader only ever holds the host's own bounded answer),
   * then the terminal carrier. The response closes without a carrier when the host's answer
   * breaks off (incomplete), and is destroyed when the browser leaves (the render is
   * cancelled) or the render-deadline backstop ends the lifetime first.
   */
  const streamedDocument = (
    lifetime: ProjectBootstrapLifetime,
    start: SsrDocumentStart,
    frames: AsyncIterator<UiBootstrapFrameV1>,
    stopFrames: () => void,
  ): ReadableStream<Uint8Array> => {
    let streaming = true;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const ended = AbortSignal.any([lifetime.signal, request.signal]);
    /** Stop reading the host; the lifetime transition that follows cannot re-enter here. */
    const finish = (): void => {
      streaming = false;
      ended.removeEventListener("abort", onEnded);
      stopFrames();
    };
    const incomplete = (diagnostic: BootstrapDiagnosticV1): void => {
      lifetimes.fail(lifetime, diagnostic);
      bootstrapFailed(lifetime, "incomplete", diagnostic, null);
    };
    function onEnded(): void {
      if (!streaming) return;
      finish();
      if (lifetime.terminal) {
        // The render-deadline backstop (a host that stopped answering, or a reader too slow to take the
        // document), a reset or host loss: the document cannot complete.
        bootstrapFailed(lifetime, "incomplete", lifetime.refusal!, null);
        try {
          controller.error(new Error("project bootstrap document ended"));
        } catch {
          /* closed */
        }
      } else {
        // The browser left: nothing is delivered, so nothing is retained for it.
        lifetimes.cancel(lifetime);
        try {
          controller.close();
        } catch {
          /* closed */
        }
      }
    }
    ended.addEventListener("abort", onEnded, { once: true });
    return new ReadableStream<Uint8Array>(
      {
        start(streamController) {
          controller = streamController;
          streamController.enqueue(start.bytes);
        },
        async pull(streamController) {
          if (!streaming) return;
          let next: IteratorResult<UiBootstrapFrameV1>;
          try {
            next = await frames.next();
          } catch {
            if (!streaming) return;
            finish();
            incomplete(uiBootstrapUnavailable("invalid-host-answer"));
            streamController.close();
            return;
          }
          if (!streaming) return;
          if (next.done === true) {
            // EOF before the terminal frame; the reader already refuses it, so this is defensive.
            finish();
            incomplete(uiBootstrapUnavailable("invalid-host-answer"));
            streamController.close();
            return;
          }
          const frame = next.value;
          switch (frame.kind) {
            case "chunk":
              streamController.enqueue(
                encoder.encode(ssrEvidenceBlockHtml(frame.observation) + frame.html),
              );
              return;
            case "final":
            case "deadline": {
              // Sections still pending at the render deadline fail at their boundaries and await one
              // browser recovery report each, like failed fragments.
              const deadline = uiBootstrapRenderDeadline();
              const fragments: readonly UiBootstrapFailedFragmentV1[] =
                frame.kind === "final"
                  ? frame.failedFragments
                  : [
                      ...frame.failedFragments,
                      ...frame.pendingFragments.map((pending) =>
                        Object.freeze({
                          hydrationId: pending.hydrationId,
                          boundary: pending.boundary,
                          diagnostic: deadline,
                        }),
                      ),
                    ];
              finish();
              streamController.enqueue(
                ssrDocumentEnd(
                  start,
                  {
                    kind: "witness",
                    outcome: frame.kind === "final" ? "complete" : "deadline",
                    fragments,
                  },
                  core.shell,
                ),
              );
              streamController.close();
              // Each fragment now awaits one browser recovery report; its original failure and
              // every authored handled error are recorded now and never retracted by a recovery.
              lifetimes.documentComplete(lifetime, fragments);
              bootstrapRenderErrors(lifetime, fragments, frame.handledErrors);
              return;
            }
            case "refused": {
              bootstrapRenderErrors(lifetime, frame.failedFragments, frame.handledErrors);
              // The refusal record ends the document; no recovery is possible, once.
              const diagnostic = uiBootstrapRefusedAfterShell(frame.diagnostic);
              finish();
              streamController.enqueue(
                ssrDocumentEnd(
                  start,
                  {
                    kind: "refusal",
                    diagnostic,
                    boundary: frame.boundary,
                  },
                  core.shell,
                ),
              );
              streamController.close();
              lifetimes.refusedAfterShell(lifetime, diagnostic);
              bootstrapFailed(lifetime, "refused-after-shell", diagnostic, frame.boundary);
              return;
            }
            case "incomplete":
              finish();
              incomplete(frame.diagnostic);
              streamController.close();
              return;
            default:
              // The frame reader admits no other frame after the shell.
              finish();
              incomplete(uiBootstrapUnavailable("invalid-host-answer"));
              streamController.close();
          }
        },
        cancel() {
          // The browser (or the Node bridge on disconnect) stopped reading mid-document.
          if (!streaming) return;
          finish();
          lifetimes.cancel(lifetime);
        },
      },
      { highWaterMark: 0 },
    );
  };
  /**
   * A recovery or handoff reservation is bound to its exact URL as well as its image. The
   * reload cookie is origin-wide, so a document at another URL (a second tab, another Back) is
   * an ordinary document: it neither claims nor cancels the reservation of the recovering tab.
   */
  const reservedElsewhere = (targetId: string): boolean => {
    const reserved = lifetimes.get(targetId);
    return (
      reserved?.kind === "reload-target" &&
      reserved.url !== undefined &&
      (reserved.url.pathname !== url.pathname || reserved.url.search !== url.search)
    );
  };
  /** A document whose exact release the host authorized before the reload. */
  const reloadTargetDocument = async (targetId: string): Promise<Response> => {
    const clientId = newClient();
    const claimed = lifetimes.claimReloadTarget(targetId, clientId);
    if (!claimed.ok) {
      // Never substitute the current release; the browser keeps its reload capsule.
      clients.delete(clientId);
      subscribers.forget(clientId);
      return refusedDocument(claimed.diagnostic, 410, clearReloadCookie);
    }
    const lifetime = claimed.lifetime;
    const client = clients.get(clientId)!;
    client.attempt = lifetime;
    client.uiHeldTransition = failedTransitionByTarget.get(lifetime.attemptId);
    if (client.uiHeldTransition !== undefined) client.uiHeldPredecessor = lifetime.selected;
    failedTransitionByTarget.delete(lifetime.attemptId);
    raiseFloor(client, lifetime.cursor);
    issued(clientId, lifetime.cursor, lifetime.selected.release);
    if (ssr && publicationHasUiPlan(lifetime.selected.publication)) {
      return openAttempt(lifetime, true, clearReloadCookie);
    }
    lifetimes.documentComplete(lifetime);
    return shellDocument(clientId, csrExact(lifetime), clearReloadCookie);
  };
  const bootstrapDocument = async (): Promise<Response> => {
    if (options.auth !== undefined) {
      const fault = await resolveIdentity(options.auth);
      if (fault !== undefined) return fault;
      const caller = await requestRole(options.auth);
      if (caller.kind === "fault") return caller.response;
      documentAuth = {
        ...(caller.kind === "role" &&
        options.auth.routeGate.routeRefusal("author", caller) === undefined
          ? {}
          : HELM_WITHHELD),
        userTag: pageUserTag(rq.requestUserId),
      };
    }
    let dropped: Readonly<Record<string, string>> = {};
    if (request.method === "GET") {
      const targetId = cookieValue(request, reloadCookie);
      const target = targetId === undefined ? undefined : lifetimes.get(targetId);
      if (target?.kind === "reload-target" && target.userId !== rq.requestUserId) {
        // Reserved under another user: this visitor gets the document anyone at this URL gets.
        if (!target.claimed) lifetimes.cancel(target);
        dropped = clearReloadCookie;
      } else if (targetId !== undefined && !reservedElsewhere(targetId)) {
        return reloadTargetDocument(targetId);
      }
      if (
        ssr &&
        core.phase === "active" &&
        core.active !== null &&
        publicationHasUiPlan(core.active.publication)
      ) {
        // The selection is the gateway's active release now; nothing the browser sends
        // (query, headers, a stale cursor) names another server target.
        const selected = core.active;
        const clientId = newClient();
        const cursor = cursorOf(selected.record.promotionCursor);
        issued(clientId, cursor, selected.release);
        const lifetime = lifetimes.issueDocument({
          attemptId: mintAttemptId(),
          clientId,
          selected,
          cursor,
          userId: rq.requestUserId,
        });
        const client = clients.get(clientId)!;
        client.attempt = lifetime;
        raiseFloor(client, cursor);
        return openAttempt(lifetime, false, dropped);
      }
    }
    return shellDocument(newClient(), undefined, dropped);
  };
  return bootstrapDocument();
}

export function documentRootRoute(core: GatewayCore, rq: GatewayRequest): GatewayRouted {
  const { request, pathname } = rq;
  if (pathname === "/") {
    if (request.method !== "GET" && request.method !== "HEAD")
      return text("project-method-refused", 405);
    return serveDocument(core, rq);
  }
  return undefined;
}

export function bootstrapRecoveryRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): GatewayRouted {
  const { pathname } = rq;
  if (pathname === PROJECT_BOOTSTRAP_RECOVERY_PATH) return bootstrapRecoveryReport(core, rq, page);
  return undefined;
}

async function bootstrapRecoveryReport(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { lifetimes, observe } = core;
  const { request } = rq;
  const { client, clientId } = page;
  // Recovery report: correlated only by the issued attempt and its client, never by
  // `active`, so it is accepted after a promotion and after installation. Every refusal is a
  // 409: a report that cannot be recorded never reloads the page.
  if (request.method !== "POST") return text("project-method-refused", 405);
  if (request.headers.get("content-type")?.split(";", 1)[0] !== "application/json") {
    return text("project-recovery-refused", 415);
  }
  if (client === undefined) return text("project-client-refused", 403);
  const header = request.headers.get(PROJECT_BOOTSTRAP_ATTEMPT_HEADER);
  let report;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > PROJECT_BOOTSTRAP_RECOVERY_MAX_BYTES)
      return text("project-recovery-too-large", 413);
    report = ownProjectBootstrapRecoveryReportV1(
      JSON.parse(new TextDecoder().decode(bytes)) as unknown,
    );
  } catch {
    return text("project-recovery-invalid", 400);
  }
  if (header === null || header !== report.attemptId) return text("project-recovery-invalid", 400);
  const resolved = lifetimes.reportRecovery(header, clientId!, report.boundary, report.outcome);
  if (resolved.kind === "refused") return json(uiBootstrapRefusalBody(resolved.diagnostic), 409);
  observe({
    kind: "ui-bootstrap-recovery",
    attemptId: resolved.lifetime.attemptId,
    boundary: activityBoundary(resolved.fragment.boundary),
    fragmentId: resolved.fragment.hydrationId,
    outcome: report.outcome,
  });
  const recorded: ProjectBootstrapRecoveryRecordedV1 = Object.freeze({
    revision: 1,
    kind: "bootstrap-recovery-recorded",
    attemptId: resolved.lifetime.attemptId,
    boundary: resolved.fragment.hydrationId,
    outcome: report.outcome,
  });
  return json(recorded);
}

export function reloadTargetRoutes(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): GatewayRouted {
  const { pathname } = rq;
  if (pathname === PROJECT_RELOAD_TARGET_PATH || pathname === PROJECT_RELOAD_TARGET_CANCEL_PATH) {
    return reloadTarget(core, rq, page);
  }
  return undefined;
}

async function reloadTarget(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const {
    options,
    lifetimes,
    clearReloadCookie,
    recent,
    mintAttemptId,
    clients,
    settleHost,
    reloadCookie,
  } = core;
  const { request, pathname, resolveIdentity } = rq;
  const { client, clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-reload-target-refused", 415);
  }
  let body: unknown;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > 4 * 1024) return text("project-reload-target-too-large", 413);
    body = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return text("project-reload-target-invalid", 400);
  }
  if (pathname === PROJECT_RELOAD_TARGET_CANCEL_PATH) {
    let cancel;
    try {
      cancel = ownProjectReloadTargetCancelRequestV1(body);
    } catch {
      return text("project-reload-target-invalid", 400);
    }
    const lifetime = lifetimes.get(cancel.reloadTargetId);
    if (
      lifetime === undefined ||
      lifetime.kind !== "reload-target" ||
      lifetime.clientId !== clientId ||
      lifetime.claimed
    ) {
      return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("not-issued")), 409);
    }
    lifetimes.cancel(lifetime);
    const cancelled = json({ revision: 1, kind: "reload-target-cancelled" });
    cancelled.headers.set("set-cookie", clearReloadCookie["set-cookie"]);
    return cancelled;
  }
  let targetRequest;
  try {
    targetRequest = ownProjectReloadTargetRequestV1(body);
  } catch {
    return text("project-reload-target-invalid", 400);
  }
  // Only a cursor this client was issued names a target, and only among recent promotions.
  if (!client!.issued.has(cursorKey(targetRequest.cursor))) {
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("not-issued")), 409);
  }
  if (!strictlyAfter(targetRequest.cursor, client!.floor)) {
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("not-successor")), 409);
  }
  const target = recent.get(cursorKey(targetRequest.cursor));
  if (target === undefined || target.release.versionId !== targetRequest.versionId) {
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("missing")), 409);
  }
  const host = options.application?.bootstrap;
  if (host === undefined) {
    return json(
      uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("host-unavailable")),
      503,
    );
  }
  if (options.auth !== undefined) {
    const fault = await resolveIdentity(options.auth);
    if (fault !== undefined) return fault;
  }
  const attemptId = mintAttemptId();
  const reserveRevision = core.admissionRevision;
  let reserved: UiBootstrapReserveResultV1;
  try {
    reserved = await host.reserve(
      target.record,
      Object.freeze({
        revision: 1,
        kind: "reserve",
        attemptId,
        versionId: target.release.versionId,
      }),
      rq.mintAssertion,
    );
  } catch {
    return json(
      uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("host-unavailable")),
      503,
    );
  }
  if (reserved.kind !== "reserved") {
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("selection-moved")), 409);
  }
  // Admission moved (reset, close or promotion) or the client is gone while the host
  // reserved: nothing is issued and the host lease is ended now.
  if (core.admissionRevision !== reserveRevision || clients.get(clientId!) !== client) {
    settleHost(target.record, attemptId, "released");
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("selection-moved")), 409);
  }
  const lifetime = lifetimes.issueReloadTarget({
    attemptId,
    clientId: clientId!,
    selected: target,
    cursor: cursorOf(target.record.promotionCursor),
    userId: rq.requestUserId,
    releaseImageId: reserved.releaseImageId,
  });
  const response = json(
    {
      revision: 1,
      kind: "reload-target-reserved",
      reloadTargetId: lifetime.attemptId,
      cursor: lifetime.cursor,
      release: lifetime.release,
    },
    200,
    lifetime.release,
  );
  response.headers.set(
    "set-cookie",
    `${reloadCookie}=${lifetime.attemptId}; Path=/; Max-Age=${String(UI_BOOTSTRAP_RETENTION_MS / 1000)}; SameSite=Strict; HttpOnly`,
  );
  return response;
}
