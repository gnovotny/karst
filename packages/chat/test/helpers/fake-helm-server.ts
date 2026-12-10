// A fake `/__karst/conversations/*` gateway for panel and binding tests: a fetch that serves the
// events route as a controllable SSE body and records subscription, collection and command posts.
// It keeps one client's subscription set: an events request replaces it with the ids its cursors
// header names, and an ok subscriptions reply applies the request.

import {
  CONVERSATION_CURSORS_HEADER,
  CONVERSATION_PATHS_V1,
  encodeHelmConversationSseFrameV1,
  parseConversationCommandsPathV1,
  parseConversationCursorsV1,
  type HelmActionV1,
  type HelmCommandRequestV1,
  type HelmConversationFrameV1,
  type HelmConversationRecordV1,
  type HelmDiagnosticV1,
  type ConversationCreateRequestV1,
  type ConversationSubscriptionsRequestV1,
  type PiEvent,
} from "../../src/protocol";
import { initialHelmState, reduceHelm, type HelmState } from "../../src/state";

interface FakeStream {
  readonly headers: Headers;
  readonly push: (frame: HelmConversationFrameV1 | string) => void;
  /** Sends an `unavailable` frame for the id and drops it from the set, as the service does. */
  readonly unavailable: (conversationId: string, error: HelmDiagnosticV1) => void;
  readonly end: () => void;
  aborted: boolean;
}

interface FakeCommand {
  readonly conversationId: string;
  readonly headers: Headers;
  readonly request: HelmCommandRequestV1;
}

interface FakeSubscriptionRequest {
  readonly headers: Headers;
  readonly request: ConversationSubscriptionsRequestV1;
}

type FakeReply = { readonly status: number; readonly body: unknown };

export interface FakeHelmServer {
  readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
  readonly streams: FakeStream[];
  readonly commands: FakeCommand[];
  readonly subscriptions: FakeSubscriptionRequest[];
  /** Create requests (`POST /__karst/conversations`) by request id. */
  readonly creates: string[];
  /** The create request bodies, in order. */
  readonly createRequests: ConversationCreateRequestV1[];
  /** Catalogue request paths (`GET /__karst/conversations[?kind=app]`), in order. */
  readonly lists: string[];
  /** Replaces the command responder. The default answers `ok: true`. */
  reply(responder: (request: HelmCommandRequestV1, conversationId: string) => FakeReply): void;
  /**
   * Replaces the subscriptions responder. `next` is the set after applying the request; an ok
   * reply commits it. The default answers `{ ok: true, subscriptions: next }`.
   */
  replySubscriptions(
    responder: (request: ConversationSubscriptionsRequestV1, next: readonly string[]) => FakeReply,
  ): void;
  /**
   * Replaces the create responder. The default answers a fresh `created-<n>` id, and for a
   * `program` request the program's one conversation, `chat-of-<programId>`.
   */
  replyCreate(
    responder: (requestId: string, request: ConversationCreateRequestV1) => FakeReply,
  ): void;
  /** Replaces the catalogue responder. The default lists nothing. */
  replyList(responder: (path: string) => FakeReply): void;
  /** The latest stream. */
  stream(): FakeStream;
  /** The client's current subscription set, in subscription order. */
  subscribed(): string[];
}

const encoder = new TextEncoder();

function json(reply: FakeReply): Response {
  return new Response(JSON.stringify(reply.body), {
    status: reply.status,
    headers: { "content-type": "application/json" },
  });
}

