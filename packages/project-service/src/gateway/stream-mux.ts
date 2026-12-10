/**
 * The gateway's stream mux: a tab's long-lived streams as virtual streams inside one carrier
 * (`docs/specs/client-delivery.md#gateway`). The carrier is an SSE response, one frame per event; the
 * page sends its frames as control POSTs. Each inner request runs through the gateway's own
 * `handle`, so it passes the whole perimeter as a direct request does.
 */
import { randomToken } from "@karst/crypto";
import type { HttpClientInfo } from "@karst/os";
import { USER_ASSERTION_HEADER } from "@karst/app-host/user-assertion-protocol";
import {
  ownProjectBrowserClientIdV1,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_TAB_HEADER,
} from "@karst/browser-shell/project-browser-protocol";
import {
  decodeStreamMuxControlBatch,
  encodeStreamMuxFrame,
  isStreamMuxRoute,
  splitStreamMuxText,
  STREAM_MUX_CONTROL_PATH,
  STREAM_MUX_HEARTBEAT_MS,
  STREAM_MUX_HOP_BY_HOP,
  STREAM_MUX_PATH,
  STREAM_MUX_VERSION,
  type StreamMuxCloseCode,
  type StreamMuxOpenFrame,
  type StreamMuxServerFrame,
} from "@karst/browser-shell/stream-mux-protocol";
import { text } from "./shared.js";

export interface StreamMuxRoutes {
  /** Answers GET /__karst/mux and POST /__karst/mux/control; undefined for any other path. */
  route(request: Request, socket?: HttpClientInfo): Promise<Response> | undefined;
}

/** The carrier's queue bound: past it, pumps stop reading their inner bodies. */
const CARRIER_HIGH_WATER_BYTES = 1024 * 1024;
/** Inner request headers the control request supplies instead of the frame. */
const FROM_CONTROL = ["host", "cookie", "origin"] as const;
/** Frame header names never copied to the inner request; the codec already refuses hop-by-hop. */
const DROPPED = new Set<string>([
  ...FROM_CONTROL,
  PROJECT_BROWSER_CLIENT_HEADER,
  USER_ASSERTION_HEADER,
]);
const NO_BODY_STATUS = new Set([204, 205, 304]);
/** A tab id as `tab-storage.ts` mints one: a UUID, or digits, a dash and a decimal. */
const TAB_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const encoder = new TextEncoder();
const ignore = (): undefined => undefined;

interface VirtualStream {
  readonly abort: AbortController;
  /** Set once the stream sent its close or the client closed it; nothing more is sent after. */
  closed: boolean;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
}

interface Session {
  readonly id: string;
  readonly clientId: string;
  readonly streams: Map<number, VirtualStream>;
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
  /** The highest stream id opened, refused ones included. */
  lastOpened: number;
  ended: boolean;
  /** Pumps waiting for the carrier queue to drop below its bound. */
  waiting: (() => void)[];
  end(): void;
}

