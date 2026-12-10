/**
 * The gateway's page feed: the release events stream, snapshots, the page's reports (client state,
 * diagnostics, render reports, attachment status), and the preview and interpreted successors a
 * page installs.
 */
import { issueInterpretedSuccessorV1 } from "../interpreted-successor-issuer.js";
import {
  PREVIEW_MAX_BYTES,
  PREVIEW_PATH_V1,
  PREVIEW_STYLE_HEADER_V1,
  PREVIEW_STYLE_PATH_V1,
} from "@karst/browser-shell/preview-protocol";
import { NfUnitError } from "@karst/nf-core";
import { InterpretedClosureMissingError } from "@karst/app-host/publication";
import {
  INTERPRETED_HAVE_HEADER_V1,
  INTERPRETED_SUCCESSOR_PATH_V1,
  INTERPRETED_SUCCESSOR_REQUEST_MAX_BYTES,
  ownInterpretedHaveHeaderV1,
  ownInterpretedSuccessorRequestV1,
  ownProjectBrowserAttachmentStatusV1,
  ownProjectBrowserClientStateRequestV1,
  ownProjectBrowserDiagnosticV1,
  ownProjectBrowserEventIdV1,
  ownProjectPageEventsV1,
  ownProjectRenderReportV1,
  PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES,
  PROJECT_BROWSER_ATTACHMENT_STATUS_PATH,
  PROJECT_BROWSER_DIAGNOSTIC_MAX_BYTES,
  PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX,
  PROJECT_BROWSER_DIAGNOSTIC_PATH,
  PROJECT_BROWSER_PAGE_EVENTS_PATH,
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_PAGE_EVENT_ADDRESS_MAX,
  PROJECT_PAGE_EVENT_TEXT_MAX,
  PROJECT_PAGE_EVENTS_MAX_BYTES,
  PROJECT_RENDER_REPORT_MAX_BYTES,
  type ProjectBrowserCursorV1,
  type ProjectBrowserDiagnosticV1,
  type ProjectBrowserSnapshotV1,
  type ProjectPageEventsV1,
  type ProjectPageEventV1,
  type ProjectRenderReportV1,
  sameProjectBrowserCursor,
} from "@karst/browser-shell/project-browser-protocol";
import {
  PROJECT_RELOAD_TARGET_CANCEL_PATH,
  PROJECT_RELOAD_TARGET_PATH,
} from "@karst/browser-shell/project-bootstrap-protocol";
import { ownProgramChangedEventV1, PROGRAM_EVENT_V1 } from "@karst/browser-shell/program-protocol";
import type { UiDeliveryHostAttachResultV1 } from "@karst/app-host/ui-delivery-host-protocol";
import type { AppLogEntryV1 } from "@karst/authoring-surface/app-tools-contract";
import {
  type ClientDiagnosticParams,
  isModuleScopeSlot,
  isReleaseImageId,
  type ReleaseImageId,
  type SlotId,
} from "@karst/atlas";
import { uiBootstrapAttemptRefused } from "@karst/app-host/ui-bootstrap-protocol";
import {
  ANONYMOUS_PROGRAM_CALLER,
  type ProgramCaller,
  programTier,
  seesProgramChanges,
  writesProgram,
} from "../program-reach.js";
import type { ProgramRun } from "../program-generation-store.js";
import type {
  ProjectBootstrapLifetime,
  ProjectBootstrapRelease,
} from "../project-bootstrap-lifetime.js";
import type { ProjectPromotionRecord, ProjectPromotionReplay } from "../project-promotion.js";
import {
  type ActiveRelease,
  ANONYMOUS_FEED_VIEWER,
  authoringStoppedHold,
  cursorKey,
  cursorOf,
  encodeEvent,
  encoder,
  eventId,
  type FeedViewer,
  type GatewayCore,
  type GatewayPage,
  type GatewayRequest,
  type GatewayRouted,
  json,
  jsonWithSuccessor,
  PAGE_USER_CHANGED,
  raiseFloor,
  releaseHeaders,
  releaseIdentityKey,
  responseBody,
  sameRequestRelease,
  serverOwnedUiPlan,
  type Subscriber,
  text,
} from "./shared.js";
import type { ProjectBrowserGatewayOptions } from "../project-browser-service.js";
import type { RenderReportDiagnostic } from "../render-evidence.js";

/**
 * Bounds of the browser report fields Karst quotes back to people and the authoring agent. Any
 * caller can post a report, so the gateway cleans and cuts each quoted field before the activity
 * event exists; the 32 KiB record bound alone admits 32 KiB of one field.
 */
const QUOTED_DIAGNOSTIC_TEXT_MAX = 240;

const QUOTED_DIAGNOSTIC_REPAIR_ID_MAX = 128;

/** A render report's module path, as long as the module part of a quoted `slot` can be. */
const QUOTED_MODULE_PATH_MAX = 200;

const QUOTED_DIAGNOSTIC_PARAM_MAX: Readonly<Record<string, number>> = Object.freeze({
  slot: 200,
  declaration: 200,
  causeMessage: QUOTED_DIAGNOSTIC_TEXT_MAX,
  detail: QUOTED_DIAGNOSTIC_TEXT_MAX,
});

/** Control, format (bidi overrides, zero-width) and line/paragraph separator characters, and lone surrogates. */
const UNQUOTABLE_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

const LONE_SURROGATE = /\p{Cs}/gu;

/**
 * `text` without unquotable characters, cut at `max` UTF-16 units. A cut through a surrogate pair
 * drops its half: a lone surrogate is not valid JSON text for strict parsers.
 */
function quotedDiagnosticText(text: string, max: number): string {
  return text.replace(UNQUOTABLE_CHARACTERS, "").slice(0, max).replace(LONE_SURROGATE, "");
}

/**
 * A reported page as a root-relative pathname: a query or fragment can hold tokens, so it is cut
 * here too. Anything else, or an empty path, is no page.
 */
