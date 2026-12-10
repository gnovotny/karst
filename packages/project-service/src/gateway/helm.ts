/**
 * The gateway's Helm conversation and settings routes (`/__karst/conversations*`,
 * `/__karst/settings*`).
 */
import {
  CONVERSATION_CURSORS_HEADER,
  CONVERSATION_PATHS_V1,
  type ConversationCreateRequestV1,
  decodeHelmCommandRequestTextV1,
  encodeHelmConversationSseFrameV1,
  HELM_MESSAGE_MAX_CHARS,
  HELM_PAGE_CONTEXT_COMMAND_TYPES,
  HelmCommandRefusalError,
  type HelmCommandRequestV1,
  type HelmCommandResponseV1,
  type HelmConversationFrameV1,
  type HelmCursorV1,
  type HelmDiagnosticV1,
  type JsonObject,
  ownConversationCreateReplyV1,
  ownConversationCreateRequestV1,
  ownConversationIdV1,
  ownConversationSubscriptionsReplyV1,
  ownConversationSubscriptionsRequestV1,
  ownHelmCommandResponseV1,
  ownHelmSessionListV1,
  parseConversationAttachmentPathV1,
  parseConversationCommandsPathV1,
  parseConversationCursorsV1,
} from "@karst/chat/protocol";
import type { ProjectBrowserClientIdV1 } from "@karst/browser-shell/project-browser-protocol";
import {
  parseSettingsCommandResultV1,
  parseSettingsCommandV1,
  parseSettingsLaunchV1,
  parseSettingsLoginAnswerV1,
  parseSettingsLoginEventV2,
  parseSettingsSnapshotV1,
  SETTINGS_COMMANDS_PATH,
  SETTINGS_LAUNCH_PATH,
  SETTINGS_LOGIN_ANSWER_PATH,
  SETTINGS_LOGIN_PATH,
  SETTINGS_PATH,
  SETTINGS_REPLY_MAX_BYTES,
} from "@karst/chat/settings-protocol";
import type {
  BrowserHistoryEventV1,
  BrowserHistoryResultV1,
} from "@karst/authoring-surface/project-history-browser";
import type {
  ProjectConversationStream,
  ProjectHelmManagementPort,
  ProjectHelmPort,
} from "../helm-port.js";
import { conversationsReachedBy } from "../conversation-reach.js";
import { absentProgramDiagnostic, projectProgramUnwritableDiagnostic } from "../program-reach.js";
import {
  errorDetail,
  type ProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import { helmCommandRefused, projectRuntimeFailed } from "../diagnostics.js";
import { programRouteReach } from "./programs.js";
import { HISTORY_PATHS, HISTORY_REPLY_MAX_BYTES } from "../author-routes.js";
import { handleProjectLogs, PROJECT_LOGS_PATH } from "../project-logs-route.js";
import { handleProjectResources, PROJECT_RESOURCES_PATH } from "../project-resources.js";
import { handleProjectReplay } from "../replay-route.js";
import { handleProjectStatus, PROJECT_STATUS_PATH } from "../project-status-route.js";
import { PROJECT_REPLAY_PATH } from "@karst/chat/replay";
import { authorIdentity } from "./author.js";
import {
  encoder,
  type GatewayCore,
  type GatewayLiveView,
  type GatewayPage,
  type GatewayRequest,
  type GatewayRouted,
  json,
  text,
} from "./shared.js";
import type { ProjectGatewayAuth } from "../project-browser-service.js";

// ---------------------------------------------------------------------------------------------
// The `/__karst/conversations*` and `/__karst/settings*`
// routes. Each is a pure function of the request and the injected port; none reads gateway state.
// ---------------------------------------------------------------------------------------------

const HELM_HEARTBEAT_MS = 15_000;

const SETTINGS_REQUEST_MAX_BYTES = 8 * 1024;

/** A history status read through the author request port; undefined: the project has no history. */
type HistoryStatusRead = () => Promise<BrowserHistoryResultV1 | undefined>;

const HISTORY_STATUS_BODY = encoder.encode(
  JSON.stringify({ kind: "read_history", query: { kind: "status" } }),
);

/**
 * History status frames for one assistant events stream: the current status once, then again after
 * every history change or delivery activity. Reads coalesce; each frame is enqueued whole, so it
 * cannot split a Helm record. A failed read ends the whole stream through `fail`; with no history
 * the stream carries no frames.
 */
function startHistoryFeed(
  read: HistoryStatusRead,
  listen: GatewayCore["listen"],
  enqueue: (bytes: Uint8Array) => void,
  fail: (error: unknown) => void,
): () => void {
  let closed = false;
  let dirty = true;
  let reading = false;
  let absent = false;
  const pump = async (): Promise<void> => {
    if (reading || closed || absent) return;
    reading = true;
    try {
      while (dirty && !closed) {
        dirty = false;
        const result = await read();
        if (closed) break;
        if (result === undefined) {
          absent = true;
          break;
        }
        if (result.outcome !== "served" || result.value.kind !== "status")
          throw new TypeError("history status unavailable");
        const event: BrowserHistoryEventV1 = {
          revision: 2,
          kind: "status",
          status: result.value.status,
        };
        const bytes = encoder.encode(`event: history\ndata: ${JSON.stringify(event)}\n\n`);
        if (bytes.byteLength > HISTORY_REPLY_MAX_BYTES)
          throw new TypeError("history status exceeds browser bound");
        enqueue(bytes);
      }
    } catch (error) {
      if (!closed) fail(error);
    } finally {
      reading = false;
    }
  };
  const changed = (): void => {
    dirty = true;
    void pump();
  };
  // Subscribe before the first read; a change during that read schedules another observation.
  const unsubscribeHistory = listen("history-changed", changed);
  const unsubscribeActivity = listen("activity", ({ event }) => {
    if (
      event.kind === "delivery-started" ||
      event.kind === "delivery-step" ||
      event.kind === "serving" ||
      event.kind === "delivery-held" ||
      event.kind === "history-metadata-settled" ||
      event.kind === "workspace-status" ||
      event.kind === "confirmation-required" ||
      event.kind === "confirmation-resolved" ||
      event.kind === "agent-editing"
    )
      changed();
  });
  void pump();
  return () => {
    if (closed) return;
    closed = true;
    unsubscribeHistory();
    unsubscribeActivity();
  };
}

function helmDiagnosticFrom(error: ProjectDiagnosticError): HelmDiagnosticV1 {
  return {
    code: error.code,
    fault: error.fault,
    message: error.message.slice(0, HELM_MESSAGE_MAX_CHARS),
    repair: { id: error.repair.id, params: error.repair.params as unknown as JsonObject },
  };
}

/** The raw detail passed to the refusal's constructor, stripped of its own `(reason): ` prefix. */
function helmRefusalDetail(error: HelmCommandRefusalError): string {
  const prefix = `helm command refused (${error.reason}): `;
  return error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
}

function helmRefusalResponse(
  diagnostic: ProjectDiagnosticError,
  requestId: string | null,
  status: number,
): Response {
  const response: HelmCommandResponseV1 = {
    id: requestId,
    ok: false,
    failure: { kind: "diagnostic", diagnostic: helmDiagnosticFrom(diagnostic) },
  };
  return json(ownHelmCommandResponseV1(response), status);
}

/**
 * `GET /__karst/conversations/events`: the client's one SSE stream. The cursors header names the
 * client's whole subscription set; each conversation's records carry its id. With a
 * history port it also carries id-less `event: history` status frames (see `HISTORY_PATHS`).
 */
function handleConversationEvents(
  request: Request,
  port: ProjectHelmPort,
  clientId: string,
  history: HistoryStatusRead | undefined,
  listen: GatewayCore["listen"],
  holdLiveView?: () => GatewayLiveView | undefined,
): Response {
  if (request.method !== "GET" || request.headers.get("accept") !== "text/event-stream") {
    return text("helm-feed-refused", 406);
  }
  const header = request.headers.get(CONVERSATION_CURSORS_HEADER);
  let cursors: ReadonlyMap<string, HelmCursorV1 | null> = new Map();
  if (header !== null) {
    try {
      cursors = parseConversationCursorsV1(header);
    } catch (error) {
      return helmRefusalResponse(
        helmCommandRefused("malformed", null, errorDetail(error)),
        null,
        400,
      );
    }
  }
  let opened: ProjectConversationStream | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let stopHistory: (() => void) | undefined;
  let liveView: GatewayLiveView | undefined;
  let closed = false;
  const release = (): void => {
    closed = true;
    liveView?.release();
    stopHistory?.();
    stopHistory = undefined;
    if (heartbeat !== undefined) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    opened?.close();
    opened = undefined;
  };
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // A record that fails to encode, or a stream that refuses a chunk, ends this stream with an
      // error rather than silently skipping a reducer input: the browser reconnects and resumes
      // each conversation from its last seq or a fresh snapshot, so no state diverges.
      const fail = (error: unknown): void => {
        if (closed) return;
        release();
        try {
          controller.error(error);
        } catch {
          // Already closed or errored by the consumer.
        }
      };
      const send = (record: HelmConversationFrameV1): void => {
        if (closed) return;
        try {
          // FILE · COMMENT (security-finding-triage): no SSE backpressure. `enqueue` ignores
          // `controller.desiredSize`, so a stalled browser grows this stream's queue by every
          // record until it disconnects. Chokepoint: this enqueue. Bounded in practice by one
          // local developer's tabs; revisit before admitting remote or many-client use.
          controller.enqueue(encoder.encode(encodeHelmConversationSseFrameV1(record)));
        } catch (error) {
          fail(error);
        }
      };
      const end = (): void => {
        if (closed) return;
        release();
        try {
          controller.close();
        } catch {
          /* The stream already ended. */
        }
      };
      liveView = holdLiveView?.();
      liveView?.signal.addEventListener("abort", end, { once: true });
      let handle: ProjectConversationStream;
      try {
        // A later stream of the same client ends this one.
        handle = await port.openStream(clientId, cursors, send, end);
      } catch (error) {
        fail(error);
        return;
      }
      if (closed) {
        handle.close();
        return;
      }
      opened = handle;
      if (history !== undefined) {
        stopHistory = startHistoryFeed(
          history,
          listen,
          (bytes) => {
            if (closed) return;
            try {
              controller.enqueue(bytes);
            } catch (error) {
              fail(error);
            }
          },
          fail,
        );
      }
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": \n\n"));
        } catch (error) {
          fail(error);
        }
      }, HELM_HEARTBEAT_MS);
    },
    cancel() {
      release();
    },
  });
  const headers = new Headers();
  headers.set("content-type", "text/event-stream");
  headers.set("cache-control", "no-store");
  headers.set("connection", "keep-alive");
  return new Response(stream, { headers });
}

