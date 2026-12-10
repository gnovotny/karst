// An in-memory HostResponse for route tests that observe frames as they are written.
import type { HostResponse, HostResponseHeaders } from "../../src/http-exchange.js";

export class HostResponseDouble implements HostResponse {
  readonly chunks: string[] = [];
  readonly headers: Record<string, string> = {};
  statusCode = 0;
  /** `close` was called. */
  writableEnded = false;
  /** What `write` reports: false simulates a reader that stopped pulling. */
  accepts = true;
  /** `write` throws, as a writer that lost its transport mid-call. */
  throws = false;
  committed = false;
  ended = false;
  bufferedBytes = 0;
  readonly #abort = new AbortController();
  readonly #writable = new Set<() => void>();
  readonly #closed = new Set<() => void>();

  constructor(readonly onWrite?: () => void) {}

  get aborted(): boolean { return this.#abort.signal.aborted; }
  get signal(): AbortSignal { return this.#abort.signal; }

  #head(status: number, headers: HostResponseHeaders | undefined): void {
    if (this.committed) throw new Error("already committed");
    this.committed = true;
    this.statusCode = status;
    for (const [name, value] of Array.isArray(headers) ? headers : Object.entries(headers ?? {})) {
      this.headers[name] = value;
    }
  }

  respond(status: number, headers?: HostResponseHeaders, body?: string | Uint8Array | null): void {
    this.#head(status, headers);
    if (body !== undefined && body !== null) {
      this.chunks.push(typeof body === "string" ? body : new TextDecoder().decode(body));
    }
    this.close();
  }

  open(status: number, headers?: HostResponseHeaders): void {
    this.#head(status, headers);
  }

  write(chunk: string | Uint8Array): boolean {
    if (this.throws) throw new Error("socket closed");
    this.onWrite?.();
    this.chunks.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
    return this.accepts;
  }

  close(): void {
    this.writableEnded = true;
    this.ended = true;
    this.#fireClosed();
  }

  abort(): void {
    this.ended = true;
    this.#abort.abort();
    this.#fireClosed();
  }

  onWritable(listener: () => void): () => void {
    this.#writable.add(listener);
    return () => { this.#writable.delete(listener); };
  }

  onClosed(listener: () => void): () => void {
    this.#closed.add(listener);
    return () => { this.#closed.delete(listener); };
  }

  /** The reader pulled again. */
  drain(): void {
    for (const listener of [...this.#writable]) listener();
  }

  /** The reader went away. */
  disconnect(): void {
    this.abort();
  }

  #fireClosed(): void {
    const listeners = [...this.#closed];
    this.#closed.clear();
    for (const listener of listeners) listener();
  }
}