function quotedDiagnosticPage(page: string): string | undefined {
  const path = quotedDiagnosticText(
    page.split(/[?#]/u, 1)[0]!,
    PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX,
  );
  return path.startsWith("/") ? path : undefined;
}

/**
 * The params with each quoted one a bounded non-empty string: a quoted key with another value,
 * or nothing left after cleaning, is dropped, and so is a `causeCode` that is not a code.
 */
function quotedDiagnosticParams(params: ClientDiagnosticParams): ClientDiagnosticParams {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(params).flatMap(([key, value]): [string, typeof value][] => {
        if (key === "causeCode") {
          return typeof value === "string" && /^KST_[A-Z0-9_]+$/u.test(value) ? [[key, value]] : [];
        }
        if (!Object.hasOwn(QUOTED_DIAGNOSTIC_PARAM_MAX, key)) return [[key, value]];
        if (typeof value !== "string") return [];
        const quoted = quotedDiagnosticText(value, QUOTED_DIAGNOSTIC_PARAM_MAX[key]!);
        return quoted.length === 0 ? [] : [[key, quoted]];
      }),
    ),
  );
}

/**
 * A reported diagnostic's quoted fields, cleaned and bounded: its params, its message (its code when
 * nothing is left: a message of control characters alone still names its code) and its repair id
 * (absent when nothing is left). The diagnostic and render report routes both clean with it.
 */
function quotedDiagnostic(
  diagnostic: ProjectBrowserDiagnosticV1,
): RenderReportDiagnostic & { readonly params: ClientDiagnosticParams } {
  const repairId =
    diagnostic.repair === undefined
      ? ""
      : quotedDiagnosticText(diagnostic.repair.id, QUOTED_DIAGNOSTIC_REPAIR_ID_MAX);
  return Object.freeze({
    code: diagnostic.code,
    fault: diagnostic.fault,
    params: quotedDiagnosticParams(diagnostic.params),
    message:
      quotedDiagnosticText(diagnostic.message, QUOTED_DIAGNOSTIC_TEXT_MAX) || diagnostic.code,
    ...(repairId === "" ? {} : { repairId }),
    ...(diagnostic.preview === true ? { preview: true as const } : {}),
  });
}

/** A line break (or another control character) with the indentation after it. */
const LINE_BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]\s*/gu;

/** An address on this site: a path that starts with one `/`, with its query and hash. */
const SITE_ADDRESS = /^\/(?![/\\])/u;

/**
 * A page event for the event log, cleaned and bounded as a reported diagnostic's text is: line
 * breaks become one space (console output is often several lines), unquotable characters go, and
 * the text is cut at 500 characters. An address keeps its query and hash and must be a path on
 * this site. Undefined when nothing is left.
 */
function quotedPageEvent(event: ProjectPageEventV1): AppLogEntryV1 | undefined {
  if ("address" in event) {
    const address = quotedDiagnosticText(event.address, PROJECT_PAGE_EVENT_ADDRESS_MAX);
    return SITE_ADDRESS.test(address) ? Object.freeze({ kind: event.kind, address }) : undefined;
  }
  const text = quotedDiagnosticText(
    event.text.replace(LINE_BREAKS, " "),
    PROJECT_PAGE_EVENT_TEXT_MAX,
  ).trim();
  if (text.length === 0) return undefined;
  const preview = event.preview === true ? { preview: true as const } : {};
  return Object.freeze(
    event.kind === "console"
      ? { kind: event.kind, level: event.level, text, ...preview }
      : { kind: event.kind, text, ...preview },
  );
}

/**
 * A program change. The id repeats the stream's current release position so
 * the closed SSE grammar holds; the page never adopts it as its resume cursor, and a change missed
 * while disconnected is recovered by the page re-reading status on reconnect, not by replay.
 * `streamed` reaches every page that may name the program; each compatible activation reads the
 * candidate for its saved basis.
 */
function encodeProgramEvent(
  record: ProjectPromotionRecord,
  programId: string,
  streamed: boolean,
): Uint8Array {
  const event = ownProgramChangedEventV1({
    revision: 1,
    kind: streamed ? "program-streamed" : "program-changed",
    programId,
  });
  return encoder.encode(
    `id: ${eventId(record.promotionCursor)}\nevent: ${PROGRAM_EVENT_V1}\n` +
      `data: ${JSON.stringify(event)}\n\n`,
  );
}

/**
 * A generation run change, sent to every events stream that may name the program: run status is
 * not secret from those. The id repeats the stream's release position, as for
 * {@link encodeProgramEvent}.
 */
function encodeProgramGenerationEvent(
  record: ProjectPromotionRecord,
  programId: string,
  run: ProgramRun,
): Uint8Array {
  const event = ownProgramChangedEventV1({
    revision: 1,
    kind: "program-generation-changed",
    programId,
    runId: run.runId,
    status: run.status,
  });
  return encoder.encode(
    `id: ${eventId(record.promotionCursor)}\nevent: ${PROGRAM_EVENT_V1}\n` +
      `data: ${JSON.stringify(event)}\n\n`,
  );
}

