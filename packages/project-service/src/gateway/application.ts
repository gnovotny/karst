/**
 * The gateway's routes into the project application's host: blob storage, the HTTP entries of the
 * promoted image, and the application's own paths (server functions and the rest of `/_server`).
 */
import {
  type BootstrapDiagnosticV1,
  ownProjectBootstrapRefusalV1,
  PROJECT_USER_TAG_HEADER,
} from "@karst/browser-shell/project-bootstrap-protocol";
import type { ProjectBrowserBootHoldV1 } from "@karst/browser-shell/project-browser-protocol";
import { isServerFunctionPathname } from "@karst/app-host/server-function-path";
import { HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER } from "@karst/app-host/http-entry-protocol";
import { workCount } from "@karst/crypto/work";
import {
  uiBootstrapAttemptRefused,
  uiBootstrapRefusalBody,
} from "@karst/app-host/ui-bootstrap-protocol";
import { authoringOutcomeUnknown } from "../diagnostics.js";
import type { ProjectBootstrapLifetime } from "../project-bootstrap-lifetime.js";
import { serveDocument } from "./documents.js";
import {
  type ActiveRelease,
  authoringStoppedHold,
  type GatewayCore,
  type GatewayPage,
  type GatewayRequest,
  type GatewayRouted,
  httpEntryMatcherOf,
  isHttpEntryPathname,
  isPageNavigation,
  isProjectApplicationPathname,
  isProjectStoragePathname,
  json,
  PAGE_USER_CHANGED,
  pageUserTag,
  sameRequestRelease,
  text,
} from "./shared.js";

const HOST_REFUSAL_MAX_BYTES = 4 * 1024;

/**
 * The host's KST_BOOTSTRAP_EXCHANGE_REFUSED attempt refusal carried by a forwarded 410, read from a clone so the browser
 * still receives the original body. Any other 410 (authored code may answer one) is `undefined`.
 */
async function hostAttemptRefusal(response: Response): Promise<BootstrapDiagnosticV1 | undefined> {
  if (response.headers.get("content-type")?.split(";", 1)[0] !== "application/json")
    return undefined;
  const reader = response.clone().body?.getReader();
  if (reader === undefined) return undefined;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > HOST_REFUSAL_MAX_BYTES) return undefined;
      chunks.push(value);
    }
    const refusal = ownProjectBootstrapRefusalV1(
      JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown,
    );
    return refusal.diagnostic.code === "KST_BOOTSTRAP_EXCHANGE_REFUSED"
      ? refusal.diagnostic
      : undefined;
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

const PUBLIC_ASSET_PATHS = new WeakMap<ActiveRelease, ReadonlySet<string>>();

/**
 * Whether a release's `public/` asset answers this request: a GET or HEAD at its served path.
 * Static files take precedence over HTTP entries, as upstream serves them before routes;
 * admission refuses an exact GET or HEAD handler at such a path (KST_ROUTE_PATH_CONFLICT
 * `http-asset`), so this decides only parameter and catch-all patterns.
 */
function servesPublicAsset(selected: ActiveRelease, method: string, pathname: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  let paths = PUBLIC_ASSET_PATHS.get(selected);
  if (paths === undefined) {
    paths = new Set(
      selected.publication.material.files
        .filter((file) => file.storageKey.startsWith("project-assets/"))
        .map((file) => file.servedPath),
    );
    PUBLIC_ASSET_PATHS.set(selected, paths);
  }
  return paths.has(pathname);
}

export function storageRoute(core: GatewayCore, rq: GatewayRequest): GatewayRouted {
  const { options, notServing } = core;
  const { request, pathname, requestOrigin, servedOrigin } = rq;
  // Blob bytes are project data, independent of a browser release. The host owns
  // grant/principal/membrane authorization; the gateway preserves the local perimeter.
  if (isProjectStoragePathname(pathname)) {
    if (request.method !== "GET" && request.method !== "HEAD" && requestOrigin !== servedOrigin) {
      return text("project-origin-refused", 403);
    }
    if (core.phase !== "active" || core.active === null) return notServing();
    if (options.application === undefined) return text("project-application-unavailable", 503);
    return options.application.forward(
      core.active.record,
      request,
      undefined,
      undefined,
      rq.mintAssertion,
    );
  }
  return undefined;
}

