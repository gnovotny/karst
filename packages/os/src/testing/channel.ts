import { Duplex } from "node:stream";

import type {
  ChannelConnectOptions,
  ChannelListenOptions,
  ChannelServer,
  DuplexChannel,
} from "../index.js";

function errnoError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * One end of an in-memory stream pair with socket semantics: in-order bytes, backpressure through
 * the peer's read buffer, `end` delivered as the peer's end-of-stream, and destroy surfacing as
 * end-of-stream on the peer (and `EPIPE` on later peer writes).
 */
class MemoryEndpoint extends Duplex {
  peer!: MemoryEndpoint;
  /** Completes this side's write that is waiting for the peer to read. */
  #blocked: ((error?: Error) => void) | undefined;

  _read(): void {
    const resume = this.peer.#blocked;
    this.peer.#blocked = undefined;
    resume?.();
  }

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const peer = this.peer;
    if (peer.destroyed || peer.readableEnded) {
      callback(errnoError("write EPIPE", "EPIPE"));
      return;
    }
    if (peer.push(chunk)) callback();
    else this.#blocked = (error) => callback(error);
  }

  _final(callback: (error?: Error | null) => void): void {
    if (!this.peer.destroyed) this.peer.push(null);
    callback();
  }

  _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.#blocked = undefined;
    const peer = this.peer;
    // A peer write waiting for this side to read can never complete now.
    const peerBlocked = peer.#blocked;
    peer.#blocked = undefined;
    peerBlocked?.(errnoError("write EPIPE", "EPIPE"));
    if (!peer.destroyed && !peer.readableEnded) peer.push(null);
    callback(error);
  }
}

export function memoryDuplexPair(
  options: { readonly allowHalfOpenFirst?: boolean; readonly allowHalfOpenSecond?: boolean } = {},
): readonly [Duplex, Duplex] {
  const first = new MemoryEndpoint({ allowHalfOpen: options.allowHalfOpenFirst ?? false });
  const second = new MemoryEndpoint({ allowHalfOpen: options.allowHalfOpenSecond ?? false });
  first.peer = second;
  second.peer = first;
  return [first, second];
}

interface MemoryListener {
  readonly allowHalfOpen: boolean;
  readonly onConnection: (connection: Duplex) => void;
  readonly connections: Set<Duplex>;
  closing: Promise<void> | undefined;
}

/** In-process `DuplexChannel`: no socket, no descriptor. Addresses are plain map keys. */
export function createMemoryDuplexChannel(): DuplexChannel {
  const listeners = new Map<string, MemoryListener>();
  return Object.freeze({
    async listen(
      address: string,
      options: ChannelListenOptions,
      onConnection: (connection: Duplex) => void,
    ): Promise<ChannelServer> {
      if (listeners.has(address)) throw errnoError(`listen EADDRINUSE: ${address}`, "EADDRINUSE");
      const listener: MemoryListener = {
        allowHalfOpen: options.allowHalfOpen === true,
        onConnection,
        connections: new Set(),
        closing: undefined,
      };
      listeners.set(address, listener);
      return Object.freeze({
        close(): Promise<void> {
          listener.closing ??= (async () => {
            if (listeners.get(address) === listener) listeners.delete(address);
            await Promise.all(
              [...listener.connections]
                .filter((connection) => !connection.closed)
                .map(
                  (connection) => new Promise<void>((resolve) => connection.once("close", resolve)),
                ),
            );
          })();
          return listener.closing;
        },
      });
    },
    async connect(address: string, _options?: ChannelConnectOptions): Promise<Duplex> {
      await Promise.resolve();
      const listener = listeners.get(address);
      if (listener === undefined) throw errnoError(`connect ENOENT ${address}`, "ENOENT");
      const [client, server] = memoryDuplexPair({ allowHalfOpenSecond: listener.allowHalfOpen });
      listener.connections.add(server);
      server.once("close", () => listener.connections.delete(server));
      listener.onConnection(server);
      return client;
    },
  });
}
