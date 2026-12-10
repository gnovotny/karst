// Sandbox operations and HTTP framing over browser-node's channel transport.
import { Request, Response } from "./fetch-classes.js";
import { INITIATOR_SIDE, ACCEPTOR_SIDE, openLink } from "./browser-node-runtime.js";
export {
  SIGNAL_NUMBERS,
  deliverableSignal,
  createPidCounter,
  allocatePid,
  createStartTime,
  INITIATOR_SIDE,
  ACCEPTOR_SIDE,
  createLinkCounts,
  postCounted,
  openLink,
} from "./browser-node-runtime.js";

export const BROKER_OPS = Object.freeze([
  "channel.listen",
  "channel.unlisten",
  "channel.connect",
  "http.serve",
  "http.unserve",
  "http.connect",
  "fetch",
  "photos",
]);
export const BROKER_EVENTS = Object.freeze(["peer-gone", "accept", "http"]);

/** One sandbox facade per realm; browser-node owns serialization and pending request lifetime. */
export function createBrokerClient(channel) {
  const handlers = new Map();
  const gone = new Set();
  channel.on("browser-node:runtime", (event) => {
    if (event === null || typeof event !== "object" || !BROKER_EVENTS.includes(event.t)) return;
    if (event.t === "peer-gone") {
      gone.add(event.endpoint);
      if (gone.size > 1024) gone.delete(gone.values().next().value);
    }
    for (const handler of handlers.get(event.t) ?? []) handler(event);
  });
  const broker = {
    request(op, args, transfer = []) {
      return channel.request("karst:" + op, args, transfer);
    },
    on(tag, handler) {
      let entries = handlers.get(tag);
      if (entries === undefined) handlers.set(tag, (entries = new Set()));
      entries.add(handler);
      return () => entries.delete(handler);
    },
    watchPeer(peer, onGone) {
      if (peer === 0) return () => {};
      if (gone.has(peer)) {
        let watching = true;
        queueMicrotask(() => {
          if (watching) onGone();
        });
        return () => {
          watching = false;
        };
      }
      return broker.on("peer-gone", (event) => {
        if (event.endpoint === peer) onGone();
      });
    },
  };
  return Object.freeze(broker);
}

// ---------------------------------------------------------------------------------------------
// HTTP over a per-request counted port pair. The caller sends `request`; the server answers
// `response` or `error`; the caller may send `abort`. Bodies travel as `chunk`/`end` messages on
// the same pair, one per `pull` from the reading side, so nothing is read ahead and a vanished
// peer is observed through the pair's counters, never through a transferred stream.

/** Fetch's null body statuses: such a response has no body, whatever the server sent. */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

function noop() {}

function codedError(code, message, cause) {
  const error = cause === undefined ? new Error(message) : new Error(message, { cause });
  error.code = code;
  return error;
}

/** A fresh, transferable copy of one body chunk; a chunk that is not bytes is refused. */
function chunkBuffer(value) {
  if (!ArrayBuffer.isView(value)) throw new TypeError("an HTTP body chunk must be bytes");
  const copy = new Uint8Array(value.byteLength);
  copy.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  return copy.buffer;
}

/**
 * A body read from the peer one `pull` at a time. Each pull of the stream posts one `pull`
 * (`pull()`); the peer answers each with `chunk` or `end`. `expects` is true while an answer is
 * outstanding; an answer that arrives after the body was cancelled or failed is dropped. `hold`
 * keeps the event loop alive while a pull waits.
 */
