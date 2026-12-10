// `internalBinding('tcp_wrap')`, `('pipe_wrap')` and `('cares_wrap')`: the handles beneath Node's
// own `lib/net.js`.
//
// Adapted from vivari `packages/runtime/node/bindings/net.js` (the in-process loopback TCP handle)
// and `bindings/ip.js` (`parseIPv6`):
//
//   MIT License. Copyright (c) 2026 Duc Trung Mai and Vivari contributors.
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software
//   and associated documentation files (the "Software"), to deal in the Software without
//   restriction, including without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
//   Software is furnished to do so, subject to the following conditions: The above copyright
//   notice and this permission notice shall be included in all copies or substantial portions of
//   the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
//   PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
//   LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
//   DEALINGS IN THE SOFTWARE.
//
// A `TCP` handle has one of two transports:
//
// - Loopback. `listen()` registers its port in this Worker; a `connect()` to a local address
//   (127/8, ::1, an IPv4-mapped 127/8, or an unspecified address) finds the server by port and
//   links two handles, so one's writes are the other's reads. No server on the port is
//   ECONNREFUSED.
// - Relay. A `connect()` to any other address opens a byte stream over the guest network relay
//   (`../../relay`). `lib/net.js` has already looked the host up: `../lib/dns.js` gives a name it
//   cannot resolve the placeholder address `UNRESOLVED_IPV4`/`UNRESOLVED_IPV6`, and for that address
//   the relay connects to the name the socket kept (`socket._host`). A `tls.TLSSocket` marks itself
//   with `kTlsConnect` before it connects; its handle opens a TLS stream instead, whatever the
//   address.
//
// Node 26's StreamBase write contract: `writeBuffer(null, data)` and its siblings return 0 when the
// write completed synchronously, or a `WriteWrap` whose `oncomplete(status)` runs later.
import nodeBuffer from "../../builtins/buffer";
import { deliverCallback } from "../../builtins/process";
import * as keepalive from "../../keepalive";
import { getClient } from "../../relay";
import { layerRefusal } from "../../layer-refusal";
import { platformPrimordials as platform } from "../../platform-primordials";
// @ts-ignore - upstream-shaped module, no types
import { symbols as asyncHookSymbols } from "node-core:internal/async_hooks";
import streamWrap from "./stream_wrap";
import uv from "./uv";

const Buffer = nodeBuffer.Buffer;
const { streamBaseState, kReadBytesOrError, kArrayBufferOffset, kBytesWritten, kLastWriteErr } =
  streamWrap;

/** `lib/net.js` keeps the socket that owns a handle under this symbol (`initSocketHandle`). */
const ownerSymbol: symbol = asyncHookSymbols.owner_symbol;

/** What `../lib/dns.js` answers for a name it cannot resolve (RFC 5737, RFC 3849). */
export const UNRESOLVED_IPV4 = "192.0.2.1";
export const UNRESOLVED_IPV6 = "2001:db8::1";

/** Set on a `tls.TLSSocket` before it connects: its handle opens a TLS stream over the relay. */
export const kTlsConnect = Symbol("kTlsConnect");

interface Owner {
  _host?: string | null;
  [kTlsConnect]?: TlsConnect;
  destroy(error: Error): void;
}

function ownerOf(handle: TCP): Owner | undefined {
  return (handle as unknown as Record<symbol, Owner | undefined>)[ownerSymbol];
}

/** Addresses this Worker answers: loopback and the unspecified addresses. */
function isLocalAddress(address: string): boolean {
  const a = address.toLowerCase();
  return a === "::1" || a === "::" || a === "0.0.0.0" || /^(?:::ffff:)?127\./u.test(a);
}

const EOF = Symbol("EOF");
type Inbound = Uint8Array | typeof EOF | { uvError: number };

interface Address {
  address: string;
  port: number;
  family: string;
}

interface Relay {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  writer: WritableStreamDefaultWriter<Uint8Array>;
}

interface TlsStream {
  read: ReadableStream<Uint8Array>;
  write: WritableStream<Uint8Array>;
}

