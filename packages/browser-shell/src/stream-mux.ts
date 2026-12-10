/**
 * The page's stream mux: a tab's three long-lived stream requests (feed, conversations, query
 * refresh) run as virtual streams inside one carrier, `GET /__karst/mux`, and the page's frames go
 * up as control POSTs. `fetch` serves those three routes only and resolves on the server's `open`
 * head with a synthetic `Response`. A carrier end errors every virtual stream; each owner reconnects
 * on its own backoff, and the next `fetch` opens a new carrier. Frames and bounds:
 * `./stream-mux-protocol`.
 */
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_TAB_HEADER,
} from "./project-browser-protocol";
import {
  decodeStreamMuxClientFrame,
  decodeStreamMuxServerFrame,
  encodeStreamMuxFrame,
  isStreamMuxRoute,
  STREAM_MUX_BATCH_MAX_FRAMES,
  STREAM_MUX_CONTROL_MAX_BYTES,
  STREAM_MUX_CONTROL_PATH,
  STREAM_MUX_CONTROL_TIMEOUT_MS,
  STREAM_MUX_EVENT_MAX_BYTES,
  STREAM_MUX_HOP_BY_HOP,
  STREAM_MUX_IDLE_MS,
  STREAM_MUX_PATH,
  STREAM_MUX_VERSION,
  StreamMuxProtocolError,
  type StreamMuxClientFrame,
  type StreamMuxHelloFrame,
} from "./stream-mux-protocol";

export interface StreamMux {
  /** `fetch` for the three stream routes only: a same-origin path string or URL. */
  fetch(input: string | URL, init?: RequestInit): Promise<Response>;
  /** Ends the carrier and every virtual stream (teardown, tests). */
  close(): void;
}

export interface StreamMuxOptions {
  /** The page's fetch, for the carrier GET and the control POSTs. */
  readonly fetch: typeof fetch;
  /** The page's browser origin: inputs resolve against it, and a foreign origin is refused. */
  readonly origin: string;
  /** Sent as the project client header on the carrier and control requests. */
  readonly clientId: string;
  /**
   * The document's tab id, sent as the tab header on each carrier request, so the gateway can tell
   * a replaced document of the same tab. Absent (tab storage blocked): no header.
   */
  readonly tabId?: string;
  /** Called when a carrier's first frame is not a `hello` of this protocol version. */
  readonly reload: () => void;
  readonly idleMs?: number;
  readonly controlTimeoutMs?: number;
  readonly backoffInitialMs?: number;
  readonly backoffMaxMs?: number;
}

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).byteLength;
/** Bytes of `{"mux":"<32 hex>","frames":[]}`; each frame adds its own bytes plus one comma. */
const BATCH_OVERHEAD = byteLength(encodeStreamMuxFrame({ mux: "0".repeat(32), frames: [] }));
const NULL_BODY_STATUS = new Set([204, 205, 304]);
const LF = 0x0a;

/** A `TypeError` carrying a code, as a refused or failed virtual stream reaches its owner. */
function coded(message: string, code: string): TypeError {
  return Object.assign(new TypeError(`${message} (${code})`), { code });
}

const invalid = (message: string): StreamMuxProtocolError =>
  new StreamMuxProtocolError("mux-frame-invalid", message);

/**
 * The carrier's events, each the text of its single `data:` line. A `:` comment (the heartbeat) is
 * skipped; any other line, a second `data` line, or an event over its byte bound is an error.
 */
