// The control op set: starting a worker, running a program, and the handful of
// notifications that go with it.
//
// These were `{type, to, reply}` messages until the formats merged. Nothing about them
// needed a second envelope — they are request/response with a correlation id, which is
// what every other kind already had — and having one meant two error shapes, two inflight
// maps and two ways to be told the peer went away.
//
// Async only. `execute` runs a whole program and the rest are notifications; there is
// nothing here worth parking a thread on, and `ctl.init` carries handles that bytes
// cannot express anyway.

import type { NodeFsCapabilities, VfsInit } from "./fs";

/**
 * How a relayed module is served: an ES module, a CommonJS facade, JSON, or an error module
 * (`error`, its path `/<id>`) that throws a coded error the Worker kept.
 */
export type LowerKind = "esm" | "cjs" | "json" | "error";

/** One module request for a Worker, from its route URL. `query` is the URL's search: "" or `?...`. */
export interface LowerRequest {
  thread: string;
  kind: LowerKind;
  path: string;
  query: string;
}

/**
 * One control operation.
 *
 * `ctl.init` is the bootstrap and the only message that arrives before the port exists,
 * so it travels over the raw `worker.postMessage` with the port itself as an attachment.
 * Everything after it goes over that port.
 */
export type ControlCall =
  | {
      op: "ctl.init";
      cwd: string;
      isTTY: boolean;
      keepalive?: boolean;
      /** The resolver's load set under one `node_modules` (Karst patch, guest/module/resolve.ts). */
      loadSet?: { root: string; record: string; image: string };
      /**
       * This Worker's key in its page's module-thread registry, and the absolute URL of the
       * page's filesystem route (`FS_ROUTE<page>/`). Together they name the URLs the page
       * relays to this Worker as `ctl.lower`.
       * The Worker loads every ES module natively through them (guest/module/native.ts).
       */
      thread: string;
      moduleBase: string;
      /** The absolute URL of the directory of the image's builtin shims (`<id>.js`). */
      builtinBase: string;
      /**
       * Everything needed to reach the host filesystem, including the mount snapshot — so
       * the worker has it in hand before any `fs` call is possible and there is no window
       * in which a capability question has no answer.
       */
      vfs: VfsInit;
    }
  /**
   * Serve one module of this Worker's at its route URL: the page relays a request for
   * `<moduleBase><thread>/<kind><path><query>` here. Answered by the Worker's lowering handler
   * (guest/module/lower-handler.ts) with `{status, contentType}` and the body as the reply's
   * one part, or a coded error.
   */
  | ({ op: "ctl.lower" } & LowerRequest)
  | {
      op: "ctl.execute";
      module: "esm" | "cjs";
      target: string;
      /** Explicit attachment index of the cloned RunOptions context. */
      optionsAttachment: number;
    }
  /**
   * `process.exit` was called and the program's own exit handlers are about to run.
   *
   * Sent *before* them, because they are the last thing that can go wrong and the one thing
   * that can stop the exit ever being reported. node emits `beforeExit` and `exit`
   * synchronously, and a surprising amount of code does its only cleanup there — restoring a
   * terminal, flushing state to disk. Here that cleanup can block the thread outright, since
   * synchronous `fs` is a blocking request, and then `ctl.exit` is never posted at all: the
   * program is gone, the worker is a corpse holding the thread, and whoever was waiting on
   * the run waits for good.
   *
   * A `try/catch` cannot bound that — nothing on the same thread can. This can: the page
   * knows an exit was intended, so silence afterwards means the cleanup wedged rather than
   * the program still working, and it can act on a deadline. Only ever armed by the program
   * saying it is on its way out, which is what keeps it clear of a worker that is merely
   * parked in a long blocking call.
   */
  | { op: "ctl.exiting"; code: number }
  /**
   * `process.exit` was called. The worker is the process, so this is the process dying:
   * the page terminates it on receipt.
   *
   * The worker throws immediately afterwards to stop the code following the `exit()` call
   * from running, so it may well be gone before this message's reply could be delivered.
   * Sending it is still worth doing — the reply is simply not waited on.
   */
  | { op: "ctl.exit"; code: number };

interface ControlResults {
  "ctl.init": { capabilities: NodeFsCapabilities };
  /** `process.exitCode`, or the code passed to `process.exit`. */
  "ctl.execute": { exitCode: number };
  /** The body rides as the reply's one part. */
  "ctl.lower": { status: number; contentType: string };
  "ctl.exiting": null;
  "ctl.exit": null;
}

type ControlOpName = ControlCall["op"];
export type ControlResult<K extends ControlOpName> = ControlResults[K];
