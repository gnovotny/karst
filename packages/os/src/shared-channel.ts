// Node-stream adapters and launch channel sets over the shared-memory ring. Runs on Node and on
// node-worker (it imports only `node:stream`); the ring itself is `./shared-byte-channel.js`.
import { Readable, Writable } from "node:stream";

import type { ChildChannels, LaunchChannelDirection, LaunchChannelLayout } from "./index.js";
import {
  closeChildEnds,
  SharedByteChannel,
  type SharedByteChannelOptions,
  type SharedByteChannelState,
  type SharedChannelSetInit,
} from "./shared-byte-channel.js";

export {
  closeChildEnds,
  closeParentEnds,
  SharedByteChannel,
  type SharedByteChannelHold,
  type SharedByteChannelOptions,
  type SharedByteChannelState,
  type SharedChannelSetInit,
} from "./shared-byte-channel.js";

export function sharedChannelReadable(channel: SharedByteChannel): Readable {
  let pumping = false;
  const readable = new Readable({
    read() {
      if (pumping) return;
      pumping = true;
      void (async () => {
        const buffer = new Uint8Array(16 * 1024);
        try {
          for (;;) {
            const count = channel.tryRead(buffer);
            if (count > 0) {
              if (!readable.push(Buffer.from(buffer.subarray(0, count)))) return;
              continue;
            }
            if (channel.ended) {
              readable.push(null);
              return;
            }
            await channel.waitReadable();
            if (readable.destroyed || channel.readerClosed) return;
          }
        } finally {
          pumping = false;
        }
      })();
    },
    destroy(error, callback) {
      channel.closeReader();
      callback(error);
    },
  });
  return readable;
}

export function sharedChannelWritable(channel: SharedByteChannel): Writable {
  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      channel.write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)).then(
        () => callback(),
        (error: Error) => callback(error),
      );
    },
    final(callback) {
      channel.closeWriter();
      callback();
    },
    destroy(error, callback) {
      if (!channel.writerClosed) channel.closeWriter();
      callback(error);
    },
  });
}

export interface SharedChannelSet {
  readonly init: SharedChannelSetInit;
  /** Parent end of a `to-child` channel. */
  writable(name: string): Writable;
  /** Parent end of a `from-child` channel. */
  readable(name: string): Readable;
  /** Child exit: `closeChildEnds(init)`. */
  childExited(): void;
}

function lookup(
  init: SharedChannelSetInit,
  name: string,
  direction: LaunchChannelDirection,
  options: SharedByteChannelOptions,
): SharedByteChannel {
  const spec = init.layout.find((candidate) => candidate.name === name);
  if (spec === undefined)
    throw new TypeError(`launch channel ${JSON.stringify(name)} is not in the layout`);
  if (spec.direction !== direction) {
    throw new TypeError(
      `launch channel ${JSON.stringify(name)} is ${spec.direction}, not ${direction}`,
    );
  }
  const state = init.channels[name];
  if (state === undefined)
    throw new TypeError(`launch channel ${JSON.stringify(name)} was omitted`);
  return new SharedByteChannel(state, options);
}

/** `options.hold` applies to the parent's asynchronous waits; see `SharedByteChannelOptions`. */
export function createSharedChannelSet(
  layout: LaunchChannelLayout,
  omit: readonly string[] = [],
  options: SharedByteChannelOptions = {},
): SharedChannelSet {
  const channels: Record<string, SharedByteChannelState> = {};
  for (const spec of layout) {
    if (!omit.includes(spec.name)) channels[spec.name] = SharedByteChannel.create().state;
  }
  const init: SharedChannelSetInit = Object.freeze({ layout, channels: Object.freeze(channels) });
  return Object.freeze({
    init,
    writable: (name: string) => sharedChannelWritable(lookup(init, name, "to-child", options)),
    readable: (name: string) => sharedChannelReadable(lookup(init, name, "from-child", options)),
    childExited: () => closeChildEnds(init),
  });
}

/**
 * The child side of a shared channel set, usable on any thread that received `init`.
 * `options.hold` applies to the child's asynchronous reads.
 */
export function sharedChildChannels(
  init: SharedChannelSetInit,
  options: SharedByteChannelOptions = {},
): ChildChannels {
  return Object.freeze({
    readable: (name: string) => sharedChannelReadable(lookup(init, name, "to-child", options)),
    readAllSync(name: string): Uint8Array {
      const channel = lookup(init, name, "to-child", options);
      const parts: Uint8Array[] = [];
      const buffer = new Uint8Array(16 * 1024);
      for (;;) {
        const count = channel.receiveSync(buffer);
        if (count === 0) return Buffer.concat(parts);
        parts.push(buffer.slice(0, count));
      }
    },
    receiveSync: (name: string, buffer: Uint8Array) =>
      lookup(init, name, "to-child", options).receiveSync(buffer),
    writeSync(name: string, data: string | Uint8Array): void {
      lookup(init, name, "from-child", options).writeSync(
        typeof data === "string" ? Buffer.from(data, "utf8") : data,
      );
    },
    close: (name: string): void => lookup(init, name, "from-child", options).closeWriter(),
  });
}
