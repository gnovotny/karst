// A raw reader of a stream mux carrier: each SSE event one `data:` line holding one frame.
import {
  decodeStreamMuxServerFrame,
  type StreamMuxServerFrame,
} from "@karst/browser-shell/stream-mux-protocol";

export interface CarrierFrames {
  /** Every frame read so far, in carrier order. */
  readonly seen: StreamMuxServerFrame[];
  /** The next frame; undefined once the carrier ended. */
  next(): Promise<StreamMuxServerFrame | undefined>;
  /** Reads up to and including the first frame `match` accepts. */
  until(match: (frame: StreamMuxServerFrame) => boolean): Promise<StreamMuxServerFrame[]>;
  /** Reads to the carrier's end. */
  end(): Promise<StreamMuxServerFrame[]>;
  cancel(): Promise<void>;
  readonly heartbeats: number;
}

export function carrierFrames(body: ReadableStream<Uint8Array>): CarrierFrames {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const ready: StreamMuxServerFrame[] = [];
  const seen: StreamMuxServerFrame[] = [];
  let buffer = "";
  let done = false;
  let heartbeats = 0;
  const fill = async (): Promise<void> => {
    while (ready.length === 0 && !done) {
      const part = await reader.read();
      if (part.done) {
        done = true;
        break;
      }
      buffer += decoder.decode(part.value, { stream: true });
      for (let at = buffer.indexOf("\n\n"); at >= 0; at = buffer.indexOf("\n\n")) {
        const event = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        if (event.startsWith(":")) {
          heartbeats += 1;
          continue;
        }
        if (!event.startsWith("data: ") || event.includes("\n"))
          throw new Error(`carrier event is not one data line: ${event}`);
        ready.push(decodeStreamMuxServerFrame(event.slice("data: ".length)));
      }
    }
  };
  const next = async (): Promise<StreamMuxServerFrame | undefined> => {
    await fill();
    const frame = ready.shift();
    if (frame !== undefined) seen.push(frame);
    return frame;
  };
  return {
    seen,
    next,
    async until(match) {
      const read: StreamMuxServerFrame[] = [];
      for (;;) {
        const frame = await next();
        if (frame === undefined) throw new Error("carrier ended before the expected frame");
        read.push(frame);
        if (match(frame)) return read;
      }
    },
    async end() {
      const read: StreamMuxServerFrame[] = [];
      for (let frame = await next(); frame !== undefined; frame = await next()) read.push(frame);
      return read;
    },
    cancel: () => reader.cancel(),
    get heartbeats() {
      return heartbeats;
    },
  };
}
