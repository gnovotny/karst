// One HTTP exchange of the host application. The host serves a
// fetch-style handler; its routes read a `HostRequest` and answer through a `HostResponse`, which
// becomes the handler's `Response`: a finite reply, or a body the routes write while the reader
// pulls it. Nothing here touches a socket.
/** Lowercase field names; absent fields read as `undefined`. */
export type HostRequestHeaders = Readonly<Partial<Record<string, string>>>;

export interface HostRequest {
  readonly method: string;
  /** Origin-form request target: path and query. */
  readonly url: string;
  /** Lowercase names; a repeated field is joined as fetch `Headers` joins it. */
  readonly headers: HostRequestHeaders;
  /** Unread and unbounded: each reader applies its own size bound. */
  readonly body: ReadableStream<Uint8Array> | null;
  /** Aborted when the client went away. */
  readonly signal: AbortSignal;
}

export function hostRequestOf(request: Request): HostRequest {
  const url = new URL(request.url);
  return {
    method: request.method,
    url: `${url.pathname}${url.search}`,
    headers: Object.fromEntries(request.headers),
    body: request.body,
    signal: request.signal,
  };
}

/** Bytes a streamed body queues before `write` reports backpressure. */
export const HOST_RESPONSE_HIGH_WATER_BYTES = 16 * 1024;

export type HostResponseHeaders =
  | Readonly<Record<string, string>>
  | readonly (readonly [string, string])[];

/**
 * The answer side of one exchange. `respond` is a finite reply; `open` commits the status line of
 * a streamed body that `write`/`close` produce. A streamed body is pull-based: `write` returns false
 * once the reader stops taking bytes, and `onWritable` fires when it pulls again.
 */
export interface HostResponse {
  /** The status line was committed (`respond` or `open`). */
  readonly committed: boolean;
  /** The body ended: `respond`, `close` or `abort`. */
  readonly ended: boolean;
  /** The reader went away or the body was aborted. */
  readonly aborted: boolean;
  /** Aborted with {@link aborted}; never on a completed body. */
  readonly signal: AbortSignal;
  /** Streamed bytes not yet pulled by the reader. */
  readonly bufferedBytes: number;
  respond(status: number, headers?: HostResponseHeaders, body?: string | Uint8Array | null): void;
  open(status: number, headers?: HostResponseHeaders): void;
  write(chunk: string | Uint8Array): boolean;
  close(): void;
  /** Cut the exchange: an error body after `open`, a network error before it. */
  abort(reason?: unknown): void;
  /** Returns the unsubscribe function. */
  onWritable(listener: () => void): () => void;
  /** Fires once, after the body ended or was aborted. Returns the unsubscribe function. */
  onClosed(listener: () => void): () => void;
}

const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);
const encoder = new TextEncoder();

function headersOf(input: HostResponseHeaders | undefined): Headers {
  const headers = new Headers();
  if (input === undefined) return headers;
  for (const [name, value] of Array.isArray(input) ? input : Object.entries(input)) {
    headers.append(name, value);
  }
  return headers;
}

class HostResponseSink implements HostResponse {
  readonly #abort = new AbortController();
  readonly #writable = new Set<() => void>();
  readonly #closed = new Set<() => void>();
  readonly #resolve: (response: Response) => void;
  #controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  #committed = false;
  #ended = false;
  #closedFired = false;

  constructor(resolve: (response: Response) => void, requestSignal: AbortSignal | undefined) {
    this.#resolve = resolve;
    if (requestSignal?.aborted === true) this.#onRequestAbort();
    else requestSignal?.addEventListener("abort", () => this.#onRequestAbort(), { once: true });
  }

  get committed(): boolean {
    return this.#committed;
  }
  get ended(): boolean {
    return this.#ended;
  }
  get aborted(): boolean {
    return this.#abort.signal.aborted;
  }
  get signal(): AbortSignal {
    return this.#abort.signal;
  }
  get bufferedBytes(): number {
    const desired = this.#controller?.desiredSize;
    return desired === undefined || desired === null
      ? 0
      : Math.max(0, HOST_RESPONSE_HIGH_WATER_BYTES - desired);
  }

  /** Hand over the status line. A construction failure leaves the response uncommitted. */
  #commit(response: () => Response): void {
    if (this.#committed) throw new Error("host response already committed");
    const value = response();
    this.#committed = true;
    this.#resolve(value);
  }

  respond(status: number, headers?: HostResponseHeaders, body?: string | Uint8Array | null): void {
    this.#commit(() => {
      const wire = headersOf(headers);
      const bytes =
        body === undefined || body === null || NULL_BODY_STATUS.has(status)
          ? null
          : typeof body === "string"
            ? encoder.encode(body)
            : body;
      return new Response(bytes as Uint8Array<ArrayBuffer> | null, { status, headers: wire });
    });
    this.#ended = true;
    queueMicrotask(() => this.#fireClosed());
  }

