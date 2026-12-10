/**
 * Shared plumbing of the live work harnesses (`live-edit.mjs`,
 * `interpreter-edit.mjs`): the source service's control socket, the per-process work files
 * written by `preload.mjs`, and the browser init script that injects the sink and records when an
 * expected text first appears.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection, createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  serviceSourceRuntimeKey,
  sourceRuntimeStore,
} from "../../packages/karst/scripts/source-runtime-store.mjs";
import { AUTHORING_THREAD } from "./service-thread.mjs";
import { installWorkSink, workDelta } from "./sink.mjs";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPOSITORY = resolve(HERE, "../..");
export const SOURCE_CLI = join(REPOSITORY, "tools/karst-source.mjs");
export const { chromium } = createRequire(
  join(REPOSITORY, "packages/project-service/package.json"),
)("playwright");
export const pause = (ms) => new Promise((done) => setTimeout(done, ms));
export const now = () => performance.timeOrigin + performance.now();

/** The marker of the source runtime that `project`'s running `dev` uses, or null without one. */
export async function sourceRuntimeIdentity(project) {
  const store = sourceRuntimeStore(REPOSITORY);
  const key = await serviceSourceRuntimeKey(store, realpathSync(project));
  return key === undefined
    ? null
    : JSON.parse(readFileSync(join(store, key, ".karst-source-runtime.json"), "utf8"));
}

