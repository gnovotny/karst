import type { NodeNetInit } from "./net-options";
import type { NetCall, NetFetchResult, NetTlsResult, NetWebSocketResult } from "../shared/wire/net";
import type { Answered } from "../shared/wire/router";
import type { EpoxyClient, EpoxyWS } from "../guest/relay/epoxy-wasm";
import {
  followRedirects,
  relayHop,
  type Hop,
  type HopAnswer,
  type RelayAnswer,
} from "./http-relay";

type TcpStream = Awaited<ReturnType<EpoxyClient["connect"]>>;
type TlsStream = Awaited<ReturnType<EpoxyClient["connectTls"]>>;

/**
 * epoxy's error when its pool handed out a connection the far side had closed: hyper's
 * `poll_ready` refused it, so nothing of the request was written, and the pool dropped it.
 * Re-check on every epoxy re-pin, since a resend is safe only while both hold: the message is
 * epoxy's `Hyper: {hyper::Error}` with hyper's `ChannelClosed` text, and its hyper fork raises
 * `ChannelClosed` only from `SendRequest::poll_ready`, before the request is handed to the connection.
 */
const POOLED_CONNECTION_CLOSED = "Hyper: channel closed";
/**
 * At most this many refusals per hop. Each one dropped a closed connection; an HTTP/1 origin's pool
 * holds one per request that ran at once, and hands them out one by one.
 */
const POOLED_REFUSALS = 8;

/** Reads `body` whole; an abort cancels it, so the guest's upload ends too. */
async function readBody(
  body: ReadableStream<Uint8Array>,
  aborted: Promise<never>,
): Promise<ArrayBuffer> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next.done) break;
      chunks.push(next.value);
    }
  } catch (err) {
    void reader.cancel(err).catch(() => {});
    throw err;
  }
  return await new Blob(chunks as BlobPart[]).arrayBuffer();
}

type Epoxy = typeof import("../guest/relay/epoxy-wasm");
type Password = [string, string];

const loaded = new Map<string, Promise<Epoxy>>();
function loadEpoxy(base: string): Promise<Epoxy> {
  let pending = loaded.get(base);
  if (!pending) {
    pending = (async () => {
      try {
        const epoxy: Epoxy = await import(/* @vite-ignore */ `${base}/full.js`);
        await epoxy.init({ module_or_path: await fetch(`${base}/full.wasm`) });
        return epoxy;
      } catch (err) {
        throw new Error(
          `epoxy failed to load from ${base} — check NodeGuestOptions.epoxyBase (cause: ${(err as Error)?.message ?? err})`,
          { cause: err },
        );
      }
    })();
    loaded.set(base, pending);
    pending.catch(() => loaded.delete(base));
  }
  return pending;
}

