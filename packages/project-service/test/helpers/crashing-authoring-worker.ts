/**
 * The authoring Worker entry with failure hooks (`authoring-worker.test.ts`), armed by a message on
 * the process's `karst-authoring-worker-crash` broadcast channel, and acknowledged on it (`armed
 * <mode>`) before a later request can reach the Worker:
 * - `crash`: an uncaught error now;
 * - `crash-in-acceptance`: the Worker exits inside its next history acceptance transaction, after
 *   its `accepted_entries` row and before its `COMMIT` (the thread's end closes the connection);
 * - `crash-after-acceptance`: the Worker exits once that `COMMIT` returned, before anything after
 *   the acceptance runs (a restore's delivery and `settle-restore`);
 * - `crash-in-close`: an uncaught error once the main thread's `close` request arrived;
 * - `hang-close`: the `close` request is never handled, so the close never answers;
 * - `garble-boundary`: a message that is not a boundary message on the boundary port, which fails
 *   serving's end of the channel on its own;
 * - `garble-on-mutation`: the next author route with a body is never handled, and that message is
 *   posted in its place, so the mutation is in flight when serving's end fails.
 */
import { DatabaseSync, StatementSync } from "node:sqlite";
import { BroadcastChannel, parentPort, type MessagePort } from "node:worker_threads";
import type { AuthoringWorkerPortsV1 } from "../../src/serving-thread.js";

const GARBLE = "not a boundary message";

let armed: string | undefined;
const crash = new BroadcastChannel("karst-authoring-worker-crash");
crash.unref();
crash.onmessage = (message: unknown) => {
  const mode = (message as { readonly data: string }).data;
  if (mode.startsWith("armed ")) return;
  armed = mode;
  if (armed === "crash") throw new Error("the test crashed the authoring Worker");
  crash.postMessage(`armed ${armed}`);
  // After the acknowledgement: serving may terminate this thread as soon as it reads the message.
  if (armed === "garble-boundary") boundaryPort!.postMessage(GARBLE);
};

// Set when an acceptance transaction ran its `accepted_entries` insert (a cached statement, so its
// run, not its prepare); the transaction is synchronous, so the next `COMMIT` is its own.
let accepting = false;
const run = StatementSync.prototype.run;
StatementSync.prototype.run = function (this: StatementSync, ...parameters: unknown[]) {
  if (this.sourceSQL.trimStart().startsWith("INSERT INTO accepted_entries")) accepting = true;
  return run.apply(this, parameters as Parameters<StatementSync["run"]>);
} as StatementSync["run"];
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
  if (sql === "BEGIN IMMEDIATE") accepting = false;
  if (sql !== "COMMIT" || !accepting) return exec.call(this, sql);
  accepting = false;
  if (armed === "crash-in-acceptance") process.exit(70);
  exec.call(this, sql);
  if (armed === "crash-after-acceptance") process.exit(70);
};

interface ChannelMessage {
  readonly k?: unknown;
  readonly verb?: unknown;
  readonly value?: { readonly args?: readonly [{ readonly body?: unknown }] };
}

/** Routes each message the channel on `port` would read through `hook`, which may deliver it. */
function hookMessages(
  port: MessagePort,
  hook: (message: ChannelMessage, deliver: () => void) => void,
): void {
  const on = port.on.bind(port);
  port.on = ((event: string, listener: (value: unknown) => void) =>
    on(
      event as "message",
      event !== "message"
        ? listener
        : (value: unknown) => hook(value as ChannelMessage, () => listener(value)),
    )) as typeof port.on;
}

// The ports arrive as the main thread's first message, which the entry takes with `once`: the
// hooks go in before the entry's listener sees them.
let boundaryPort: MessagePort | undefined;
const port = parentPort!;
const once = port.once.bind(port);
port.once = ((event: string, listener: (value: unknown) => void) =>
  once(
    event as "message",
    event !== "message"
      ? listener
      : (value: unknown) => {
          const ports = value as AuthoringWorkerPortsV1;
          boundaryPort = ports.boundaryPort;
          // The service port's `close` request, seen before the Worker's channel handles it.
          hookMessages(ports.servicePort, (message, deliver) => {
            const close = message.k === "request" && message.verb === "close";
            if (close && armed === "hang-close") return;
            deliver();
            if (close && armed === "crash-in-close")
              setImmediate(() => {
                throw new Error("the test crashed the authoring Worker during its close");
              });
          });
          hookMessages(ports.boundaryPort, (message, deliver) => {
            const mutation =
              message.k === "request" &&
              message.verb === "authoring.requests.route" &&
              (message.value?.args?.[0].body ?? null) !== null;
            if (!mutation || armed !== "garble-on-mutation") return deliver();
            armed = undefined;
            ports.boundaryPort.postMessage(GARBLE);
          });
          listener(value);
        },
  )) as typeof port.once;

await import("../../src/authoring-worker.js");
