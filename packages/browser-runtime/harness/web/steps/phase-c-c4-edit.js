import { openAgentDriver } from "../agent-driver.js";
import { failedModuleFetch } from "../exit-diagnostic.js";
import { runtimeSupervisor } from "./runtime-supervisor.js";

const PREFIX = "C4_CHECKER_MEASUREMENT:";
let supervisor;
let agent;
let preview;
let pending = "";
let markers = [];
let waiters = [];
let output = { stdout: "", stderr: "" };
/** Every output line with its arrival time (performance.now), for edit timelines. */
let lines = [];
/** The runtime's process and thread launches and exits and channel listens since `start`. */
const BROKER_EVENTS = [
  "process-launch",
  "process-exit",
  "worker-spawn",
  "worker-exit",
  "channel-listen",
];
let events = [];

function collect(text) {
  pending += text;
  for (;;) {
    const end = pending.indexOf("\n");
    if (end < 0) break;
    const line = pending.slice(0, end).replace(/\r$/, "");
    pending = pending.slice(end + 1);
    if (lines.length < 4096) lines.push({ atMs: performance.now(), line: line.slice(0, 400) });
    if (!line.startsWith(PREFIX)) continue;
    let value;
    try {
      value = JSON.parse(line.slice(PREFIX.length));
    } catch {
      continue;
    }
    if (markers.length >= 64) continue;
    const row = { ...value, receivedAtMs: performance.now() };
    markers.push(row);
    for (const waiter of waiters) {
      if (markers.length > waiter.after) waiter.resolve(row);
    }
    waiters = waiters.filter((waiter) => markers.length <= waiter.after);
  }
  if (pending.length > 8192) pending = pending.slice(-8192);
}

/** The cause chain of a supervisor error, including each AggregateError member. */
function causes(error) {
  const parts = [];
  for (
    let current = error?.cause;
    current !== undefined && parts.length < 8;
    current = current?.cause
  ) {
    parts.push(current instanceof Error ? `${current.name}: ${current.message}` : String(current));
    if (current instanceof AggregateError)
      parts.push(...current.errors.map((inner) => causes({ cause: inner })));
  }
  return parts;
}

