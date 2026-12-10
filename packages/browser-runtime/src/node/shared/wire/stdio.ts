export type StdioCall =
  /**
   * Bytes for fd 1 or 2, in `parts[0]`.
   *
   * Normally a push rather than a call — nothing waits on it — but it is a request like
   * any other when a caller does want the flush acknowledged, which `process.exit` does.
   */
  | { op: "io.write"; fd: 1 | 2 }
  /**
   * Read from fd 0.
   *
   * `blocking` distinguishes a prompt from a poll. A blocking read waits for input or for
   * end-of-stream; a non-blocking one answers with whatever is buffered and reports
   * `eof: false` with no bytes when that is nothing, which is what a non-blocking fd does.
   */
  | { op: "io.read"; fd: 0; length: number; blocking: boolean }
  /** Everything buffered on 1 and 2 is through to the terminal. */
  | { op: "io.flush" };

interface StdioResults {
  "io.write": null;
  /** Bytes in `parts[0]`. `eof` means the stream ended, not that this read was empty. */
  "io.read": { eof: boolean };
  "io.flush": null;
}

type StdioOpName = StdioCall["op"];
export type StdioResult<K extends StdioOpName> = StdioResults[K];
