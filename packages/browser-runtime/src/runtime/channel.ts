// The browser runtime's DuplexChannel. Addresses live in the page's channel
// registry: `listen` registers one through the broker, `connect` asks the page to join two
// processes with a fresh MessageChannel and its counters. After the join the page is out of the data
// path; a vanished peer is observed through the page's `peer-gone` and the pair's counters.
import { Duplex } from "node:stream";

import type {
  ChannelConnectOptions,
  ChannelListenOptions,
  ChannelServer,
  DuplexChannel,
} from "@karst/os";
import type { SharedByteChannelHold } from "@karst/os/shared-channel";

import {
  ACCEPTOR_SIDE,
  INITIATOR_SIDE,
  openLink,
  postCounted,
  type ConnectionMessage,
  type CountedPort,
  type LinkCounts,
  type LinkSide,
} from "../../web/protocol.js";
import { broker as processBroker, watchPeer, type Broker } from "./broker.js";
import { hold as loopHold } from "./hold.js";

function errnoError(message: string, code: string): Error & { readonly code: string } {
  return Object.assign(new Error(message), { code });
}

/** One end of a connection as the page delivered it: the port, its counters, the peer endpoint. */
interface ConnectionEnd {
  readonly port: MessagePort;
  readonly counts: LinkCounts;
  readonly side: LinkSide;
  readonly peer: number;
}

/**
 * One end of a connection, with `MemoryEndpoint` semantics: in-order bytes, the peer's `end` as
 * end-of-stream, and a peer reset as end-of-stream followed by `EPIPE` on later writes. A reset is
 * the peer's `rst`, or the end of the peer's process or thread: the page's `peer-gone`, acted on
 * only once every message the peer posted was received, so its last bytes and `end` are never lost.
 * No flow control: a write completes once posted.
 */
class PortDuplex extends Duplex {
  readonly #link: CountedPort;
  readonly #unwatch: () => void;
  readonly #release: () => void;
  #peerGone = false;
  #receivedEnd = false;
  #sentEnd = false;

  constructor(
    end: ConnectionEnd,
    allowHalfOpen: boolean,
    hold: SharedByteChannelHold,
    broker: Broker,
  ) {
    super({ allowHalfOpen });
    this.#release = hold();
    this.#link = openLink(end.port, end.counts, end.side, {
      message: (message) => this.#receive(message as ConnectionMessage),
      messageError: () =>
        this.destroy(errnoError("a connection message could not be read", "EPROTO")),
      drained: () => this.#peerReset(),
    });
    this.#unwatch = watchPeer(broker, end.peer, () => this.#link.peerGone());
  }

  #receive(message: ConnectionMessage): void {
    if (message.t === "rst") {
      this.#peerReset();
      return;
    }
    if (this.destroyed || this.#receivedEnd) return;
    if (message.t === "d") {
      this.push(Buffer.from(message.b));
    } else if (message.t === "end") {
      this.#receivedEnd = true;
      this.push(null);
    }
  }

  /** The peer destroyed its end or vanished: end-of-stream if not yet ended, then `EPIPE` on writes. */
  #peerReset(): void {
    this.#peerGone = true;
    if (this.destroyed || this.#receivedEnd) return;
    this.#receivedEnd = true;
    this.push(null);
  }

  _read(): void {}

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    if (this.#peerGone) {
      callback(errnoError("write EPIPE", "EPIPE"));
      return;
    }
    if (chunk.byteLength > 0) {
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      this.#link.post({ t: "d", b: copy.buffer } satisfies ConnectionMessage, [copy.buffer]);
    }
    callback();
  }

  _final(callback: (error?: Error | null) => void): void {
    if (!this.#peerGone) this.#link.post({ t: "end" } satisfies ConnectionMessage);
    this.#sentEnd = true;
    callback();
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    // Both directions finished cleanly: nothing to reset, as a socket closing after FIN both ways.
    if (!this.#peerGone && !(this.#sentEnd && this.#receivedEnd)) {
      this.#link.post({ t: "rst" } satisfies ConnectionMessage);
    }
    this.#peerGone = true;
    this.#unwatch();
    this.#link.close();
    this.#release();
    callback(error);
  }
}