export async function reservePort() {
  const server = createServer();
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

// `LIVE_EDIT_CONTROL_REVISION` names an older release's revision (`--release-commit`), whose
// service refuses this checkout's.
export const CONTROL_REVISION = Number(
  process.env.LIVE_EDIT_CONTROL_REVISION ??
    readFileSync(
      join(REPOSITORY, "packages/project-service/src/control-protocol.ts"),
      "utf8",
    ).match(/^export const PROJECT_CONTROL_REVISION = (\d+) as const;$/mu)?.[1],
);

/** One control-socket request's parsed reply, or `undefined` when the socket fails or times out. */
function controlRequest(socketPath, request, timeoutMs) {
  return new Promise((done) => {
    const socket = createConnection(socketPath);
    const chunks = [];
    const finish = (value) => {
      socket.destroy();
      done(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () =>
      socket.end(
        `${JSON.stringify({ protocol: "project-control", revision: CONTROL_REVISION, ...request })}\n`,
      ),
    );
    socket.on("data", (bytes) => chunks.push(bytes));
    socket.once("end", () => {
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        finish(undefined);
      }
    });
    socket.once("error", () => finish(undefined));
    socket.once("timeout", () => finish(undefined));
  });
}

/** The control socket's `inspect` status, or `undefined` while it is unavailable. */
export async function inspect(socketPath) {
  const reply = await controlRequest(socketPath, { method: "inspect" }, 2_000);
  return reply?.ok && reply.result?.kind === "inspect" ? reply.result.status : undefined;
}

/**
 * CPU profiles of the service threads of a service started with `--inspect=127.0.0.1:0` (its output
 * so far: `log`), over its inspector WebSocket: the main isolate and, in `worker` boundary mode, the
 * authoring Worker (`NodeWorker`; other Workers are detached unprofiled), from the start or the
 * Worker's attach until `stop(prefix)`. It writes `<prefix>.<thread>.cpuprofile` per thread
 * (`main`, `karst-authoring`; a restarted authoring Worker adds `karst-authoring-<workerId>`) and
 * returns `{ files, lost }`: the files by thread, and each thread with no profile and why (a Worker
 * that exited inside the window, or a failed start or stop).
 */
export async function inspectorProfiler(log, intervalUs) {
  // The launcher re-executes itself once (malloc arenas), so the service's inspector is the last one printed.
  const url = [...log.matchAll(/Debugger listening on (ws:\/\/\S+)/gu)].at(-1)?.[1];
  if (url === undefined) throw new Error("the source service printed no inspector URL");
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener("error", fail, { once: true });
  });
  let next = 0;
  const pending = new Map();
  /** Attached Workers by inspector session: their thread label and their own pending calls. */
  const workers = new Map();
  const answer = (waiters, message) => {
    const waiter = waiters.get(message.id);
    waiters.delete(message.id);
    if (message.error === undefined) waiter?.done(message.result);
    else waiter?.fail(new Error(`${waiter.method}: ${JSON.stringify(message.error)}`));
  };
  /** One inspector call on the main isolate, or on the Worker of `sessionId`. */
  const call = (method, params = {}, sessionId) =>
    new Promise((done, fail) => {
      const id = ++next;
      const message = JSON.stringify({ id, method, params });
      if (sessionId === undefined) {
        pending.set(id, { method, done, fail });
        return socket.send(message);
      }
      workers.get(sessionId).pending.set(id, { method, done, fail });
      const outer = ++next;
      pending.set(outer, { method, done: () => undefined, fail });
      socket.send(
        JSON.stringify({
          id: outer,
          method: "NodeWorker.sendMessageToWorker",
          params: { sessionId, message },
        }),
      );
    });
  const start = async (sessionId) => {
    await call("Profiler.enable", {}, sessionId);
    await call("Profiler.setSamplingInterval", { interval: intervalUs }, sessionId);
    await call("Profiler.start", {}, sessionId);
  };
  const starts = [];
  /** Threads with no profile, and why. */
  const lost = [];
  const labels = new Set(["main"]);
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.id !== undefined) return answer(pending, message);
    const { sessionId } = message.params ?? {};
    if (message.method === "NodeWorker.attachedToWorker") {
      const { title, workerId } = message.params.workerInfo;
      if (title.replace(/^\[worker \d+\] ?/u, "") !== AUTHORING_THREAD) {
        socket.send(
          JSON.stringify({ id: ++next, method: "NodeWorker.detach", params: { sessionId } }),
        );
        return;
      }
      const thread = labels.has(AUTHORING_THREAD)
        ? `${AUTHORING_THREAD}-${workerId}`
        : AUTHORING_THREAD;
      labels.add(thread);
      workers.set(sessionId, { thread, pending: new Map() });
      const started = start(sessionId);
      started.catch((error) => lost.push({ thread, reason: `start: ${error.message}` }));
      starts.push(started);
    } else if (message.method === "NodeWorker.receivedMessageFromWorker") {
      const inner = JSON.parse(message.params.message);
      const worker = workers.get(sessionId);
      if (inner.id !== undefined && worker !== undefined) answer(worker.pending, inner);
    } else if (message.method === "NodeWorker.detachedFromWorker") {
      const worker = workers.get(sessionId);
      if (worker === undefined) return;
      for (const { fail } of worker.pending.values()) fail(new Error("the Worker detached"));
      workers.delete(sessionId);
      lost.push({ thread: worker.thread, reason: "the Worker exited before stop" });
    }
  });
  await start();
  await call("NodeWorker.enable", { waitForDebuggerOnStart: false });
  await Promise.all(starts);
  return {
    async stop(prefix) {
      const files = {};
      try {
        await Promise.allSettled(starts);
        for (const [sessionId, thread] of [
          [undefined, "main"],
          ...[...workers].map(([id, worker]) => [id, worker.thread]),
        ]) {
          try {
            const { profile } = await call("Profiler.stop", {}, sessionId);
            files[thread] = `${prefix}.${thread}.cpuprofile`;
            writeFileSync(files[thread], JSON.stringify(profile));
          } catch (error) {
            if (!lost.some((row) => row.thread === thread))
              lost.push({ thread, reason: `stop: ${error.message}` });
          }
        }
      } finally {
        socket.close();
      }
      return { files, lost };
    },
  };
}

/** JSON with sorted keys: the agent socket refuses any other frame bytes (`mcp-framing.ts`). */
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

/**
 * A terminal agent attachment, reached as `karst agent`'s stdio proxy reaches it: `attach-agent` on
 * the control socket, the `project-agent` handshake on `agent.sock` beside it, then MCP in 4-byte
 * big-endian length-prefixed canonical JSON envelopes. `call(name, args, id?)` sends one `tools/call`
 * with the invocation id `id` (default a fresh one) and the attachment key the source tools require,
 * and resolves with the MCP result; `preview(event, id, toolCallId)` sends one source-preview
 * notification of that call. `close()` detaches.
 */
