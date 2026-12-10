/**
 * The stream mux's frames: virtual streams of one tab inside one long-lived carrier. The gateway and
 * the page both import this module. Nothing here names the carrier (today an SSE response plus
 * control POSTs; a WebSocket could carry the same frames), so it holds no SSE or HTTP framing.
 *
 * Every decoder is strict: an unknown `t`, a missing or extra field, or a value out of range is a
 * coded {@link StreamMuxProtocolError}, never skipped.
 */

/** The protocol version a `hello` names; any other ends the page's carrier and reloads it. */
export const STREAM_MUX_VERSION = 1;
/** The carrier: one per client id. A new one ends the previous one and every stream it held. */
export const STREAM_MUX_PATH = "/__karst/mux";
/** Client frames for the carrier named by `mux`, as `{"mux":"<id>","frames":[…]}`. */
export const STREAM_MUX_CONTROL_PATH = "/__karst/mux/control";

/** The three inner requests a virtual stream may run; the comparison is exact, before any parsing. */
export const STREAM_MUX_ROUTES = Object.freeze([
  Object.freeze({ method: "GET", path: "/__karst/project/events" }),
  Object.freeze({ method: "GET", path: "/__karst/conversations/events" }),
  Object.freeze({ method: "POST", path: "/_server/query-refresh" }),
] as const);

/** Most UTF-16 code units in one `data` frame's `d`. */
export const STREAM_MUX_DATA_MAX_UNITS = 64 * 1024;
/** Most bytes in one control request body. */
export const STREAM_MUX_CONTROL_MAX_BYTES = 64 * 1024;
/** Most bytes in one carrier event; above a JSON-escaped full `data` frame (about 400 KiB). */
export const STREAM_MUX_EVENT_MAX_BYTES = 512 * 1024;
/** The carrier's heartbeat period. */
export const STREAM_MUX_HEARTBEAT_MS = 15_000;
/** A carrier silent this long is dead. */
export const STREAM_MUX_IDLE_MS = 45_000;
/** A control request unanswered this long ends its carrier. */
export const STREAM_MUX_CONTROL_TIMEOUT_MS = 15_000;
/** Most frames in one control batch. */
export const STREAM_MUX_BATCH_MAX_FRAMES = 256;
/** Most header pairs on one open frame, either direction. */
export const STREAM_MUX_HEADERS_MAX = 64;

/**
 * Header names a mux frame never carries: hop-by-hop names and `content-length`, which describe one
 * HTTP message, not the virtual stream's body.
 */
export const STREAM_MUX_HOP_BY_HOP: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
]);

/** Close codes the gateway sends. */
export type StreamMuxCloseCode =
  | "mux-path-refused"
  | "mux-set-cookie"
  | "mux-inner-failed"
  | "mux-body-not-utf8";

export type StreamMuxMethod = "GET" | "POST";
export type StreamMuxHeaders = readonly (readonly [name: string, value: string])[];

export interface StreamMuxHelloFrame {
  readonly t: "hello";
  readonly v: number;
  readonly mux: string;
}
export interface StreamMuxHeadFrame {
  readonly t: "open";
  readonly s: number;
  readonly status: number;
  readonly headers: StreamMuxHeaders;
}
export interface StreamMuxDataFrame {
  readonly t: "data";
  readonly s: number;
  readonly d: string;
}
export interface StreamMuxCloseFrame {
  readonly t: "close";
  readonly s: number;
  readonly error?: string;
}
export type StreamMuxServerFrame =
  | StreamMuxHelloFrame
  | StreamMuxHeadFrame
  | StreamMuxDataFrame
  | StreamMuxCloseFrame;

export interface StreamMuxOpenFrame {
  readonly t: "open";
  readonly s: number;
  readonly method: StreamMuxMethod;
  /** Any string on the wire; the gateway refuses one outside {@link STREAM_MUX_ROUTES} by a close. */
  readonly path: string;
  readonly headers: StreamMuxHeaders;
  readonly body?: string;
}
export type StreamMuxClientFrame = StreamMuxOpenFrame | StreamMuxCloseFrame;

