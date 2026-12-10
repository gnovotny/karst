// The browser side of the conversation transport, framework-free.
//
// One `ConversationsChannel` per page reads `GET /__karst/conversations/events`: a single stream
// carries every conversation this tab subscribes to, plus project history frames. Each
// conversation's records are applied to its own `HelmState` with the shared reducer: a
// `snapshot` replaces the state, every other record is exactly one reducer input. Subscriptions are
// reference-counted per conversation id. Each events request names the tab's complete subscription
// set in its cursors header; changes while the stream is open are posted to the subscriptions
// route, one request at a time. Commands go to
// `POST /__karst/conversations/<id>/commands`; a message's attachments are read back as bytes
// from `GET /__karst/conversations/<id>/images/<timestamp>/<index>` and `.../files/<id>`
// (`attachment`). The Solid-facing `HelmBinding` is
// a thin adapter over this channel (`./use-helm`), so the embedded panel, the standalone
// panel and application code share one stream.

import {
  parseBrowserHistoryEventV1,
  type BrowserHistoryStatusV1,
} from "@karst/authoring-surface/project-history-browser";

import {
  CONVERSATION_CURSORS_HEADER,
  CONVERSATION_LIST_MAX,
  CONVERSATION_PATHS_V1,
  conversationCommandsPathV1,
  formatHelmEventIdV1,
  formatConversationCursorsV1,
  ownHelmCommandResponseV1,
  ownHelmConversationRecordV1,
  ownHelmConversationUnavailableV1,
  ownHelmSessionListV1,
  ownConversationCreateReplyV1,
  ownConversationIdV1,
  ownConversationSubscriptionsReplyV1,
  ownHelmDiagnosticV1,
  type HelmCommandResponseV1,
  type HelmCommandType,
  type HelmCommandV1,
  type HelmConversationRecordV1,
  type HelmConversationUnavailableV1,
  type HelmCursorV1,
  type HelmDiagnosticV1,
  type HelmSessionListV1,
  type ConversationCreateReplyV1,
  type ConversationCreateRequestV1,
  type ConversationSubscriptionsReplyV1,
  type ConversationSubscriptionsRequestV1,
} from "./protocol";
import { createAppExecutor } from "./app-executor";
import {
  HELM_PAGE_CHANNEL,
  PAGE_PORT,
  PAGE_STREAM_FETCH,
  type PagePort,
  type PageStreamFetch,
} from "./page-channel";
import { helmInputOfSseRecord, reduceHelm, type HelmState, type HelmStateInput } from "./state";
import { readHelmSse } from "./sse";
import { announceKarstKeysChanged } from "./settings-events";

/** The gateway's client-id header (`PROJECT_BROWSER_CLIENT_HEADER` in the browser shell). */
export const HELM_CLIENT_HEADER = "x-karst-project-client";
/** The page attribute on `<html>` that carries the project client id once the shell consumed its bootstrap. */
export const HELM_CLIENT_ATTRIBUTE = "data-project-client";
/** One SSE event's bound. A snapshot carries the whole transcript, so the bound is generous. */
export const HELM_SSE_MAX_EVENT_CHARS = 32 * 1024 * 1024;
/** Three intervals of the service's 15 s heartbeat without a byte. */
export const HELM_SSE_IDLE_TIMEOUT_MS = 45_000;
/** A subscriptions request that has not answered by then counts as failed, so later changes are not held behind it. */
export const HELM_SUBSCRIPTION_TIMEOUT_MS = 15_000;

const CLIENT_ID = /^[\x21-\x7e]{1,128}$/;
/**
 * A response is parsed whole up to this bound. A refusal carries a diagnostic message of up to
 * `HELM_MESSAGE_MAX_CHARS` plus params, and `get_messages` data can carry the whole
 * transcript, so the bound is the snapshot's.
 */
const RESPONSE_MAX_CHARS = HELM_SSE_MAX_EVENT_CHARS;
/** Only the undecodable body quoted in a transport failure is shortened. */
const RESPONSE_DISPLAY_MAX_CHARS = 512;
/** Commands that the service checks against the conversation context the browser last saw. */
const CONTEXT_SENSITIVE: ReadonlySet<HelmCommandType> = new Set([
  "prompt",
  "steer",
  "follow_up",
  "fork",
  "navigate_tree",
  "set_session_name",
  "source_list",
  "classifier_answer",
  "retry",
]);

/**
 * `idle`: not started. `connecting`: a request is in flight. `open`: the stream is delivering.
 * `retrying`: waiting to reconnect after a failure (`linkFailure` says why), which after a signed-out
 * refusal lasts until `resume`. `closed`: stopped.
 */
export type HelmLink = "idle" | "connecting" | "open" | "retrying" | "closed";

/** What a failure is about: a conversation command, or a collection or subscription request. */
export type HelmRequestName = HelmCommandType | "create" | "list" | "subscribe";

/** Why a request did not succeed. `diagnostic` and `pi` come from the service; `transport` does not. */
export type HelmCommandFailure =
  | {
      readonly kind: "diagnostic";
      readonly requestId: string | null;
      readonly command: HelmRequestName;
      readonly diagnostic: HelmDiagnosticV1;
    }
  | {
      readonly kind: "pi";
      readonly requestId: string | null;
      readonly command: HelmCommandType;
      readonly error: string;
    }
  | {
      readonly kind: "transport";
      readonly requestId: string | null;
      readonly command: HelmRequestName;
      readonly message: string;
    };

