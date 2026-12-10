// The loopback WISP v1 relay for dogfood and the relay harness.
// The hosted karstbox chooses its own relay; this speaks the same protocol over
// a plain WebSocket on loopback, with no dependency: the WebSocket handshake and framing (RFC 6455)
// and WISP's four v1 packets are small.
//
// It records every CONNECT (host, port, time) and the first bytes the client sent on each stream,
// and applies the relay's host allow-list (`admit`). An admitted stream is either connected to
// `forward(host, port)` (a measurement against the real host) or, by default, refused with
// `0x44` (connection refused) once the client's first bytes arrived: the client's TLS stays
// end-to-end, so a test cannot answer a real host's handshake, but the CONNECT and the TLS
// ClientHello prove the request took the relay.
import { createHash, randomBytes } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CONNECT = 0x01;
const DATA = 0x02;
const CONTINUE = 0x03;
const CLOSE = 0x04;
/** Stream buffer the relay grants: the client may send this many DATA packets before a CONTINUE. */
const BUFFER = 128;
const CLOSE_VOLUNTARY = 0x02;
const CLOSE_REFUSED = 0x44;
const CLOSE_BLOCKED = 0x48;
const CLOSE_INVALID = 0x41;
const CLOSE_UNREACHABLE = 0x42;
const CLOSE_NETWORK = 0x03;

export interface WispConnect {
  readonly host: string;
  readonly port: number;
  /** Milliseconds since the relay started. */
  readonly atMs: number;
  readonly admitted: boolean;
  /** The first DATA payload's leading bytes (a TLS ClientHello starts 0x16 0x03). */
  firstBytes?: number[];
}

export interface WispRelay {
  /** `ws://127.0.0.1:<port>/`. */
  readonly url: string;
  readonly origin: string;
  readonly connects: readonly WispConnect[];
  /** The CONNECT records of streams still open: the relay has not sent or received their CLOSE. */
  open(): WispConnect[];
  close(): Promise<void>;
}

export interface WispRelayOptions {
  /** The relay's host allow-list; a refused CONNECT is closed `0x48` (blocked). */
  readonly admit: (host: string) => boolean;
  /** Where an admitted stream connects; without it the stream is refused after its first bytes. */
  readonly forward?: (
    host: string,
    port: number,
  ) => { readonly host: string; readonly port: number };
}

function packet(type: number, stream: number, payload: Uint8Array = new Uint8Array()): Buffer {
  const bytes = Buffer.alloc(5 + payload.byteLength);
  bytes[0] = type;
  bytes.writeUInt32LE(stream, 1);
  bytes.set(payload, 5);
  return bytes;
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

/** One unmasked server frame (binary, or `opcode`). */
function frame(payload: Uint8Array, opcode = 0x2): Buffer {
  const length = payload.byteLength;
  const head =
    length < 126
      ? Buffer.from([0x80 | opcode, length])
      : length < 65_536
        ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff])
        : (() => {
            const big = Buffer.alloc(10);
            big[0] = 0x80 | opcode;
            big[1] = 127;
            big.writeBigUInt64BE(BigInt(length), 2);
            return big;
          })();
  return Buffer.concat([head, payload]);
}

/** Calls `onMessage` with each complete (reassembled, unmasked) client message. */
function readFrames(
  socket: Duplex,
  head: Buffer,
  onMessage: (opcode: number, payload: Buffer) => void,
): void {
  let pending = Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let fragmentOpcode = 0;
  const read = (chunk: Buffer): void => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (socket.destroyed || socket.writableEnded) return;
      if (pending.length < 2) return;
      const fin = (pending[0]! & 0x80) !== 0;
      const opcode = pending[0]! & 0x0f;
      const masked = (pending[1]! & 0x80) !== 0;
      let length = pending[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (pending.length < 4) return;
        length = pending.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (pending.length < 10) return;
        const wide = pending.readBigUInt64BE(2);
        if (wide > BigInt(Number.MAX_SAFE_INTEGER)) {
          socket.destroy();
          return;
        }
        length = Number(wide);
        offset = 10;
      }
      if (!masked) {
        socket.destroy();
        return;
      }
      const mask = masked ? pending.subarray(offset, offset + 4) : undefined;
      if (masked) offset += 4;
      if (pending.length < offset + length) return;
      const payload = Buffer.from(pending.subarray(offset, offset + length));
      pending = pending.subarray(offset + length);
      if (mask !== undefined)
        for (let index = 0; index < payload.length; index += 1) payload[index]! ^= mask[index % 4]!;
      if (opcode >= 0x8) {
        onMessage(opcode, payload);
        continue;
      }
      if (opcode !== 0) fragmentOpcode = opcode;
      fragments.push(payload);
      if (fin) {
        onMessage(fragmentOpcode, Buffer.concat(fragments));
        fragments = [];
      }
    }
  };
  socket.on("data", read);
  if (head.length > 0) read(head);
}