/** A JSON reply of a conversation route: the port's answer, or a coded refusal when it fails. */
function conversationReply(value: { readonly ok: boolean }, failedStatus = 200): Response {
  return json(value, value.ok ? 200 : failedStatus);
}

function conversationRefusal(diagnostic: ProjectDiagnosticError, status: number): Response {
  return json({ ok: false, error: helmDiagnosticFrom(diagnostic) }, status);
}

async function conversationBody(request: Request): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";", 1)[0] !== "application/json")
    throw new TypeError("expected POST JSON");
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(await request.arrayBuffer())),
  ) as unknown;
}

/** `POST /__karst/conversations/subscriptions`: change the client's subscription set. */
async function handleConversationSubscriptions(
  request: Request,
  port: ProjectHelmPort,
  clientId: string,
): Promise<Response> {
  if (request.method !== "POST") return text("helm-command-refused", 405);
  let asked;
  try {
    asked = ownConversationSubscriptionsRequestV1(await conversationBody(request));
  } catch (error) {
    return conversationRefusal(helmCommandRefused("malformed", null, errorDetail(error)), 400);
  }
  try {
    return conversationReply(
      ownConversationSubscriptionsReplyV1(await port.subscriptions(clientId, asked)),
    );
  } catch (error) {
    return conversationRefusal(
      projectRuntimeFailed("helm-session", `conversation subscriptions: ${errorDetail(error)}`),
      500,
    );
  }
}