function resetLatePort(end: ConnectionEnd): void {
  postCounted(end.port, end.counts, end.side, { t: "rst" } satisfies ConnectionMessage);
  end.port.close();
}

export interface DuplexChannelOptions {
  /** The process's broker; read lazily, because boot freezes it after module evaluation. */
  readonly broker?: () => Broker;
  readonly hold?: SharedByteChannelHold;
}

/**
 * Listening registers `address` with the page; `EADDRINUSE` when it is live. `close()` withdraws it,
 * then waits for the accepted connections to close. Connecting to an unregistered address rejects
 * with `ENOENT`; the page withdraws a dead process's addresses, so there is no stale state.
 * Listeners and connections hold the event loop while open.
 */
export function createDuplexChannel(options: DuplexChannelOptions = {}): DuplexChannel {
  const brokerOf = options.broker ?? processBroker;
  const hold = options.hold ?? loopHold;
  type Accept = (end: ConnectionEnd) => void;
  const accepting = new Map<Broker, Map<number, Accept>>();

  /** One `accept` subscription per broker. An accept for no open listener is reset. */
  const acceptors = (broker: Broker): Map<number, Accept> => {
    let byListener = accepting.get(broker);
    if (byListener === undefined) {
      const created = new Map<number, Accept>();
      accepting.set(broker, (byListener = created));
      broker.on("accept", (event) => {
        const end: ConnectionEnd = {
          port: event.port,
          counts: event.counts,
          side: ACCEPTOR_SIDE,
          peer: event.peer,
        };
        const accept = created.get(event.listenerId);
        if (accept === undefined) resetLatePort(end);
        else accept(end);
      });
    }
    return byListener;
  };

  return Object.freeze({
    async listen(
      address: string,
      listenOptions: ChannelListenOptions,
      onConnection: (connection: Duplex) => void,
    ): Promise<ChannelServer> {
      const broker = brokerOf();
      const byListener = acceptors(broker);
      const allowHalfOpen = listenOptions.allowHalfOpen === true;
      const connections = new Set<PortDuplex>();
      // The page posts the reply before any `accept` naming this listener, on this one port.
      const { listenerId } = await broker.request("channel.listen", { address });
      byListener.set(listenerId, (end) => {
        const connection = new PortDuplex(end, allowHalfOpen, hold, broker);
        connections.add(connection);
        connection.once("close", () => connections.delete(connection));
        onConnection(connection);
      });
      const release = hold();
      let closing: Promise<void> | undefined;
      return Object.freeze({
        close(): Promise<void> {
          closing ??= (async () => {
            try {
              // Accepts the page posted before it processed `unlisten` arrive before its reply.
              await broker.request("channel.unlisten", { listenerId });
            } finally {
              byListener.delete(listenerId);
              release();
            }
            await Promise.all(
              [...connections]
                .filter((connection) => !connection.closed)
                .map(
                  (connection) => new Promise<void>((resolve) => connection.once("close", resolve)),
                ),
            );
          })();
          return closing;
        },
      });
    },

    async connect(address: string, connectOptions: ChannelConnectOptions = {}): Promise<Duplex> {
      const broker = brokerOf();
      const request = broker
        .request("channel.connect", { address })
        .then((reply): ConnectionEnd => ({
          port: reply.port,
          counts: reply.counts,
          side: INITIATOR_SIDE,
          peer: reply.peer,
        }));
      const { timeoutMs } = connectOptions;
      // The end is opened in the reply's own task: a `peer-gone` for its peer comes in a later one.
      if (timeoutMs === undefined) return new PortDuplex(await request, false, hold, broker);
      return new Promise<Duplex>((resolve, reject) => {
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          reject(errnoError(`channel connect timed out: ${address}`, "ETIMEDOUT"));
        }, timeoutMs);
        request.then(
          (end) => {
            if (timedOut) {
              resetLatePort(end);
              return;
            }
            clearTimeout(timer);
            resolve(new PortDuplex(end, false, hold, broker));
          },
          (error: unknown) => {
            if (timedOut) return;
            clearTimeout(timer);
            reject(error);
          },
        );
      });
    },
  });
}

/** This process's channel, over the broker boot froze at `__browserRuntime.broker`. */
export const duplexChannel: DuplexChannel = createDuplexChannel();