export function createStreamMux(options: {
  readonly handle: (request: Request, socket?: HttpClientInfo) => Promise<Response>;
  /** The carrier heartbeat period; tests shorten it. */
  readonly heartbeatMs?: number;
  /**
   * A client's carrier opened. `tabId` is the tab the document named
   * (`PROJECT_BROWSER_TAB_HEADER`); undefined when it named none, or something that is no tab id.
   */
  readonly opened?: (clientId: string, tabId: string | undefined) => void;
  /**
   * The client's carrier ended: aborted, cancelled, or replaced by the same client's next one,
   * whose `opened` follows. Not the document's end: a page reopens its carrier.
   */
  readonly ended?: (clientId: string) => void;
}): StreamMuxRoutes {
  const heartbeatMs = options.heartbeatMs ?? STREAM_MUX_HEARTBEAT_MS;
  // FILE · COMMENT (security-finding-triage): no bound on carriers per gateway. Each client id
  // holds at most one session, but any caller can mint client ids that pass the syntax check and
  // open a carrier for each, as it can open feeds and conversation streams today, which have no
  // bound either. Chokepoint: this table. Acceptable under the disposable dogfood trust class;
  // revisit before admitting external users.
  const sessions = new Map<string, Session>();

  const send = (session: Session, frame: StreamMuxServerFrame): void => {
    if (session.ended) return;
    try {
      session.controller.enqueue(encoder.encode(`data: ${encodeStreamMuxFrame(frame)}\n\n`));
    } catch {
      session.end();
    }
  };

  /** Ends `s` from the server side: its last frame, then its inner request's signal. */
  const finish = (
    session: Session,
    s: number,
    stream: VirtualStream,
    error?: StreamMuxCloseCode,
  ) => {
    if (stream.closed) return;
    stream.closed = true;
    session.streams.delete(s);
    send(session, error === undefined ? { t: "close", s } : { t: "close", s, error });
    stream.abort.abort();
  };

  /** Ends `s` without a frame: the client closed it, or the carrier ended. */
  const cancel = (stream: VirtualStream): void => {
    stream.closed = true;
    stream.abort.abort();
    void stream.reader?.cancel().catch(ignore);
  };

  const pump = async (
    session: Session,
    s: number,
    stream: VirtualStream,
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ): Promise<void> => {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    for (;;) {
      // Read the next inner chunk only while the carrier queue is below its bound.
      while (!session.ended && session.controller.desiredSize! <= 0)
        await new Promise<void>((resolve) => session.waiting.push(resolve));
      if (stream.closed) return;
      let part: ReadableStreamReadResult<Uint8Array>;
      try {
        part = await reader.read();
      } catch {
        finish(session, s, stream, "mux-inner-failed");
        return;
      }
      if (stream.closed) return;
      let decoded: string;
      try {
        decoded = part.done ? decoder.decode() : decoder.decode(part.value, { stream: true });
      } catch {
        void reader.cancel().catch(ignore);
        finish(session, s, stream, "mux-body-not-utf8");
        return;
      }
      for (const d of splitStreamMuxText(decoded)) send(session, { t: "data", s, d });
      if (part.done) {
        finish(session, s, stream);
        return;
      }
    }
  };

  const run = async (
    session: Session,
    s: number,
    stream: VirtualStream,
    inner: Request,
    socket: HttpClientInfo | undefined,
  ): Promise<void> => {
    let response: Response;
    try {
      response = await options.handle(inner, socket);
    } catch {
      if (stream.closed) return;
      // As `projectBrowserHttpHandler` answers a gateway that throws.
      send(session, {
        t: "open",
        s,
        status: 500,
        headers: [
          ["cache-control", "no-store"],
          ["content-type", "text/plain; charset=utf-8"],
        ],
      });
      send(session, { t: "data", s, d: "project-browser-failed" });
      finish(session, s, stream);
      return;
    }
    if (stream.closed) {
      void response.body?.cancel().catch(ignore);
      return;
    }
    if (response.type === "error") {
      finish(session, s, stream, "mux-inner-failed");
      return;
    }
    // The carrier's head is already sent: a cookie here could never reach the browser.
    if (response.headers.has("set-cookie")) {
      void response.body?.cancel().catch(ignore);
      finish(session, s, stream, "mux-set-cookie");
      return;
    }
    const headers: [string, string][] = [];
    for (const [name, value] of response.headers) {
      if (!STREAM_MUX_HOP_BY_HOP.has(name)) headers.push([name, value]);
    }
    send(session, { t: "open", s, status: response.status, headers });
    if (response.body === null || NO_BODY_STATUS.has(response.status)) {
      void response.body?.cancel().catch(ignore);
      finish(session, s, stream);
      return;
    }
    const reader = response.body.getReader();
    stream.reader = reader;
    await pump(session, s, stream, reader);
  };

  const dispatch = (
    session: Session,
    frame: StreamMuxOpenFrame,
    control: Request,
    socket: HttpClientInfo | undefined,
  ): void => {
    session.lastOpened = frame.s;
    // Exact, on the raw string, before anything parses it.
    if (!isStreamMuxRoute(frame.method, frame.path)) {
      send(session, { t: "close", s: frame.s, error: "mux-path-refused" });
      return;
    }
    const headers = new Headers();
    for (const [name, value] of frame.headers) if (!DROPPED.has(name)) headers.append(name, value);
    for (const name of FROM_CONTROL) {
      const value = control.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    headers.set(PROJECT_BROWSER_CLIENT_HEADER, session.clientId);
    const stream: VirtualStream = { abort: new AbortController(), closed: false };
    session.streams.set(frame.s, stream);
    const inner = new Request(new URL(frame.path, control.url), {
      method: frame.method,
      headers,
      signal: stream.abort.signal,
      ...(frame.body === undefined ? {} : { body: frame.body }),
    });
    void run(session, frame.s, stream, inner, socket).catch(() => {
      if (!stream.closed) finish(session, frame.s, stream, "mux-inner-failed");
    });
  };

  const clientIdOf = (request: Request): string | undefined => {
    try {
      return ownProjectBrowserClientIdV1(request.headers.get(PROJECT_BROWSER_CLIENT_HEADER));
    } catch {
      return undefined;
    }
  };

  /** A hook's fault never reaches the carrier. */
  const notify = (hook: () => void): void => {
    try {
      hook();
    } catch {
      /* The carrier serves its streams whatever its observer does. */
    }
  };

  const carrier = (request: Request): Response => {
    if (request.method !== "GET") return text("mux-method-refused", 405);
    const clientId = clientIdOf(request);
    if (clientId === undefined) return text("project-client-refused", 403);
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let session!: Session;
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          session = {
            id: randomToken(16, "hex"),
            clientId,
            streams: new Map(),
            controller,
            lastOpened: 0,
            ended: false,
            waiting: [],
            end() {
              if (session.ended) return;
              session.ended = true;
              if (sessions.get(clientId) === session) sessions.delete(clientId);
              notify(() => options.ended?.(clientId));
              clearInterval(heartbeat);
              request.signal.removeEventListener("abort", session.end);
              for (const stream of session.streams.values()) cancel(stream);
              session.streams.clear();
              for (const wake of session.waiting.splice(0)) wake();
              try {
                controller.close();
              } catch {
                /* Cancelled or already closed. */
              }
            },
          };
          sessions.get(clientId)?.end();
          sessions.set(clientId, session);
          const tabId = request.headers.get(PROJECT_BROWSER_TAB_HEADER);
          notify(() =>
            options.opened?.(clientId, tabId !== null && TAB_ID.test(tabId) ? tabId : undefined),
          );
          send(session, { t: "hello", v: STREAM_MUX_VERSION, mux: session.id });
          heartbeat = setInterval(() => {
            if (session.ended) return;
            try {
              controller.enqueue(encoder.encode(": \n\n"));
            } catch {
              session.end();
            }
          }, heartbeatMs);
          request.signal.addEventListener("abort", session.end, { once: true });
          if (request.signal.aborted) session.end();
        },
        pull() {
          for (const wake of session.waiting.splice(0)) wake();
        },
        cancel() {
          session.end();
        },
      },
      { highWaterMark: CARRIER_HIGH_WATER_BYTES, size: (chunk) => chunk.byteLength },
    );
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
    });
  };

  const control = async (request: Request, socket?: HttpClientInfo): Promise<Response> => {
    if (request.method !== "POST") return text("mux-method-refused", 405);
    const clientId = clientIdOf(request);
    if (clientId === undefined) return text("project-client-refused", 403);
    let batch;
    try {
      batch = decodeStreamMuxControlBatch(JSON.parse(await request.text()) as unknown);
    } catch {
      return text("mux-batch-invalid", 400);
    }
    const session = sessions.get(clientId);
    if (session === undefined || session.id !== batch.mux) return text("mux-session-gone", 409);
    // The whole batch is checked before any frame applies: every open above the session's last
    // id, and every close naming an id opened by then.
    let last = session.lastOpened;
    for (const frame of batch.frames) {
      if (frame.t === "open" ? frame.s <= last : frame.s > last)
        return text("mux-batch-invalid", 400);
      if (frame.t === "open") last = frame.s;
    }
    for (const frame of batch.frames) {
      if (frame.t === "open") {
        dispatch(session, frame, request, socket);
      } else {
        const stream = session.streams.get(frame.s);
        if (stream === undefined) continue;
        session.streams.delete(frame.s);
        cancel(stream);
      }
    }
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  };

  return Object.freeze({
    route(request: Request, socket?: HttpClientInfo) {
      const { pathname } = new URL(request.url);
      if (pathname === STREAM_MUX_PATH) return Promise.resolve(carrier(request));
      if (pathname === STREAM_MUX_CONTROL_PATH) return control(request, socket);
      return undefined;
    },
  });
}
