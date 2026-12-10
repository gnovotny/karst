/**
 * The `start` child of `karst-source start --watch`. The
 * supervisor loads this module with `--import`, so it runs first in the child and in each of its
 * worker threads. A load hook records every checkout module the process loads; the main thread
 * reports them to the supervisor as the service's loaded set. Helm's Pi conversations run as
 * sessions of the shared Pi Worker, as without the watch; `watchPiTurns` reads each conversation
 * handle's record stream and counts its running turns for `busy?`.
 *
 * IPC, child to supervisor:
 * - `{ type: "loaded", files }`: checkout-relative paths of newly loaded modules, in batches;
 * - `{ type: "prepared", root }`: the source runtime is prepared in `root`;
 * - `{ type: "ready", ssr }`: the service started; `ssr` is the project's `delivery.ssr`;
 * - `{ type: "busy", id, delivery, piTurns }`: the answer to `busy?` with the same `id`;
 * - `{ type: "swapped", id, result }` or `{ type: "swapped", id, error }`: the answer to `swap`.
 * Supervisor to child:
 * - `{ type: "busy?", id }`: whether a delivery is in flight and how many browser Pi turns run;
 * - `{ type: "swap", id, overlayRoot, catalogValues? }`: adopt the overlay's libraries
 *   (`swapInstalledLibraries`; `InstalledLibrarySwapResultV1` is the result).
 * The supervisor stops the child with SIGTERM, which `start` handles as its own shutdown.
 */
import { registerHooks } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";

export const WATCH_CHILD_ENV = "KARST_SOURCE_WATCH_CHILD";
const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const LOADED_CHANNEL = "karst-source-watch-loaded";

/** Whether this process is the supervised `start` child's main thread. */
export const watchChild =
  process.env[WATCH_CHILD_ENV] === "1" && isMainThread && process.send !== undefined;
const hooked = process.env[WATCH_CHILD_ENV] === "1";

const seen = new Set();
let batch = [];
let flushTimer;
let channel;

function send(message) {
  if (process.connected) process.send(message);
}

function flush() {
  flushTimer = undefined;
  const files = batch;
  batch = [];
  if (watchChild) send({ type: "loaded", files });
  else channel.postMessage(files);
}

function record(path) {
  const rel = relative(CHECKOUT, path).split(sep).join("/");
  if (rel.startsWith("../") || rel.split("/").includes("node_modules") || seen.has(rel)) return;
  seen.add(rel);
  batch.push(rel);
  flushTimer ??= setTimeout(flush, 100).unref();
}

if (hooked) {
  channel = new BroadcastChannel(LOADED_CHANNEL);
  channel.unref();
  if (isMainThread) {
    channel.onmessage = (event) => {
      for (const path of event.data) record(path);
    };
    record(fileURLToPath(import.meta.url));
  }
  registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith("file:")) record(fileURLToPath(url.replace(/\?.*$/u, "")));
      return nextLoad(url, context);
    },
  });
}

/** Browser Pi conversation handles with their running turn count: `agent_start` up to `agent_settled`. */
const piTurns = new Map();
let service;

if (watchChild) {
  process.on("message", (message) => {
    if (message?.type === "swap") {
      void swap(message);
      return;
    }
    if (message?.type !== "busy?") return;
    void (async () => {
      let delivery = false;
      try {
        delivery =
          service === undefined ? false : (await service.status()).delivery.kind === "pending";
      } catch {
        // A service that cannot report is stopping; it holds no delivery the restart would cut.
      }
      send({ type: "busy", id: message.id, delivery, piTurns: runningPiTurns() });
    })();
  });
  // The supervisor went away: stop the service instead of leaving it unsupervised.
  process.on("disconnect", () => process.kill(process.pid, "SIGTERM"));
  process.channel.unref();
}

async function swap({ id, overlayRoot, catalogValues }) {
  try {
    if (service === undefined) throw new Error("the service is not running");
    const result = await service.swapInstalledLibraries({
      overlayRoot,
      ...(catalogValues === undefined ? {} : { catalogValues }),
    });
    send({ type: "swapped", id, result });
  } catch (error) {
    send({
      type: "swapped",
      id,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
}

export function reportPrepared(prepared) {
  send({ type: "prepared", root: prepared.root });
}

/** Answer `busy?` from `running`, and tell the supervisor the service is up. */
export function reportReady(running, ssr) {
  service = running;
  send({ type: "ready", ssr });
}

/** The browser Pi turns running now, summed over the live handles. */
export function runningPiTurns() {
  let turns = 0;
  for (const count of piTurns.values()) turns += count;
  return turns;
}

/**
 * A record line that opens or ends a turn: Pi serializes the event with `type` first, and the settle
 * carries more fields (`{"type":"agent_settled","aborted":false}`), so the line's head decides.
 */
const TURN_HEAD = /^\{"type":"(agent_start|agent_settled)"[,}]/u;
/** The longest head `TURN_HEAD` reads: `{"type":"agent_settled",`. The rest of a line is skipped. */
const TURN_HEAD_MAX = 24;

/**
 * Counts the turns of one Helm Pi conversation: `child` is the handle Helm's spawn port returned
 * (`HelmLaunchDependencies.spawn`), and its `stdout` carries Pi's JSONL records. The tap attaches
 * with the session's own `data` listener, so the stream starts flowing only when the session reads
 * it, as without the tap. A record's head split across chunks is joined before it is read.
 */
export function watchPiTurns(child) {
  piTurns.set(child, 0);
  let head = "";
  const tap = (chunk) => {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(0x0a, start);
      const stop = Math.min(end === -1 ? chunk.length : end, start + TURN_HEAD_MAX - head.length);
      if (stop > start) head += chunk.toString("latin1", start, stop);
      if (end === -1) return;
      const event = TURN_HEAD.exec(head)?.[1];
      if (event !== undefined && piTurns.has(child))
        piTurns.set(child, Math.max(0, piTurns.get(child) + (event === "agent_start" ? 1 : -1)));
      head = "";
      start = end + 1;
    }
  };
  const attach = (event) => {
    if (event !== "data") return;
    child.stdout.off("newListener", attach);
    child.stdout.on("data", tap);
  };
  child.stdout.on("newListener", attach);
  child.once("exit", () => piTurns.delete(child));
  return child;
}
