export interface ClosedSseRecord {
  readonly id: string;
  readonly event: string;
  readonly data: string;
}

export interface ClosedSseBounds {
  readonly maxEventBytes: number;
  readonly maxFieldBytes: number;
}

const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

/** One line from its pending chunks plus the tail of the chunk that completed it (one copy, once). */
function joinLine(pending: readonly Uint8Array[], tail: Uint8Array, total: number): Uint8Array {
  if (pending.length === 0) return tail;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of pending) {
    out.set(part, at);
    at += part.byteLength;
  }
  out.set(tail, at);
  return out;
}

/**
 * Shared bounded fetch-stream SSE parser. Protocol owners inject their closed id decoder.
 *
 * Linear in the stream: byte counts come from chunk lengths, each chunk is scanned for the line
 * terminator once, an incomplete line is kept as its chunks (never re-sliced or re-encoded), and a
 * line is decoded once when it completes.
 */
export async function* readClosedSse(
  response: Response,
  bounds: ClosedSseBounds,
  ownEventId: (value: unknown) => string,
  label: string,
): AsyncGenerator<ClosedSseRecord> {
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!response.ok || contentType !== "text/event-stream" || response.body === null) {
    throw new TypeError(`${label} event stream response is invalid`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let firstLine = true;
  let eventBytes = 0;
  let id: string | undefined;
  let event: string | undefined;
  let data: string[] = [];

  const reset = (): void => {
    eventBytes = 0;
    id = undefined;
    event = undefined;
    data = [];
  };
  /** `lineRaw` is one line without its terminator; a trailing carriage return is not part of the line. */
  const acceptLine = (lineRaw: Uint8Array): ClosedSseRecord | undefined => {
    const bytes =
      lineRaw.byteLength > 0 && lineRaw[lineRaw.byteLength - 1] === CARRIAGE_RETURN
        ? lineRaw.byteLength - 1
        : lineRaw.byteLength;
    const lineBytes = bytes + 1;
    if (lineBytes > bounds.maxFieldBytes)
      throw new RangeError(`${label} SSE field exceeds field bound`);
    eventBytes += lineBytes;
    if (eventBytes > bounds.maxEventBytes)
      throw new RangeError(`${label} SSE event exceeds event bound`);
    let line = decoder.decode(bytes === lineRaw.byteLength ? lineRaw : lineRaw.subarray(0, bytes));
    if (firstLine) {
      firstLine = false;
      if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
    }
    if (line === "") {
      if (id === undefined && event === undefined && data.length === 0) {
        reset();
        return undefined;
      }
      if (id === undefined || event === undefined || data.length === 0) {
        throw new TypeError(`${label} SSE event is structurally incomplete`);
      }
      const complete = Object.freeze({ id: ownEventId(id), event, data: data.join("\n") });
      reset();
      return complete;
    }
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const name = colon < 0 ? line : line.slice(0, colon);
    const raw = colon < 0 ? "" : line.slice(colon + 1);
    const value = raw.startsWith(" ") ? raw.slice(1) : raw;
    if (name === "id") {
      if (id !== undefined || value === "" || value.includes("\0")) {
        throw new TypeError(`${label} SSE id field is invalid`);
      }
      id = value;
    } else if (name === "event") {
      if (event !== undefined || value === "")
        throw new TypeError(`${label} SSE event field is invalid`);
      event = value;
    } else if (name === "data") {
      data.push(value);
    } else {
      throw new TypeError(`${label} SSE field ${name} is not allowed`);
    }
    return undefined;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value !== undefined && value.byteLength > 0) {
        let start = 0;
        while (true) {
          const newline = value.indexOf(NEWLINE, start);
          if (newline < 0) break;
          const tail = value.subarray(start, newline);
          const complete = acceptLine(joinLine(pending, tail, pendingBytes + tail.byteLength));
          pending = [];
          pendingBytes = 0;
          start = newline + 1;
          if (complete !== undefined) yield complete;
        }
        if (start < value.byteLength) {
          const rest = start === 0 ? value : value.subarray(start);
          pending.push(rest);
          pendingBytes += rest.byteLength;
          if (pendingBytes > bounds.maxFieldBytes)
            throw new RangeError(`${label} SSE field exceeds field bound`);
        }
      }
      if (done) break;
    }
    if (pendingBytes > 0) {
      const complete = acceptLine(joinLine(pending, new Uint8Array(0), pendingBytes));
      pending = [];
      pendingBytes = 0;
      if (complete !== undefined) yield complete;
    }
    if (id !== undefined || event !== undefined || data.length > 0) {
      throw new TypeError(`${label} SSE stream ended mid-event`);
    }
  } finally {
    reader.releaseLock();
  }
}