/** `firstInvocation`: invocation ids start after it (a reopened project already recorded lower ones). */
export async function attachAgent(controlSocketPath, firstInvocation = 0) {
  const attached = await controlRequest(controlSocketPath, { method: "attach-agent" }, 120_000);
  const attachment = attached?.ok === true ? attached.result?.attachment : undefined;
  if (typeof attachment?.credential !== "string")
    throw new Error(`attach-agent refused: ${JSON.stringify(attached?.error ?? attached)}`);
  const socket = createConnection(join(dirname(controlSocketPath), "agent.sock"));
  let buffer = Buffer.alloc(0);
  let handshake;
  const handshaken = new Promise((done, fail) => {
    handshake = { done, fail };
  });
  const pending = new Map();
  const failAll = (error) => {
    handshake.fail(error);
    for (const { fail } of pending.values()) fail(error);
    pending.clear();
  };
  socket.on("data", (bytes) => {
    buffer = Buffer.concat([buffer, bytes]);
    if (handshake !== undefined) {
      const newline = buffer.indexOf(0x0a);
      if (newline < 0) return;
      const reply = JSON.parse(buffer.subarray(0, newline).toString("utf8"));
      buffer = buffer.subarray(newline + 1);
      const { done, fail } = handshake;
      handshake = undefined;
      if (reply?.ok === true) done();
      else fail(new Error(`agent handshake refused: ${JSON.stringify(reply)}`));
    }
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
      const length = buffer.readUInt32BE(0);
      const { message } = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8"));
      buffer = buffer.subarray(4 + length);
      const waiter = message.id === undefined ? undefined : pending.get(message.id);
      if (waiter === undefined) continue; // a notification
      pending.delete(message.id);
      if (message.error !== undefined)
        waiter.fail(new Error(`MCP error: ${JSON.stringify(message.error)}`));
      else waiter.done(message.result);
    }
  });
  socket.on("error", failAll);
  socket.once("close", () => failAll(new Error("agent socket closed")));
  socket.write(
    `${JSON.stringify({ protocol: "project-agent", revision: 1, credential: attachment.credential })}\n`,
  );
  await handshaken;
  const send = (message) => {
    const body = Buffer.from(canonicalJson({ revision: 1, kind: "jsonrpc", message }), "utf8");
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32BE(body.length, 0);
    socket.write(Buffer.concat([header, body]));
  };
  let nextId = 0;
  const request = (method, params) => {
    const id = ++nextId;
    const reply = new Promise((done, fail) => pending.set(id, { done, fail }));
    send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    return reply;
  };
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "live-edit", version: "1" },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const key = `live-edit-${process.pid}`;
  let invocation = firstInvocation;
  const invocationMeta = (id) => ({
    "io.karst/invocation": { revision: 1, id },
    "io.karst/attachment": { revision: 1, client: "other", key },
  });
  const nextInvocation = () => `ati1_b3:${(++invocation).toString(16).padStart(32, "0")}`;
  return {
    /** A fresh invocation id, for a streamed call whose previews and `tools/call` share it. */
    invocation: nextInvocation,
    call: (name, args, id = nextInvocation()) =>
      request("tools/call", { name, arguments: args, _meta: invocationMeta(id) }),
    /**
     * One `notifications/karst/source-preview` event of the streamed call `id`, as the Pi bridge
     * sends it (`pi-mcp-extension.ts` `sendPreview`): the call's invocation and attachment metadata
     * and its provider tool-call id. Written at once; the socket keeps frame order.
     */
    preview: (event, id, toolCallId) =>
      send({
        jsonrpc: "2.0",
        method: "notifications/karst/source-preview",
        params: { event, _meta: { ...invocationMeta(id), "io.karst/tool-call-id": toolCallId } },
      }),
    async close() {
      socket.removeAllListeners("close");
      socket.destroy();
      await controlRequest(
        controlSocketPath,
        {
          method: "detach-agent",
          attachmentId: attachment.attachmentId,
          credential: attachment.credential,
        },
        10_000,
      );
    },
  };
}