/** `setTimeout` fires at once on any longer delay. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

function promotedAtOrBefore(
  record: ProjectPromotionRecord,
  active: ProjectPromotionRecord,
): boolean {
  return (
    record.promotionCursor.epoch === active.promotionCursor.epoch &&
    record.promotionCursor.seq <= active.promotionCursor.seq
  );
}

function crossesViewingSelection(replay: ProjectPromotionReplay): boolean {
  return (
    replay.kind === "resync" || replay.records.some((record) => record.selection !== undefined)
  );
}

export function previewRoutes(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): GatewayRouted {
  const { previewEligible, issuedRecords, retainedPublications } = core;
  const { request, pathname } = rq;
  const { client } = page;
  if (pathname === PREVIEW_PATH_V1) {
    if (request.method !== "GET") return text("project-method-refused", 405);
    if (client === undefined) return text("project-client-refused", 403);
    if (
      !previewEligible(client) ||
      core.active === null ||
      !sameRequestRelease(request, core.active.release)
    )
      return text("project-release-refused", 409);
    // One form: the successor message against the record the page names.
    let form: { readonly have: string | null } | undefined;
    try {
      form = ownInterpretedHaveHeaderV1(request.headers.get(INTERPRETED_HAVE_HEADER_V1));
    } catch {
      return text("project-preview-invalid", 400);
    }
    if (form === undefined) return text("project-preview-invalid", 400);
    const current = core.applicationPreviewInterpreted;
    if (core.applicationPreview === undefined || current === undefined)
      return json({ revision: 1, kind: "saved" }, 200, core.active.release);
    let message = current.savedMessage;
    if (form.have !== current.saved.id) {
      try {
        message = issueInterpretedSuccessorV1({
          target: current.next,
          basis: issuedRecords.resolveBasis(form.have, retainedPublications()),
          transition: current.transition,
          binding: current.binding,
        }).bytes;
      } catch (error) {
        const fault = durableFault(error, core.active.release);
        if (fault === undefined) throw error;
        return fault;
      }
      if (message.byteLength > PREVIEW_MAX_BYTES) return text("project-preview-too-large", 409);
    }
    return jsonWithSuccessor(
      {
        revision: 1,
        kind: "preview",
        ...(current.carried === undefined ? {} : { carried: current.carried }),
        ...(current.style === undefined
          ? {}
          : { style: { cssContentId: current.style.cssContentId } }),
        ...(current.focus === undefined ? {} : { focus: current.focus }),
      },
      message,
      200,
      core.active.release,
    );
  }
  if (pathname === PREVIEW_STYLE_PATH_V1) {
    if (request.method !== "GET") return text("project-method-refused", 405);
    if (client === undefined) return text("project-client-refused", 403);
    if (
      !previewEligible(client) ||
      core.active === null ||
      !sameRequestRelease(request, core.active.release)
    )
      return text("project-release-refused", 409);
    // Only the open preview's stylesheet, by the id its answer named.
    const style = core.applicationPreviewInterpreted?.style;
    if (
      core.applicationPreview === undefined ||
      style === undefined ||
      request.headers.get(PREVIEW_STYLE_HEADER_V1) !== style.cssContentId
    )
      return text("project-preview-style-unavailable", 404);
    const headers = releaseHeaders(core.active.release);
    headers.set("content-type", "text/css; charset=utf-8");
    headers.set("cache-control", "no-store");
    return new Response(responseBody(style.bytes), { status: 200, headers });
  }
  if (pathname === INTERPRETED_SUCCESSOR_PATH_V1) return interpretedSuccessorRoute(core, rq, page);
  return undefined;
}

async function interpretedSuccessorRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { retainedReleases, releaseSuccessor } = core;
  const { request } = rq;
  const { client } = page;
  if (request.method !== "POST") return text("project-method-refused", 405);
  if (request.headers.get("content-type")?.split(";", 1)[0] !== "application/json") {
    return text("project-interpreted-refused", 415);
  }
  if (client === undefined) return text("project-client-refused", 403);
  // The release whose manifest names `want`: one this gateway retains and issued to this client.
  const selected = retainedReleases().find(
    (candidate) =>
      sameRequestRelease(request, candidate.release) &&
      client.issuedReleases?.has(releaseIdentityKey(candidate.release)) === true,
  );
  if (selected === undefined) return text("project-release-refused", 409);
  let asked;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > INTERPRETED_SUCCESSOR_REQUEST_MAX_BYTES)
      return text("project-interpreted-too-large", 413);
    asked = ownInterpretedSuccessorRequestV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
    );
  } catch {
    return text("project-interpreted-invalid", 400);
  }
  try {
    const issued = releaseSuccessor(selected, asked.want, asked.have);
    if (issued === undefined) return text("project-interpreted-unavailable", 404);
    const headers = releaseHeaders(selected.release);
    headers.set("content-type", "application/json; charset=utf-8");
    headers.set("cache-control", "no-store");
    return new Response(responseBody(issued.bytes), { status: 200, headers });
  } catch (error) {
    const fault = durableFault(error, selected.release);
    if (fault === undefined) throw error;
    return fault;
  }
}

/**
 * A durable unit, record or part that differs from its id (KST_EXECUTION_UNIT_UNDECODABLE) or that the publication lacks
 * (KST_HISTORY_INTEGRITY_FAILED) is a coded system fault: 503 with the diagnostic. Undefined for any other error.
 */
function durableFault(error: unknown, release: Parameters<typeof json>[2]): Response | undefined {
  const diagnostic =
    error instanceof NfUnitError
      ? error.diagnostic
      : error instanceof InterpretedClosureMissingError
        ? {
            code: error.code,
            fault: error.fault,
            message: error.message,
            repair: error.repair,
          }
        : undefined;
  if (diagnostic === undefined) return undefined;
  return json({ revision: 1, kind: "refused", diagnostics: [diagnostic] }, 503, release);
}

/** The feed routes' shared refusals: an unknown client, and no release to serve. */
export function feedHold(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  attemptScoped: boolean,
): Response | undefined {
  const { withShellIdentity, notServing } = core;
  const { pathname } = rq;
  const { client } = page;
  if (
    pathname === PROJECT_BROWSER_PATHS_V1.events ||
    pathname === PROJECT_BROWSER_PATHS_V1.snapshot ||
    pathname === PROJECT_BROWSER_PATHS_V1.clientState ||
    pathname === PROJECT_BROWSER_PATHS_V1.renderReport ||
    pathname === PROJECT_BROWSER_PAGE_EVENTS_PATH ||
    pathname === PROJECT_BROWSER_DIAGNOSTIC_PATH ||
    pathname === PROJECT_RELOAD_TARGET_PATH ||
    pathname === PROJECT_RELOAD_TARGET_CANCEL_PATH
  ) {
    if (client === undefined) return text("project-client-refused", 403);
    if (pathname === PROJECT_BROWSER_PATHS_V1.events) {
      // Asking is presence, whatever the answer: a page that keeps reconnecting through a hold or
      // an activation is never forgotten. An open feed stops the clock again.
      core.subscribers.noFeed(page.clientId!);
      // Authoring stopped: the page keeps its release and shows the hold until the restarted
      // service answers it.
      const stopped = authoringStoppedHold(core);
      if (stopped !== undefined) return withShellIdentity(json(stopped, 503));
      // Without any publication the stream opens, so a swap reaches the page; a coded hold,
      // or an activation over a served release, is answered as before. Each answer names the
      // current shell.
      if (
        (core.active !== null || core.held !== undefined) &&
        (core.phase !== "active" || core.active === null)
      ) {
        return withShellIdentity(notServing());
      }
    } else if (!attemptScoped && (core.phase !== "active" || core.active === null))
      return notServing();
  }
  return undefined;
}