/**
 * `GET /__karst/conversations`: the catalogue (`?kind=app`: application chats only). `POST`:
 * create a Helm conversation, or open or create an application chat.
 */
async function handleConversationCollection(
  request: Request,
  port: ProjectHelmPort,
  clientId: string,
  mutate: Mutate,
  refuseCreate?: (asked: ConversationCreateRequestV1) => Promise<Response | undefined>,
): Promise<Response> {
  if (request.method === "GET") {
    const query = new URL(request.url).searchParams;
    const kind = query.get("kind");
    if (
      [...query.keys()].some((key) => key !== "kind") ||
      query.getAll("kind").length > 1 ||
      (kind !== null && kind !== "app")
    ) {
      return conversationRefusal(
        helmCommandRefused("malformed", null, "the catalogue accepts only kind=app"),
        400,
      );
    }
    try {
      return json(ownHelmSessionListV1(await port.list(kind === null ? undefined : kind)));
    } catch (error) {
      return conversationRefusal(
        projectRuntimeFailed("helm-session", `conversation catalogue: ${errorDetail(error)}`),
        500,
      );
    }
  }
  if (request.method !== "POST") return text("helm-command-refused", 405);
  let asked;
  try {
    asked = ownConversationCreateRequestV1(await conversationBody(request));
  } catch (error) {
    return conversationRefusal(helmCommandRefused("malformed", null, errorDetail(error)), 400);
  }
  const refused = await refuseCreate?.(asked);
  if (refused !== undefined) return refused;
  try {
    return conversationReply(
      ownConversationCreateReplyV1(await mutate(() => port.create(clientId, asked))),
    );
  } catch (error) {
    return conversationRefusal(
      projectRuntimeFailed("helm-session", `conversation create: ${errorDetail(error)}`),
      500,
    );
  }
}