function pulledBody({ pull, cancel, hold }) {
  let controller;
  let waiting;
  let outstanding = 0;
  let settled = false;
  const answered = () => {
    const current = waiting;
    waiting = undefined;
    current?.release();
    current?.resolve();
  };
  const stream = new ReadableStream(
    {
      start(created) {
        controller = created;
      },
      pull() {
        if (settled) return undefined;
        return new Promise((resolve) => {
          waiting = { resolve, release: hold?.() ?? noop };
          outstanding += 1;
          pull();
        });
      },
      cancel(reason) {
        if (settled) return;
        settled = true;
        answered();
        cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  return {
    stream,
    get expects() {
      return outstanding > 0;
    },
    chunk(buffer) {
      outstanding -= 1;
      if (settled) return;
      controller.enqueue(new Uint8Array(buffer));
      answered();
    },
    end() {
      outstanding -= 1;
      if (settled) return;
      settled = true;
      controller.close();
      answered();
    },
    fail(error) {
      if (settled) return;
      settled = true;
      try {
        controller.error(error);
      } catch {
        /* already closed */
      }
      answered();
    },
  };
}

/**
 * Answers the peer's `pull`s from `source`, one chunk per pull, in order. `failed(error)` runs when
 * the source fails or yields something that is not bytes. `hold` keeps the event loop alive while a
 * read is pending.
 */
function pushedBody(source, { post, done, failed, hold }) {
  const reader = source.getReader();
  let queue = Promise.resolve();
  let finished = false;
  return {
    pull() {
      queue = queue.then(async () => {
        if (finished) return;
        const release = hold?.() ?? noop;
        try {
          const { value, done: ended } = await reader.read();
          if (finished) return;
          if (ended) {
            finished = true;
            post({ t: "end" });
            done();
            return;
          }
          const buffer = chunkBuffer(value);
          post({ t: "chunk", b: buffer }, [buffer]);
        } catch (error) {
          if (finished) return;
          finished = true;
          reader.cancel(error).catch(noop);
          failed(error);
        } finally {
          release();
        }
      });
    },
    cancel(reason) {
      if (finished) return;
      finished = true;
      reader.cancel(reason).catch(noop);
    },
  };
}

function hasHeader(headers, name) {
  return headers.some(([key]) => key.toLowerCase() === name);
}

/**
 * Gives `response` the `url` and `redirected` a fetched response reports (a constructed one has
 * `""` and false), its clones included.
 */
export function setResponseLocation(response, url, redirected) {
  const clone = response.clone;
  Object.defineProperties(response, {
    url: { value: url, configurable: true },
    redirected: { value: redirected, configurable: true },
    clone: {
      value: function cloneWithLocation() {
        return setResponseLocation(Reflect.apply(clone, this, []), url, redirected);
      },
      configurable: true,
    },
  });
  return response;
}

/**
 * Sends `request` over `link` (the caller's end) and resolves with the response (the
 * Node-semantics class, so every header the server sent, Set-Cookie included), whose body streams
 * from the server one pull at a time. The request carries `Host` from its URL when it names none,
 * as a network request does. Aborting `signal` posts `abort` and rejects (or errors the body) with
 * its reason; cancelling the body posts `abort`, which cancels the server's source. The server's
 * `error` rejects (or errors the body) with its code; a server whose Worker ended rejects, or errors
 * the body, with `ECONNRESET` once every message it sent was read. The port closes when the
 * exchange ended.
 */
export function requestOverPort(link, request, { signal, hold } = {}) {
  return new Promise((resolve, reject) => {
    let phase = "pending";
    let upload;
    let download;
    let releasePending = hold?.() ?? noop;
    const released = () => {
      releasePending();
      releasePending = noop;
    };
    const end = () => {
      if (phase === "ended") return;
      phase = "ended";
      released();
      signal?.removeEventListener("abort", onAbort);
      unwatch();
      upload?.cancel(codedError("ECONNRESET", "the HTTP exchange ended"));
      channel.close();
    };
    const cut = (error, notify) => {
      if (phase === "ended") return;
      const pending = phase === "pending";
      if (notify) {
        try {
          channel.post({ t: "abort" });
        } catch {
          /* the port is gone */
        }
      }
      download?.fail(error);
      end();
      if (pending) reject(error);
    };
    const malformed = () => cut(codedError("EPROTO", "the HTTP reply is malformed"), true);
    const onAbort = () => cut(signal.reason, true);
    const respond = ({ status, statusText, headers, body, url, redirected }) => {
      let response;
      try {
        const empty = body !== true || NULL_BODY_STATUS.has(status) || request.method === "HEAD";
        if (!empty) {
          download = pulledBody({
            hold,
            pull: () => channel.post({ t: "pull" }),
            cancel: () => {
              // A caller that cancels the body went away, as a native client that disconnects.
              try {
                channel.post({ t: "abort" });
              } catch {
                /* the port is gone */
              }
              end();
            },
          });
        }
        response = new Response(empty ? null : download.stream, { status, statusText, headers });
        if (typeof url === "string") setResponseLocation(response, url, redirected === true);
      } catch (error) {
        cut(codedError("EPROTO", "the HTTP response is malformed", error), true);
        return;
      }
      released();
      phase = "streaming";
      // A body the status or method cannot carry is refused, so the server stops serving it.
      if (download === undefined) {
        if (body === true) {
          try {
            channel.post({ t: "abort" });
          } catch {
            /* the port is gone */
          }
        }
        end();
      }
      resolve(response);
    };
    const onMessage = (message) => {
      if (phase === "ended") return;
      if (typeof message !== "object" || message === null) {
        malformed();
      } else if (message.t === "pull") {
        if (upload === undefined) channel.post({ t: "end" });
        else upload.pull();
      } else if (phase === "pending") {
        if (message.t === "response") respond(message);
        else if (message.t === "error")
          cut(codedError(String(message.code), String(message.message)), false);
        else malformed();
      } else if (message.t === "chunk" && download?.expects && message.b instanceof ArrayBuffer) {
        download.chunk(message.b);
      } else if (message.t === "end" && download?.expects) {
        download.end();
        end();
      } else if (message.t === "error" && download !== undefined) {
        download.fail(codedError(String(message.code), String(message.message)));
        end();
      } else {
        malformed();
      }
    };
    const channel = openLink(link.port, link.counts, INITIATOR_SIDE, {
      message: onMessage,
      messageError: () => cut(codedError("EPROTO", "an HTTP reply could not be read"), true),
      drained: () => cut(codedError("ECONNRESET", "the HTTP server went away"), false),
    });
    const unwatch = link.watch(() => channel.peerGone());
    if (signal?.aborted) {
      cut(signal.reason, false);
      return;
    }
    try {
      // Native Firefox Request has no body stream; the runtime class supplies its Body adapter.
      if (request.body === undefined) request = new Request(request);
      const headers = [...request.headers];
      if (!hasHeader(headers, "host")) headers.push(["host", new URL(request.url).host]);
      if (request.body !== null) {
        upload = pushedBody(request.body, {
          hold,
          post: (message, transfer) => channel.post(message, transfer),
          done: noop,
          // The caller's own body failed: the exchange is cut, as native fetch rejects.
          failed: (error) => cut(error, true),
        });
      }
      channel.post({
        t: "request",
        url: request.url,
        method: request.method,
        headers,
        body: upload !== undefined,
      });
    } catch (error) {
      cut(error, false);
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Answers the one request arriving over `link` (the server's end) with `handler`. The handler's
 * `Request` is the Node-semantics class (`fetch-classes.js`), with `duplex: "half"`, every header
 * the caller sent, a body read from the caller one pull at a time, and a signal aborted by the
 * caller's `abort` (sent when it aborts or cancels the response body), by the caller's Worker
 * ending (`ECONNRESET` once every message it sent was read), or by `signal` (the server cuts the
 * exchange). A handler throw becomes `error` `http-handler-failed`; a request the handler cannot be
 * given becomes `http-request-invalid`; `Response.error()` becomes `ECONNRESET`. The response body
 * is read only as the caller pulls it. Resolves once the exchange ended; never rejects.
 */
export function serveOverPort(
  link,
  handler,
  { signal, hold, codedFailures = false, forwardLocation = false } = {},
) {
  return new Promise((resolve) => {
    const aborter = new AbortController();
    let phase = "waiting";
    let upload;
    let download;
    const send = (message, transfer = []) => {
      try {
        channel.post(message, transfer);
        return true;
      } catch {
        return false;
      }
    };
    const finish = () => {
      if (phase === "ended") return;
      phase = "ended";
      signal?.removeEventListener("abort", onCut);
      unwatch();
      upload?.fail(codedError("ECONNRESET", "the HTTP exchange ended"));
      channel.close();
      resolve();
    };
    const cut = (error, notify) => {
      if (phase === "ended") return;
      aborter.abort();
      upload?.fail(error);
      download?.cancel(error);
      if (notify) send({ t: "error", code: error.code, message: error.message });
      finish();
    };
    const onCut = () => cut(codedError("ECONNRESET", "the HTTP server closed the exchange"), true);
    const malformed = () => cut(codedError("EPROTO", "the HTTP request frame is malformed"), true);
    const fail = (code, error) => {
      send({ t: "error", code, message: String(error?.message ?? error) });
      finish();
    };
    const answer = async ({ url, method, headers, body }) => {
      phase = "handling";
      let request;
      try {
        if (typeof url !== "string" || typeof method !== "string" || !Array.isArray(headers)) {
          throw new TypeError("the HTTP request frame is malformed");
        }
        if (body === true) {
          upload = pulledBody({ hold, pull: () => send({ t: "pull" }), cancel: noop });
        }
        request = new Request(url, {
          method,
          headers,
          signal: aborter.signal,
          ...(upload === undefined ? {} : { body: upload.stream, duplex: "half" }),
        });
      } catch (error) {
        fail("http-request-invalid", error);
        return;
      }
      let response;
      try {
        response = await handler(request);
        if (typeof response !== "object" || response === null)
          throw new TypeError("the handler returned no Response");
      } catch (error) {
        // As the native adapter's 500: the caller learns that the handler failed, not why, unless
        // the server answers with coded refusals (`codedFailures`: the page's own `fetch`).
        if (phase !== "handling") return;
        if (codedFailures && typeof error?.code === "string") fail(error.code, error);
        else fail("http-handler-failed", new Error("the HTTP handler failed"));
        return;
      }
      if (phase !== "handling") {
        response.body?.cancel().catch(noop);
        return;
      }
      if (response.type === "error") {
        fail("ECONNRESET", new Error("the handler cut the exchange"));
        return;
      }
      const hasBody =
        request.method !== "HEAD" &&
        !NULL_BODY_STATUS.has(response.status) &&
        response.body !== null;
      if (hasBody) {
        download = pushedBody(response.body, {
          hold,
          post: send,
          done: finish,
          // The source failed after the status line: the caller's body errors, as a cut connection.
          failed: () => {
            send({ t: "error", code: "ECONNRESET", message: "the HTTP response body was cut" });
            finish();
          },
        });
      } else {
        response.body?.cancel().catch(noop);
      }
      phase = "streaming";
      const posted = send({
        t: "response",
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers],
        body: hasBody,
        // The page's fetch (`forwardLocation`): its response's final URL and whether a redirect led there.
        ...(forwardLocation && response.url !== ""
          ? { url: response.url, redirected: response.redirected === true }
          : {}),
      });
      if (!posted) {
        cut(codedError("ECONNRESET", "the HTTP response could not be sent"), false);
        return;
      }
      if (!hasBody) finish();
    };
    const onMessage = (message) => {
      if (phase === "ended") return;
      if (typeof message !== "object" || message === null) {
        malformed();
      } else if (message.t === "abort") {
        cut(codedError("ECONNRESET", "the HTTP caller aborted"), false);
      } else if (message.t === "request" && phase === "waiting") {
        void answer(message);
      } else if (message.t === "pull" && download !== undefined) {
        download.pull();
      } else if (message.t === "chunk" && upload?.expects && message.b instanceof ArrayBuffer) {
        upload.chunk(message.b);
      } else if (message.t === "end" && upload?.expects) {
        upload.end();
      } else {
        malformed();
      }
    };
    const channel = openLink(link.port, link.counts, ACCEPTOR_SIDE, {
      message: onMessage,
      messageError: () =>
        cut(codedError("EPROTO", "an HTTP request message could not be read"), true),
      drained: () => cut(codedError("ECONNRESET", "the HTTP caller went away"), false),
    });
    const unwatch = link.watch(() => channel.peerGone());
    if (signal?.aborted) {
      onCut();
      return;
    }
    signal?.addEventListener("abort", onCut, { once: true });
  });
}