export function pageStateRoutes(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  attempt: ProjectBootstrapLifetime | undefined,
): GatewayRouted {
  const { pathname } = rq;
  const admittedRevision = core.admissionRevision;
  const admitted = core.active;
  const admissionStillExact = (): boolean =>
    core.phase === "active" &&
    admitted !== null &&
    core.active === admitted &&
    core.admissionRevision === admittedRevision;
  if (pathname === PROJECT_BROWSER_PATHS_V1.snapshot)
    return snapshotRoute(core, rq, page, admissionStillExact);
  if (pathname === PROJECT_BROWSER_PATHS_V1.events)
    return eventsRoute(core, rq, page, admissionStillExact);
  if (pathname === PROJECT_BROWSER_ATTACHMENT_STATUS_PATH)
    return attachmentStatusRoute(core, rq, page);
  if (pathname === PROJECT_BROWSER_DIAGNOSTIC_PATH)
    return diagnosticRoute(core, rq, page, attempt, admissionStillExact);
  if (pathname === PROJECT_BROWSER_PATHS_V1.clientState)
    return clientStateRoute(core, rq, page, attempt, admissionStillExact);
  if (pathname === PROJECT_BROWSER_PATHS_V1.renderReport) return renderReportRoute(core, rq, page);
  if (pathname === PROJECT_BROWSER_PAGE_EVENTS_PATH) return pageEventsRoute(core, rq, page);
  return undefined;
}

async function snapshotRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  admissionStillExact: () => boolean,
): Promise<Response> {
  const {
    options,
    clients,
    notServing,
    replayAfter,
    attachmentsFor,
    attachmentsPending,
    servedFactsOfRecord,
    issued,
  } = core;
  const { request, url } = rq;
  const { client, clientId } = page;
  if (request.method !== "GET") return text("project-method-refused", 405);
  // `attachments=settled`: the page asks for its release's selection and waits for the
  // check; every other snapshot is an install path
  // and never waits. Either one starts the check of the release's base.
  const settled = url.searchParams.get("attachments") === "settled";
  if (url.searchParams.size !== (settled ? 1 : 0)) return text("project-bad-request", 400);
  const selectionNow = () =>
    client!.uiHeldTransition === cursorKey(cursorOf(core.active!.record.promotionCursor))
      ? (client!.uiHeldPredecessor ?? core.active!)
      : core.active!;
  const { record: asked } = selectionNow();
  // A request; the state it changes is posted on the event port before it settles.
  const checked = options.checkAttachments?.(
    Object.freeze({
      acceptedRevisionId: asked.acceptedRevisionId,
      acceptedRecordId: asked.acceptedRecordId,
    }),
  );
  // A refused check (authoring stopped) leaves the attachments unchecked, which the snapshot says.
  const done = checked?.catch(() => undefined);
  if (settled && done !== undefined) {
    await done;
    if (core.active === null || clients.get(clientId!) !== client) return notServing();
  }
  const installed = client!.installed;
  const snapshotSelection = selectionNow();
  const reload =
    installed !== undefined &&
    !sameProjectBrowserCursor(installed, cursorOf(snapshotSelection.record.promotionCursor)) &&
    crossesViewingSelection(replayAfter(installed));
  if (!admissionStillExact()) return notServing();
  const attachments = attachmentsFor(snapshotSelection.record);
  // Not yet checked at this base: the page asks again with `attachments=settled`.
  const pending = attachmentsPending(snapshotSelection.record);
  const snapshot: ProjectBrowserSnapshotV1 = Object.freeze({
    revision: 1,
    kind: "snapshot",
    cursor: cursorOf(snapshotSelection.record.promotionCursor),
    release: snapshotSelection.release,
    ...(snapshotSelection.record.selection === undefined && !reload
      ? {}
      : { reload: "document" as const }),
    ...(attachments === undefined ? {} : { attachments }),
    ...(pending ? { attachmentsPending: true as const } : {}),
    ...servedFactsOfRecord(snapshotSelection.record),
  });
  issued(clientId!, snapshot.cursor, snapshot.release);
  return json(snapshot, 200, snapshotSelection.release);
}