/**
 * How a gateway mutation runs: shared with serving's other mutations, exclusive of an in-place
 * replay load (`serving-exclusion.ts`).
 */
type Mutate = <T>(operation: () => Promise<T>) => Promise<T>;

/** A stop overtakes: it changes nothing a load checks, so it never waits for one. */
const UNGATED_COMMANDS: ReadonlySet<string> = new Set(["abort", "cancel", "clear_queue", "stop"]);

/** `POST /__karst/conversations/<id>/commands`: decode, allowlist-check, forward, respond. */
async function handleConversationCommands(
  request: Request,
  port: ProjectHelmPort,
  clientId: string,
  conversationId: string,
  mutate: Mutate,
  onTurnSent?: () => void,
): Promise<Response> {
  if (request.method !== "POST") return text("helm-command-refused", 405);
  let body: string;
  try {
    body = await request.text();
  } catch (error) {
    return helmRefusalResponse(
      helmCommandRefused("malformed", null, errorDetail(error)),
      null,
      400,
    );
  }
  let commandRequest: HelmCommandRequestV1;
  try {
    commandRequest = decodeHelmCommandRequestTextV1(body);
  } catch (error) {
    if (error instanceof HelmCommandRefusalError) {
      return helmRefusalResponse(
        helmCommandRefused(error.reason, error.command, helmRefusalDetail(error)),
        error.requestId,
        error.reason === "oversize" ? 413 : 400,
      );
    }
    return helmRefusalResponse(
      helmCommandRefused("malformed", null, errorDetail(error)),
      null,
      400,
    );
  }
  if ((HELM_PAGE_CONTEXT_COMMAND_TYPES as readonly string[]).includes(commandRequest.command.type))
    onTurnSent?.();
  // The port never throws and answers with wire-valid records by contract; a breach is still a
  // coded response, never an uncoded 500.
  let response: HelmCommandResponseV1;
  try {
    const send = () => port.command(clientId, conversationId, commandRequest);
    response = ownHelmCommandResponseV1(
      await (UNGATED_COMMANDS.has(commandRequest.command.type) ? send() : mutate(send)),
    );
  } catch (error) {
    return helmRefusalResponse(
      projectRuntimeFailed(
        "helm-session",
        `helm command ${commandRequest.command.type}: ${errorDetail(error)}`,
      ),
      commandRequest.id,
      500,
    );
  }
  return json(response, 200);
}