export type HelmCommandResult =
  | { readonly ok: true; readonly response: Extract<HelmCommandResponseV1, { ok: true }> }
  | { readonly ok: false; readonly failure: HelmCommandFailure };

export type ConversationCreateResult =
  | Extract<ConversationCreateReplyV1, { readonly ok: true }>
  | { readonly ok: false; readonly failure: HelmCommandFailure };

export type ConversationListResult =
  | { readonly ok: true; readonly list: HelmSessionListV1 }
  | { readonly ok: false; readonly failure: HelmCommandFailure };

/**
 * An attachment a conversation keeps: an image block of a user message (its Pi `timestamp` and
 * its content index, the last part of its part key), or a text file by its attachment id.
 */
export type ConversationAttachmentTarget =
  | { readonly kind: "image"; readonly timestamp: number; readonly index: number }
  | { readonly kind: "file"; readonly id: string };

/** An attachment's bytes, or why not: `notFound` for the route's 404. Never rejects. */
export type ConversationAttachmentRead =
  | { readonly ok: true; readonly blob: Blob }
  | { readonly ok: false; readonly notFound: boolean; readonly message: string };

/**
 * `/__karst/conversations/<id>/images/<timestamp>/<index>` or `/__karst/conversations/<id>/files/<id>`.
 * Throws TypeError for an invalid conversation id, a timestamp or index that is not a
 * non-negative integer, or an empty file id.
 */
export function conversationAttachmentPath(
  conversationId: string,
  target: ConversationAttachmentTarget,
): string {
  const base = `${CONVERSATION_PATHS_V1.collection}/${encodeURIComponent(ownConversationIdV1(conversationId))}`;
  if (target.kind === "file") {
    if (target.id === "") throw new TypeError("an attachment id must be non-empty");
    return `${base}/files/${encodeURIComponent(target.id)}`;
  }
  for (const value of [target.timestamp, target.index])
    if (!Number.isSafeInteger(value) || value < 0)
      throw new TypeError("an image's timestamp and index are non-negative integers");
  return `${base}/images/${String(target.timestamp)}/${String(target.index)}`;
}

/** An application chat's open request (`POST /__karst/conversations` with `kind: "app"`), less its id and kind. */
export type ConversationAppOpenRequest = Omit<
  Extract<ConversationCreateRequestV1, { readonly kind: "app" }>,
  "id" | "kind"
>;
/** A program's conversation request (`kind: "program"`), less its id. */
export type ConversationProgramOpenRequest = Omit<
  Extract<ConversationCreateRequestV1, { readonly kind: "program" }>,
  "id"
>;
/** A Helm conversation's create request (`kind: "helm"`), less its id. */
export type ConversationDevCreateRequest = Omit<
  Extract<ConversationCreateRequestV1, { readonly kind: "helm" }>,
  "id"
>;

export interface ConversationsLinkView {
  readonly link: HelmLink;
  /** The latest stream failure; cleared when a record is applied. */
  readonly linkFailure: string | null;
}

/** One reference to a subscribed conversation. */
export interface ConversationView {
  readonly conversationId: string;
  /** Null until the first snapshot arrives. */
  state(): HelmState | null;
  /** The cursor of the last applied record. */
  cursor(): HelmCursorV1 | null;
  /** Why the conversation is not being delivered (a refused subscription, a broken sequence); null otherwise. */
  failure(): HelmCommandFailure | null;
  /**
   * The service refused the conversation as gone (`session-not-found`: the id names no conversation
   * in the project), in an unavailable frame or a subscribe reply; it is not requested again. Any
   * other `failure` is a transient one, requested again after backoff.
   */
  refused(): boolean;
  /**
   * Runs after every change of this conversation, with `streamed` true when the change applied a
   * streamed delta (`isStreamedDelta`): a view may draw those once per animation frame. Returns
   * the unsubscribe.
   */
  onChange(listener: (streamed: boolean) => void): () => void;
  /** Drops this reference. The last release unsubscribes the conversation. Idempotent. */
  release(): void;
}

export interface ConversationsChannel {
  /** Starts the event stream. Idempotent; a no-op after `close`. */
  connect(): void;
  /** Stops the event stream and any pending reconnect. Requests still work. */
  close(): void;
  /** The page learned its cookie holds a user: a stream stopped by a signed-out refusal asks again. */
  resume(): void;
  link(): ConversationsLinkView;
  /** Listeners run after every link change. Returns the unsubscribe. */
  onLink(listener: (view: ConversationsLinkView) => void): () => void;
  /** Reference-counted per id: the first reference subscribes, the last release unsubscribes. */
  subscribe(conversationId: string): ConversationView;
  /**
   * Unsubscribes this tab from `conversationId` unless a view holds it. A create pre-subscribes
   * the requesting tab; a caller that does not follow the result releases that subscription here.
   */
  forget(conversationId: string): void;
  /** Posts one command to the conversation under a fresh request id. Never rejects. */
  command(conversationId: string, command: HelmCommandV1): Promise<HelmCommandResult>;
  /**
   * Without `request` or with a helm request, creates a Helm conversation and resolves once
   * its child has started.
   * With an application request, opens or creates that application chat without starting Pi. With
   * a program request, returns that program's conversation, minted without starting Pi when it has
   * none. Never rejects.
   */
  create(
    request?:
      | ConversationDevCreateRequest
      | ConversationAppOpenRequest
      | ConversationProgramOpenRequest,
  ): Promise<ConversationCreateResult>;
  /**
   * Reads one attachment `conversationId` keeps, as bytes (the commands helper is JSON text only).
   * An image answers PNG or JPEG only; `signal` aborts the request. Never rejects.
   */
  attachment(
    conversationId: string,
    target: ConversationAttachmentTarget,
    signal?: AbortSignal,
  ): Promise<ConversationAttachmentRead>;
  /** The project's conversation catalogue; `kind: "app"` lists application chats only. Never rejects. */
  list(options?: { readonly kind?: "app" }): Promise<ConversationListResult>;
  /**
   * History status frames (`event: history`, no id) carried on the same stream. A new listener
   * receives the latest status at once when one has arrived. Returns the unsubscribe.
   */
  subscribeHistory(listener: (status: BrowserHistoryStatusV1) => void): () => void;
}