  open(status: number, headers?: HostResponseHeaders): void {
    if (this.#ended) {
      // The reader left before the status line: nobody takes this body.
      this.#commit(() => Response.error());
      return;
    }
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    this.#commit(
      () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              start: (started) => {
                controller = started;
              },
              pull: () => {
                for (const listener of [...this.#writable]) listener();
              },
              cancel: (reason) => {
                this.#markAborted(reason);
              },
            },
            { highWaterMark: HOST_RESPONSE_HIGH_WATER_BYTES, size: (chunk) => chunk.byteLength },
          ),
          { status, headers: headersOf(headers) },
        ),
    );
    this.#controller = controller;
  }

  write(chunk: string | Uint8Array): boolean {
    const controller = this.#controller;
    if (controller === undefined || this.#ended) return false;
    controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
    return (controller.desiredSize ?? 0) > 0;
  }

  close(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#controller?.close();
    queueMicrotask(() => this.#fireClosed());
  }

  abort(reason?: unknown): void {
    // An uncommitted exchange always resolves, even when the reader already left: the transport
    // waits on its answer.
    if (!this.#committed) {
      this.#markAborted(reason);
      this.#commit(() => Response.error());
      return;
    }
    if (this.aborted) return;
    const wasEnded = this.#ended;
    this.#markAborted(reason);
    if (!wasEnded) this.#controller?.error(reason ?? new Error("host response aborted"));
  }

  onWritable(listener: () => void): () => void {
    this.#writable.add(listener);
    return () => {
      this.#writable.delete(listener);
    };
  }

  onClosed(listener: () => void): () => void {
    if (this.#closedFired) {
      queueMicrotask(listener);
      return () => undefined;
    }
    this.#closed.add(listener);
    return () => {
      this.#closed.delete(listener);
    };
  }

  #onRequestAbort(): void {
    if (this.#ended) return;
    const controller = this.#controller;
    this.#markAborted(new Error("client went away"));
    controller?.error(new Error("client went away"));
  }

  #markAborted(reason: unknown): void {
    if (this.#abort.signal.aborted) return;
    this.#ended = true;
    this.#abort.abort(reason);
    this.#fireClosed();
  }

  #fireClosed(): void {
    if (this.#closedFired) return;
    this.#closedFired = true;
    this.#writable.clear();
    const listeners = [...this.#closed];
    this.#closed.clear();
    for (const listener of listeners) listener();
  }
}

/** A response sink and the `Response` it becomes once its status line is committed. */
export function createHostResponse(requestSignal?: AbortSignal): {
  readonly response: HostResponse;
  readonly result: Promise<Response>;
} {
  let resolve!: (response: Response) => void;
  const result = new Promise<Response>((done) => {
    resolve = done;
  });
  return { response: new HostResponseSink(resolve, requestSignal), result };
}

/**
 * Run one exchange: `serve` answers through the response; a throw, or a return without an
 * answer, goes to `fail`, which answers or cuts the exchange. Resolves with the `Response` once the
 * status line is committed.
 */
export function serveHostExchange(
  request: Request,
  serve: (request: HostRequest, response: HostResponse) => Promise<void>,
  fail: (response: HostResponse, error: unknown) => void,
): Promise<Response> {
  const { response, result } = createHostResponse(request.signal);
  const failSafely = (error: unknown): void => {
    try {
      fail(response, error);
    } catch {
      // The failure answer itself failed: nothing coded can be sent any more.
    }
    if (!response.committed) response.abort(error);
  };
  void serve(hostRequestOf(request), response).then(() => {
    if (!response.committed) failSafely(new Error("host route completed without an answer"));
  }, failSafely);
  return result;
}