export async function startWispRelay(options: WispRelayOptions): Promise<WispRelay> {
  const started = performance.now();
  const connects: WispConnect[] = [];
  const sockets = new Set<Duplex>();
  const live = new Set<Map<number, { record: WispConnect }>>();
  const server = createServer((_request, response) => {
    response.writeHead(426).end();
  });
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    sockets.add(socket);
    const streams = new Map<
      number,
      { record: WispConnect; upstream?: Socket; available: number; pending: number }
    >();
    live.add(streams);
    let blocked = false;
    const cleanup = (): void => {
      for (const entry of streams.values()) entry.upstream?.destroy();
      streams.clear();
      live.delete(streams);
      sockets.delete(socket);
    };
    socket.on("close", cleanup);
    socket.on("end", () => {
      cleanup();
      socket.destroy();
    });
    socket.on("error", () => {
      cleanup();
      socket.destroy();
    });
    socket.on("drain", () => {
      blocked = false;
      for (const entry of streams.values()) entry.upstream?.resume();
    });
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(key + GUID)
      .digest("base64");
    const protocol = request.headers["sec-websocket-protocol"]?.split(",")[0]?.trim();
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
        "",
        "",
      ].join("\r\n"),
    );
    const sendFrame = (bytes: Buffer): void => {
      if (socket.destroyed || socket.writableEnded) return;
      if (!socket.write(bytes)) {
        blocked = true;
        // The WebSocket is shared by every stream: stop reading upstream data until it drains.
        for (const entry of streams.values()) entry.upstream?.pause();
      }
    };
    const send = (bytes: Buffer): void => sendFrame(frame(bytes));
    const close = (stream: number, reason: number): void => {
      const entry = streams.get(stream);
      if (entry === undefined) return;
      streams.delete(stream);
      entry.upstream?.destroy();
      send(packet(CLOSE, stream, Uint8Array.of(reason)));
    };
    // WISP v1's initial CONTINUE grants each stream BUFFER DATA packets. Refill an exhausted
    // batch only after its writes finish, so the client cannot outrun upstream backpressure.
    send(packet(CONTINUE, 0, u32(BUFFER)));
    readFrames(socket, head, (opcode, message) => {
      if (opcode === 0x8) {
        cleanup();
        socket.end(frame(new Uint8Array(), 0x8));
        return;
      }
      if (opcode === 0x9) {
        sendFrame(frame(message, 0xa));
        return;
      }
      if (opcode !== 0x2 || message.length < 5) return;
      const type = message[0]!;
      const stream = message.readUInt32LE(1);
      const payload = message.subarray(5);
      if (type === CONNECT) {
        // Only TCP is supported. Invalid CONNECTs get a coded CLOSE; duplicate ids terminate
        // the connection rather than replacing a live upstream socket.
        if (stream === 0 || streams.has(stream)) {
          socket.destroy();
          return;
        }
        if (payload.length < 4 || payload[0] !== 1 || payload.readUInt16LE(1) === 0) {
          send(packet(CLOSE, stream, Uint8Array.of(CLOSE_INVALID)));
          return;
        }
        const port = payload.readUInt16LE(1);
        const host = payload.subarray(3).toString("utf8");
        const admitted = options.admit(host);
        const record: WispConnect = { host, port, atMs: performance.now() - started, admitted };
        connects.push(record);
        if (!admitted) {
          send(packet(CLOSE, stream, Uint8Array.of(CLOSE_BLOCKED)));
          return;
        }
        const entry: {
          record: WispConnect;
          upstream?: Socket;
          available: number;
          pending: number;
        } = { record, available: BUFFER, pending: 0 };
        streams.set(stream, entry);
        if (options.forward !== undefined) {
          try {
            const target = options.forward(host, port);
            // net.connect uses the operating system's DNS resolver; no page or DoH route exists.
            const upstream = connect(target.port, target.host);
            entry.upstream = upstream;
            if (blocked) upstream.pause();
            upstream.on("data", (bytes: Buffer) => send(packet(DATA, stream, bytes)));
            upstream.on("end", () => close(stream, CLOSE_VOLUNTARY));
            upstream.on("error", (error: NodeJS.ErrnoException) =>
              close(
                stream,
                error.code === "ENOTFOUND" || error.code === "EAI_AGAIN"
                  ? CLOSE_UNREACHABLE
                  : CLOSE_REFUSED,
              ),
            );
            upstream.on("close", () => close(stream, CLOSE_NETWORK));
          } catch {
            close(stream, CLOSE_REFUSED);
          }
        }
      } else if (type === DATA) {
        const entry = streams.get(stream);
        if (entry === undefined) return;
        entry.record.firstBytes ??= [...payload.subarray(0, 8)];
        if (entry.upstream === undefined) {
          close(stream, CLOSE_REFUSED);
          return;
        }
        if (entry.available === 0) {
          close(stream, CLOSE_BLOCKED);
          return;
        }
        entry.available -= 1;
        entry.pending += 1;
        entry.upstream.write(payload, (error) => {
          if (streams.get(stream) !== entry) return;
          if (error) {
            close(stream, CLOSE_REFUSED);
            return;
          }
          entry.pending -= 1;
          if (entry.available === 0 && entry.pending === 0) {
            entry.available = BUFFER;
            send(packet(CONTINUE, stream, u32(BUFFER)));
          }
        });
      } else if (type === CLOSE) {
        const entry = streams.get(stream);
        streams.delete(stream);
        entry?.upstream?.destroy();
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as { port: number };
  return {
    url: `ws://127.0.0.1:${port}/`,
    origin: `ws://127.0.0.1:${port}`,
    connects,
    open: () => [...live].flatMap((streams) => [...streams.values()].map(({ record }) => record)),
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A relay that did not accept the probe's upgrade: the HTTP status it answered, if any. */
export class WispRelayProbeError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * Whether the relay at `url` accepts a page's WebSocket: one upgrade carrying `origin` as its
 * `Origin` (a hosted relay's Cloudflare rule refuses any other), closed once accepted. Rejects with
 * `WispRelayProbeError`: the status answered instead, a network error, or no answer in `timeoutMs`.
 */
export async function probeWispRelay(
  url: string,
  origin: string,
  timeoutMs = 10_000,
): Promise<void> {
  const target = new URL(url);
  const secure = target.protocol === "wss:";
  target.protocol = secure ? "https:" : "http:";
  const request = (secure ? httpsRequest : httpRequest)(target, {
    timeout: timeoutMs,
    headers: {
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": randomBytes(16).toString("base64"),
      origin,
    },
  });
  await new Promise<void>((resolve, reject) => {
    request.on("upgrade", (_response, socket) => {
      socket.destroy();
      resolve();
    });
    request.on("response", (response) => {
      response.resume();
      reject(
        new WispRelayProbeError(
          `answered HTTP ${response.statusCode} instead of upgrading`,
          response.statusCode,
        ),
      );
    });
    request.on("timeout", () =>
      request.destroy(new WispRelayProbeError(`no answer within ${timeoutMs} ms`)),
    );
    request.on("error", (error) =>
      reject(error instanceof WispRelayProbeError ? error : new WispRelayProbeError(error.message)),
    );
    request.end();
  });
}