export interface ConversationsChannelOptions {
  readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
  /** Read before every request; `null` means the page has no client id yet. */
  readonly clientId: () => string | null;
  /**
   * Backoff for reconnects and for re-requesting a conversation's snapshot: starts at `initialMs`,
   * doubles per failure up to `maxMs`.
   */
  readonly retry?: { readonly initialMs: number; readonly maxMs: number };
  readonly maxEventChars?: number;
  /**
   * Silence after which the event stream counts as dead and reconnects. Defaults to
   * `HELM_SSE_IDLE_TIMEOUT_MS`.
   */
  readonly idleTimeoutMs?: number;
  /** Bound on one subscriptions request. Defaults to `HELM_SUBSCRIPTION_TIMEOUT_MS`. */
  readonly subscriptionTimeoutMs?: number;
  readonly requestId?: () => string;
  /**
   * Runs after every change of any conversation this channel is subscribed to, before the
   * conversation's own listeners, with its state (null until the first snapshot). The page's app
   * executor follows open app requests here, whichever views exist.
   */
  readonly onConversation?: (conversationId: string, state: HelmState | null) => void;
  /** Runs when the set of subscribed conversations changes, with how many it holds. */
  readonly onSubscriptions?: (count: number) => void;
}

/** A stream that violated the frame protocol; every conversation resumes from a fresh snapshot. */
class StreamProtocolError extends TypeError {}

/** 401 KST_SIGN_IN_REQUIRED on the events route: asking again answers the same until a user holds the cookie. */
class SignedOutRefusal extends Error {}

function isSignedOutRefusal(status: number, body: string): boolean {
  if (status !== 401) return false;
  try {
    return (
      (JSON.parse(body) as { readonly code?: unknown } | null)?.code === "KST_SIGN_IN_REQUIRED"
    );
  } catch {
    return false;
  }
}

/** The service says the id names no conversation in the project: a refusal no retry changes. */
function isGone(diagnostic: HelmDiagnosticV1): boolean {
  return (
    diagnostic.code === "KST_HELM_COMMAND_REFUSED" &&
    diagnostic.repair.params["reason"] === "session-not-found"
  );
}

interface Entry {
  readonly conversationId: string;
  refs: number;
  state: HelmState | null;
  cursor: HelmCursorV1 | null;
  failure: HelmCommandFailure | null;
  /** `failure` says the conversation is gone (`isGone`). */
  refused: boolean;
  readonly listeners: Set<(streamed: boolean) => void>;
  /** A subscribe (fresh snapshot) must be posted once the stream is open. */
  pending: boolean;
  /** The service may hold this id: an events request or a posted subscribe named it. */
  remote: boolean;
  /** Wait before the next snapshot request; reset when a snapshot applies. */
  retryDelay: number;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
}

/** One subscriptions request: a single subscribe, or a batch of unsubscribes. */
type SubscriptionsChange =
  | { readonly kind: "subscribe"; readonly conversationId: string; readonly entry: Entry }
  | { readonly kind: "unsubscribe"; readonly ids: readonly string[] };

let requestCounter = 0;

function defaultRequestId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  requestCounter += 1;
  return random ?? `r${Date.now().toString(36)}-${String(requestCounter)}`;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return "unprintable error";
  }
}

/**
 * Why the attachment route refused, shown in Retry's error: a coded refusal's message, else "not
 * found" for a 404 and "HTTP <status>" otherwise (a body that is no diagnostic is not shown).
 */
function refusedAttachment(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as unknown;
    if (typeof parsed === "object" && parsed !== null && "error" in parsed)
      return ownHelmDiagnosticV1(parsed.error).message;
  } catch {
    // Not a coded refusal.
  }
  return status === 404 ? "not found" : `HTTP ${String(status)}`;
}

async function responseText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

/**
 * A streamed delta: a reply's text, thinking or tool call growing (`message_update` with a
 * `*_delta` event) or a running tool's partial result (`tool_execution_update`). The replay
 * delivers hundreds a second; every other record changes what a reader acts on.
 */
export function isStreamedDelta(input: HelmStateInput): boolean {
  if (input.kind !== "pi") return false;
  const event = input.event;
  return (
    event.type === "tool_execution_update" ||
    (event.type === "message_update" && event.assistantMessageEvent.type.endsWith("_delta"))
  );
}

function deliver<T>(listeners: Iterable<(value: T) => void>, value: T): void {
  for (const listener of [...listeners]) {
    try {
      listener(value);
    } catch {
      // One subscriber cannot stop delivery to the others.
    }
  }
}