async function* carrierEvents(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onBytes: () => void,
): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let line = "";
  let eventBytes = 0;
  let data: string | undefined;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return;
    onBytes();
    let start = 0;
    for (let end = value.indexOf(LF); end >= 0; end = value.indexOf(LF, start)) {
      eventBytes += end + 1 - start;
      if (eventBytes > STREAM_MUX_EVENT_MAX_BYTES)
        throw invalid("mux carrier event over its bound");
      // A line ends on a whole character, so this decode flushes.
      line += decoder.decode(value.subarray(start, end));
      start = end + 1;
      if (line === "") {
        if (data !== undefined) yield data;
        data = undefined;
        eventBytes = 0;
      } else if (line.startsWith("data:") && data === undefined) data = line.slice(5);
      else if (!line.startsWith(":")) throw invalid("mux carrier line is not one data field");
      line = "";
    }
    eventBytes += value.byteLength - start;
    if (eventBytes > STREAM_MUX_EVENT_MAX_BYTES) throw invalid("mux carrier event over its bound");
    line += decoder.decode(value.subarray(start), { stream: true });
  }
}

/** A carrier's first frame, if it is a `hello` of this protocol version. */
function helloOf(text: string): StreamMuxHelloFrame | undefined {
  try {
    const frame = decodeStreamMuxServerFrame(text);
    return frame.t === "hello" && frame.v === STREAM_MUX_VERSION ? frame : undefined;
  } catch {
    return undefined;
  }
}

interface VirtualStream {
  /** Present until the head arrives. */
  settle?: {
    readonly resolve: (response: Response) => void;
    readonly reject: (error: unknown) => void;
  };
  /** Present after a head with a body. */
  body?: ReadableStreamDefaultController<Uint8Array>;
  readonly detach: () => void;
}

interface Session {
  readonly abort: AbortController;
  readonly streams: Map<number, VirtualStream>;
  readonly queue: { readonly frame: StreamMuxClientFrame; readonly bytes: number }[];
  /** The `hello`'s session id; until then frames wait in the queue. */
  mux?: string;
  nextId: number;
  ended: boolean;
  posting: boolean;
  idle?: ReturnType<typeof setTimeout>;
  controlTimer?: ReturnType<typeof setTimeout>;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
}

