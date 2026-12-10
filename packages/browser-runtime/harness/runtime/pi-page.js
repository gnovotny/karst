// Helm's Pi on the browser runtime, driven from the sandbox document. The service process runs on the thin
// supervisor; the journey reaches the service process's gateway as the preview forwarder does (`supervisor.request`)
// with the client id of the gateway's own shell document, so every assistant request is the one
// karstbox's panel sends.
import { RuntimeSupervisor } from "/host/supervisor.js";
import { Request } from "/host/fetch-classes.js";

const SERVING = /^D7_READINESS_MEASUREMENT:(\{.*"milestone":"serving-ready".*\})$/mu;
/** The shell document's bootstrap JSON names the client the gateway minted for it. */
const CLIENT = /"browserClientId"\s*:\s*"([^"]+)"/u;
const BROKER_EVENTS = new Set([
  "process-launch",
  "process-exit",
  "worker-spawn",
  "worker-exit",
  "http-serve",
  "http-unserve",
  "http-connect",
  "channel-listen",
  "channel-connect",
]);

let run;

function previewHost() {
  return new URL(run.previewOrigin).host;
}

/** Starts the service process, waits for serving-ready and reads a client id from the gateway's shell document. */
// `starter`: the bundle the harness serves (`HARNESS_STARTER`). `replay`: the project's replay file.
export async function start({
  imageVersion,
  previewOrigin,
  starter = "empty",
  replay,
  timeoutMs = 180_000,
}) {
  if (run !== undefined) throw new Error("a browser runtime Pi run is active");
  const supervisor = new RuntimeSupervisor();
  const state = {
    supervisor,
    previewOrigin,
    stdout: "",
    stderr: "",
    output: "",
    events: [],
    diagnostics: [],
    exit: undefined,
  };
  run = state;
  const t0 = performance.now();
  state.t0 = t0;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const started = supervisor.start({
    starter,
    imageVersion,
    previewOrigin,
    originMode: "separate",
    measurement: true,
    ...(replay === undefined ? {} : { replay }),
    onEvent(event) {
      if (event.type === "stdout") {
        state.stdout = (state.stdout + event.text).slice(-262_144);
        if (SERVING.test(state.stdout)) resolveReady(performance.now() - t0);
      }
      if (event.type === "stderr") state.stderr = (state.stderr + event.text).slice(-262_144);
      if (event.type === "diagnostic") state.diagnostics.push(event.diagnostic);
      if (event.type === "output") {
        state.output = (
          state.output + `[${event.pid}:${event.workerId ?? "-"}:${event.stream}] ${event.text}`
        ).slice(-262_144);
      }
      if (BROKER_EVENTS.has(event.type)) {
        const { at, ...row } = event;
        state.events.push({ ...row, atMs: at - t0 });
      }
      if (event.type === "exit") {
        state.exit = event;
        rejectReady(
          new Error(
            `The service process exited before serving-ready: ${JSON.stringify(event)}\n${state.stderr.slice(-8_192)}`,
          ),
        );
      }
    },
  });
  started.catch((error) => rejectReady(error));
  let timer;
  try {
    state.servingMs = await Promise.race([
      ready,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`no serving-ready within ${timeoutMs} ms\n${state.stderr.slice(-8_192)}`),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  const boot = await started;
  state.boot = boot;
  const shell = await request({ path: "/", headers: { accept: "text/html" }, client: false });
  const client = CLIENT.exec(shell.text)?.[1];
  if (client === undefined)
    throw new Error(`the gateway's shell names no project client: ${shell.text.slice(0, 512)}`);
  state.client = client;
  return { processId: boot.processId, imageVersion: boot.imageVersion, servingMs: state.servingMs };
}

/** One request to the service process's gateway with the run's client id; the body is JSON when given. */
export async function request({ path, method, body, headers = {}, client = true }) {
  const started = performance.now();
  const response = await run.supervisor.request(
    new Request(new URL(path, run.previewOrigin), {
      method: method ?? (body === undefined ? "GET" : "POST"),
      // A POST carries its document's Origin, as the browser sends it; the gateway requires it.
      headers: {
        host: previewHost(),
        ...(body === undefined
          ? {}
          : { "content-type": "application/json", origin: new URL(run.previewOrigin).origin }),
        ...(client ? { "x-karst-project-client": run.client } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  const text = await response.text();
  return { status: response.status, text, ms: performance.now() - started, atMs: started - run.t0 };
}

/**
 * The conversation's current state: opens the run client's shared stream with the conversation as
 * its whole subscription set (as a panel selection does; the subscription keeps its child alive)
 * and reads it until that conversation's `snapshot`. The cursors header is the complete set, so a
 * stream opened without it would drop the conversation; an empty cursor asks for the snapshot.
 */
export async function snapshot({ conversationId }) {
  const response = await run.supervisor.request(
    new Request(new URL("/__karst/conversations/events", run.previewOrigin), {
      headers: {
        host: previewHost(),
        accept: "text/event-stream",
        "x-karst-project-client": run.client,
        "x-karst-conversation-cursors": `${encodeURIComponent(conversationId)}=`,
      },
    }),
  );
  if (!response.ok || response.body === null)
    throw new Error(`conversation events HTTP ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let payload = "";
  try {
    for (;;) {
      const end = payload.indexOf("\n\n");
      if (end < 0) {
        const item = await reader.read();
        if (item.done) throw new Error("the conversation stream ended before the snapshot");
        payload += decoder.decode(item.value, { stream: true });
        continue;
      }
      const lines = payload.slice(0, end).split("\n");
      payload = payload.slice(end + 2);
      // Heartbeats, history frames and other subscribed conversations are skipped.
      const data = lines.find((line) => line.startsWith("data: "));
      if (data === undefined) continue;
      if (lines.includes("event: unavailable")) {
        const refused = JSON.parse(data.slice(6));
        if (refused.conversationId === conversationId)
          throw new Error(`conversation unavailable: ${JSON.stringify(refused.error)}`);
        continue;
      }
      if (!lines.includes("event: snapshot")) continue;
      const row = JSON.parse(data.slice(6));
      if (row.conversationId === conversationId) return row.state;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * Opens the project's `/` in a preview frame over this page (`#pi-preview`), as karstbox's
 * editor shows it: a document with its own client id, carrier and tab, and Helm beside the app.
 * An editor's Helm renders once its frame is in view.
 */
export function preview() {
  const frame = run.boot.createIframe({ title: "Preview" });
  frame.id = "pi-preview";
  frame.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;border:0";
  document.body.append(frame);
  run.preview = frame;
}

export function inspect() {
  return run.supervisor.inspect();
}

/** The run's output, the page broker's events (ms from `start`) and the supervisor's diagnostics. */
export function output() {
  if (run === undefined) return undefined;
  return {
    stdout: run.stdout.slice(-32_768),
    stderr: run.stderr.slice(-32_768),
    output: run.output.slice(-65_536),
    events: run.events,
    diagnostics: run.diagnostics,
    exit: run.exit,
  };
}

/** Teardown; reports its time and the `karst/` Web Locks left afterwards (none expected). */
export async function stop() {
  if (run === undefined) return { stopped: false };
  const state = run;
  const started = performance.now();
  try {
    await state.supervisor.stop();
  } finally {
    state.preview?.remove();
    run = undefined;
  }
  const { held = [] } = await navigator.locks.query();
  return {
    stopped: true,
    stopMs: performance.now() - started,
    exit: state.exit,
    events: state.events,
    diagnostics: state.diagnostics,
    locksAfterStop: held
      .map((lock) => lock.name)
      .filter((name) => name.startsWith("karst/"))
      .sort(),
  };
}