function settingsFailure(id: string, status: number, message: string): Response {
  const diagnostic = helmCommandRefused("malformed", "settings", message);
  return json(
    {
      revision: 1,
      id,
      ok: false,
      status: "refused",
      error: {
        code: diagnostic.code,
        message: diagnostic.message,
        repair: { id: diagnostic.repair.id, params: diagnostic.repair.params },
      },
    },
    status,
  );
}

function boundedSettingsJson(value: unknown): Response {
  const encoded = encoder.encode(JSON.stringify(value));
  if (encoded.byteLength > SETTINGS_REPLY_MAX_BYTES)
    return settingsFailure("", 500, "settings response exceeds the browser bound");
  return json(value);
}

async function settingsRequestBody(request: Request): Promise<unknown> {
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    throw new TypeError("settings require POST JSON");
  }
  const reader = request.body?.getReader();
  if (reader === undefined) throw new TypeError("settings request has no body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > SETTINGS_REQUEST_MAX_BYTES)
        throw new RangeError("settings request exceeds the body bound");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
}

async function handleHelmSettings(
  request: Request,
  url: URL,
  pathname: string,
  clientId: string,
  port: ProjectHelmManagementPort,
  auth: ProjectGatewayAuth | undefined,
  loginReadSignal: AbortSignal,
): Promise<Response> {
  try {
    if (pathname === SETTINGS_PATH) {
      if (request.method !== "GET") return settingsFailure("", 405, "settings require GET");
      // Optionally the conversation whose live child `running` describes.
      const conversationIds = url.searchParams.getAll("conversationId");
      if (url.searchParams.size !== conversationIds.length || conversationIds.length > 1) {
        return settingsFailure("", 400, "settings query is invalid");
      }
      const conversationId =
        conversationIds[0] === undefined ? undefined : ownConversationIdV1(conversationIds[0]);
      const snapshot = parseSettingsSnapshotV1(
        await port.settingsSnapshot(clientId, conversationId),
      );
      if (auth?.statement === undefined) return boundedSettingsJson(snapshot);
      const { lines, collections, omitted } = await auth.statement();
      return boundedSettingsJson(
        parseSettingsSnapshotV1({
          ...snapshot,
          auth: { lines, collections, ...(omitted === undefined ? {} : { omitted }) },
        }),
      );
    }
    if (pathname === SETTINGS_LAUNCH_PATH) {
      if (request.method !== "GET")
        return settingsFailure("", 405, "launch selection requires GET");
      if (url.searchParams.size !== 0)
        return settingsFailure("", 400, "launch selection query is invalid");
      return boundedSettingsJson(parseSettingsLaunchV1(await port.settingsLaunch(clientId)));
    }
    if (pathname === SETTINGS_COMMANDS_PATH) {
      const command = parseSettingsCommandV1(await settingsRequestBody(request));
      return boundedSettingsJson(
        parseSettingsCommandResultV1(
          await port.settingsCommand(clientId, command, request.signal),
          command.id,
        ),
      );
    }
    if (pathname === SETTINGS_LOGIN_PATH) {
      if (request.method !== "GET") return settingsFailure("", 405, "login events require GET");
      const attemptId = url.searchParams.get("attemptId");
      if (attemptId === null || url.searchParams.size !== 1 || attemptId.length > 128)
        return settingsFailure("", 400, "login attempt is invalid");
      return boundedSettingsJson(
        parseSettingsLoginEventV2(
          await port.settingsLoginEvent(clientId, attemptId, loginReadSignal),
          attemptId,
        ),
      );
    }
    const answer = parseSettingsLoginAnswerV1(await settingsRequestBody(request));
    const result = await port.settingsLoginAnswer(clientId, answer);
    if (result.revision !== 1 || typeof result.ok !== "boolean")
      throw new TypeError("login answer result is invalid");
    return boundedSettingsJson(result);
  } catch (error) {
    return settingsFailure(
      "",
      error instanceof RangeError ? 413 : 400,
      "settings request or operation was refused",
    );
  }
}