async function eventsRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  admissionStillExact: () => boolean,
): Promise<Response> {
  const {
    options,
    withShellIdentity,
    replayAfter,
    recent,
    notServing,
    issued,
    servedFactsOfRecord,
    attachmentsFor,
    subscribers,
    previewEligible,
    previewNotice,
  } = core;
  const { request, requestIdentity, requestRole } = rq;
  const { client, clientId } = page;
  if (request.method !== "GET" || request.headers.get("accept") !== "text/event-stream") {
    return text("project-feed-refused", 406);
  }
  // FILE (COMMENT, security-finding-triage): chokepoint this read. A close that runs between
  // it and the subscriber's record leaves the page's feed on the old role or session until
  // its next open; it names only program ids, names and that user's questions.
  let viewer: FeedViewer | undefined;
  if (options.auth !== undefined) {
    const identity = await requestIdentity(options.auth);
    if (identity.kind === "fault") return withShellIdentity(identity.response);
    viewer = ANONYMOUS_FEED_VIEWER;
    if (identity.kind === "user") {
      const role = await requestRole(options.auth);
      if (role.kind === "fault") return withShellIdentity(role.response);
      if (role.kind === "role") {
        viewer = Object.freeze({
          userId: identity.userId,
          tier: programTier(role.role),
          sessionId: identity.sessionId,
          expiresAt: identity.expiresAt,
        });
      }
    }
  }
  // Null only before any publication (the gate above): the stream replays nothing and waits
  // for the first broadcast release.
  const selected = core.active;
  let initial: ActiveRelease[] = [];
  let reloadInitial = false;
  const lastEventId = request.headers.get("last-event-id");
  let parsed: ProjectBrowserCursorV1 | undefined;
  if (lastEventId !== null) {
    try {
      ownProjectBrowserEventIdV1(lastEventId);
      const match = /^pbe1\.([A-Za-z0-9_-]+)\.(0|[1-9][0-9]*)$/.exec(lastEventId)!;
      parsed = Object.freeze({ epoch: match[1]!, seq: Number(match[2]) });
    } catch {
      return text("project-feed-cursor-refused", 400);
    }
    if (!client!.issued.has(cursorKey(parsed))) return text("project-feed-cursor-refused", 409);
  }
  if (selected === null) {
    // Nothing was issued before the first publication.
  } else if (parsed === undefined) {
    initial = [selected];
  } else {
    const replay = replayAfter(parsed);
    reloadInitial = crossesViewingSelection(replay);
    const records =
      replay.kind === "resync" || reloadInitial
        ? [selected.record]
        : replay.records.filter((record) => promotedAtOrBefore(record, selected.record));
    initial = records.map((record) => recent.get(cursorKey(cursorOf(record.promotionCursor)))!);
    initial = initial.filter(
      (entry) => cursorKey(cursorOf(entry.record.promotionCursor)) !== client!.uiHeldTransition,
    );
    if (!admissionStillExact()) return withShellIdentity(notServing());
    if (
      !initial.some((entry) =>
        sameProjectBrowserCursor(
          cursorOf(entry.record.promotionCursor),
          cursorOf(selected.record.promotionCursor),
        ),
      )
    ) {
      const sameEpoch = parsed.epoch === selected.record.promotionCursor.epoch;
      if (
        (!sameEpoch || parsed.seq < selected.record.promotionCursor.seq) &&
        cursorKey(cursorOf(selected.record.promotionCursor)) !== client!.uiHeldTransition
      )
        initial.push(selected);
    }
  }
  initial = initial.filter(
    (entry) => cursorKey(cursorOf(entry.record.promotionCursor)) !== client!.uiHeldTransition,
  );
  // The client may have ended (its grace, a reset) while the identity reads above awaited; no
  // await follows this check before the subscriber is added.
  if (core.clients.get(clientId!) !== client) return text("project-client-refused", 403);
  let subscription: Subscriber | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const entry of initial) {
        issued(clientId!, cursorOf(entry.record.promotionCursor), entry.release);
        controller.enqueue(
          encodeEvent(
            entry.record,
            entry.release,
            servedFactsOfRecord(entry.record),
            reloadInitial,
            attachmentsFor(entry.record),
          ),
        );
      }
      // Program changes ride on this stream. A port bound later reaches the
      // page's next connection, and every connection re-reads status.
      let stopProgram: (() => void) | undefined;
      let stopGeneration: (() => void) | undefined;
      let stopNames: (() => void) | undefined;
      let stopQuestions: (() => void) | undefined;
      let programStopped = false;
      let expiry: ReturnType<typeof setTimeout> | undefined;
      const releaseProgram = (): void => {
        if (programStopped) return;
        programStopped = true;
        clearTimeout(expiry);
        stopProgram?.();
        stopGeneration?.();
        stopNames?.();
        stopQuestions?.();
      };
      /**
       * Whether this page's feed may carry a program's event, by who it is at send time. A session
       * past `expiresAt` reads as signed out: the stream ends then, but a frame can beat that timer.
       * With owners not rebuilt, no program can be told from a private one, so nothing is sent.
       */
      const feedAdmits = (
        current: Subscriber,
        owner: string | null,
        rule: (owner: string | null, caller: ProgramCaller) => boolean,
      ): boolean => {
        const viewer = current.viewer;
        if (viewer === undefined) return true;
        if (options.programOwners?.()?.ownersKnown() !== true) return false;
        return rule(owner, viewer.expiresAt > Date.now() ? viewer : ANONYMOUS_PROGRAM_CALLER);
      };
      const feedNames = (current: Subscriber, programId: string): boolean =>
        current.viewer === undefined ||
        feedAdmits(
          current,
          options.programOwners?.()?.ownerOf(programId) ?? null,
          seesProgramChanges,
        );
      // Head, compatibility and streamed-candidate notices reach every page that may name the
      // program; each page's compatible activations then read the candidate.
      stopProgram = core.listen("program", ({ event }) => {
        const current = subscription;
        const position = core.active;
        if (
          programStopped ||
          current === undefined ||
          !subscribers.has(current) ||
          position === null ||
          !feedNames(current, event.programId)
        )
          return;
        let bytes: Uint8Array;
        try {
          bytes = encodeProgramEvent(position.record, event.programId, event.kind === "streamed");
        } catch {
          return;
        }
        try {
          controller.enqueue(bytes);
        } catch {
          subscribers.delete(current);
          releaseProgram();
        }
      });
      // Candidates arrive as managed notices.
      stopGeneration = core.listen("program-generation", ({ change }) => {
        const current = subscription;
        const position = core.active;
        if (
          programStopped ||
          current === undefined ||
          !subscribers.has(current) ||
          position === null ||
          !feedNames(current, change.programId)
        )
          return;
        let bytes: Uint8Array;
        try {
          bytes = encodeProgramGenerationEvent(position.record, change.programId, change.run);
        } catch {
          return;
        }
        try {
          controller.enqueue(bytes);
        } catch {
          subscribers.delete(current);
          releaseProgram();
        }
      });
      // An author's page hears a user's binding too, and re-resolves to the project's own.
      stopNames = core.listen("program-name", ({ change }) => {
        const current = subscription;
        const position = core.active;
        if (
          programStopped ||
          current === undefined ||
          !subscribers.has(current) ||
          position === null ||
          !feedAdmits(current, change.ownerUserId, seesProgramChanges)
        )
          return;
        const event = ownProgramChangedEventV1({
          revision: 1,
          kind: change.kind === "bound" ? "program-name-bound" : "program-name-freed",
          name: change.name,
          programId: change.programId,
        });
        const bytes = encoder.encode(
          `id: ${eventId(position.record.promotionCursor)}\nevent: ${PROGRAM_EVENT_V1}\ndata: ${JSON.stringify(event)}\n\n`,
        );
        try {
          controller.enqueue(bytes);
        } catch {
          subscribers.delete(current);
          releaseProgram();
        }
      });
      // A question is whole (`propsEncoded`, `sessionId`, `toolCallId`), so with auth enabled it goes
      // only to who can answer it.
      stopQuestions = core.listen(
        "program-question",
        ({ change: { question, ownerUserId, action } }) => {
          const current = subscription;
          const position = core.active;
          if (
            programStopped ||
            current === undefined ||
            !subscribers.has(current) ||
            position === null ||
            typeof question.placement !== "object" ||
            !feedAdmits(current, ownerUserId, writesProgram)
          )
            return;
          const event = ownProgramChangedEventV1({
            revision: 1,
            name: question.placement.name,
            questionId: question.questionId,
            kind:
              action.type === "question-opened"
                ? "program-question-opened"
                : "program-question-resolved",
            ...(action.type === "question-opened" ? { question } : {}),
          });
          try {
            controller.enqueue(
              encoder.encode(
                `id: ${eventId(position.record.promotionCursor)}\nevent: ${PROGRAM_EVENT_V1}\ndata: ${JSON.stringify(event)}\n\n`,
              ),
            );
          } catch {
            subscribers.delete(current);
            releaseProgram();
          }
        },
      );
      if (programStopped) {
        stopProgram?.();
        stopGeneration?.();
        stopNames?.();
        stopQuestions?.();
      }
      subscription = {
        clientId: clientId!,
        controller,
        release: releaseProgram,
        ...(viewer === undefined ? {} : { viewer }),
      };
      subscribers.add(subscription);
      if (viewer?.userId != null) {
        const current = subscription;
        // The page reconnects and reads who it is again, so a session extended meanwhile keeps
        // its events and an expired one comes back signed out. A viewer ended in place stays
        // open as signed out. Past the longest timer, this ends early, which costs one reconnect.
        expiry = setTimeout(
          () => {
            if (current.viewer?.userId == null || !subscribers.delete(current)) return;
            releaseProgram();
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          },
          Math.min(viewer.expiresAt - Date.now(), LONGEST_TIMER_MS),
        );
        expiry.unref?.();
      }
      if (core.applicationPreview !== undefined && previewEligible(client))
        previewNotice(subscription, "preview-changed");
    },
    cancel() {
      if (subscription !== undefined) {
        subscribers.delete(subscription);
        subscription.release?.();
      }
    },
  });
  const headers = selected === null ? new Headers() : releaseHeaders(selected.release);
  headers.set("content-type", "text/event-stream");
  headers.set("cache-control", "no-store");
  headers.set("connection", "keep-alive");
  return withShellIdentity(new Response(stream, { headers }));
}