function nextMarker(after, timeoutMs) {
  if (markers.length > after) return Promise.resolve(markers[after]);
  return new Promise((resolve, reject) => {
    const waiter = {
      after,
      resolve: (row) => {
        clearTimeout(timer);
        resolve(row);
      },
    };
    const timer = setTimeout(() => {
      waiters = waiters.filter((candidate) => candidate !== waiter);
      reject(new Error(`checker candidate marker timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    waiters.push(waiter);
  });
}

/**
 * One service process run with an attached agent driver. `write` authors `source` as the starter's home page `src/routes/index.tsx` and resolves
 * with the run's next checker candidate marker. `write` with `files` authors that batch and waits for
 * no marker: a batch that changes the project's collections reopens the checker instead of checking a
 * candidate. `start` with `workspaceFiles` replaces starter files before the service process starts (the supervisor's
 * harness-only option), such as a configuration that selects a checker.
 * `start` with `network` (`{wisp:{url}}`) gives the service process a guest network relay;
 * `photoSearch` asks the page's photo route as a karstbox start does.
 * `tool` calls one agent tool (`tool`, `toolArguments`) through the driver, beside its queued
 * requests with `parallel`, under the invocation id `invocation` when given; `attach` opens a new
 * driver, after a restart ended the last one's attachment, and answers its head `seq`; `stat` reports the
 * runtime file system's `{mtimeMs,size}` of project-relative `paths`; `file` reads `path` from it;
 * `mutate` tries each way to change `path` there. `detach` ends the driver, before a same-process
 * restart forgets its attachment; with `expectRefusal` it answers the detach's refusal as
 * `{refused}`, and a detach that succeeds fails the step.
 * `cleanup-status` reads the database cleanup status, and `confirm` confirms the held `operationId` as
 * `karst confirm` does, with `renames`.
 * `request` sends one request to the service process's gateway as the preview forwarder does, with the preview
 * origin's Host, and answers its status, Location and body unconsumed: a page `fetch` with
 * `redirect: "manual"` sees only an opaque redirect.
 * `start` with `boundaryMode` sets the service process's `KARST_BOUNDARY_MODE`; `events` answers the
 * runtime's launch, exit and channel listen events since `start`. `export` exports the running
 * project over its control channel and answers its paths and the text of `paths`; `locks` answers
 * the `karst/` Web Locks this origin holds, and each one's holder client id.
 */
export default async function phaseCC4Edit({
  action = "start",
  // The bundle the harness serves (`HARNESS_STARTER`).
  starter = "empty",
  imageVersion,
  previewOrigin,
  source,
  files,
  driver,
  workspaceFiles,
  photoSearch,
  timeoutMs = 30_000,
  path,
  method = "GET",
  headers = {},
  body,
  tool,
  toolArguments = {},
  parallel = false,
  paths = [],
  network,
  operationId,
  renames,
  boundaryMode,
  invocation,
  expectRefusal = false,
  retried = false,
} = {}) {
  if (action === "stop") {
    // Closing the driver detaches the agent; runtime teardown then ends the service process.
    try {
      await agent?.close();
    } finally {
      agent = undefined;
      try {
        await supervisor?.stop();
      } catch (error) {
        // oxlint-disable-next-line eslint/no-unsafe-finally -- a failed runtime stop is the error this step reports, over a failed agent close
        throw new Error(
          JSON.stringify({ message: error.message, code: error.code, causes: causes(error) }),
        );
      } finally {
        preview?.remove();
        supervisor = undefined;
        preview = undefined;
        waiters = [];
      }
    }
    return { stopped: true };
  }
  if (action === "inspect") return supervisor.inspect();
  if (action === "request") {
    const { Request } = await import("../fetch-classes.js");
    const url = new URL(path, previewOrigin);
    const response = await supervisor.request(
      new Request(url, {
        method,
        headers: { host: url.host, ...headers },
        ...(body === undefined ? {} : { body }),
      }),
    );
    return {
      status: response.status,
      location: response.headers.get("location"),
      body: await response.text(),
    };
  }
  if (action === "markers") return { markers: [...markers] };
  if (action === "events") return { events: [...events] };
  if (action === "locks") {
    const { held = [] } = await navigator.locks.query();
    const own = held.filter((lock) => lock.name.startsWith("karst/"));
    return {
      locks: own.map((lock) => lock.name),
      holders: own.map(({ name, clientId }) => ({ name, clientId })),
    };
  }
  if (action === "export") {
    const result = await supervisor.exportProject({});
    if (!result.ok) return result;
    const decoder = new TextDecoder();
    return {
      ok: true,
      paths: [...result.files.keys()].sort(),
      texts: Object.fromEntries(
        paths.map((wanted) => [
          wanted,
          result.files.has(wanted) ? decoder.decode(result.files.get(wanted)) : null,
        ]),
      ),
    };
  }
  if (action === "lines") return { lines: lines.splice(0) };
  if (action === "tool") {
    if (!agent) throw new TypeError("C4 tool call requires an attached agent");
    return await agent.call(tool, toolArguments, { parallel, invocation });
  }
  if (action === "file") {
    if (!agent) throw new TypeError("C4 file requires an attached agent");
    return await agent.file(path);
  }
  if (action === "stat") {
    if (!agent) throw new TypeError("C4 stat requires an attached agent");
    return await agent.stat(paths);
  }
  if (action === "mutate") {
    if (!agent) throw new TypeError("C4 mutate requires an attached agent");
    return await agent.mutate(path);
  }
  if (action === "connect") {
    if (!agent) throw new TypeError("C4 connect requires an agent driver");
    return await agent.connect(path);
  }
  if (action === "attach") {
    // The last driver's socket ended with its service; its detach is not awaited.
    void agent?.close().catch(() => {});
    agent = await openAgentDriver(supervisor);
    return { seq: agent.attachment.seq };
  }
  if (action === "detach") {
    if (!expectRefusal) {
      await agent?.close();
      agent = undefined;
      return { detached: true };
    }
    // A held service refuses the detach: the refusal is the answer, and a detach is the failure.
    const closing = agent;
    agent = undefined;
    try {
      await closing?.close();
    } catch (error) {
      return { refused: String(error?.message ?? error) };
    }
    throw new Error("C4 detach was expected to be refused");
  }
  if (action === "cleanup-status") {
    if (!agent) throw new TypeError("C4 cleanup status requires an attached agent");
    return await agent.cleanupStatus();
  }
  if (action === "confirm") {
    if (!agent) throw new TypeError("C4 confirm requires an attached agent");
    return await agent.confirm(operationId, renames);
  }
  if (action === "write" || action === "accept-draft") {
    if (!agent || (action === "write" && typeof source !== "string" && !Array.isArray(files))) {
      throw new TypeError(
        "C4 source mutation requires an attached agent and, for a write, text or files",
      );
    }
    const before = markers.length;
    const startedAtMs = performance.now();
    // A retry admits the retained dirty draft; replacing identical text would be a no-op.
    const result =
      action === "accept-draft"
        ? await agent.acceptDraft()
        : await agent.write(files ?? [{ path: "src/routes/index.tsx", source }]);
    const marker =
      files !== undefined && action === "write"
        ? null
        : await nextMarker(before, timeoutMs).catch((error) => {
            throw new Error(`${error.message}; ${action} returned ${JSON.stringify(result)}`);
          });
    // Diagnostic codes anywhere in the tool payload, e.g. a held checker check's KST_TYPE_CHECKER_FAILED.
    const codes = [...new Set(JSON.stringify(result).match(/KST_[A-Z0-9_]+/g) ?? [])];
    return { marker, result, outcome: result.outcome, codes, startedAtMs };
  }
  if (action !== "start" || supervisor) throw new Error("C4 action or lifetime is invalid");
  pending = "";
  lines = [];
  markers = [];
  waiters = [];
  events = [];
  output = { stdout: "", stderr: "" };
  supervisor = await runtimeSupervisor();
  try {
    const result = await supervisor.start({
      starter,
      originMode: "separate",
      imageVersion,
      previewOrigin,
      driver,
      workspaceFiles,
      measurement: true,
      ...(network === undefined ? {} : { network }),
      ...(photoSearch === undefined ? {} : { photoSearch }),
      ...(boundaryMode === undefined ? {} : { boundaryMode }),
      onEvent(event) {
        if (BROKER_EVENTS.includes(event.type) && events.length < 1024) {
          const { at: _at, ...row } = event;
          events.push(row);
        }
        if (event.type === "stdout" || event.type === "stderr") {
          output[event.type] = (output[event.type] + event.text).slice(-65536);
          if (event.type === "stdout") collect(event.text);
          // The service process's process warnings (e.g. an unreadable draft base) name causes a refusal omits.
          else
            for (const line of event.text.split("\n")) {
              if (line.length > 0 && lines.length < 4096)
                lines.push({ atMs: performance.now(), line: `[stderr] ${line.slice(0, 400)}` });
            }
        }
      },
    });
    preview = result.createIframe();
    preview.id = "karst-c4-preview";
    preview.style.width = "960px";
    preview.style.height = "640px";
    document.body.append(preview);
    // A start without a driver only reopens; the journey authors through the first run's driver.
    if (driver !== undefined) agent = await openAgentDriver(supervisor);
    return {
      processId: result.processId,
      controlPath: result.controlPath,
      previewUrl: result.previewUrl,
      imageVersion: result.imageVersion,
    };
  } catch (error) {
    agent = undefined;
    await supervisor.stop();
    supervisor = undefined;
    // As the karstbox lifecycle (`lifecycle.js`): under load Chrome cancels some Worker module
    // loads answered from Cache Storage and the start exits on the failed import. A realm keeps a
    // failed module, so the start runs once more with new Workers.
    if (!retried && error?.params?.reason === "process-exit" && failedModuleFetch(output.stderr)) {
      console.warn(`C4 start again after a failed module fetch: ${error.message}`);
      preview?.remove();
      const input = { starter, imageVersion, previewOrigin, driver, workspaceFiles, network };
      return await phaseCC4Edit({ ...input, photoSearch, boundaryMode, retried: true });
    }
    throw new Error(
      JSON.stringify({
        message: error.message,
        code: error.code,
        cause: String(error.cause),
        output,
      }),
    );
  }
}