export function createStreamMux(options: StreamMuxOptions): StreamMux {
  const send = options.fetch;
  const origin = new URL(options.origin).origin;
  const idleMs = options.idleMs ?? STREAM_MUX_IDLE_MS;
  const controlTimeoutMs = options.controlTimeoutMs ?? STREAM_MUX_CONTROL_TIMEOUT_MS;
  const backoffInitialMs = options.backoffInitialMs ?? 250;
  const backoffMaxMs = options.backoffMaxMs ?? 4000;
  const client = { [PROJECT_BROWSER_CLIENT_HEADER]: options.clientId };
  let current: Session | undefined;
  let failures = 0;
  let retryAt = 0;
  let closed = false;

  /**
   * Ends `session` once: errors its open bodies, and rejects its pending fetches, or with `refusal`
   * hands each its own copy of the carrier's non-200 answer.
   */
  const end = (session: Session, reason: unknown, refusal?: () => Response): void => {
    if (session.ended) return;
    session.ended = true;
    if (current === session) current = undefined;
    if (session.mux === undefined) {
      failures += 1;
      retryAt = Date.now() + Math.min(backoffInitialMs * 2 ** (failures - 1), backoffMaxMs);
    }
    clearTimeout(session.idle);
    clearTimeout(session.controlTimer);
    session.abort.abort(reason);
    void session.reader?.cancel(reason).catch(() => undefined);
    const error = new TypeError("stream mux ended", { cause: reason });
    for (const stream of session.streams.values()) {
      stream.detach();
      if (stream.settle === undefined) stream.body?.error(error);
      else if (refusal === undefined) stream.settle.reject(error);
      else stream.settle.resolve(refusal());
    }
    session.streams.clear();
    session.queue.length = 0;
  };

  const touch = (session: Session): void => {
    clearTimeout(session.idle);
    session.idle = setTimeout(
      () => end(session, new TypeError("stream mux carrier is silent")),
      idleMs,
    );
  };

  /** Posts the queued frames, one control request at a time, each batch within the bounds. */
  const pump = (session: Session): void => {
    if (session.posting || session.ended || session.mux === undefined) return;
    let bytes = BATCH_OVERHEAD - 1;
    let count = 0;
    for (const queued of session.queue) {
      if (
        count === STREAM_MUX_BATCH_MAX_FRAMES ||
        bytes + 1 + queued.bytes > STREAM_MUX_CONTROL_MAX_BYTES
      )
        break;
      bytes += 1 + queued.bytes;
      count += 1;
    }
    if (count === 0) return;
    const frames = session.queue.splice(0, count).map((queued) => queued.frame);
    session.posting = true;
    // An answer is judged for the session it was sent for: ending an older session is a no-op.
    session.controlTimer = setTimeout(
      () => end(session, new TypeError("stream mux control request timed out")),
      controlTimeoutMs,
    );
    send(new URL(STREAM_MUX_CONTROL_PATH, origin), {
      method: "POST",
      headers: { "content-type": "application/json", ...client },
      body: encodeStreamMuxFrame({ mux: session.mux, frames }),
      signal: session.abort.signal,
    })
      .then((answer) => {
        void answer.body?.cancel().catch(() => undefined);
        if (answer.status !== 204)
          throw new TypeError(`stream mux control answered HTTP ${answer.status}`);
        clearTimeout(session.controlTimer);
        session.posting = false;
        pump(session);
      })
      .catch((error: unknown) => end(session, error));
  };

  const enqueue = (session: Session, frame: StreamMuxClientFrame, bytes: number): void => {
    session.queue.push({ frame, bytes });
    pump(session);
  };

  /** The owner ended stream `id` (abort or body cancel): settle it and tell the gateway. */
  const cancel = (session: Session, id: number, reason: unknown): void => {
    const stream = session.streams.get(id);
    if (stream === undefined) return;
    session.streams.delete(id);
    stream.detach();
    if (stream.settle === undefined) stream.body?.error(reason);
    else stream.settle.reject(reason);
    const frame = { t: "close", s: id } as const;
    enqueue(session, frame, byteLength(encodeStreamMuxFrame(frame)));
  };

  const receive = (session: Session, text: string): void => {
    if (session.mux === undefined) {
      const hello = helloOf(text);
      if (hello === undefined) {
        options.reload();
        throw new StreamMuxProtocolError(
          "mux-version-refused",
          "mux carrier hello is not this version",
        );
      }
      session.mux = hello.mux;
      failures = 0;
      pump(session);
      return;
    }
    const frame = decodeStreamMuxServerFrame(text);
    if (frame.t === "hello" || frame.s >= session.nextId)
      throw invalid(`mux frame ${frame.t} is unexpected`);
    const stream = session.streams.get(frame.s);
    // A stream the page closed, or that already closed.
    if (stream === undefined) return;
    if (frame.t === "data") {
      if (stream.body === undefined) throw invalid("mux data before its open");
      stream.body.enqueue(encoder.encode(frame.d));
    } else if (frame.t === "open") {
      const settle = stream.settle;
      if (settle === undefined) throw invalid("mux stream opened twice");
      stream.settle = undefined;
      const headers = new Headers();
      for (const [name, value] of frame.headers) headers.append(name, value);
      const body = NULL_BODY_STATUS.has(frame.status)
        ? null
        : new ReadableStream<Uint8Array>({
            start: (controller) => {
              stream.body = controller;
            },
            cancel: (reason) => cancel(session, frame.s, reason),
          });
      settle.resolve(new Response(body, { status: frame.status, headers }));
    } else {
      if (stream.settle !== undefined && frame.error === undefined)
        throw invalid("mux stream closed without a head or an error");
      session.streams.delete(frame.s);
      stream.detach();
      const error =
        frame.error === undefined ? undefined : coded("stream mux stream failed", frame.error);
      if (stream.settle !== undefined) stream.settle.reject(error);
      else if (error === undefined) stream.body?.close();
      else stream.body?.error(error);
    }
  };

  const run = async (session: Session): Promise<void> => {
    const wait = retryAt - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    if (session.ended) return;
    touch(session);
    const response = await send(new URL(STREAM_MUX_PATH, origin), {
      method: "GET",
      headers: {
        accept: "text/event-stream",
        ...client,
        ...(options.tabId === undefined ? {} : { [PROJECT_BROWSER_TAB_HEADER]: options.tabId }),
      },
      cache: "no-store",
      signal: session.abort.signal,
    });
    if (session.ended) {
      void response.body?.cancel().catch(() => undefined);
      return;
    }
    if (response.status !== 200) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      const { status, statusText, headers } = response;
      // Each owner's own refusal handling runs on its own copy.
      end(
        session,
        new TypeError(`stream mux carrier answered HTTP ${status}`),
        () =>
          new Response(NULL_BODY_STATUS.has(status) ? null : bytes, {
            status,
            statusText,
            headers,
          }),
      );
      return;
    }
    if (response.body === null) throw new TypeError("stream mux carrier has no body");
    session.reader = response.body.getReader();
    for await (const text of carrierEvents(session.reader, () => touch(session))) {
      if (session.ended) return;
      receive(session, text);
    }
    throw new TypeError("stream mux carrier ended");
  };

  const connect = (): Session => {
    if (current !== undefined) return current;
    const session: Session = {
      abort: new AbortController(),
      streams: new Map(),
      queue: [],
      nextId: 1,
      ended: false,
      posting: false,
    };
    current = session;
    void run(session).catch((error: unknown) => end(session, error));
    return session;
  };

  return {
    fetch: (input, init = {}) =>
      new Promise<Response>((resolve, reject) => {
        if (closed) throw new TypeError("stream mux is closed");
        const url = new URL(input, origin);
        const method = init.method?.toUpperCase() ?? "GET";
        const path = `${url.pathname}${url.search}`;
        if (url.origin !== origin || url.hash !== "" || !isStreamMuxRoute(method, path))
          throw new TypeError(`stream mux refused ${method} ${url.href}`);
        const { body, signal } = init;
        if (body != null && (typeof body !== "string" || method === "GET"))
          throw new TypeError("stream mux body must be a string on a POST");
        if (signal?.aborted) throw signal.reason;
        const headers: [string, string][] = [];
        for (const pair of new Headers(init.headers))
          if (!STREAM_MUX_HOP_BY_HOP.has(pair[0])) headers.push(pair);
        const draft = {
          t: "open" as const,
          method: method as "GET" | "POST",
          path,
          headers,
          ...(typeof body === "string" ? { body } : {}),
        };
        // Refused here, before any carrier: a frame the gateway's codec refuses would fail its
        // whole batch and end the carrier for every stream.
        try {
          decodeStreamMuxClientFrame({ ...draft, s: 1 });
        } catch {
          throw coded("stream mux open frame is invalid", "mux-open-invalid");
        }
        const widest = byteLength(encodeStreamMuxFrame({ ...draft, s: Number.MAX_SAFE_INTEGER }));
        if (BATCH_OVERHEAD + widest > STREAM_MUX_CONTROL_MAX_BYTES)
          throw coded("stream mux open frame exceeds the control bound", "mux-open-oversize");
        const session = connect();
        const id = session.nextId++;
        const frame: StreamMuxClientFrame = { ...draft, s: id };
        const bytes = byteLength(encodeStreamMuxFrame(frame));
        const onAbort = (): void => cancel(session, id, signal?.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        session.streams.set(id, {
          settle: { resolve, reject },
          detach: () => signal?.removeEventListener("abort", onAbort),
        });
        enqueue(session, frame, bytes);
      }),
    close() {
      closed = true;
      if (current !== undefined) end(current, new TypeError("stream mux closed"));
    },
  };
}