export interface StreamMuxControlBatch {
  readonly mux: string;
  readonly frames: readonly StreamMuxClientFrame[];
}

export type StreamMuxProtocolCode =
  | "mux-frame-invalid"
  | "mux-batch-invalid"
  | "mux-version-refused";

/** A frame or batch that does not decode. Never skipped: the carrier ends, or the batch is a 400. */
export class StreamMuxProtocolError extends TypeError {
  readonly code: StreamMuxProtocolCode;
  constructor(code: StreamMuxProtocolCode, message: string) {
    super(`${message} (${code})`);
    this.name = "StreamMuxProtocolError";
    this.code = code;
  }
}

const SESSION_ID = /^[0-9a-f]{32}$/;
const ERROR_CODE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** RFC 9110 token, lowercase only: both sides send header names as `Headers` iterates them. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]{1,256}$/;
/** A ByteString without CR, LF or NUL: what `Headers` accepts on both sides. */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]{0,8192}$/;

const invalid = (message: string): never => {
  throw new StreamMuxProtocolError("mux-frame-invalid", message);
};

/** Whether `method` and `path` name one of the three stream routes, exactly. */
export function isStreamMuxRoute(method: string, path: string): boolean {
  return STREAM_MUX_ROUTES.some((route) => route.method === method && route.path === path);
}

export function isStreamMuxSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID.test(value);
}

function record(value: unknown, fields: readonly string[], optional: readonly string[] = []) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    invalid("mux frame is not an object");
  const object = value as Record<string, unknown>;
  for (const key of Object.keys(object)) {
    if (!fields.includes(key) && !optional.includes(key))
      invalid(`mux frame field ${key} is not allowed`);
  }
  for (const key of fields) if (!(key in object)) invalid(`mux frame field ${key} is missing`);
  return object;
}

function streamId(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    invalid("mux stream id is not a positive integer");
  return value as number;
}

function headerList(value: unknown): StreamMuxHeaders {
  if (!Array.isArray(value) || value.length > STREAM_MUX_HEADERS_MAX)
    invalid("mux headers are not a bounded list");
  return Object.freeze(
    (value as unknown[]).map((raw) => {
      const pair = raw as unknown[];
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== "string" ||
        typeof pair[1] !== "string" ||
        !HEADER_NAME.test(pair[0]) ||
        !HEADER_VALUE.test(pair[1]) ||
        STREAM_MUX_HOP_BY_HOP.has(pair[0])
      )
        invalid("mux header pair is invalid");
      return Object.freeze([pair[0] as string, pair[1] as string] as const);
    }),
  );
}

function closeFrame(object: Record<string, unknown>): StreamMuxCloseFrame {
  const s = streamId(object.s);
  if (object.error === undefined) return Object.freeze({ t: "close", s });
  if (typeof object.error !== "string" || !ERROR_CODE.test(object.error))
    invalid("mux close error is not a code");
  return Object.freeze({ t: "close", s, error: object.error as string });
}