export function createConversationsChannel(
  options: ConversationsChannelOptions,
): ConversationsChannel {
  const retry = options.retry ?? { initialMs: 500, maxMs: 15_000 };
  const maxEventChars = options.maxEventChars ?? HELM_SSE_MAX_EVENT_CHARS;
  const idleTimeoutMs = options.idleTimeoutMs ?? HELM_SSE_IDLE_TIMEOUT_MS;
  const subscriptionTimeoutMs = options.subscriptionTimeoutMs ?? HELM_SUBSCRIPTION_TIMEOUT_MS;
  const requestId = options.requestId ?? defaultRequestId;
  const entries = new Map<string, Entry>();
  const linkListeners = new Set<(view: ConversationsLinkView) => void>();
  const historyListeners = new Set<(status: BrowserHistoryStatusV1) => void>();
  let historyStatus: BrowserHistoryStatusV1 | undefined;
  let linkView: ConversationsLinkView = Object.freeze({ link: "idle", linkFailure: null });
  let started = false;
  let closed = false;
  /** Bytes read on any stream; a reconnect after progress starts its backoff over. */
  let progress = 0;
  let abort: AbortController | undefined;
  let wake: (() => void) | undefined;
  /** Waiting on `resume` alone: no timer runs. */
  let parked = false;
  /** Counts `resume` calls; a refusal to a request sent before the latest one says nothing of now. */
  let resumes = 0;
  // Subscriptions requests are posted only while a stream is open: every events request already
  // carries the complete set. They go one at a time so the service applies them in order.
  let streamOpen = false;
  /** Counts events requests; a subscriptions reply sent before the latest one was superseded by its header. */
  let generation = 0;
  /** Ids the service may hold that no view holds. */
  const stale = new Set<string>();
  let sending = false;
  let flushQueued = false;

  const setLink = (changes: Partial<ConversationsLinkView>): void => {
    linkView = Object.freeze({ ...linkView, ...changes });
    deliver(linkListeners, linkView);
  };

  const changed = (entry: Entry, streamed = false): void => {
    try {
      options.onConversation?.(entry.conversationId, entry.state);
    } catch {
      // The observer cannot stop delivery to the conversation's listeners.
    }
    for (const listener of [...entry.listeners]) {
      try {
        listener(streamed);
      } catch {
        // One subscriber cannot stop delivery to the others.
      }
    }
  };

  const validClientId = (): string | null => {
    const clientId = options.clientId();
    return clientId !== null && CLIENT_ID.test(clientId) ? clientId : null;
  };

  /** One request whose reply is JSON; transport failures are values. With `timeoutMs`, a late reply is one. */
  const exchange = async (
    path: string,
    init: RequestInit,
    name: HelmRequestName,
    id: string | null,
    timeoutMs?: number,
  ): Promise<
    | { readonly ok: true; readonly status: number; readonly text: string }
    | { readonly ok: false; readonly failure: HelmCommandFailure }
  > => {
    const transport = (message: string) => ({
      ok: false as const,
      failure: { kind: "transport" as const, requestId: id, command: name, message },
    });
    const clientId = validClientId();
    if (clientId === null) return transport("the page carries no project client id");
    const controller = timeoutMs === undefined ? undefined : new AbortController();
    const timer =
      controller === undefined ? undefined : setTimeout(() => controller.abort(), timeoutMs);
    const timedOut = () =>
      transport(`${name} request did not answer within ${String(timeoutMs)} ms`);
    let response: Response;
    let text: string;
    try {
      try {
        response = await options.fetch(path, {
          ...init,
          headers: {
            ...(init.body === undefined ? {} : { "content-type": "application/json" }),
            [HELM_CLIENT_HEADER]: clientId,
          },
          cache: "no-store",
          ...(controller === undefined ? {} : { signal: controller.signal }),
        });
      } catch (error) {
        return controller?.signal.aborted
          ? timedOut()
          : transport(`${name} request not sent: ${messageOf(error)}`);
      }
      text = await responseText(response);
      if (controller?.signal.aborted) return timedOut();
    } finally {
      clearTimeout(timer);
    }
    if (text.length > RESPONSE_MAX_CHARS) {
      return transport(
        `${name} response exceeds ${String(RESPONSE_MAX_CHARS)} characters: HTTP ${String(response.status)}`,
      );
    }
    return { ok: true, status: response.status, text };
  };

  const undecodable = (
    name: HelmRequestName,
    id: string | null,
    status: number,
    text: string,
  ): { readonly ok: false; readonly failure: HelmCommandFailure } => {
    const shown = text.slice(0, RESPONSE_DISPLAY_MAX_CHARS);
    return {
      ok: false,
      failure: {
        kind: "transport",
        requestId: id,
        command: name,
        message: `${name} refused: HTTP ${String(status)}${shown === "" ? "" : ` ${shown}`}`,
      },
    };
  };

  const scheduleFlush = (): void => {
    if (flushQueued) return;
    flushQueued = true;
    // Deferred so changes made in one task (release then subscribe) are seen together.
    queueMicrotask(() => {
      flushQueued = false;
      void flush();
    });
  };

  /** The next subscriptions request: queued unsubscribes first (batched), then one subscribe. */
  const nextChange = (): SubscriptionsChange | undefined => {
    if (stale.size > 0) {
      const ids = [...stale].slice(0, CONVERSATION_LIST_MAX);
      for (const id of ids) stale.delete(id);
      return { kind: "unsubscribe", ids };
    }
    for (const [conversationId, entry] of entries) {
      if (!entry.pending) continue;
      entry.pending = false;
      entry.remote = true;
      return { kind: "subscribe", conversationId, entry };
    }
    return undefined;
  };

  /**
   * Requests the conversation's snapshot again after its backoff: the failure stays visible and
   * records are not applied until a snapshot arrives. A conversation refused as gone is final.
   */
  const awaitSnapshot = (
    conversationId: string,
    entry: Entry,
    failure: HelmCommandFailure,
  ): void => {
    entry.cursor = null;
    entry.failure = failure;
    entry.refused = failure.kind === "diagnostic" && isGone(failure.diagnostic);
    clearTimeout(entry.retryTimer);
    entry.retryTimer = undefined;
    if (entry.refused) {
      entry.pending = false;
      changed(entry);
      return;
    }
    const delay = entry.retryDelay;
    entry.retryDelay = Math.min(delay * 2, retry.maxMs);
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = undefined;
      // Released, or a snapshot arrived (a late reply to a request that counted as failed).
      if (entries.get(conversationId) !== entry || entry.cursor !== null) return;
      entry.pending = true;
      scheduleFlush();
    }, delay);
    changed(entry);
  };

  /** A conversation whose sequence broke resumes from a fresh snapshot on the open stream. */
  const resync = (conversationId: string, entry: Entry, message: string): void => {
    awaitSnapshot(conversationId, entry, {
      kind: "transport",
      requestId: null,
      command: "subscribe",
      message,
    });
  };

  /** Sends one change; the refusal or transport failure, or null when the service accepted it. */
  const send = async (change: SubscriptionsChange): Promise<HelmCommandFailure | null> => {
    // Batching subscribes would make a refusal (one diagnostic per reply) ambiguous, so each is
    // posted alone. Unsubscribes do not fail per id and are batched.
    const body: ConversationSubscriptionsRequestV1 =
      change.kind === "subscribe"
        ? { subscribe: [{ conversationId: change.conversationId }] }
        : { unsubscribe: change.ids };
    const reply = await exchange(
      CONVERSATION_PATHS_V1.subscriptions,
      { method: "POST", body: JSON.stringify(body) },
      "subscribe",
      null,
      subscriptionTimeoutMs,
    );
    if (!reply.ok) return reply.failure;
    let decoded: ConversationSubscriptionsReplyV1;
    try {
      decoded = ownConversationSubscriptionsReplyV1(JSON.parse(reply.text) as unknown);
    } catch {
      return undecodable("subscribe", null, reply.status, reply.text).failure;
    }
    if (!decoded.ok)
      return {
        kind: "diagnostic",
        requestId: null,
        command: "subscribe",
        diagnostic: decoded.error,
      };
    // The reply names the service's whole set: drop what no view holds, including ids a failed
    // unsubscribe left behind.
    for (const id of decoded.subscriptions) if (!entries.has(id)) stale.add(id);
    return null;
  };

  const post = async (change: SubscriptionsChange): Promise<void> => {
    const sentIn = generation;
    let failure: HelmCommandFailure | null;
    try {
      failure = await send(change);
    } catch (error) {
      failure = {
        kind: "transport",
        requestId: null,
        command: "subscribe",
        message: `subscribe request failed: ${messageOf(error)}`,
      };
    }
    // A failed unsubscribe is reconciled by a later reply or the next events request.
    if (change.kind === "unsubscribe" || failure === null) return;
    const { conversationId, entry } = change;
    // A newer events request named the id; a released entry ignores the reply; a snapshot that
    // arrived anyway shows the subscription took effect.
    if (sentIn !== generation || entries.get(conversationId) !== entry || entry.cursor !== null)
      return;
    awaitSnapshot(conversationId, entry, failure);
  };

  /** Posts queued changes one at a time while a stream is open. A throwing step cannot wedge it. */
  const flush = async (): Promise<void> => {
    if (sending) return;
    sending = true;
    try {
      while (streamOpen) {
        const change = nextChange();
        if (change === undefined) break;
        try {
          await post(change);
        } catch {
          // `post` turns request failures into values; nothing it calls may stop later changes.
        }
      }
    } finally {
      sending = false;
    }
  };

  const applyHistory = (data: string): void => {
    let status: BrowserHistoryStatusV1;
    try {
      status = parseBrowserHistoryEventV1(JSON.parse(data) as unknown).status;
    } catch (error) {
      throw new StreamProtocolError(`history status frame is invalid: ${messageOf(error)}`);
    }
    historyStatus = status;
    deliver(historyListeners, status);
  };

  /**
   * The service cannot serve a conversation the events request named and dropped it from the set:
   * `session-not-found` is final, a system fault (an unreadable session file) is requested again.
   */
  const applyUnavailable = (data: string): void => {
    let frame: HelmConversationUnavailableV1;
    try {
      frame = ownHelmConversationUnavailableV1(JSON.parse(data) as unknown);
    } catch (error) {
      throw new StreamProtocolError(`unavailable frame is invalid: ${messageOf(error)}`);
    }
    const entry = entries.get(frame.conversationId);
    if (entry === undefined) return;
    entry.remote = false;
    awaitSnapshot(frame.conversationId, entry, {
      kind: "diagnostic",
      requestId: null,
      command: "subscribe",
      diagnostic: frame.error,
    });
  };

  const apply = (frame: {
    readonly id: string | null;
    readonly event: string | null;
    readonly data: string;
  }): void => {
    // History status shares the stream but no conversation sequence: no id, no reducer input.
    if (frame.event === "history" && frame.id === null) {
      applyHistory(frame.data);
      return;
    }
    if (frame.event === "unavailable" && frame.id === null) {
      applyUnavailable(frame.data);
      return;
    }
    let record: HelmConversationRecordV1;
    try {
      record = ownHelmConversationRecordV1(JSON.parse(frame.data) as unknown);
    } catch (error) {
      for (const entry of entries.values()) entry.cursor = null;
      throw new StreamProtocolError(`conversation record is invalid: ${messageOf(error)}`);
    }
    const entry = entries.get(record.conversationId);
    // A record for a released conversation, delivered before the service saw the release.
    if (entry === undefined) return;
    if (linkView.linkFailure !== null) setLink({ linkFailure: null });
    if (frame.event !== record.kind || frame.id !== formatHelmEventIdV1(record)) {
      resync(
        record.conversationId,
        entry,
        "conversation record does not match its SSE id or event",
      );
      return;
    }
    const cursor = { incarnation: record.incarnation, seq: record.seq };
    const input = helmInputOfSseRecord(record);
    if (input === null) {
      if (record.kind !== "snapshot") return;
      const session = record.state.session;
      if (session !== null && session.id !== record.conversationId) {
        resync(
          record.conversationId,
          entry,
          `snapshot for conversation ${record.conversationId} holds session ${session.id}`,
        );
        return;
      }
      clearTimeout(entry.retryTimer);
      entry.retryTimer = undefined;
      entry.retryDelay = retry.initialMs;
      entry.state = record.state;
      entry.cursor = cursor;
      entry.failure = null;
      entry.refused = false;
      changed(entry);
      return;
    }
    const held = entry.cursor;
    // Without a cursor the conversation waits for the snapshot its subscription requested.
    if (held === null || entry.state === null) return;
    // After a snapshot every record follows the one before it exactly; a repeated seq is a
    // protocol error like a gap.
    if (held.incarnation !== record.incarnation || record.seq !== held.seq + 1) {
      const relation =
        held.incarnation === record.incarnation && record.seq <= held.seq
          ? "repeats"
          : "does not follow";
      resync(
        record.conversationId,
        entry,
        `conversation record ${formatHelmEventIdV1(record)} ${relation} ${formatHelmEventIdV1(held)}`,
      );
      return;
    }
    entry.state = reduceHelm(entry.state, input);
    entry.cursor = cursor;
    entry.failure = null;
    changed(entry, isStreamedDelta(input));
    if (
      input.kind === "action" &&
      input.action.type === "karst-key-switch" &&
      input.action.phase === "switched"
    )
      announceKarstKeysChanged();
  };

  const readOnce = async (clientId: string): Promise<void> => {
    const controller = new AbortController();
    abort = controller;
    const headers: Record<string, string> = {
      accept: "text/event-stream",
      [HELM_CLIENT_HEADER]: clientId,
    };
    // The header is the complete set: the service replaces this tab's subscriptions with it, so
    // queued subscribes, retries and unsubscribes are all settled by this request.
    generation += 1;
    stale.clear();
    const cursors = new Map<string, HelmCursorV1 | null>();
    for (const [id, entry] of entries) {
      cursors.set(id, entry.cursor);
      entry.pending = false;
      entry.remote = true;
      clearTimeout(entry.retryTimer);
      entry.retryTimer = undefined;
    }
    if (cursors.size > 0)
      headers[CONVERSATION_CURSORS_HEADER] = formatConversationCursorsV1(cursors);
    // The page's stream fetch, read per request: the shell may install it after the channel starts.
    const send =
      (globalThis as { [PAGE_STREAM_FETCH]?: PageStreamFetch })[PAGE_STREAM_FETCH] ?? options.fetch;
    const response = await send(CONVERSATION_PATHS_V1.events, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: controller.signal,
    });
    const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!response.ok || type !== "text/event-stream" || response.body === null) {
      const body = await responseText(response);
      const detail = body.slice(0, RESPONSE_DISPLAY_MAX_CHARS);
      const message = `conversation events refused: HTTP ${String(response.status)}${detail === "" ? "" : ` ${detail}`}`;
      throw isSignedOutRefusal(response.status, body)
        ? new SignedOutRefusal(message)
        : new Error(message);
    }
    setLink({ link: "open" });
    streamOpen = true;
    // Changes made while the events request was in flight were not in its header.
    scheduleFlush();
    try {
      // A read's frames are applied in one task: a page that falls behind a fast stream reads
      // several deltas at once and renders them in one reactive flush, not one flush per delta.
      for await (const frames of readHelmSse(response.body, maxEventChars, idleTimeoutMs, () => {
        progress += 1;
      }))
        for (const frame of frames) {
          if (closed) return;
          apply(frame);
        }
    } finally {
      streamOpen = false;
      // A failed or silent stream releases its connection before the reconnect opens another.
      controller.abort();
    }
    throw new Error("conversation event stream ended");
  };

  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        wake = undefined;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      };
    });

  const park = (): Promise<void> =>
    new Promise((resolve) => {
      parked = true;
      wake = () => {
        parked = false;
        wake = undefined;
        resolve();
      };
    });

  const run = async (): Promise<void> => {
    let delay = retry.initialMs;
    while (!closed) {
      const clientId = validClientId();
      const progressBefore = progress;
      const resumesBefore = resumes;
      let signedOut = false;
      if (clientId === null) {
        setLink({ link: "retrying", linkFailure: "the page carries no project client id" });
      } else {
        setLink({ link: "connecting" });
        try {
          await readOnce(clientId);
        } catch (error) {
          if (closed) break;
          setLink({ link: "retrying", linkFailure: messageOf(error) });
          signedOut = error instanceof SignedOutRefusal;
        } finally {
          abort = undefined;
        }
        if (progress !== progressBefore) delay = retry.initialMs;
      }
      if (closed) break;
      if (signedOut && resumes === resumesBefore) {
        await park();
        delay = retry.initialMs;
        continue;
      }
      await pause(delay);
      delay = Math.min(delay * 2, retry.maxMs);
    }
    setLink({ link: "closed" });
  };

  const command = async (
    conversationId: string,
    command: HelmCommandV1,
  ): Promise<HelmCommandResult> => {
    const id = requestId();
    let path: string;
    try {
      path = conversationCommandsPathV1(conversationId);
    } catch (error) {
      return {
        ok: false,
        failure: {
          kind: "transport",
          requestId: id,
          command: command.type,
          message: messageOf(error),
        },
      };
    }
    // Capture this conversation's context before the request starts. A transition seen while the
    // fetch is in flight must not relabel work admitted under the previous context.
    const token = CONTEXT_SENSITIVE.has(command.type)
      ? (entries.get(conversationId)?.state?.contextToken ?? null)
      : null;
    const reply = await exchange(
      path,
      {
        method: "POST",
        body: JSON.stringify({
          id,
          command,
          ...(token === null ? {} : { expectedContextToken: token }),
        }),
      },
      command.type,
      id,
    );
    if (!reply.ok) return reply;
    let decoded: HelmCommandResponseV1;
    try {
      decoded = ownHelmCommandResponseV1(JSON.parse(reply.text) as unknown);
    } catch {
      return undecodable(command.type, id, reply.status, reply.text);
    }
    if (decoded.id !== null && decoded.id !== id) {
      return {
        ok: false,
        failure: {
          kind: "transport",
          requestId: id,
          command: command.type,
          message: "command response names another request",
        },
      };
    }
    if (decoded.ok) return { ok: true, response: decoded };
    return decoded.failure.kind === "diagnostic"
      ? {
          ok: false,
          failure: {
            kind: "diagnostic",
            requestId: decoded.id,
            command: command.type,
            diagnostic: decoded.failure.diagnostic,
          },
        }
      : {
          ok: false,
          failure: {
            kind: "pi",
            requestId: decoded.id,
            command: command.type,
            error: decoded.failure.error,
          },
        };
  };

  const create = async (
    request?:
      | ConversationDevCreateRequest
      | ConversationAppOpenRequest
      | ConversationProgramOpenRequest,
  ): Promise<ConversationCreateResult> => {
    const id = requestId();
    const body: ConversationCreateRequestV1 =
      request === undefined
        ? { id, kind: "helm" }
        : "kind" in request
          ? { ...request, id }
          : { ...request, id, kind: "app" };
    const reply = await exchange(
      CONVERSATION_PATHS_V1.collection,
      { method: "POST", body: JSON.stringify(body) },
      "create",
      id,
    );
    if (!reply.ok) return reply;
    try {
      const decoded = ownConversationCreateReplyV1(JSON.parse(reply.text) as unknown);
      return decoded.ok
        ? decoded
        : {
            ok: false,
            failure: {
              kind: "diagnostic",
              requestId: id,
              command: "create",
              diagnostic: decoded.error,
            },
          };
    } catch {
      return undecodable("create", id, reply.status, reply.text);
    }
  };

  const list = async (options?: { readonly kind?: "app" }): Promise<ConversationListResult> => {
    const path =
      options?.kind === "app"
        ? `${CONVERSATION_PATHS_V1.collection}?kind=app`
        : CONVERSATION_PATHS_V1.collection;
    const reply = await exchange(path, { method: "GET" }, "list", null);
    if (!reply.ok) return reply;
    try {
      if (reply.status !== 200) throw new TypeError("not listed");
      return { ok: true, list: ownHelmSessionListV1(JSON.parse(reply.text) as unknown) };
    } catch {
      return undecodable("list", null, reply.status, reply.text);
    }
  };

  const attachment = async (
    conversationId: string,
    target: ConversationAttachmentTarget,
    signal?: AbortSignal,
  ): Promise<ConversationAttachmentRead> => {
    const failed = (message: string, notFound = false) => ({
      ok: false as const,
      notFound,
      message,
    });
    let path: string;
    try {
      path = conversationAttachmentPath(conversationId, target);
    } catch (error) {
      return failed(messageOf(error));
    }
    const clientId = validClientId();
    if (clientId === null) return failed("the page carries no project client id");
    let response: Response;
    try {
      response = await options.fetch(path, {
        method: "GET",
        headers: { [HELM_CLIENT_HEADER]: clientId },
        cache: "no-store",
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      return failed(`attachment request not sent: ${messageOf(error)}`);
    }
    if (!response.ok)
      return failed(
        refusedAttachment(response.status, await responseText(response)),
        response.status === 404,
      );
    const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (target.kind === "image" && type !== "image/png" && type !== "image/jpeg")
      return failed(`attachment is not a PNG or JPEG image: ${type || "no content type"}`);
    try {
      return { ok: true, blob: await response.blob() };
    } catch (error) {
      return failed(`attachment not read: ${messageOf(error)}`);
    }
  };

  const subscriptionsChanged = (): void => {
    try {
      options.onSubscriptions?.(entries.size);
    } catch {
      // The observer cannot stop a subscribe or a release.
    }
  };

  const subscribe = (conversationId: string): ConversationView => {
    ownConversationIdV1(conversationId);
    let entry = entries.get(conversationId);
    if (entry === undefined) {
      entry = {
        conversationId,
        refs: 0,
        state: null,
        cursor: null,
        failure: null,
        refused: false,
        listeners: new Set(),
        pending: true,
        remote: false,
        retryDelay: retry.initialMs,
        retryTimer: undefined,
      };
      entries.set(conversationId, entry);
      // The fresh snapshot this subscribe asks for supersedes a queued unsubscribe of the id.
      stale.delete(conversationId);
      scheduleFlush();
      subscriptionsChanged();
    }
    entry.refs += 1;
    const held = entry;
    const own = new Set<(streamed: boolean) => void>();
    let released = false;
    return Object.freeze({
      conversationId,
      state: () => held.state,
      cursor: () => held.cursor,
      failure: () => held.failure,
      refused: () => held.refused,
      onChange(listener: (streamed: boolean) => void): () => void {
        const wrapped = (streamed: boolean): void => listener(streamed);
        held.listeners.add(wrapped);
        own.add(wrapped);
        return () => {
          held.listeners.delete(wrapped);
          own.delete(wrapped);
        };
      },
      release(): void {
        if (released) return;
        released = true;
        for (const listener of own) held.listeners.delete(listener);
        own.clear();
        held.refs -= 1;
        if (held.refs > 0 || entries.get(conversationId) !== held) return;
        entries.delete(conversationId);
        clearTimeout(held.retryTimer);
        held.retryTimer = undefined;
        subscriptionsChanged();
        if (!held.remote) return;
        stale.add(conversationId);
        scheduleFlush();
      },
    });
  };

  return Object.freeze({
    connect(): void {
      if (started || closed) return;
      started = true;
      void run();
    },
    close(): void {
      if (closed) return;
      closed = true;
      abort?.abort();
      wake?.();
      for (const entry of entries.values()) {
        clearTimeout(entry.retryTimer);
        entry.retryTimer = undefined;
      }
      if (!started) setLink({ link: "closed" });
    },
    resume(): void {
      resumes += 1;
      if (parked) wake?.();
    },
    link: () => linkView,
    onLink(listener: (view: ConversationsLinkView) => void): () => void {
      linkListeners.add(listener);
      return () => {
        linkListeners.delete(listener);
      };
    },
    subscribe,
    forget(conversationId: string): void {
      if (entries.has(conversationId)) return;
      // Sent with the next subscriptions change; a later subscribe of the id cancels it, and the
      // next events request names the whole set anyway.
      stale.add(conversationId);
      scheduleFlush();
    },
    command,
    create,
    attachment,
    list,
    subscribeHistory(listener: (status: BrowserHistoryStatusV1) => void): () => void {
      historyListeners.add(listener);
      if (historyStatus !== undefined) listener(historyStatus);
      return () => {
        historyListeners.delete(listener);
      };
    },
  });
}

// ---------------------------------------------------------------------------------------------
// The page channel
// ---------------------------------------------------------------------------------------------

/**
 * The project client id: from the shell bootstrap while it is still in the document, otherwise
 * from `<html data-project-client>`. `null` when the page carries neither.
 */
export function readHelmClientId(document: Document): string | null {
  const bootstrap = document.querySelector(
    "script[type='application/json'][data-project-bootstrap]",
  );
  if (bootstrap?.textContent) {
    try {
      const id = (JSON.parse(bootstrap.textContent) as { browserClientId?: unknown })
        .browserClientId;
      if (typeof id === "string" && CLIENT_ID.test(id)) return id;
    } catch {
      // Fall through to the attribute.
    }
  }
  const attribute = document.documentElement.getAttribute(HELM_CLIENT_ATTRIBUTE);
  return attribute !== null && CLIENT_ID.test(attribute) ? attribute : null;
}

/**
 * One channel per page, shared across bundles through a registered symbol: the embedded panel
 * (installed-ecosystem bundle), the standalone panel (shell asset) and application code use the
 * same stream, and a remounted application root keeps it.
 */
type PageChannelHolder = { [HELM_PAGE_CHANNEL]?: ConversationsChannel };

export function helmPageChannel(): ConversationsChannel {
  const holder = globalThis as PageChannelHolder;
  const existing = holder[HELM_PAGE_CHANNEL];
  if (existing !== undefined) return existing;
  const clientId = (): string | null =>
    typeof document === "undefined" ? null : readHelmClientId(document);
  // The document's app executor lives as long as the channel, whichever chats mount and unmount:
  // it runs the open app requests that name this document, under the channel's own client id.
  const executor = createAppExecutor({
    clientId,
    port: () => (globalThis as { [PAGE_PORT]?: PagePort })[PAGE_PORT],
    document: () => document,
    command: (conversationId, command) => channel.command(conversationId, command),
    hold: (conversationId) => {
      const view = channel.subscribe(conversationId);
      return () => view.release();
    },
  });
  const channel: ConversationsChannel = createConversationsChannel({
    fetch: (input, init) => globalThis.fetch(input, init),
    clientId,
    onConversation: (conversationId, state) => executor.observe(conversationId, state),
    onSubscriptions: (count) => executor.subscriptions(count),
  });
  holder[HELM_PAGE_CHANNEL] = channel;
  return channel;
}

/** Installs `channel` as the page channel (standalone mount, tests). Closes a replaced one. */
export function setHelmPageChannel(channel: ConversationsChannel | undefined): void {
  const holder = globalThis as PageChannelHolder;
  const previous = holder[HELM_PAGE_CHANNEL];
  if (previous !== undefined && previous !== channel) previous.close();
  if (channel === undefined) delete holder[HELM_PAGE_CHANNEL];
  else holder[HELM_PAGE_CHANNEL] = channel;
}