/** What `tls.TLSSocket` asks of its handle: a TLS stream, and the handshake's results. */
export interface TlsConnect {
  alpn?: string[];
  onSecure(stream: TlsStream): void;
}

interface ConnectReq {
  oncomplete(
    status: number,
    handle: TCP,
    req: ConnectReq,
    readable: boolean,
    writable: boolean,
  ): void;
}

interface CompletionReq {
  oncomplete(status: number): void;
  error?: string;
}

const TCPConstants = { SOCKET: 0, SERVER: 1, UV_TCP_IPV6ONLY: 1, UV_TCP_REUSEPORT: 2 };

const listeners = new Map<number, TCP>();
// Linux's ephemeral range, drawn in order and skipping ports a server holds.
const PORT_MIN = 32768;
const PORT_MAX = 60999;
let lastPort = PORT_MIN - 1;
function allocPort(): number {
  for (let tries = PORT_MAX - PORT_MIN + 1; tries > 0; tries--) {
    lastPort = lastPort >= PORT_MAX ? PORT_MIN : lastPort + 1;
    if (!listeners.has(lastPort)) return lastPort;
  }
  return 0;
}

let nextAsyncId = 1;

/** An I/O completion: after the current tick queue, as its own callback (ticks before microtasks). */
function io(fn: () => void): void {
  platform.queueMicrotask(() => deliverCallback(fn));
}

/** A close callback runs in a later phase than the ticks `destroy()` queued (its `error` first). */
function closePhase(cb: () => void): void {
  (globalThis as unknown as { setImmediate(cb: () => void): unknown }).setImmediate(cb);
}

function familyOf(address: string): string {
  return address.includes(":") ? "IPv6" : "IPv4";
}

class TCP {
  reading = false;
  onread: ((arrayBuffer: ArrayBuffer | undefined) => unknown) | null = null;
  onconnection: ((status: number, handle: TCP) => void) | null = null;
  bytesRead = 0;
  bytesWritten = 0;
  writeQueueSize = 0;
  fd = -1;

  #peer: TCP | null = null;
  #relay: Relay | null = null;
  #inbox: Inbound[] = [];
  #pumpScheduled = false;
  #closed = false;
  #resetting = false;
  #refed = true;
  #live = false;
  #counted = false;
  #userBuf: Uint8Array | null = null;
  #local: Address = { address: "0.0.0.0", port: 0, family: "IPv4" };
  #remote: Address | null = null;
  #asyncId = nextAsyncId++;

  constructor(readonly type: number) {}

  #recount(): void {
    const on = this.#live && this.#refed && !this.#closed;
    if (on === this.#counted) return;
    this.#counted = on;
    if (on) keepalive.ref();
    else keepalive.unref();
  }

  bind(address: string, port: number): number {
    if (!isLocalAddress(address)) return uv.UV_EADDRNOTAVAIL;
    this.#local = { address, port: port >>> 0, family: familyOf(address) };
    return 0;
  }

  bind6(address: string, port: number): number {
    return this.bind(address, port);
  }

  listen(_backlog: number): number {
    let port = this.#local.port;
    if (port === 0) port = allocPort();
    if (port === 0 || listeners.has(port)) return uv.UV_EADDRINUSE;
    this.#local.port = port;
    listeners.set(port, this);
    this.#live = true;
    this.#recount();
    return 0;
  }