/** One server frame from its JSON text. */
export function decodeStreamMuxServerFrame(text: string): StreamMuxServerFrame {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return invalid("mux frame is not JSON");
  }
  const t = (value as { t?: unknown } | null)?.t;
  switch (t) {
    case "hello": {
      const object = record(value, ["t", "v", "mux"]);
      if (typeof object.v !== "number" || !Number.isSafeInteger(object.v) || object.v < 1)
        invalid("mux hello version is invalid");
      if (!isStreamMuxSessionId(object.mux)) invalid("mux hello session id is invalid");
      return Object.freeze({ t, v: object.v as number, mux: object.mux as string });
    }
    case "open": {
      const object = record(value, ["t", "s", "status", "headers"]);
      const s = streamId(object.s);
      if (
        typeof object.status !== "number" ||
        !Number.isInteger(object.status) ||
        object.status < 200 ||
        object.status > 599
      )
        invalid("mux head status is invalid");
      return Object.freeze({
        t,
        s,
        status: object.status as number,
        headers: headerList(object.headers),
      });
    }
    case "data": {
      const object = record(value, ["t", "s", "d"]);
      const s = streamId(object.s);
      if (
        typeof object.d !== "string" ||
        object.d.length === 0 ||
        object.d.length > STREAM_MUX_DATA_MAX_UNITS
      )
        invalid("mux data is empty or over its bound");
      return Object.freeze({ t, s, d: object.d as string });
    }
    case "close":
      return closeFrame(record(value, ["t", "s"], ["error"]));
    default:
      return invalid("mux frame type is unknown");
  }
}

/** One client frame, already parsed from its batch. */
export function decodeStreamMuxClientFrame(value: unknown): StreamMuxClientFrame {
  const t = (value as { t?: unknown } | null)?.t;
  if (t === "close") return closeFrame(record(value, ["t", "s"]));
  if (t !== "open") return invalid("mux frame type is unknown");
  const object = record(value, ["t", "s", "method", "path", "headers"], ["body"]);
  const s = streamId(object.s);
  if (object.method !== "GET" && object.method !== "POST") invalid("mux open method is invalid");
  if (typeof object.path !== "string" || object.path.length === 0 || object.path.length > 2048)
    invalid("mux open path is invalid");
  const headers = headerList(object.headers);
  if (object.body !== undefined && (typeof object.body !== "string" || object.method === "GET"))
    invalid("mux open body is invalid");
  return Object.freeze({
    t,
    s,
    method: object.method as StreamMuxMethod,
    path: object.path as string,
    headers,
    ...(object.body === undefined ? {} : { body: object.body as string }),
  });
}

/**
 * A control batch, validated whole: one bad frame refuses all of it. Ids must rise strictly within
 * the batch; the session checks that its first open is above its last one.
 */
export function decodeStreamMuxControlBatch(value: unknown): StreamMuxControlBatch {
  try {
    const object = record(value, ["mux", "frames"]);
    if (!isStreamMuxSessionId(object.mux)) invalid("mux control session id is invalid");
    if (
      !Array.isArray(object.frames) ||
      object.frames.length === 0 ||
      object.frames.length > STREAM_MUX_BATCH_MAX_FRAMES
    )
      invalid("mux control frames are not a bounded list");
    let last = 0;
    const frames = (object.frames as unknown[]).map((raw) => {
      const frame = decodeStreamMuxClientFrame(raw);
      if (frame.t === "open") {
        if (frame.s <= last) invalid("mux open ids do not rise");
        last = frame.s;
      }
      return frame;
    });
    return Object.freeze({ mux: object.mux as string, frames: Object.freeze(frames) });
  } catch (error) {
    if (error instanceof StreamMuxProtocolError && error.code === "mux-frame-invalid")
      throw new StreamMuxProtocolError("mux-batch-invalid", error.message);
    throw error;
  }
}

/** A frame's wire text. Encoding never validates: callers build frames from owned values. */
export function encodeStreamMuxFrame(
  frame: StreamMuxServerFrame | StreamMuxClientFrame | StreamMuxControlBatch,
): string {
  return JSON.stringify(frame);
}

/**
 * `text` as pieces of at most `max` UTF-16 code units, never splitting a surrogate pair, so each
 * piece encodes to exactly its own UTF-8 bytes and the pieces' bytes join to the text's.
 */
export function splitStreamMuxText(text: string, max = STREAM_MUX_DATA_MAX_UNITS): string[] {
  if (max < 2) throw new RangeError("mux split bound must hold a surrogate pair");
  const pieces: string[] = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(at + max, text.length);
    if (end < text.length) {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    }
    pieces.push(text.slice(at, end));
    at = end;
  }
  return pieces;
}
