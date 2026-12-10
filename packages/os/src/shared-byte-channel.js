// The shared-memory byte ring behind launch channels. Browser-safe: no Node import, no Buffer.
// The browser page imports this module to close ring ends when a process exits; Node and
// node-worker code reaches it through `./shared-channel.ts`, which adds the stream adapters.

// Header slots (Int32). Counters are byte totals modulo 2^32; capacity stays far below that.
const WRITTEN = 0;
const READ = 1;
/** Bumped on every write and on either end closing; readers wait on it. */
const SEQUENCE = 2;
const WRITER_CLOSED = 3;
const READER_CLOSED = 4;
/** Bumped on every read and on either end closing; writers wait on it. */
const WRITER_WAKE = 5;
const HEADER_SLOTS = 6;

function epipe() {
  return Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
}

/**
 * Today's Node behavior: `Atomics.waitAsync` does not keep Node alive, so a referenced port holds
 * the loop for the duration of the wait. Elsewhere (browser page, node-worker) ports have no `ref`
 * and this holds nothing; node-worker callers pass their own `hold`.
 */
function defaultHold() {
  const { port1, port2 } = new MessageChannel();
  if (typeof port1.ref !== "function") {
    port1.close();
    return () => {};
  }
  port1.ref();
  return () => {
    port1.close();
    port2.close();
  };
}

export class SharedByteChannel {
  #header;
  #data;
  #hold;

  constructor(state, options = {}) {
    this.state = state;
    this.#header = new Int32Array(state.header);
    this.#data = new Uint8Array(state.data);
    this.#hold = options.hold ?? defaultHold;
  }

  static create(capacity = 64 * 1024, options = {}) {
    if (capacity <= 0 || (capacity & (capacity - 1)) !== 0) {
      throw new RangeError("shared channel capacity must be a power of two");
    }
    return new SharedByteChannel(
      {
        header: new SharedArrayBuffer(HEADER_SLOTS * Int32Array.BYTES_PER_ELEMENT),
        data: new SharedArrayBuffer(capacity),
      },
      options,
    );
  }

  #available() {
    return (Atomics.load(this.#header, WRITTEN) - Atomics.load(this.#header, READ)) >>> 0;
  }

  get writerClosed() {
    return Atomics.load(this.#header, WRITER_CLOSED) !== 0;
  }
  get readerClosed() {
    return Atomics.load(this.#header, READER_CLOSED) !== 0;
  }

  tryWrite(bytes) {
    if (this.readerClosed) throw epipe();
    if (this.writerClosed) throw new Error("write after end");
    const capacity = this.#data.length;
    const free = capacity - this.#available();
    const count = Math.min(free, bytes.length);
    const written = Atomics.load(this.#header, WRITTEN) >>> 0;
    for (let index = 0; index < count; index += 1) {
      this.#data[(written + index) % capacity] = bytes[index];
    }
    if (count > 0) {
      Atomics.store(this.#header, WRITTEN, (written + count) | 0);
      Atomics.add(this.#header, SEQUENCE, 1);
      Atomics.notify(this.#header, SEQUENCE);
    }
    return count;
  }

  writeSync(bytes) {
    let offset = 0;
    while (offset < bytes.length) {
      const wake = Atomics.load(this.#header, WRITER_WAKE);
      const count = this.tryWrite(bytes.subarray(offset));
      offset += count;
      if (count === 0) Atomics.wait(this.#header, WRITER_WAKE, wake);
    }
  }

  async write(bytes) {
    let offset = 0;
    while (offset < bytes.length) {
      const wake = Atomics.load(this.#header, WRITER_WAKE);
      const count = this.tryWrite(bytes.subarray(offset));
      offset += count;
      if (count === 0) await this.#waitAsync(WRITER_WAKE, wake);
    }
  }

  closeWriter() {
    Atomics.store(this.#header, WRITER_CLOSED, 1);
    this.#wakeBoth();
  }

  closeReader() {
    Atomics.store(this.#header, READER_CLOSED, 1);
    this.#wakeBoth();
  }

  #wakeBoth() {
    Atomics.add(this.#header, WRITER_WAKE, 1);
    Atomics.notify(this.#header, WRITER_WAKE);
    Atomics.add(this.#header, SEQUENCE, 1);
    Atomics.notify(this.#header, SEQUENCE);
  }

  tryRead(buffer) {
    const count = Math.min(this.#available(), buffer.length);
    const capacity = this.#data.length;
    const read = Atomics.load(this.#header, READ) >>> 0;
    for (let index = 0; index < count; index += 1) {
      buffer[index] = this.#data[(read + index) % capacity];
    }
    if (count > 0) {
      Atomics.store(this.#header, READ, (read + count) | 0);
      Atomics.add(this.#header, WRITER_WAKE, 1);
      Atomics.notify(this.#header, WRITER_WAKE);
    }
    return count;
  }

  get ended() {
    return this.writerClosed && this.#available() === 0;
  }

  receiveSync(buffer) {
    if (buffer.length === 0) return 0;
    for (;;) {
      const sequence = Atomics.load(this.#header, SEQUENCE);
      const count = this.tryRead(buffer);
      if (count > 0) return count;
      if (this.writerClosed && this.#available() === 0) return 0;
      Atomics.wait(this.#header, SEQUENCE, sequence);
    }
  }

  async waitReadable() {
    const sequence = Atomics.load(this.#header, SEQUENCE);
    if (this.#available() > 0 || this.writerClosed || this.readerClosed) return;
    await this.#waitAsync(SEQUENCE, sequence);
  }

  async #waitAsync(slot, value) {
    const result = Atomics.waitAsync(this.#header, slot, value);
    if (!result.async) return;
    // Hold only this pending wait; release on data, space, EOF or close.
    const release = this.#hold();
    try {
      await result.value;
    } finally {
      release();
    }
  }
}

/** Closes, for every channel present in `init`, the end of `direction` that `end` owns. */
function closeEnds(init, end) {
  for (const spec of init.layout) {
    const state = init.channels[spec.name];
    if (state === undefined) continue;
    const channel = new SharedByteChannel(state);
    // The parent writes to-child channels and reads from-child channels; the child the reverse.
    const writes = (spec.direction === "to-child") === (end === "parent");
    if (writes) channel.closeWriter();
    else channel.closeReader();
  }
}

export function closeChildEnds(init) {
  closeEnds(init, "child");
}

export function closeParentEnds(init) {
  closeEnds(init, "parent");
}