  connect(req: ConnectReq, address: string, port: number): number {
    const owner = ownerOf(this);
    const tls = owner?.[kTlsConnect];
    if (tls !== undefined || !isLocalAddress(address)) {
      const name = owner?._host;
      const host =
        (address === UNRESOLVED_IPV4 || address === UNRESOLVED_IPV6) && typeof name === "string"
          ? name
          : address;
      // `remoteAddress` is what the relay was asked for: the name, when the lookup had no answer.
      this.#remote = { address: host, port, family: familyOf(address) };
      this.#connectRelay(req, host, port, tls);
      return 0;
    }

    const server = listeners.get(port);
    const family = familyOf(address);
    this.#remote = { address, port, family };
    this.#local = { address: family === "IPv6" ? "::1" : "127.0.0.1", port: allocPort(), family };
    if (server === undefined) {
      io(() => req.oncomplete(uv.UV_ECONNREFUSED, this, req, false, false));
      return 0;
    }
    const peer = new TCP(TCPConstants.SOCKET);
    peer.#local = { address: this.#local.address, port, family };
    peer.#remote = { ...this.#local };
    this.#peer = peer;
    peer.#peer = this;
    // Two callbacks, as two events would be: the server's accept, then the client's completion.
    // Once accepted, the client completes even if the `connection` handler closed the server.
    let accepted = false;
    io(() => {
      if (this.#closed) return;
      if (server.#closed) {
        req.oncomplete(uv.UV_ECONNREFUSED, this, req, false, false);
        return;
      }
      accepted = true;
      this.#live = true;
      this.#recount();
      peer.#live = true;
      peer.#recount();
      server.onconnection?.(0, peer);
    });
    io(() => {
      if (accepted && !this.#closed) req.oncomplete(0, this, req, true, true);
    });
    return 0;
  }

  connect6(req: ConnectReq, address: string, port: number): number {
    return this.connect(req, address, port);
  }

  #connectRelay(req: ConnectReq, host: string, port: number, tls: TlsConnect | undefined): void {
    // A connecting socket holds the loop, as in Node.
    this.#live = true;
    this.#recount();
    const open = async (): Promise<TlsStream> => {
      const client = await getClient();
      if (tls !== undefined) return await client.connectTls(host, port, { alpn: tls.alpn });
      return await client.connect(host, port);
    };
    void platform.promiseThen(
      open(),
      (stream: TlsStream) => {
        if (this.#closed) {
          // The socket went away while the relay was opening: release both directions.
          const ignore = () => {};
          void platform.promiseCatch(platform.readableCancel(stream.read), ignore);
          void platform.promiseCatch(platform.writableAbort(stream.write), ignore);
          return;
        }
        this.#relay = {
          reader: platform.readableGetReader(
            stream.read,
          ) as ReadableStreamDefaultReader<Uint8Array>,
          writer: platform.writableGetWriter(
            stream.write,
          ) as WritableStreamDefaultWriter<Uint8Array>,
        };
        this.#local = { address: "127.0.0.1", port: allocPort(), family: "IPv4" };
        deliverCallback(() => {
          tls?.onSecure(stream);
          req.oncomplete(0, this, req, true, true);
        });
        void this.#pumpRelay(this.#relay.reader);
      },
      (error: unknown) => {
        // The relay's own error, as the socket reported it before (it names the relay's cause).
        if (!this.#closed) deliverCallback(() => ownerOf(this)?.destroy(asError(error)));
      },
    );
  }

  async #pumpRelay(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    try {
      for (;;) {
        const { done, value } = await platform.readerRead(reader);
        if (done) break;
        if (value !== undefined && value.byteLength > 0) this.#enqueue(value);
      }
      this.#enqueue(EOF);
    } catch (error) {
      if (this.#closed) return;
      // A stream the peer aborted without a reason is a reset connection.
      if (error instanceof Error) deliverCallback(() => ownerOf(this)?.destroy(error));
      else this.#enqueue({ uvError: uv.UV_ECONNRESET });
    }
  }

  #enqueue(item: Inbound): void {
    if (this.#closed) return;
    this.#inbox.push(item);
    this.#schedulePump();
  }

  #schedulePump(): void {
    if (this.#pumpScheduled || this.#closed || !this.reading || this.#inbox.length === 0) return;
    this.#pumpScheduled = true;
    io(() => {
      this.#pumpScheduled = false;
      this.#deliver();
    });
  }

