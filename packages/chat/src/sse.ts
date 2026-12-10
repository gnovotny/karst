// A small bounded `text/event-stream` frame reader over a fetch body (WHATWG HTML §9.2.6 subset).
//
// The browser shell's `closed-sse.ts` is not reused: it lives behind `@karst/browser-shell`'s
// internals, which this package does not depend on. Framework-free.

export interface HelmSseFrame {
  readonly id: string | null;
  readonly event: string | null;
  readonly data: string;
}

/** Thrown when the stream is not a well-formed, bounded event stream. */
class HelmSseFormatError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "HelmSseFormatError";
  }
}

/** Thrown when the stream delivered nothing, not even a heartbeat, for the idle bound. */
class HelmSseIdleError extends Error {
  constructor(idleMs: number) {
    super(`helm SSE stream was silent for ${String(idleMs)} ms`);
    this.name = "HelmSseIdleError";
  }
}

/**
 * Yields the frames each read of `body` completes, in order: one array per read that completes
 * any, so a consumer applies them in one task and the reactive flush after it covers them all.
 * Comment lines (heartbeats) and `retry` fields are ignored; a frame with no `data` line is not
 * dispatched. `maxEventChars` bounds the pending line plus the current event's accumulated fields,
 * in UTF-16 code units. With `idleMs`, a read that delivers nothing for that long ends the stream
 * with `HelmSseIdleError`: the connection is treated as dead so the caller reconnects. `onBytes`
 * runs for every non-empty chunk read, frames and heartbeats alike.
 */
export async function* readHelmSse(
  body: ReadableStream<Uint8Array>,
  maxEventChars: number,
  idleMs?: number,
  onBytes?: () => void,
): AsyncGenerator<readonly HelmSseFrame[]> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  // `buffer` holds only the unterminated tail; `scanned` of its chars are known to hold no newline,
  // so a long line arriving in many chunks is scanned once, not once per chunk.
  let buffer = "";
  let scanned = 0;
  let id: string | null = null;
  let event: string | null = null;
  let data: string[] | null = null;
  let eventChars = 0;

  const accept = (line: string): HelmSseFrame | null => {
    if (line === "") {
      const frame = data === null ? null : { id, event, data: data.join("\n") };
      id = null;
      event = null;
      data = null;
      eventChars = 0;
      return frame;
    }
    eventChars += line.length + 1;
    if (eventChars > maxEventChars)
      throw new HelmSseFormatError("helm SSE event exceeds its bound");
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const name = colon < 0 ? line : line.slice(0, colon);
    const raw = colon < 0 ? "" : line.slice(colon + 1);
    const value = raw.startsWith(" ") ? raw.slice(1) : raw;
    if (name === "id") id = value;
    else if (name === "event") event = value;
    else if (name === "data") (data ??= []).push(value);
    return null;
  };

  const read = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (idleMs === undefined) return reader.read();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silent = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new HelmSseIdleError(idleMs)), idleMs);
    });
    return Promise.race([reader.read(), silent]).finally(() => clearTimeout(timer));
  };

  try {
    while (true) {
      const { value, done } = await read();
      if (value !== undefined && value.length > 0) onBytes?.();
      try {
        buffer += decoder.decode(value, { stream: !done });
      } catch {
        throw new HelmSseFormatError("helm SSE stream is not UTF-8");
      }
      let start = 0;
      const frames: HelmSseFrame[] = [];
      while (true) {
        const newline = buffer.indexOf("\n", Math.max(start, scanned));
        if (newline < 0) break;
        const end =
          newline > start && buffer.charCodeAt(newline - 1) === 13 ? newline - 1 : newline;
        const line = buffer.slice(start, end);
        start = newline + 1;
        const frame = accept(line);
        if (frame !== null) frames.push(frame);
      }
      if (frames.length > 0) yield frames;
      if (start > 0) buffer = buffer.slice(start);
      scanned = buffer.length;
      if (eventChars + buffer.length > maxEventChars) {
        throw new HelmSseFormatError("helm SSE event exceeds its bound");
      }
      if (done) break;
    }
    // An event not terminated by a blank line is discarded, as the SSE rules require.
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The stream is already closed or errored.
    }
    reader.releaseLock();
  }
}
