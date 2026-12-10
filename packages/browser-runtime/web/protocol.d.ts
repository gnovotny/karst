import type { SharedChannelSetInit } from "@karst/os/shared-channel";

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
export type { ProcessSignal, LinkSide, CountedPort } from "./browser-node-runtime.js";
import type { ProcessSignal } from "./browser-node-runtime.js";
export type PidCounter = SharedArrayBuffer;

/** Boot freezes this at `globalThis.__browserRuntime.process` before importing `argv[1]`. */
export interface BrowserProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly startTime: string;
  readonly channels: SharedChannelSetInit;
  readonly pidCounter: PidCounter;
}

// ---------------------------------------------------------------------------------------------
// Worker -> page requests and their replies.

/** Typed sandbox requests, carried by browser-node channel.request. */
export interface BrokerRequestArgs {
  readonly "channel.listen": { readonly address: string };
  readonly "channel.unlisten": { readonly listenerId: number };
  readonly "channel.connect": { readonly address: string };
  readonly "http.serve": { readonly host: string; readonly port: number };
  readonly "http.unserve": { readonly serverId: number };
  readonly "http.connect": { readonly host: string; readonly port: number };
  /**
   * One request through the page's own `fetch` (the browser network), as `http.connect` reaches a
   * serving: the caller sends it with `requestOverPort`. `redirect` is the request's mode, which the
   * request frame does not carry. Used by the process-wide fetch (`fetch.js`) for every URL
   * that is not this runtime's loopback.
   */
  readonly fetch: { readonly redirect: RequestRedirect };
  /** One photo search request (`photos.js`); refused `EACCES` outside the service process. */
  readonly photos: { readonly operation: "search" | "download"; readonly body: string };
}

/** Reply values. MessagePorts and streams are transferred with the reply. */
export interface BrokerReplyValues {
  readonly "channel.listen": { readonly listenerId: number };
  readonly "channel.unlisten": undefined;
  /**
   * `port` carries `ConnectionMessage`s to the listener's end; this end is side 0 of `counts`.
   * `peer` is the listener's broker endpoint, named by its `peer-gone`.
   */
  readonly "channel.connect": {
    readonly connectionId: number;
    readonly peerPid: number;
    readonly peer: number;
    readonly port: MessagePort;
    readonly counts: LinkCounts;
  };
  /** `port` is the bound port (assigned when the request asked for 0). */
  readonly "http.serve": { readonly serverId: number; readonly port: number };
  readonly "http.unserve": undefined;
  /** `port` is a fresh per-request port (side 0 of `counts`) to the server's endpoint `peer`. */
  readonly "http.connect": {
    readonly peerPid: number;
    readonly peer: number;
    readonly port: MessagePort;
    readonly counts: LinkCounts;
  };
  /** As `http.connect`; the server is the page (`peerPid` and `peer` 0), which never goes away. */
  readonly fetch: {
    readonly peerPid: 0;
    readonly peer: 0;
    readonly port: MessagePort;
    readonly counts: LinkCounts;
  };
  /** The route's own answer. */
  readonly photos: { readonly status: number; readonly body: string };
}

export type BrokerOp = keyof BrokerRequestArgs;
export const BROKER_OPS: readonly BrokerOp[];

/**
 * Errno-style failure: `ENOENT` (unknown address or process), `EADDRINUSE` (address or host:port
 * taken), `ECONNREFUSED` (no server at host:port), `EINVAL` (refused argument, such as a signal
 * outside `ProcessSignal`), or a Karst diagnostic code.
 */
export interface BrokerError {
  readonly code: string;
  readonly message: string;
  readonly metadata?: {
    readonly fault?: "system" | "user";
    readonly params?: Readonly<Record<string, unknown>>;
    readonly repair?: Readonly<{ id: string; params: Readonly<Record<string, unknown>> }>;
  };
}

// Page lifecycle and sandbox registry events.

export type BrokerEvent =
  /**
   * Broadcast to every live endpoint once the Worker behind broker endpoint `endpoint` (a process
   * or a thread) was terminated: the peer-gone signal of every counted pair with that peer.
   */
  | { readonly t: "peer-gone"; readonly endpoint: number }
  /**
   * A new connection for a listener; `port` is the listener's end (side 1 of `counts`,
   * transferred). `peer` is the connector's broker endpoint.
   */
  | {
      readonly t: "accept";
      readonly listenerId: number;
      readonly connectionId: number;
      readonly peerPid: number;
      readonly peer: number;
      readonly port: MessagePort;
      readonly counts: LinkCounts;
    }
  /**
   * A new request for a server; `port` is the server's end (side 1 of `counts`); pass it to
   * `serveOverPort`. `peer` is the caller's broker endpoint, 0 for the page.
   */
  | {
      readonly t: "http";
      readonly serverId: number;
      readonly peerPid: number;
      readonly peer: number;
      readonly port: MessagePort;
      readonly counts: LinkCounts;
    };

export type BrokerEventTag = BrokerEvent["t"];
export const BROKER_EVENTS: readonly BrokerEventTag[];

export type LinkCounts = SharedArrayBuffer;