export function helmRoutes(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): GatewayRouted {
  const { pathname } = rq;
  // The conversation routes reuse the Origin and client-id guards above
  // but are not gated on `phase === "active"`: conversations must work before the first
  // promotion and while held. An absent port (not wired, or the session set is not
  // constructed), once the open has bound its ports, behaves exactly like any other
  // unrecognized path: 404.
  const attachment = parseConversationAttachmentPathV1(pathname);
  if (attachment === "invalid") return text("helm-attachment-refused", 400);
  if (attachment !== null) return attachmentRoute(core, rq, page, attachment);
  const commandsConversation = parseConversationCommandsPathV1(pathname);
  if (
    pathname === CONVERSATION_PATHS_V1.events ||
    pathname === CONVERSATION_PATHS_V1.subscriptions ||
    pathname === CONVERSATION_PATHS_V1.collection ||
    commandsConversation !== null
  ) {
    return conversationsRoute(core, rq, page, commandsConversation);
  }
  if (
    pathname === SETTINGS_PATH ||
    pathname === SETTINGS_LAUNCH_PATH ||
    pathname === SETTINGS_COMMANDS_PATH ||
    pathname === SETTINGS_LOGIN_PATH ||
    pathname === SETTINGS_LOGIN_ANSWER_PATH
  ) {
    return settingsRoute(core, rq, page);
  }
  if (pathname === PROJECT_LOGS_PATH) return logsRoute(core, rq, page);
  if (pathname === PROJECT_RESOURCES_PATH) return resourcesRoute(core, rq, page);
  if (pathname === PROJECT_REPLAY_PATH) return replayRoute(core, rq, page);
  if (pathname === PROJECT_STATUS_PATH) return statusRoute(core, rq, page);
  return undefined;
}

/** Whether replacing the project loses an app database or `.env` keys (`project-status-route.ts`). */
function statusRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Response | Promise<Response> {
  const { options } = core;
  if (options.projectStatus === undefined) return text("project-status-unavailable", 404);
  if (page.client === undefined) return text("project-client-refused", 403);
  return handleProjectStatus(rq.request, options.projectStatus);
}

/**
 * Helm's replay control: the replay the slot serves now (`replay-route.ts`), in both runtimes, and
 * the page's in-place `load` where the service has one (karstbox).
 */
function replayRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Response | Promise<Response> {
  const { options } = core;
  // Every Helm reads it at load: without a replay a read is 204, which a console logs as no error.
  const replay = options.projectReplay?.current();
  if (replay === undefined && rq.request.method === "GET")
    return new Response(null, { status: 204, headers: { "cache-control": "private, no-store" } });
  // Natively nothing is served without a replay; karstbox's page may load one.
  if (replay === undefined && options.projectReplayLoad === undefined)
    return text("project-replay-unavailable", 404);
  if (page.client === undefined) return text("project-client-refused", 403);
  // A `load` is accepted whether or not a replay is served (karstbox's in-place load).
  return handleProjectReplay(rq.request, replay, options.projectReplayLoad);
}

/** Helm's Resources tab on the Node runtime: the service's sampler. */
function resourcesRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Response | Promise<Response> {
  const { options } = core;
  if (options.projectResources === undefined) return text("project-resources-unavailable", 404);
  if (page.client === undefined) return text("project-client-refused", 403);
  return handleProjectResources(rq.request, rq.url, options.projectResources);
}