  #deliver(): void {
    while (this.reading && this.#inbox.length > 0 && !this.#closed) {
      const item = this.#inbox.shift()!;
      try {
        if (item === EOF || !(item instanceof Uint8Array)) {
          streamBaseState[kReadBytesOrError] = item === EOF ? uv.UV_EOF : item.uvError;
          this.onread?.(undefined);
          return;
        }
        this.bytesRead += item.byteLength;
        if (this.#userBuf !== null) this.#deliverInto(item);
        else {
          streamBaseState[kReadBytesOrError] = item.byteLength;
          streamBaseState[kArrayBufferOffset] = item.byteOffset;
          this.onread?.(item.buffer as ArrayBuffer);
        }
      } catch (error) {
        // A throwing `data` handler is the program's uncaught exception; reading goes on.
        this.#schedulePump();
        throw error;
      }
    }
  }

  /** `onread: { buffer }`: copy into the program's buffer, as much as fits per callback. */
  #deliverInto(chunk: Uint8Array): void {
    let rest = chunk;
    while (rest.byteLength > 0 && this.#userBuf !== null) {
      const n = Math.min(rest.byteLength, this.#userBuf.byteLength);
      this.#userBuf.set(rest.subarray(0, n));
      rest = rest.subarray(n);
      streamBaseState[kReadBytesOrError] = n;
      const next = this.onread?.(undefined);
      if (next instanceof Uint8Array) this.#userBuf = next;
      if (!this.reading && rest.byteLength > 0) {
        this.#inbox.unshift(rest);
        return;
      }
    }
  }

  useUserBuffer(buffer: Uint8Array): void {
    this.#userBuf = buffer;
  }

  readStart(): number {
    this.reading = true;
    this.#schedulePump();
    return 0;
  }

  readStop(): number {
    this.reading = false;
    return 0;
  }

  #write(bytes: Uint8Array): number | CompletionReq {
    streamBaseState[kBytesWritten] = bytes.byteLength;
    streamBaseState[kLastWriteErr] = 0;
    const relay = this.#relay;
    if (relay !== null) {
      const req = new streamWrap.WriteWrap() as unknown as CompletionReq & {
        writeStatus: number | null;
      };
      req.writeStatus = null;
      const size = bytes.byteLength;
      this.bytesWritten += size;
      this.writeQueueSize += size;
      const done = (status: number) => {
        this.writeQueueSize -= size;
        deliverCallback(() => req.oncomplete(status));
      };
      void platform.promiseThen(
        platform.writerWrite(relay.writer, bytes),
        () => done(0),
        (error: unknown) => {
          if (error instanceof Error) req.error = error.message;
          done(uv.UV_EPIPE);
        },
      );
      return req;
    }
    const peer = this.#peer;
    if (peer === null) return uv.UV_ENOTCONN;
    if (peer.#closed) return uv.UV_EPIPE;
    this.bytesWritten += bytes.byteLength;
    peer.#enqueue(bytes);
    return 0;
  }

  /**
   * The program may reuse `data` as soon as this returns, and both transports hold the bytes past
   * that (a peer's inbox, a relay write in flight): they get a copy. (`Buffer#slice` would be a view.)
   * The string and `writev` writes below already build new memory.
   */
  writeBuffer(_req: null, data: Uint8Array): number | CompletionReq {
    return this.#write(new Uint8Array(data));
  }

  writeLatin1String(_req: null, data: string): number | CompletionReq {
    return this.#write(Buffer.from(data, "latin1"));
  }

  writeUtf8String(_req: null, data: string): number | CompletionReq {
    return this.#write(Buffer.from(data, "utf8"));
  }

  writeAsciiString(_req: null, data: string): number | CompletionReq {
    return this.#write(Buffer.from(data, "ascii"));
  }

  writeUcs2String(_req: null, data: string): number | CompletionReq {
    return this.#write(Buffer.from(data, "ucs2"));
  }

  writev(_req: null, chunks: unknown[], allBuffers: boolean): number | CompletionReq {
    const parts: Uint8Array[] = [];
    if (allBuffers) for (const chunk of chunks) parts.push(chunk as Uint8Array);
    else
      for (let i = 0; i < chunks.length; i += 2) {
        const chunk = chunks[i];
        parts.push(
          typeof chunk === "string"
            ? Buffer.from(chunk, chunks[i + 1] as BufferEncoding)
            : (chunk as Uint8Array),
        );
      }
    return this.#write(Buffer.concat(parts));
  }