/** A relay provider is shared by workers with the same network configuration. */
const relays = new Map<string, Promise<InstanceType<Epoxy["WispSocketProvider"]>>>();
async function relayProvider(epoxy: Epoxy, net: NodeNetInit | undefined, base: string) {
  if (!net?.wispUrl)
    throw Object.assign(new Error("network relay is unavailable"), {
      code: "ERR_BROWSER_NODE_NETWORK_UNAVAILABLE",
    });
  const key = JSON.stringify([base, net.wispUrl, net.relayToken]);
  let pending = relays.get(key);
  if (!pending) {
    pending = (async () => {
      const server = net.wispUrl!;
      const token = net.relayToken;
      class PasswordExt extends epoxy.JsProtocolExtension {
        constructor(
          readonly required?: boolean,
          readonly toSend?: Password,
        ) {
          super(0x02, [], []);
        }
        encode() {
          if (!this.toSend) return new Uint8Array();
          const user = new TextEncoder().encode(this.toSend[0]);
          const pw = new TextEncoder().encode(this.toSend[1]);
          const bytes = new Uint8Array(3 + user.length + pw.length);
          bytes[0] = user.length;
          new DataView(bytes.buffer).setUint16(1, pw.length, true);
          bytes.set(user, 3);
          bytes.set(pw, 3 + user.length);
          return bytes;
        }
      }
      class PasswordBuilder extends epoxy.JsProtocolExtensionBuilder {
        constructor(readonly toSend: Password) {
          super(0x02);
        }
        buildFromBytes(bytes: Uint8Array) {
          return new PasswordExt(bytes[0] !== 0);
        }
        buildToExtension() {
          return new PasswordExt(undefined, this.toSend);
        }
      }
      const native = new epoxy.JsProvider(
        (host: string, protocol?: string): Promise<any> =>
          new Promise((resolve, reject) => {
            const ws = new WebSocket(host, protocol ? [protocol] : []);
            ws.binaryType = "arraybuffer";
            ws.addEventListener("error", reject, { once: true });
            ws.addEventListener(
              "open",
              () => {
                const readable = new ReadableStream({
                  start(controller) {
                    ws.onmessage = ({ data }) =>
                      controller.enqueue(typeof data === "string" ? data : new Uint8Array(data));
                    ws.onerror = (err) => controller.error(err);
                    ws.onclose = () => {
                      try {
                        controller.close();
                      } catch {}
                    };
                  },
                  cancel() {
                    ws.close();
                  },
                });
                const writable = new WritableStream({
                  write(chunk) {
                    ws.send(chunk);
                  },
                  close() {
                    ws.close();
                  },
                  abort() {
                    ws.close();
                  },
                });
                resolve([readable, writable]);
              },
              { once: true },
            );
          }),
      );
      return new epoxy.WispSocketProvider(native, server, () =>
        token === undefined
          ? { builders: [], requiredExts: [] }
          : { builders: [new PasswordBuilder(["", token])], requiredExts: [] },
      );
    })();
    relays.set(key, pending);
    pending.catch(() => relays.delete(key));
  }
  return pending;
}

export class NetworkService {
  readonly base: string;
  readonly net: NodeNetInit | undefined;
  #client?: Promise<EpoxyClient>;
  #closed = false;
  #resources = new Set<{ close(): void }>();

  constructor(net: NodeNetInit | undefined, base: string | undefined) {
    this.net = net;
    this.base = (base ?? "").replace(/\/+$/, "");
  }