/** Helm's Logs tab: serving's own log ring. */
function logsRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Response | Promise<Response> {
  const { options } = core;
  if (options.projectLogs === undefined) return text("project-logs-unavailable", 404);
  if (page.client === undefined) return text("project-client-refused", 403);
  return handleProjectLogs(rq.request, rq.url, options.projectLogs);
}

/** History status as the stream's viewer reads it: an author request on the history route. */
function historyStatus(
  core: GatewayCore,
  rq: GatewayRequest,
  clientId: ProjectBrowserClientIdV1,
): HistoryStatusRead {
  return async () => {
    const identity = await authorIdentity(core, rq);
    if (identity instanceof Response) throw new TypeError("history status: no session read");
    const reply = await core.author.route({
      route: HISTORY_PATHS.commands,
      identity,
      clientId,
      body: HISTORY_STATUS_BODY,
    });
    return reply.status === 404 ? undefined : ((await reply.json()) as BrowserHistoryResultV1);
  };
}

async function conversationsRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  commandsConversation: ReturnType<typeof parseConversationCommandsPathV1>,
): Promise<Response> {
  const { boundPort, readHelm, options, turnSenders } = core;
  const { pathname, request, holdAdmittedView, admittedUserId } = rq;
  const { client, clientId } = page;
  const { readProgramCaller, programReach } = programRouteReach(core, rq);
  const helm = await boundPort(readHelm);
  if (helm === undefined) return text("project-helm-unavailable", 404);
  if (client === undefined) return text("project-client-refused", 403);
  const viewer = await readProgramCaller();
  if (viewer instanceof Response) return viewer;
  // The client may have ended (its grace, a reset) while the port or the caller was read: Helm
  // already released it, so it is not reached again. The events stream opens with no await after
  // this check; the other routes read their body first, and a Helm client without a stream
  // retires on its own.
  if (core.clients.get(clientId!) !== client) return text("project-client-refused", 403);
  // From here this document's carrier events and reports may reach Helm.
  core.helmReached(clientId!, helm);
  const reached = viewer === null ? helm : conversationsReachedBy(helm, viewer);
  const authorTier = viewer === null || viewer.tier === "author";
  const mutate: Mutate = (operation) =>
    options.mutations === undefined ? operation() : options.mutations.shared(operation);
  if (pathname === CONVERSATION_PATHS_V1.events) {
    return handleConversationEvents(
      request,
      reached,
      clientId!,
      authorTier ? historyStatus(core, rq, clientId!) : undefined,
      core.listen,
      // An author's view shows every chat and a no-role account's filters to their own, so a role change
      // across that line ends it and the reconnect opens the view the new role gets.
      () => holdAdmittedView?.(viewer?.tier),
    );
  }
  if (pathname === CONVERSATION_PATHS_V1.subscriptions)
    return handleConversationSubscriptions(request, reached, clientId!);
  if (pathname === CONVERSATION_PATHS_V1.collection) {
    return handleConversationCollection(
      request,
      reached,
      clientId!,
      mutate,
      viewer === null
        ? undefined
        : async (asked) => {
            if (asked.kind !== "program")
              return authorTier
                ? undefined
                : options.auth!.routeGate.routeRefusal("author", { role: null });
            const writes = await programReach.write(asked.programId);
            if (writes instanceof Response) return writes;
            if (writes) return undefined;
            // An unknown ID reads as a project one, so only a program that exists may read
            // differently: another user's stays exactly what a truly absent one answers.
            // FILE (COMMENT, security-finding-triage): chokepoint this branch. Only an unknown ID opens
            // the store, so latency can tell it from another user's program; the caller must already
            // hold that private ID.
            const reads = await programReach.read(asked.programId);
            if (reads instanceof Response) return reads;
            const readable =
              reads && (await core.author.program("exists", asked.programId).catch(() => false));
            return conversationReply(
              ownConversationCreateReplyV1({
                ok: false,
                error: readable
                  ? projectProgramUnwritableDiagnostic
                  : absentProgramDiagnostic(asked.programId),
              }),
              readable ? 403 : 200,
            );
          },
    );
  }
  // Who last sent to an author-tier chat: a demotion ends that, never a chat of their own.
  const senderId =
    authorTier && (helm.conversationOwner?.(commandsConversation!) ?? null) === null
      ? admittedUserId
      : undefined;
  return handleConversationCommands(
    request,
    reached,
    clientId!,
    commandsConversation!,
    mutate,
    senderId === undefined
      ? undefined
      : () =>
          void turnSenders.set(commandsConversation!, {
            userId: senderId,
            clientId: clientId!,
          }),
  );
}