export function fakeHelmServer(): FakeHelmServer {
  const streams: FakeStream[] = [];
  const commands: FakeCommand[] = [];
  const subscriptions: FakeSubscriptionRequest[] = [];
  const creates: string[] = [];
  const createRequests: ConversationCreateRequestV1[] = [];
  const lists: string[] = [];
  let responder: (request: HelmCommandRequestV1, conversationId: string) => FakeReply = (
    request,
  ) => ({
    status: 200,
    body: { id: request.id, ok: true, command: request.command.type },
  });
  let held: string[] = [];
  let subscriptionResponder = (
    _request: ConversationSubscriptionsRequestV1,
    next: readonly string[],
  ): FakeReply => ({
    status: 200,
    body: { ok: true, subscriptions: next },
  });
  let createResponder: (requestId: string, request: ConversationCreateRequestV1) => FakeReply = (
    _id,
    request,
  ) => ({
    status: 200,
    body: {
      ok: true,
      conversationId:
        request.kind === "program"
          ? `chat-of-${request.programId}`
          : `created-${String(creates.length)}`,
    },
  });
  let listResponder = (_path: string): FakeReply => ({ status: 200, body: { sessions: [] } });
  const fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (input === CONVERSATION_PATHS_V1.events) {
      const cursors = headers.get(CONVERSATION_CURSORS_HEADER);
      held = cursors === null ? [] : [...parseConversationCursorsV1(cursors).keys()];
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      const stream: FakeStream = {
        headers,
        aborted: false,
        push(frame) {
          controller.enqueue(
            encoder.encode(
              typeof frame === "string" ? frame : encodeHelmConversationSseFrameV1(frame),
            ),
          );
        },
        unavailable(conversationId, error) {
          held = held.filter((id) => id !== conversationId);
          stream.push({ kind: "unavailable", conversationId, error });
        },
        end() {
          controller.close();
        },
      };
      init.signal?.addEventListener("abort", () => {
        stream.aborted = true;
        try {
          controller.error(new DOMException("aborted", "AbortError"));
        } catch {
          // Already closed.
        }
      });
      streams.push(stream);
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (input === CONVERSATION_PATHS_V1.subscriptions) {
      const request = JSON.parse(init.body as string) as ConversationSubscriptionsRequestV1;
      subscriptions.push({ headers, request });
      const dropped = new Set(request.unsubscribe ?? []);
      const next = held.filter((id) => !dropped.has(id));
      for (const entry of request.subscribe ?? [])
        if (!next.includes(entry.conversationId)) next.push(entry.conversationId);
      const reply = subscriptionResponder(request, next);
      if (reply.status === 200 && (reply.body as { ok?: unknown }).ok === true) held = next;
      return json(reply);
    }
    if (
      input === CONVERSATION_PATHS_V1.collection ||
      input.startsWith(`${CONVERSATION_PATHS_V1.collection}?`)
    ) {
      if (init.method === "GET") {
        lists.push(input);
        return json(listResponder(input));
      }
      const request = JSON.parse(init.body as string) as ConversationCreateRequestV1;
      creates.push(request.id);
      createRequests.push(request);
      return json(createResponder(request.id, request));
    }
    const conversationId = parseConversationCommandsPathV1(input);
    if (conversationId !== null) {
      const request = JSON.parse(init.body as string) as HelmCommandRequestV1;
      commands.push({ conversationId, headers, request });
      return json(responder(request, conversationId));
    }
    return new Response("not found", { status: 404 });
  };
  return {
    fetch,
    streams,
    commands,
    subscriptions,
    creates,
    createRequests,
    lists,
    reply(next) {
      responder = next;
    },
    replySubscriptions(next) {
      subscriptionResponder = next;
    },
    replyCreate(next) {
      createResponder = next;
    },
    replyList(next) {
      listResponder = next;
    },
    stream() {
      const latest = streams.at(-1);
      if (latest === undefined) throw new Error("no event stream was requested");
      return latest;
    },
    subscribed() {
      return [...held];
    },
  };
}

/** A service-side record sequence for one conversation: its own reducer state, incarnation and seq. */
export class FakeFeed {
  state: HelmState = initialHelmState;
  seq = 0;
  constructor(
    readonly conversationId = "c1",
    readonly incarnation = "inc1",
  ) {}

  snapshot(): HelmConversationRecordV1 {
    return {
      kind: "snapshot",
      incarnation: this.incarnation,
      seq: this.seq,
      state: this.state,
      conversationId: this.conversationId,
    };
  }

  event(event: PiEvent): HelmConversationRecordV1 {
    this.seq += 1;
    this.state = reduceHelm(this.state, { kind: "pi", event });
    return {
      kind: "event",
      incarnation: this.incarnation,
      seq: this.seq,
      event,
      conversationId: this.conversationId,
    };
  }

  action(action: HelmActionV1): HelmConversationRecordV1 {
    this.seq += 1;
    this.state = reduceHelm(this.state, { kind: "action", action });
    return {
      kind: "action",
      incarnation: this.incarnation,
      seq: this.seq,
      action,
      conversationId: this.conversationId,
    };
  }
}

export const USAGE = Object.freeze({
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { total: 0 },
});

export function assistantStart(): Extract<PiEvent, { type: "message_start" }> {
  return {
    type: "message_start",
    message: {
      role: "assistant",
      content: [],
      provider: "fake",
      model: "fake-1",
      usage: USAGE,
      stopReason: "pending",
      timestamp: 2,
    },
  };
}

export function userMessage(text: string, timestamp = 1): PiEvent {
  return {
    type: "message_end",
    message: { role: "user", content: [{ type: "text", text }], timestamp },
  };
}

export function textDelta(delta: string, contentIndex = 0): PiEvent {
  return {
    type: "message_update",
    usage: USAGE,
    assistantMessageEvent: { type: "text_delta", contentIndex, delta },
  };
}