// HTTP entries of the promoted image, under the Host and Origin
// guard above and before document fallback. A request without Karst client headers is
// any external client's, so the active release's host serves it; a page still on an older
// release during promotion may therefore reach a newer handler.
export function httpEntryReleaseOf(core: GatewayCore, rq: GatewayRequest): ActiveRelease | null {
  const { pathname } = rq;
  const httpEntryRelease =
    core.phase === "active" &&
    core.active !== null &&
    isHttpEntryPathname(pathname) &&
    httpEntryMatcherOf(core.active) !== null
      ? core.active
      : null;
  return httpEntryRelease;
}

// The host's page fall-through mark is private to this gateway: no answer carries it on.
// `fallThrough` is true when the host marked the answer.
export async function forwardHttpEntry(
  core: GatewayCore,
  rq: GatewayRequest,
  selected: ActiveRelease,
): Promise<{ response: Response; fallThrough: boolean }> {
  const { options } = core;
  const { request, resolveIdentity } = rq;
  if (options.application?.forwardHttpEntry === undefined) {
    return { response: text("project-application-unavailable", 503), fallThrough: false };
  }
  if (options.auth !== undefined) {
    const fault = await resolveIdentity(options.auth);
    if (fault !== undefined) return { response: fault, fallThrough: false };
  }
  const response = await options.application.forwardHttpEntry(
    selected.record,
    request,
    rq.mintAssertion,
  );
  if (!response.headers.has(HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER))
    return { response, fallThrough: false };
  const headers = new Headers(response.headers);
  headers.delete(HTTP_ENTRY_PAGE_FALL_THROUGH_HEADER);
  return {
    response: new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
    fallThrough: true,
  };
}

export function httpEntryRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  httpEntryRelease: ActiveRelease | null,
): GatewayRouted {
  const { ssr } = core;
  const { request, pathname } = rq;
  if (httpEntryRelease !== null && !servesPublicAsset(httpEntryRelease, request.method, pathname)) {
    const matched = httpEntryMatcherOf(httpEntryRelease)!(pathname, request.method);
    if (matched.kind !== "none") {
      // A client-rendered project answers a GET or HEAD accepting HTML at a handler path with
      // the document, as the stock built server does; a page navigation to a path whose
      // entries serve another method keeps the document fallback.
      if (
        (!ssr &&
          (request.method === "GET" || request.method === "HEAD") &&
          request.headers.get("accept")?.includes("text/html") === true) ||
        (matched.kind === "method" && isPageNavigation(request, pathname))
      ) {
        return serveDocument(core, rq);
      }
      return forwardedHttpEntry(core, rq, httpEntryRelease);
    }
  }
  return undefined;
}

async function forwardedHttpEntry(
  core: GatewayCore,
  rq: GatewayRequest,
  httpEntryRelease: ActiveRelease,
): Promise<Response> {
  const { request } = rq;
  // A GET handler that returned `undefined` beside its file's page falls through to that
  // page: the host settled the handler and marks its 404; the
  // document answers, as upstream renders the page after its middleware.
  const forwarded = await forwardHttpEntry(core, rq, httpEntryRelease);
  if (request.method === "GET" && forwarded.fallThrough) {
    await forwarded.response.body?.cancel().catch(() => undefined);
    return serveDocument(core, rq);
  }
  return forwarded.response;
}

export function applicationRoutes(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  attempt: ProjectBootstrapLifetime | undefined,
): GatewayRouted {
  const { pathname } = rq;
  if (isProjectApplicationPathname(pathname)) return applicationRoute(core, rq, page, attempt);
  return undefined;
}

/**
 * How long a page's request whose host refused the connection waits for the gateway to bind
 * another host: a lost host's relaunch takes about a second, a cold boot of a large image longer.
 */
export const HOST_REBIND_WAIT_MS = 30_000;

/** Whether `error` is a forward whose connection the host refused, so no byte reached it. */
function connectionRefused(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { cause?: { code?: unknown } }).cause?.code === "ECONNREFUSED"
  );
}

/**
 * A server call the gateway refuses before any host runs it, as the coded pre-accept refusal
 * `body`, not a bare 409 the page reads as an unknown outcome. A correlated call keeps its outcome
 * open: an earlier send of it may have run.
 */