async function attachmentStatusRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { request } = rq;
  const { client } = page;
  if (client === undefined) return text("project-client-refused", 403);
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-attachment-status-refused", 415);
  }
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES)
      return text("project-attachment-status-too-large", 413);
    client.attachmentStatus = ownProjectBrowserAttachmentStatusV1(
      JSON.parse(new TextDecoder().decode(bytes)),
    );
  } catch {
    return text("project-attachment-status-invalid", 400);
  }
  return json({ revision: 1, kind: "recorded" }, 200);
}

/**
 * `path:line` (or `path:first-last`) of a report whose module-scope `slot` and `statement` name
 * the top-level statement a module's initialization refused in, asked of authoring for the sources
 * of `release`, the release the page runs. Undefined when either param is absent or malformed, or
 * that release's sources are not at hand: a location is one exact place or absent.
 */
async function authoredLocation(
  locate: ProjectBrowserGatewayOptions["locateStatement"],
  release: ProjectBootstrapRelease,
  params: ClientDiagnosticParams,
): Promise<string | undefined> {
  const { slot, statement } = params;
  if (
    locate === undefined ||
    typeof slot !== "string" ||
    !isModuleScopeSlot(slot as SlotId) ||
    typeof statement !== "number" ||
    !Number.isSafeInteger(statement) ||
    statement < 0
  )
    return undefined;
  const path = slot.slice(0, -MODULE_SCOPE_SUFFIX.length);
  if (path.length === 0) return undefined;
  let lines: { readonly first: number; readonly last: number } | undefined;
  try {
    lines = await locate(release.record, path, statement);
  } catch {
    return undefined;
  }
  if (lines === undefined) return undefined;
  return lines.first === lines.last
    ? `${path}:${lines.first}`
    : `${path}:${lines.first}-${lines.last}`;
}

const MODULE_SCOPE_SUFFIX = "#<module-scope>";

async function diagnosticRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  attempt: ProjectBootstrapLifetime | undefined,
  admissionStillExact: () => boolean,
): Promise<Response> {
  const { notServing, observe } = core;
  const { request } = rq;
  const { client, clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-diagnostic-refused", 415);
  }
  const selected = attempt?.selected ?? client!.uiCommittedRelease ?? core.active!;
  const selectedRelease = selected.release;
  if (!sameRequestRelease(request, selectedRelease)) return text("project-release-refused", 409);
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > PROJECT_BROWSER_DIAGNOSTIC_MAX_BYTES)
      return text("project-diagnostic-too-large", 413);
    const diagnostic = ownProjectBrowserDiagnosticV1(JSON.parse(new TextDecoder().decode(bytes)));
    const quoted = quotedDiagnostic(diagnostic);
    // A request to authoring; before the admission check, so nothing awaits between it and the use.
    const location = await authoredLocation(core.options.locateStatement, selected, quoted.params);
    if (attempt === undefined ? !admissionStillExact() : !attempt.live) return notServing();
    client!.diagnostic = diagnostic;
    const params =
      location === undefined ? quoted.params : Object.freeze({ ...quoted.params, location });
    const page = diagnostic.page === undefined ? undefined : quotedDiagnosticPage(diagnostic.page);
    // Delivered where people read activity: terminal, activity log and Helm notices.
    observe({
      kind: "browser-diagnostic",
      browserClientId: clientId!,
      projectId: selectedRelease.projectId,
      versionId: selectedRelease.versionId,
      publicationRef: selectedRelease.publicationRef,
      ...(attempt === undefined ? {} : { attemptId: attempt.attemptId }),
      fault: diagnostic.fault,
      ...(page === undefined ? {} : { page }),
      params,
      diagnostic: Object.freeze({
        code: diagnostic.code,
        message: `${quoted.message}${location === undefined ? "" : ` at ${location}`}`,
        ...(quoted.repairId === undefined
          ? {}
          : { repair: Object.freeze({ id: quoted.repairId, params }) }),
      }),
      ...(diagnostic.preview === true ? { preview: true as const } : {}),
    });
  } catch {
    return text("project-diagnostic-invalid", 400);
  }
  return json({ revision: 1, kind: "recorded" }, 200, selectedRelease);
}

