// TODO add backpressure across the worker?
export class Console {
  // @internal
  // stdout's other side
  readonly writableOut: WritableStream<Uint8Array<ArrayBuffer>>;
  readonly writableErr: WritableStream<Uint8Array<ArrayBuffer>>;
  // @internal
  // stdin's other side
  readonly readable: ReadableStream<Uint8Array<ArrayBuffer>>;

  private consoleIsTty: boolean;

  readonly stdout: ReadableStream<Uint8Array<ArrayBuffer>>;
  readonly stderr: ReadableStream<Uint8Array<ArrayBuffer>>;
  readonly stdin: WritableStream<Uint8Array<ArrayBuffer>>;

  constructor(isTTY = true) {
    // A terminal by default, which is what an interactive embedder wants. `false` matters
    // for a worker that is one step of a pipeline rather than something a person is
    // watching: node's console colourises on `getColorDepth()`, which reports truecolor
    // while this is set, so a program whose output is being captured emits ANSI escapes
    // into it and every byte-for-byte comparison downstream fails on an invisible diff.
    this.consoleIsTty = isTTY;

    let { readable: out1, writable: out2 } = new TransformStream();
    this.stdout = out1;
    this.writableOut = out2;

    let { readable: err1, writable: err2 } = new TransformStream();
    this.stderr = err1;
    this.writableErr = err2;

    let { readable: in2, writable: in1 } = new TransformStream();
    this.stdin = in1;
    this.readable = in2;
  }

  // ------------------------------------------------------------------- stdio
  //
  // The worker's end of these used to be the streams themselves, transferred at startup.
  // It is messages now, which is what lets `readSync(0)` and `writeSync(1)` work at all —
  // a stream can only be read asynchronously, and stdio that cannot be synchronous is
  // stdio node programs cannot use. The embedder's view is unchanged: it still writes
  // `stdin` and reads `stdout`/`stderr`.

  #outWriter: WritableStreamDefaultWriter<Uint8Array<ArrayBuffer>> | undefined;
  #errWriter: WritableStreamDefaultWriter<Uint8Array<ArrayBuffer>> | undefined;
  #inReader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
  /** Bytes read from stdin but not yet asked for. */
  #leftover: Uint8Array<ArrayBuffer> | undefined;
  #stdinEnded = false;
  /** The tail of the write chain, so `flush` can wait for what is already queued. */
  #writes: Promise<unknown> = Promise.resolve();

  /** @internal */
  writeStdio(fd: 1 | 2, bytes: Uint8Array<ArrayBuffer>): void {
    const writer =
      fd === 2
        ? (this.#errWriter ??= this.writableErr.getWriter())
        : (this.#outWriter ??= this.writableOut.getWriter());
    // Chained rather than awaited: a write must not block the message that carried it,
    // and the chain is what keeps the bytes in order anyway.
    this.#writes = this.#writes.then(
      () => writer.write(bytes),
      () => writer.write(bytes),
    );
  }

  /**
   * @internal Wait for queued writes to be accepted. A chunk settles when whoever is reading
   * `stdout` accepts it, so a reader that stalls holds this open.
   */
  async flushStdio(): Promise<void> {
    await this.#writes.catch(() => {});
  }

  /**
   * @internal End `stdout` and `stderr`, so anything reading them sees the end.
   *
   * Called when the worker is terminated. Without it a reader of `console.stdout` waits for a
   * chunk that cannot come — nothing will ever write again — and that is not a leak the page
   * can see or work around: a `TransformStream` readable ends only when its writable is
   * closed, and only this side holds the writable.
   *
   * Invisible while a page makes one worker and reads it until it closes the tab. It stops
   * being invisible the moment workers are short-lived, which is what a page that runs a
   * worker per child process is: there, "wait for the output to end" is how you know the
   * child is done, and it would simply never resolve.
   *
   * Every queued write is handed over first, however slowly the reader takes it: a write issued
   * after the close would be refused and its bytes lost without a trace. Nothing waits on this
   * to report the process's end, and nothing writes again, so the wait holds only the output the
   * ended program already wrote, until its reader takes it or drops the stream.
   */
  async closeStdio(): Promise<void> {
    await this.flushStdio();
    const out = (this.#outWriter ??= this.writableOut.getWriter());
    const err = (this.#errWriter ??= this.writableErr.getWriter());
    await Promise.allSettled([out.close(), err.close()]);
  }

  /**
   * @internal
   *
   * `blocking` is the difference between a prompt and a poll. A blocking read waits for
   * input or for the stream to end; a non-blocking one answers with whatever is already
   * here, which may be nothing at all.
   */
  async readStdio(
    length: number,
    blocking: boolean,
  ): Promise<{ bytes: Uint8Array<ArrayBuffer>; eof: boolean }> {
    const empty = new Uint8Array(0) as Uint8Array<ArrayBuffer>;
    if (!this.#leftover?.length) {
      if (this.#stdinEnded) return { bytes: empty, eof: true };
      if (!blocking) return { bytes: empty, eof: false };
      const reader = (this.#inReader ??= this.readable.getReader());
      const { value, done } = await reader.read();
      if (done) {
        this.#stdinEnded = true;
        return { bytes: empty, eof: true };
      }
      this.#leftover = value;
    }
    const held = this.#leftover!;
    if (held.length <= length) {
      this.#leftover = undefined;
      return { bytes: held, eof: false };
    }
    this.#leftover = held.subarray(length) as Uint8Array<ArrayBuffer>;
    return {
      bytes: held.subarray(0, length) as Uint8Array<ArrayBuffer>,
      eof: false,
    };
  }

  get isTTY() {
    return this.consoleIsTty;
  }
}