function notRun(request: Request, body: object): Response {
  return new Response(JSON.stringify(body), {
    status: 409,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-server-function-error": "true",
      "x-server-function-format": "8",
      ...(request.headers.has("x-karst-submission-correlation")
        ? { "x-karst-correlation-state": "unknown" }
        : {}),
    },
  });
}

/**
 * A call under a release the gateway no longer serves the page, as from a page that has not yet
 * installed the successor the gateway promoted, or during a UI release switch to the page
 * (KST_IMAGE_TRANSITION_PENDING `transition-pending`, retry-after).
 */
function successorPending(request: Request): Response {
  workCount("project-service.gateway.successor-pending");
  return notRun(request, SUCCESSOR_PENDING);
}

const SUCCESSOR_PENDING = Object.freeze({
  ok: false,
  code: "KST_IMAGE_TRANSITION_PENDING",
  fault: "system",
  message: "server operations are closed: the page has not installed the served release",
  repair: Object.freeze({
    id: "retry-after",
    params: Object.freeze({ reason: "transition-pending" }),
  }),
});

/**
 * A call after a UI delivery to the page failed after it applied: the torn document's operations
 * stay closed until it reloads the predecessor (KST_UI_DELIVERY_FAILED_AFTER_APPLY, terminal).
 */
const UI_DELIVERY_FAILED = Object.freeze({
  ok: false,
  code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY",
  fault: "system",
  message: "server operations are closed: UI delivery failed after visible application",
  repair: Object.freeze({
    id: "reload-exact-predecessor",
    params: Object.freeze({ reason: "terminal-ui-delivery" }),
  }),
});

/**
 * A server call while authoring stopped: its host child ended with the authoring Worker, so no
 * host serves it and none will bind until the service restarts. A refused connection sent nothing
 * (KST_AUTHORING_STOPPED or KST_AUTHORING_STOPPED_NOT_RESTARTED, the hold's); any other failure may have reached the host, so its outcome stays open
 * (KST_AUTHORING_OUTCOME_UNKNOWN).
 */
function authoringStoppedCall(
  hold: ProjectBrowserBootHoldV1,
  request: Request,
  refused: boolean,
  pathname: string,
): Response {
  const unknown = authoringOutcomeUnknown(`server call ${pathname}`);
  const body = refused
    ? hold.diagnostic
    : {
        code: unknown.code,
        fault: unknown.fault,
        message: unknown.message,
        repair: unknown.repair,
      };
  return new Response(JSON.stringify({ ok: false, ...body }), {
    status: 503,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-server-function-error": "true",
      "x-server-function-format": "8",
      "x-karst-correlation-state":
        refused && request.headers.get("x-karst-correlation-resolve") !== "1"
          ? "refused"
          : "unknown",
    },
  });
}