async function clientStateRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  attempt: ProjectBootstrapLifetime | undefined,
  admissionStillExact: () => boolean,
): Promise<Response> {
  const { notServing, options, lifetimes, previewEligible, subscribers, previewNotice, observe } =
    core;
  const { request, resolveIdentity } = rq;
  const { client, clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-client-state-refused", 415);
  }
  // The report's arrival: `issuedToInstalledMs` ends here, before this route's own work.
  const reportedAt = performance.now();
  const selectedRelease =
    attempt?.release ?? client!.uiCommittedRelease?.release ?? core.active!.release;
  if (!sameRequestRelease(request, selectedRelease)) return text("project-release-refused", 409);
  let state;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > 16 * 1024) return text("project-client-state-too-large", 413);
    state = ownProjectBrowserClientStateRequestV1(
      JSON.parse(new TextDecoder().decode(bytes)) as unknown,
    );
  } catch {
    return text("project-client-state-invalid", 400);
  }
  // Every answer says whether the page reports how it rendered: a conversation is subscribed to it
  // or to the client it replaced. Neither can be unless it reached Helm, so no other page asks.
  const report =
    core
      .helmReachedBy(clientId!, state.reloadedFrom)
      ?.renderReportWanted?.(clientId!, state.reloadedFrom) === true
      ? { report: true as const }
      : {};
  const answer = (body: Readonly<Record<string, unknown>>): Response =>
    json({ ...body, ...report }, 200, selectedRelease);
  if (attempt === undefined && client!.uiCommittedRelease === undefined && !admissionStillExact()) {
    return notServing();
  }
  // An attempt installs exactly at the cursor it was issued; otherwise the latest cursor.
  const expectedCursor =
    attempt?.cursor ??
    (client!.uiCommittedRelease === undefined
      ? cursorOf(core.active!.record.promotionCursor)
      : cursorOf(client!.uiCommittedRelease.record.promotionCursor));
  const latestCursor =
    core.active === null ? expectedCursor : cursorOf(core.active.record.promotionCursor);
  if (
    !client!.issued.has(cursorKey(state.cursor)) ||
    !sameProjectBrowserCursor(state.cursor, expectedCursor) ||
    state.projectId !== selectedRelease.projectId ||
    state.versionId !== selectedRelease.versionId
  ) {
    return answer({ revision: 1, kind: "client-syncing", latestCursor });
  }
  const attachedNow = state.kind === "installed" && client!.installed === undefined;
  if (state.kind === "installed") {
    // A server-owned document needs its own exact host pin before the bootstrap lease ends.
    if (attempt !== undefined && serverOwnedUiPlan(attempt.selected.publication) !== null) {
      const host = options.application?.uiDelivery;
      const imageId = client!.uiReleaseImageId;
      if (
        host === undefined ||
        imageId === undefined ||
        !isReleaseImageId(imageId) ||
        client!.uiPlanDigest === undefined ||
        client!.uiMount !== undefined
      ) {
        return text("project-ui-mount-refused", 409);
      }
      if (options.auth !== undefined) {
        const fault = await resolveIdentity(options.auth);
        if (fault !== undefined) return fault;
      }
      if (attempt.userId !== rq.requestUserId) {
        // Signed in or out since the document rendered: its attempt is not this user's.
        lifetimes.retire(attempt, uiBootstrapAttemptRefused("not-issued"));
        return json({ revision: 1, ...PAGE_USER_CHANGED }, 409, attempt.release);
      }
      let attached: UiDeliveryHostAttachResultV1;
      try {
        attached = await host.attach(
          attempt.record,
          Object.freeze({
            revision: 1,
            kind: "attach",
            browserClientId: clientId!,
            attemptId: attempt.attemptId,
            versionId: attempt.release.versionId,
            releaseImageId: imageId as ReleaseImageId,
            url: client!.documentUrl,
            cursor: attempt.cursor,
          }),
          rq.mintAssertion,
        );
      } catch {
        return text("project-ui-mount-unavailable", 503);
      }
      if (attached.kind !== "attached") return text("project-ui-mount-refused", 409);
      if (!lifetimes.transfer(attempt)) {
        void host
          .retire(
            attempt.record,
            Object.freeze({ revision: 1, kind: "retire", mountId: attached.mountId }),
          )
          .catch(() => undefined);
        return answer({ revision: 1, kind: "client-syncing", latestCursor });
      }
      client!.uiMount = Object.freeze({
        mountId: attached.mountId,
        selected: attempt.selected,
        userId: attempt.userId,
      });
    } else {
      // Transfer: the installed browser now owns the attempt's resources.
      if (attempt !== undefined && !lifetimes.transfer(attempt)) {
        return answer({ revision: 1, kind: "client-syncing", latestCursor });
      }
    }
    client!.installed = state.cursor;
    if (core.applicationPreview !== undefined && previewEligible(client)) {
      for (const subscriber of [...subscribers])
        if (subscriber.clientId === clientId) previewNotice(subscriber, "preview-changed");
    }
    raiseFloor(client!, state.cursor);
    if (
      client!.uiCommittedRelease !== undefined &&
      sameProjectBrowserCursor(
        state.cursor,
        cursorOf(client!.uiCommittedRelease.record.promotionCursor),
      )
    ) {
      client!.uiCommittedRelease = undefined;
    }
  }
  // Where the time went: from the gateway's issue to the report, and inside the page from its
  // code taking the cursor to having applied it. A page that did not run, a late delivery and a
  // wait between applying and reporting all read as a long first number over a short second; a
  // page whose thread was busy also reports that time as `blockedBeforeReceivedMs`.
  const issuedAt =
    state.kind === "installed" ? client!.issued.get(cursorKey(state.cursor)) : undefined;
  observe({
    kind: "browser-client-state",
    browserClientId: clientId!,
    projectId: state.projectId,
    candidateVersionId: state.versionId,
    cursor: state.cursor,
    outcome: state.kind,
    ...(issuedAt === undefined ? {} : { issuedToInstalledMs: Math.round(reportedAt - issuedAt) }),
    ...(state.receivedToAppliedMs === undefined
      ? {}
      : { receivedToAppliedMs: state.receivedToAppliedMs }),
    ...(state.visibility === undefined ? {} : { visibility: state.visibility }),
    ...(state.blockedBeforeReceivedMs === undefined
      ? {}
      : { blockedBeforeReceivedMs: state.blockedBeforeReceivedMs }),
    ...(state.kind === "installed"
      ? { runningVersionId: state.versionId }
      : state.runningVersionId === undefined
        ? {}
        : { runningVersionId: state.runningVersionId }),
    ...(state.reason === undefined ? {} : { reason: state.reason }),
    ...(state.preview === true ? { preview: true as const } : {}),
    ...(state.reloadedFrom === undefined ? {} : { reloadedFrom: state.reloadedFrom }),
    ...(attachedNow ? { attached: true as const } : {}),
  });
  // A `reloading` document has not installed either; its replacement reports `installed`.
  return answer({
    revision: 1,
    kind: state.kind === "installed" ? "installed-eligible" : "client-held",
    cursor: state.cursor,
    projectId: state.projectId,
    versionId: state.versionId,
  });
}