  async #getClient(): Promise<EpoxyClient> {
    if (this.#closed) throw new Error("network service closed");
    if (!this.net?.wispUrl || !this.base)
      throw Object.assign(new Error("network relay and epoxyBase are required"), {
        code: "ERR_BROWSER_NODE_NETWORK_UNAVAILABLE",
      });
    return (this.#client ??= (async () => {
      const epoxy = await loadEpoxy(this.base);
      const wisp = await relayProvider(epoxy, this.net, this.base);
      return new epoxy.EpoxyClient(wisp);
    })().catch((err) => {
      this.#client = undefined;
      throw err;
    }));
  }

  /** Whether a fetch of `url` goes over WISP beside an HTTP relay: to a `wispHosts` host. */
  #wispHost(url: URL): boolean {
    const net = this.net;
    if (!net?.wispUrl || !net.wispHosts?.length) return false;
    const host = url.hostname.toLowerCase();
    return net.wispHosts.some((name) => host === name || host.endsWith(`.${name}`));
  }

  /** Whether a hop to `url` goes over the HTTP relay: always with one, except to a WISP host. */
  #overHttp(url: string): boolean {
    return !!this.net?.httpUrl && !this.#wispHost(new URL(url));
  }

  /**
   * Sends one hop over WISP; epoxy follows no redirect. A hop epoxy's pool refused before sending
   * (`POOLED_CONNECTION_CLOSED`) goes again, to the pool's next connection or a new one.
   *
   * The body goes to epoxy as a stream, a new one per attempt: epoxy sends any other body type
   * through `new Request(...).body`, which Firefox's `Request` lacks, so it would go out empty.
   */
  async #wispHop(hop: Hop, init: RequestInit, aborted: Promise<never>): Promise<HopAnswer> {
    const client = await Promise.race([this.#getClient(), aborted]);
    const request = (): RequestInit => ({
      ...init,
      method: hop.method,
      headers: hop.headers,
      body: hop.body === undefined ? undefined : new Response(hop.body).body,
      redirect: "manual",
    });
    let response: Awaited<ReturnType<EpoxyClient["fetch"]>>;
    for (let refusals = 0; ; refusals++) {
      try {
        response = await client.fetch(hop.url, request());
        break;
      } catch (err) {
        const message = (err as Error | undefined)?.message;
        if (message !== POOLED_CONNECTION_CLOSED || refusals + 1 >= POOLED_REFUSALS) throw err;
      }
    }
    return {
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers.entries()],
      rawHeaders: response.rawHeaders,
      body: response.body,
    };
  }

  async #fetch(
    call: Extract<NetCall, { op: "net.fetch" }>,
    init: RequestInit,
    aborted: Promise<never>,
  ): Promise<RelayAnswer> {
    // Read whole: a 307 or 308 hop, or a hop sent again, sends the body again.
    const body = init.body
      ? await readBody(init.body as ReadableStream<Uint8Array>, aborted)
      : undefined;
    const answer = await followRedirects(
      {
        url: call.url,
        method: call.method ?? "GET",
        headers: call.headers,
        redirect: call.redirect ?? "follow",
        body,
      },
      (hop) =>
        this.#overHttp(hop.url)
          ? relayHop(this.net!.httpUrl!, hop, init.signal!, fetch)
          : this.#wispHop(hop, init, aborted),
    );
    if (answer.rawHeaders !== undefined) return answer;
    // The guest's `rawHeaders` is epoxy's shape: each name with every value.
    const rawHeaders: Record<string, string[]> = {};
    for (const [name, value] of answer.headers) (rawHeaders[name.toLowerCase()] ??= []).push(value);
    return { ...answer, rawHeaders };
  }

  #own(resource: { close(): void }) {
    if (this.#closed) resource.close();
    else this.#resources.add(resource);
    return () => this.#resources.delete(resource);
  }

  #exposeConnection(stream: TcpStream | TlsStream): Transferable[] {
    const reader = stream.read.getReader();
    const writer = stream.write.getWriter();
    let readDone = false;
    let writeDone = false;
    let forget = () => {};
    const maybeForget = () => {
      if (readDone && writeDone) forget();
    };
    const close = () => {
      if (!readDone) {
        readDone = true;
        void reader.cancel().catch(() => {});
      }
      if (!writeDone) {
        writeDone = true;
        void writer.abort().catch(() => {});
      }
      forget();
    };
    forget = this.#own({ close });
    const readable = new ReadableStream<Uint8Array>({
      async pull(target) {
        try {
          const next = await reader.read();
          if (next.done) {
            readDone = true;
            maybeForget();
            target.close();
          } else target.enqueue(next.value);
        } catch (err) {
          readDone = true;
          maybeForget();
          target.error(err);
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          readDone = true;
          maybeForget();
        }
      },
    });
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        return writer.write(chunk);
      },
      async close() {
        try {
          await writer.close();
        } finally {
          writeDone = true;
          maybeForget();
        }
      },
      async abort(reason) {
        try {
          await writer.abort(reason);
        } finally {
          writeDone = true;
          maybeForget();
        }
      },
    });
    return [readable as Transferable, writable as Transferable];
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const resource of this.#resources) {
      try {
        resource.close();
      } catch {}
    }
    this.#resources.clear();
  }

  async handle(call: NetCall, attachments: readonly unknown[]): Promise<Answered> {
    if (this.#closed) throw new Error("network service closed");
    if (call.op === "net.fetch") {
      const controller = new AbortController();
      const port = attachments[call.hasBody ? 1 : 0] as MessagePort;
      let finished = false;
      let forget = () => {};
      let onAbort = () => {};
      const finish = () => {
        if (finished) return;
        finished = true;
        controller.signal.removeEventListener("abort", onAbort);
        forget();
        port.close();
      };
      forget = this.#own({
        close: () => {
          controller.abort();
          finish();
        },
      });
      port.onmessage = () => controller.abort();
      const init: RequestInit = {
        method: call.method,
        headers: call.headers,
        redirect: call.redirect,
        credentials: call.credentials,
        cache: call.cache,
        mode: call.mode,
        referrer: call.referrer,
        referrerPolicy: call.referrerPolicy,
        integrity: call.integrity,
        keepalive: call.keepalive,
        signal: controller.signal,
      };
      if (call.hasBody) init.body = attachments[0] as ReadableStream<Uint8Array>;
      try {
        const aborted = new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new DOMException("The operation was aborted", "AbortError"));
          controller.signal.addEventListener("abort", onAbort, { once: true });
          if (controller.signal.aborted) onAbort();
        });
        const response = await this.#fetch(call, init, aborted);
        if (this.#closed || controller.signal.aborted) {
          if (response.body) void response.body.cancel().catch(() => {});
          throw new DOMException("The operation was aborted", "AbortError");
        }
        const value: NetFetchResult = {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
          rawHeaders: response.rawHeaders,
          url: response.url,
          redirected: response.redirected,
          type: "default",
          hasBody: !!response.body,
        };
        if (!response.body) {
          finish();
          return { value };
        }
        const reader = response.body.getReader();
        const body = new ReadableStream<Uint8Array>({
          async pull(stream) {
            try {
              const next = await reader.read();
              if (next.done) {
                stream.close();
                finish();
              } else stream.enqueue(next.value);
            } catch (err) {
              stream.error(err);
              finish();
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason);
            } finally {
              finish();
            }
          },
        });
        return { value, transfer: [body as Transferable] };
      } catch (err) {
        if (call.hasBody) void (attachments[0] as ReadableStream).cancel().catch(() => {});
        finish();
        throw err;
      }
    }
    if (call.op === "net.websocket") {
      const client = await this.#getClient();
      if (this.#closed) throw new Error("network service closed");
      const ws: EpoxyWS = await client.websocket(call.url, {
        protocols: call.protocols,
        headers: call.headers,
      });
      if (this.#closed) {
        ws.close();
        throw new Error("network service closed");
      }
      const { port1, port2 } = new MessageChannel();
      const forget = this.#own({ close: () => ws.close() });
      port1.onmessage = (event) => ws.close(event.data);
      void ws.closed.then(
        (info) => {
          port1.postMessage({ info });
          port1.close();
          forget();
        },
        (err) => {
          port1.postMessage({ error: String(err) });
          port1.close();
          forget();
        },
      );
      const value: NetWebSocketResult = {
        protocol: ws.protocol,
        headers: [...ws.headers.entries()],
        rawHeaders: ws.rawHeaders,
      };
      return {
        value,
        transfer: [ws.readable as Transferable, ws.writable as Transferable, port2],
      };
    }
    const client = await this.#getClient();
    if (this.#closed) throw new Error("network service closed");
    const stream: TcpStream | TlsStream =
      call.op === "net.tls"
        ? await client.connectTls(call.host, call.port, {
            alpn: call.alpn,
            bufferSize: call.bufferSize,
          })
        : await client.connect(call.host, call.port, call.bufferSize);
    if (this.#closed) {
      void stream.read.cancel().catch(() => {});
      void stream.write.abort().catch(() => {});
      throw new Error("network service closed");
    }
    const value: NetTlsResult | null =
      call.op === "net.tls"
        ? {
            negotiatedProtocol: (stream as TlsStream).negotiatedProtocol,
            protocolVersion: (stream as TlsStream).protocolVersion,
            cipherSuite: (stream as TlsStream).cipherSuite,
            peerCertificates: (stream as TlsStream).peerCertificates.map((cert) => [...cert]),
          }
        : null;
    return { value, transfer: this.#exposeConnection(stream) };
  }
}
