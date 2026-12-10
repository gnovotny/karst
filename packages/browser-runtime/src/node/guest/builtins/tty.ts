// `node:tty`. No fd here is a terminal: Karst starts every process with `isTTY: false`, and stdin,
// stdout and stderr behave as pipes. So this module answers as Node's `lib/tty.js` does on a pipe.
// Colour support is Node's own `internal/tty`, which reads `process.env` (`TERM`, `FORCE_COLOR`,
// `NO_COLOR`, ...).
//
// Node's `lib/tty.js` itself builds its streams with `net.Socket.call(this, { handle })` over a
// `tty_wrap` handle; it can run here once `net` is Node's own `lib/net.js`.
// @ts-ignore resolved by the worker build.
import internalTty from "node-core:internal/tty";
// @ts-ignore resolved by the worker build.
import { ErrnoException } from "node-core:internal/errors";
import nodeBuffer from "./buffer";
import nodeStream from "./stream";
import readline from "./readline";
import { writeStdio } from "../stdio";
import { unavailableMember } from "./unavailable-builtin";

const { getColorDepth, hasColors } = internalTty as {
  getColorDepth(env?: object): number;
  hasColors(count?: number | object, env?: object): boolean;
};

/** Node: `isTTY(fd)` of a valid fd; none is a terminal. */
function isatty(_fd: number): boolean {
  return false;
}

/** What `uv_tty_init` reports for an fd that is not open, as Node's `ERR_TTY_INIT_FAILED` carries it. */
function ttyInitFailed(): Error {
  const info = { errno: -9, code: "EBADF", message: "bad file descriptor", syscall: "uv_tty_init" };
  return Object.assign(
    new Error(`TTY initialization failed: uv_tty_init returned EBADF (bad file descriptor)`),
    { name: "SystemError", code: "ERR_TTY_INIT_FAILED", info, errno: -9, syscall: "uv_tty_init" },
  );
}

function bytesOf(chunk: Uint8Array | string, encoding: BufferEncoding): Uint8Array {
  return typeof chunk === "string"
    ? nodeBuffer.Buffer.from(chunk, encoding)
    : Uint8Array.from(chunk);
}

/**
 * Node's `WriteStream` on a pipe: a stream writing to the fd, `isTTY` true, no `columns` or `rows`
 * (the window size query fails). fds 0-2 are the pipes; Node's write to stdin's read end fails
 * EBADF. Any other fd is not open as a pipe or terminal here, and fails as Node's `uv_tty_init`.
 */
function WriteStream(this: any, fd: number): any {
  if (!(this instanceof WriteStream)) return new (WriteStream as any)(fd);
  if (fd >> 0 !== fd || fd < 0) {
    throw Object.assign(new RangeError(`"fd" must be a positive integer: ${fd}`), {
      code: "ERR_INVALID_FD",
    });
  }
  if (fd > 2) throw ttyInitFailed();
  nodeStream.Writable.call(this, {
    write(chunk: Uint8Array | string, encoding: BufferEncoding, callback: (error?: Error) => void) {
      if (fd === 0) return callback(new ErrnoException(-9, "write"));
      writeStdio(fd as 1 | 2, bytesOf(chunk, encoding));
      callback();
    },
  });
}

Object.setPrototypeOf(WriteStream.prototype, nodeStream.Writable.prototype);
Object.setPrototypeOf(WriteStream, nodeStream.Writable);

Object.assign(WriteStream.prototype, {
  isTTY: true,
  getColorDepth,
  hasColors,
  cursorTo(this: NodeJS.WritableStream, x: number, y?: number, callback?: () => void) {
    return readline.cursorTo(this, x, y, callback);
  },
  moveCursor(this: NodeJS.WritableStream, dx: number, dy: number, callback?: () => void) {
    return readline.moveCursor(this, dx, dy, callback);
  },
  clearLine(this: NodeJS.WritableStream, dir: -1 | 0 | 1, callback?: () => void) {
    return readline.clearLine(this, dir, callback);
  },
  clearScreenDown(this: NodeJS.WritableStream, callback?: () => void) {
    return readline.clearScreenDown(this, callback);
  },
  getWindowSize(this: { columns?: number; rows?: number }) {
    return [this.columns, this.rows];
  },
});

const tty = { isatty, ReadStream: unavailableMember("tty.ReadStream"), WriteStream };

export default tty as unknown as typeof import("node:tty");