export interface ChannelClient {
  request<T = unknown>(name: string, args: unknown, transfer?: readonly Transferable[]): Promise<T>;
  on(name: string, listener: (value: unknown) => void): () => void;
}
export interface BrokerClient {
  request<Op extends BrokerOp>(
    op: Op,
    args: BrokerRequestArgs[Op],
    transfer?: readonly Transferable[],
  ): Promise<BrokerReplyValues[Op]>;
  on<T extends BrokerEventTag>(
    tag: T,
    handler: (event: Extract<BrokerEvent, { t: T }>) => void,
  ): () => void;
  watchPeer(peer: number, onGone: () => void): () => void;
}
export function createBrokerClient(channel: ChannelClient): BrokerClient;

/** One end of a counted HTTP pair: the port, its counters, and the peer-gone subscription. */
export interface Link {
  readonly port: MessagePort;
  readonly counts: LinkCounts;
  /** Calls `onGone` once the peer's Worker ended; returns the unsubscribe. */
  readonly watch: (onGone: () => void) => () => void;
}

// ---------------------------------------------------------------------------------------------
// Byte-channel connection ports (§5).

export type ConnectionMessage =
  /** Data. The sender copies the chunk into a fresh buffer and transfers it. */
  | { readonly t: "d"; readonly b: ArrayBuffer }
  /** Half-close: the sender finished writing. */
  | { readonly t: "end" }
  /** Reset: the sender destroyed its end; the receiver ends and later writes fail with `EPIPE`. */
  | { readonly t: "rst" };

// ---------------------------------------------------------------------------------------------
// HTTP over a per-request counted pair (§6). Bodies are `chunk`/`end` messages on the pair, each
// answering one `pull` from the reading side: the caller pulls the response body, the server pulls
// the request body.

export type HttpHeaderList = ReadonlyArray<readonly [string, string]>;

/** Body messages, in both directions. */
export type HttpBodyMessage =
  /** Asks the peer for the next chunk of the body it sends. */
  | { readonly t: "pull" }
  /** One chunk, answering one `pull`; the buffer is a fresh copy, transferred. */
  | { readonly t: "chunk"; readonly b: ArrayBuffer }
  /** The body ended, answering one `pull`. */
  | { readonly t: "end" };

export type HttpCallerMessage =
  /** `body`: whether a request body follows (pulled by the server). */
  | {
      readonly t: "request";
      readonly url: string;
      readonly method: string;
      readonly headers: HttpHeaderList;
      readonly body: boolean;
    }
  /** The caller aborted or cancelled the response body: the server cuts the exchange. */
  | { readonly t: "abort" }
  | HttpBodyMessage;

export type HttpServerMessage =
  /** `body`: whether a response body follows (pulled by the caller). */
  | {
      readonly t: "response";
      readonly status: number;
      readonly statusText: string;
      readonly headers: HttpHeaderList;
      readonly body: boolean;
    }
  /** Before `response`: the request failed. After it: the response body was cut. */
  | { readonly t: "error"; readonly code: string; readonly message: string }
  | HttpBodyMessage;

/** Structurally `FetchHandler` from `@karst/os`. */
export type FetchHandler = (request: Request) => Promise<Response>;

/** Structurally `SharedByteChannelHold`: keeps the event loop alive until the release runs. */
export type Hold = () => () => void;

/**
 * Sends `request` over `link` (side 0) and resolves with the response, whose body is pulled from
 * the server as it is read. The response is the Node-semantics `Response` (`fetch-classes.js`): it
 * keeps every header the server sent, Set-Cookie included. `Host` is added from the URL when the
 * request names none. Aborting `signal` posts `abort` and rejects (or errors the body) with its
 * reason; cancelling the response body posts `abort`, which cancels the server's source. Rejects
 * (or errors the body) with the server's `error` (its `code` preserved), with `ECONNRESET` once the
 * server's Worker ended and everything it sent was read, or with `EPROTO` for a malformed reply.
 * A fetched response's final `url` and `redirected`, when the server sent them, are kept.
 * `hold` keeps the event loop alive while the response is pending and while a body read is pending.
 * Closes the port once the exchange ended.
 */
export function requestOverPort(
  link: Link,
  request: Request,
  options?: { readonly signal?: AbortSignal; readonly hold?: Hold },
): Promise<Response>;

/**
 * Answers the one request arriving over `link` (side 1) with `handler`. The handler's `Request` is
 * the Node-semantics class (`fetch-classes.js`), with `duplex: "half"`, every header the caller
 * sent, a body pulled from the caller as it is read, and a signal aborted by the caller's `abort`
 * (an abort or a cancel of the response body), by the caller's Worker ending (once everything it
 * sent was read), or by `signal` (the server cuts the exchange). A handler throw becomes `error`
 * `http-handler-failed`, or, with `codedFailures`, the thrown error's own string `code`; with
 * `forwardLocation` the response's `url` and `redirected` are sent with it; a request the handler cannot be given becomes `http-request-invalid`;
 * `Response.error()` becomes `ECONNRESET`. The response body is read only as the caller pulls it.
 * Resolves once the exchange ended; never rejects.
 */
export function serveOverPort(
  link: Link,
  handler: FetchHandler,
  options?: {
    readonly signal?: AbortSignal;
    readonly hold?: Hold;
    readonly codedFailures?: boolean;
    readonly forwardLocation?: boolean;
  },
): Promise<void>;

/** Sets a response's `url` and `redirected` (own properties, kept by `clone()`); returns it. */
export function setResponseLocation<R extends Response>(
  response: R,
  url: string,
  redirected: boolean,
): R;