  shutdown(req: CompletionReq): number {
    const relay = this.#relay;
    if (relay !== null) {
      // A peer that has already closed its end makes the close fail; ending is not an error.
      const done = () => deliverCallback(() => req.oncomplete(0));
      void platform.promiseThen(platform.writerClose(relay.writer), done, done);
      return 0;
    }
    if (this.#peer !== null) this.#peer.#enqueue(EOF);
    io(() => req.oncomplete(0));
    return 0;
  }

  close(cb?: () => void): void {
    if (!this.#closed) {
      this.#closed = true;
      this.#recount();
      if (listeners.get(this.#local.port) === this) listeners.delete(this.#local.port);
      const relay = this.#relay;
      if (relay !== null) {
        // Not awaited: a peer that never reads would otherwise hold this handle's close back.
        const ignore = () => {};
        void platform.promiseCatch(
          this.#resetting
            ? platform.writerAbort(relay.writer, undefined)
            : platform.writerClose(relay.writer),
          ignore,
        );
        void platform.promiseCatch(platform.readerCancel(relay.reader), ignore);
      } else {
        const item = this.#resetting ? { uvError: uv.UV_ECONNRESET } : EOF;
        if (this.#peer !== null) this.#peer.#enqueue(item);
      }
    }
    if (typeof cb === "function") closePhase(cb);
  }

  /** `resetAndDestroy`: the peer reads ECONNRESET instead of an end. */
  reset(cb?: () => void): number {
    this.#resetting = true;
    this.close(cb);
    return 0;
  }

  getsockname(out: Partial<Address>): number {
    Object.assign(out, this.#local);
    return 0;
  }

  getpeername(out: Partial<Address>): number {
    if (this.#remote === null) return uv.UV_ENOTCONN;
    Object.assign(out, this.#remote);
    return 0;
  }

  setNoDelay(): number {
    return 0;
  }

  setKeepAlive(): number {
    return 0;
  }

  ref(): void {
    this.#refed = true;
    this.#recount();
  }

  unref(): void {
    this.#refed = false;
    this.#recount();
  }

  hasRef(): boolean {
    return this.#refed;
  }

  getAsyncId(): number {
    return this.#asyncId;
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

class TCPConnectWrap {}

export default { TCP, TCPConnectWrap, constants: TCPConstants };

/** IPC (`net.connect({ path })`, `listen(path)`) refuses: no Karst run reaches it. */
class Pipe {
  constructor() {
    throw layerRefusal("member-unavailable", "net IPC pipes");
  }
}

export const pipeWrap = {
  Pipe,
  PipeConnectWrap: class PipeConnectWrap {},
  constants: { SOCKET: 0, SERVER: 1, IPC: 2, UV_READABLE: 1, UV_WRITABLE: 2 },
};

/** An IPv6 literal's 16 bytes, or `null` for anything else (`::` compression, zone, v4 tail). */
function convertIpv6StringToBuffer(input: string): Uint8Array | null {
  let addr = String(input);
  const zone = addr.indexOf("%");
  if (zone !== -1) addr = addr.slice(0, zone);
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".").map(Number);
    if (octets.length !== 4 || !octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255))
      return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : halves[0]!.split(":");
  let groups = head;
  if (halves.length === 2) {
    const rest = halves[1] === "" ? [] : halves[1]!.split(":");
    const missing = 8 - head.length - rest.length;
    if (missing < 0) return null;
    groups = [...head, ...Array<string>(missing).fill("0"), ...rest];
  }
  if (groups.length !== 8) return null;
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    const group = groups[i]!;
    if (!/^[0-9a-f]{1,4}$/iu.test(group)) return null;
    out.writeUInt16BE(Number.parseInt(group, 16), i * 2);
  }
  return out;
}

export const caresWrap = { convertIpv6StringToBuffer };