/** Latest cumulative snapshot per process/thread file at or before `atMs`, plus every mark. */
export function readWork(directory) {
  const processes = new Map();
  if (!existsSync(directory)) return processes;
  for (const name of readdirSync(directory)) {
    if (!name.endsWith(".ndjson")) continue; // heap-request and heap-<pid>.json are probe files
    // Only newline-terminated lines are complete; a writer may be mid-line while we read.
    const text = readFileSync(join(directory, name), "utf8");
    const lines = text
      .slice(0, text.lastIndexOf("\n") + 1)
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    processes.set(name, lines);
  }
  return processes;
}

export function snapshotAt(lines, atMs) {
  let selected;
  for (const line of lines) if (line.atMs <= atMs) selected = line;
  return selected;
}

export function roleOf(lines) {
  const first = lines[0];
  const argv1 = first.argv1 ?? "";
  const thread = first.threadId === 0 ? "" : `/worker${first.threadId}`;
  // The service's authoring Worker (`worker` boundary mode): in a Worker `argv1` is its own script.
  if (first.threadName === AUTHORING_THREAD) return `service/${AUTHORING_THREAD}`;
  // The source launcher, or a packed release's CLI (`live-edit --service release`).
  if (argv1.endsWith("tools/karst-source.mjs") || argv1.endsWith("node_modules/karst/dist/bin.js"))
    return `service${thread}`;
  if (argv1.includes("host-child") || argv1.includes("app-host")) return `host-child${thread}`;
  return `${argv1.split("/").slice(-2).join("/")}${thread}`;
}

/** Each process's work from `fromMs` to `toMs`; a mark's `afterEditMs` counts from `originMs`. */
export function windowWork(directory, fromMs, toMs, originMs = fromMs) {
  const result = {};
  for (const [file, lines] of readWork(directory)) {
    const after = snapshotAt(lines, toMs);
    if (after === undefined) continue;
    const delta = workDelta(snapshotAt(lines, fromMs), after);
    const marks = lines
      .flatMap((line) => line.marks)
      .filter((mark) => mark.atMs >= fromMs && mark.atMs <= toMs)
      .map((mark) => ({ ...mark, afterEditMs: +(mark.atMs - originMs).toFixed(1) }));
    if (
      Object.keys(delta.counts).length === 0 &&
      Object.keys(delta.spans).length === 0 &&
      marks.length === 0
    )
      continue;
    result[`${roleOf(lines)} ${file}`] = { ...delta, marks };
  }
  return result;
}

export function milestone(directory, name, afterMs) {
  for (const lines of readWork(directory).values()) {
    for (const line of lines) {
      for (const mark of line.marks) {
        if (mark.name === `milestone.${name}` && mark.atMs >= afterMs) return mark;
      }
    }
  }
  return undefined;
}

/** Init script: inject the sink and record when the expected text first appears in this tab. */
export const BROWSER_INIT = `(${installWorkSink.toString()})();
(() => {
  // Mirror marks and the final counters to the harness: a reload discards the page's own sink.
  const sink = globalThis.__karstWorkSinkV1;
  const mark = sink.mark;
  sink.mark = (name, fields) => {
    mark(name, fields);
    try { performance.mark("w01:" + name); } catch {}
    try { globalThis.__w01Mark?.({ name, atMs: performance.timeOrigin + performance.now(), fields }); } catch {}
  };
  addEventListener("pagehide", () => { try { globalThis.__w01Unload?.(sink.snapshot()); } catch {} });
})();
(() => {
  const read = () => { try { return JSON.parse(sessionStorage.getItem("w01-expect") || "null"); } catch { return null; } };
  const check = () => {
    const expect = read();
    if (expect === null || sessionStorage.getItem("w01-visible-" + expect.id) !== null) return;
    const element = document.querySelector(expect.selector);
    if (element !== null && (element.textContent || "").includes(expect.text)) {
      sessionStorage.setItem("w01-visible-" + expect.id, String(performance.timeOrigin + performance.now()));
      try { performance.mark("w01:visible"); } catch {}
    }
  };
  const start = () => { check(); new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true }); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();`;