/**
 * A page's render report (`ProjectRenderReportV1`), handed to Helm cleaned. A body over its byte
 * bound is refused before it is parsed; the rest is decoded exactly. The cursor must be one this
 * gateway issued to the reporting client (409 and nothing kept otherwise); `reloadedFrom` stays only
 * when it names another client with no live feed, so an open tab is never answered for. Helm keeps
 * the report only when it wants one from this client or the client it replaced (what the
 * client-state answer's `report: true` says); either way the answer is 204, so it reveals nothing.
 * Every string is cleaned as the diagnostic route cleans it. The report Helm receives at the
 * cursor of the client's bootstrap attempt also carries, once, the handled errors an app `Errored`
 * caught while the server rendered the document (`serverCaught`, gateway-owned: the browser keeps
 * that fallback and reports nothing of it). No activity event: the report reaches only the
 * subscribed conversations' records.
 */
async function renderReportRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { request } = rq;
  const { client, clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-render-report-refused", 415);
  }
  let report: ProjectRenderReportV1;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > PROJECT_RENDER_REPORT_MAX_BYTES)
      return text("project-render-report-invalid", 400);
    report = ownProjectRenderReportV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
    );
  } catch {
    return text("project-render-report-invalid", 400);
  }
  if (!client!.issued.has(cursorKey(report.cursor)))
    return text("project-render-report-cursor-refused", 409);
  const reloadedFrom =
    report.reloadedFrom !== undefined &&
    report.reloadedFrom !== clientId &&
    ![...core.subscribers].some((subscriber) => subscriber.clientId === report.reloadedFrom)
      ? report.reloadedFrom
      : undefined;
  // Helm wants a report only from a document that reached it, or that replaced one that did.
  const helm = core.helmReachedBy(clientId!, reloadedFrom);
  const done = new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (helm?.renderReportWanted?.(clientId!, reloadedFrom) !== true) return done;
  const reportedPage = report.page === undefined ? undefined : quotedDiagnosticPage(report.page);
  const modules =
    report.modules === undefined
      ? undefined
      : [
          ...new Set(
            report.modules
              .map((path) => quotedDiagnosticText(path, QUOTED_MODULE_PATH_MAX))
              .filter((path) => path.length > 0),
          ),
        ];
  const caught = client!.serverCaught;
  const serverCaught =
    caught !== undefined && cursorKey(caught.cursor) === cursorKey(report.cursor)
      ? caught.diagnostics
      : undefined;
  if (serverCaught !== undefined) client!.serverCaught = undefined;
  helm.renderReport?.(
    clientId!,
    Object.freeze({
      cursor: report.cursor,
      state: report.state,
      ...(reloadedFrom === undefined ? {} : { reloadedFrom }),
      ...(reportedPage === undefined ? {} : { page: reportedPage }),
      ...(modules === undefined ? {} : { modules: Object.freeze(modules) }),
      loading: report.loading,
      diagnostics: Object.freeze(report.diagnostics.map(quotedDiagnostic)),
      ...(serverCaught === undefined ? {} : { serverCaught }),
    }),
  );
  return done;
}

/**
 * A document's page events (`ProjectPageEventsV1`), handed to Helm cleaned for the event logs of
 * the conversations the client is subscribed to. A body over its byte bound is refused before it
 * is parsed; the rest is decoded exactly. Helm keeps the entries only for a client subscribed to a
 * conversation; either way the answer is 204, so it reveals nothing. Every string is cleaned
 * ({@link quotedPageEvent}) and an entry left empty is dropped. No activity event: the entries
 * reach only the subscribed conversations' records.
 */
async function pageEventsRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { request } = rq;
  const { clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-page-events-refused", 415);
  }
  let events: ProjectPageEventsV1;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > PROJECT_PAGE_EVENTS_MAX_BYTES)
      return text("project-page-events-invalid", 400);
    events = ownProjectPageEventsV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
    );
  } catch {
    return text("project-page-events-invalid", 400);
  }
  // Only a document that reached Helm can be subscribed to a conversation.
  const helm = core.helmReachedBy(clientId!);
  const done = new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (helm?.renderReportWanted?.(clientId!) !== true) return done;
  helm.pageEvents?.(
    clientId!,
    Object.freeze(events.entries.flatMap((event) => quotedPageEvent(event) ?? [])),
    events.dropped ?? 0,
  );
  return done;
}