/**
 * `GET /__karst/conversations/<id>/images/<timestamp>/<index>` and `/files/<attachment id>`: one
 * attachment as sent, read from the conversation's session file through the same guards and reach
 * as the conversation routes. A hidden row reads as an unknown conversation; both, and an absent
 * attachment, are 404 (a live conversation's newest message may not be written yet: the panel
 * retries). Stored bytes are never served as a page: an image only as PNG or JPEG, a file only as
 * a `text/plain` download, both `nosniff` and `private, no-store`.
 */
async function attachmentRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  asked: Exclude<ReturnType<typeof parseConversationAttachmentPathV1>, "invalid" | null>,
): Promise<Response> {
  const { boundPort, readHelm } = core;
  const { request, url } = rq;
  const { readProgramCaller } = programRouteReach(core, rq);
  const helm = await boundPort(readHelm);
  if (helm?.readAttachment === undefined) return text("project-helm-unavailable", 404);
  if (page.client === undefined) return text("project-client-refused", 403);
  if (request.method !== "GET") return text("helm-attachment-refused", 405);
  if (url.search !== "") return text("helm-attachment-refused", 400);
  const viewer = await readProgramCaller();
  if (viewer instanceof Response) return viewer;
  const reached = viewer === null ? helm : conversationsReachedBy(helm, viewer);
  const { request: wanted } = asked;
  let read;
  try {
    read = await reached.readAttachment!(
      asked.conversationId,
      wanted.kind === "image" ? wanted : { kind: "file", id: wanted.attachmentId },
    );
  } catch {
    // The error names the session file's path; the route's caller may not be the author, and
    // the gateway has no log to keep it in.
    return conversationRefusal(projectRuntimeFailed("helm-session", "attachment read failed"), 500);
  }
  if (read.kind === "refused") return conversationRefusal(read.diagnostic, 409);
  const headers = new Headers({
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  });
  if (wanted.kind === "image" && read.kind === "image") {
    headers.set("content-type", read.mimeType);
    return new Response(new Uint8Array(Buffer.from(read.data, "base64")), { headers });
  }
  if (wanted.kind === "file" && read.kind === "file") {
    headers.set("content-type", "text/plain; charset=utf-8");
    headers.set(
      "content-disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(read.name).replace(/['()*]/gu, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    );
    return new Response(read.text, { headers });
  }
  return text("helm-attachment-not-found", 404);
}

async function settingsRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { boundPort, readHelm, options } = core;
  const { pathname, holdAdmittedView, request, url } = rq;
  const { client, clientId } = page;
  const helm = await boundPort(readHelm);
  const management = helm as (ProjectHelmPort & Partial<ProjectHelmManagementPort>) | undefined;
  if (
    management?.settingsSnapshot === undefined ||
    management.settingsLaunch === undefined ||
    management.settingsCommand === undefined ||
    management.settingsLoginEvent === undefined ||
    management.settingsLoginAnswer === undefined
  ) {
    return text("project-helm-settings-unavailable", 404);
  }
  if (client === undefined) return text("project-client-refused", 403);
  // The only long read here: aborting it cancels the model login it waits on.
  const liveView = pathname === SETTINGS_LOGIN_PATH ? holdAdmittedView?.() : undefined;
  try {
    return await handleHelmSettings(
      request,
      url,
      pathname,
      clientId!,
      management as ProjectHelmManagementPort,
      options.auth,
      liveView === undefined ? request.signal : AbortSignal.any([request.signal, liveView.signal]),
    );
  } finally {
    liveView?.release();
  }
}