async function applicationRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  attempt: ProjectBootstrapLifetime | undefined,
  rerouted = false,
): Promise<Response> {
  const { options, lifetimes, notServing } = core;
  const { request, pathname } = rq;
  const { client } = page;
  /** Tells an open page, on the answer the host gave, who this request ran as. */
  const statingUser = (answer: Response): Response => {
    if (options.auth !== undefined) {
      answer.headers.set(PROJECT_USER_TAG_HEADER, pageUserTag(rq.requestUserId));
    }
    return answer;
  };
  if (client === undefined) return text("project-client-refused", 403);
  if (options.application === undefined) return text("project-application-unavailable", 503);
  if (attempt !== undefined) {
    if (!sameRequestRelease(request, attempt.release)) return text("project-release-refused", 409);
    if (attempt.userId !== rq.requestUserId) {
      // Nothing ran here, but a retransmit's earlier send may have, so its outcome stays open.
      lifetimes.retire(attempt, uiBootstrapAttemptRefused("not-issued"));
      return new Response(JSON.stringify({ ok: false, ...PAGE_USER_CHANGED }), {
        status: 409,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "x-server-function-error": "true",
          "x-server-function-format": "8",
          "x-karst-correlation-state": "unknown",
        },
      });
    }
    let response: Response;
    try {
      response = await options.application.forward(
        attempt.record,
        request,
        attempt.attemptId,
        undefined,
        rq.mintAssertion,
      );
    } catch (error) {
      // The browser abandoning one fetch ends only that exchange, never the attempt.
      if (request.signal.aborted) throw error;
      // The attempt's host is gone (child replaced or stopped): the attempt retires.
      lifetimes.retire(attempt, uiBootstrapAttemptRefused("host-released"));
      return json(uiBootstrapRefusalBody(attempt.refusal!), 410);
    }
    // Only the host's own attempt refusal retires the attempt; an authored 410 is a response.
    if (response.status === 410) {
      const refusal = await hostAttemptRefusal(response);
      if (refusal !== undefined) lifetimes.retire(attempt, refusal);
    }
    return statingUser(response);
  }
  if (core.phase !== "active" || core.active === null) return notServing();
  if (
    client.uiFailedDelivery !== undefined ||
    client.uiRecoveryIssued === true ||
    (client.uiDelivery !== undefined && client.uiDelivery.selected !== client.uiMount?.selected)
  ) {
    // A page's query-refresh transport reads this body as an update it has not yet installed; a
    // server call reads a coded refusal, since nothing ran: terminal once the delivery failed.
    if (!isServerFunctionPathname(pathname)) return text("project-ui-transition-pending", 409);
    return client.uiFailedDelivery !== undefined
      ? notRun(request, UI_DELIVERY_FAILED)
      : successorPending(request);
  }
  // An installed island document keeps executing against its committed image until the
  // one document transition commits B. A feed promotion alone cannot rotate its authority.
  const operationSelection = client.uiMount?.selected ?? core.active;
  // A page's query-refresh transport reads this body as an update it has not yet installed.
  if (!sameRequestRelease(request, operationSelection.release))
    return isServerFunctionPathname(pathname)
      ? successorPending(request)
      : text("project-release-refused", 409);
  const coverageContinuation =
    client.uiMount !== undefined && isServerFunctionPathname(pathname)
      ? Object.freeze({ revision: 1 as const, mountId: client.uiMount.mountId })
      : undefined;
  const admitted = core.admissionRevision;
  // Only a request to the active release's host can be held: the gateway rebinds only that one.
  // An island document pinned to an older record fails as before.
  const resend = !rerouted && operationSelection === core.active ? request.clone() : undefined;
  // While this page is shown a partial component preview, the host runs only its reads: a server
  // function that writes refuses KST_PREVIEW_BLOCKS_DATA_ACCESS. Without one this is a field read.
  const partialPreview =
    core.applicationPreview?.partialProjectionId !== undefined &&
    request.method === "POST" &&
    isServerFunctionPathname(pathname) &&
    core.previewEligible(client);
  let response: Response;
  try {
    response = await options.application.forward(
      operationSelection.record,
      request,
      undefined,
      coverageContinuation,
      rq.mintAssertion,
      partialPreview,
    );
  } catch (error) {
    // A refused connection sent nothing: no host listens at the selected record's port, as while
    // a lost host is relaunched there. Hold the request until the gateway binds the next host (or
    // stops serving), then route it once more; a send that may have reached a host is never
    // repeated. Once authoring stopped no host binds again: the call answers the hold's code at once.
    const refused = connectionRefused(error);
    const stopped = authoringStoppedHold(core);
    if (stopped !== undefined && !request.signal.aborted)
      return authoringStoppedCall(stopped, request, refused, pathname);
    if (resend === undefined || request.signal.aborted || !refused) throw error;
    if (!(await core.awaitAdmissionChange(admitted, request.signal, HOST_REBIND_WAIT_MS))) {
      if (request.signal.aborted) throw error;
      return text("project-application-unavailable", 503);
    }
    const stoppedSince = authoringStoppedHold(core);
    if (stoppedSince !== undefined)
      return authoringStoppedCall(stoppedSince, request, true, pathname);
    return applicationRoute(core, { ...rq, request: resend }, page, undefined, true);
  }
  if (
    client.uiMount !== undefined &&
    request.method === "POST" &&
    isServerFunctionPathname(pathname)
  ) {
    const invocationId = response.headers.get("x-karst-invocation-id");
    if (invocationId !== null && invocationId.length > 0 && invocationId.length <= 256) {
      client.lastDurableInvocationId = invocationId;
    }
  }
  return statingUser(response);
}
