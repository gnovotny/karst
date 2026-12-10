// The service process to accepted-ready on the browser runtime, in the sandbox document.
// Runs in one browser profile share its OPFS history store.
import { parseBootConfig, runtimeImageBase, zstdFrame } from "/host/runtime-image.js";

/** The service process's readiness line for `milestone`: `accepted-ready`, or `serving-ready` once the host child serves. */
const readinessLine = (milestone) =>
  new RegExp(`^D7_READINESS_MEASUREMENT:(\\{.*"milestone":"${milestone}".*\\})$`, "mu");
/** The service process's measurement lines: `T13_MEASUREMENT` boot marks and every `D7_READINESS_MEASUREMENT` milestone. */
const MARK = /^(T13_MEASUREMENT|D7_READINESS_MEASUREMENT):(\{.*\})$/u;

/**
 * A program written at runtime, run as the browser runtime supervisor's driver beside the service process. It writes
 * an ES module importing the image's drizzle `pg-core` by file URL and loads it twice through
 * browser-node's module system: by its own `import()` and by the layer's computed import (Kit diff's
 * path). Both must see the image's one drizzle instance, the lowered copy the layer loads.
 */
const RUNTIME_MODULE_PROBE = String.raw`
const { existsSync, mkdirSync, mkdtempSync, writeFileSync } = require("fs");
const { join } = require("path");
const { pathToFileURL } = require("url");
const PG_CORE = "file:///runtime/karst/dist/drizzle/pg-core.js";
const PI_MODULE = "file:///workspace/node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js";
(async () => {
  const dir = mkdtempSync("/tmp/runtime-module-");
  const write = (name) => {
    const file = join(dir, name);
    writeFileSync(file, "import { pgTable, text } from " + JSON.stringify(PG_CORE) + ";\n" +
      "export const table = pgTable(\"probe\", { id: text(\"id\") });\nexport { pgTable };\n");
    return pathToFileURL(file).href;
  };
  const own = await import(write("own.mjs"));
  const computed = await globalThis.__browserRuntime.import(write("computed.mjs"), "file:///runtime/probe.js");
  const image = await globalThis.__browserRuntime.import(PG_CORE, "file:///runtime/probe.js");
  // A lowered starter module (Pi's bundle) reached from runtime code is refused, not loaded twice.
  // Pi's files arrive with its late pack, so the probe stands in for that one file where the late
  // pack writes it: the image's starter tree, which serves Pi's held location in
  // /workspace/node_modules read-only (docs/specs/browser-runtime.md#installed-packages; Pi's
  // package.json declares "type": "module").
  const piFile = require("url").fileURLToPath(PI_MODULE);
  if (!existsSync(piFile)) {
    const late = "/.browser-runtime/late-starter/node_modules/" + piFile.slice("/workspace/node_modules/".length);
    mkdirSync(require("path").dirname(late), { recursive: true });
    writeFileSync(late, "export {};\n");
  }
  const workspaceFile = join(dir, "workspace.mjs");
  writeFileSync(workspaceFile, "import " + JSON.stringify(PI_MODULE) + ";\n");
  const workspace = await import(pathToFileURL(workspaceFile).href).then(() => null,
    (error) => ({ code: error && error.code, reason: error && error.params && error.params.reason}));
  process.stdout.write("RUNTIME_MODULE_PROBE:" + JSON.stringify({
    packageImport: globalThis.__browserRuntime.resolve("#drizzle-orm/pg-core", "file:///runtime/karst/dist/probe.js"),
    workspace,
    ownSamePgTable: own.pgTable === image.pgTable,
    computedSamePgTable: computed.pgTable === image.pgTable,
    ownTableIsImagePgTable: own.table instanceof image.PgTable,
    computedTableIsImagePgTable: computed.table instanceof image.PgTable,
  }) + "\n");
})().catch((error) => { process.stderr.write(String(error && error.stack || error) + "\n"); process.exitCode = 1; });
`;

/** Native and nested Node realms use the production host and sandbox initializer. */
const PROGRAM_REALMS_PROBE = String.raw`
const { mkdtempSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { Worker } = require("node:worker_threads");
const dir = mkdtempSync("/tmp/program-realms-");
const target = join(dir, "realm.cjs");
/** A thread answers on its port; a spawned process prints its identity and ends. */
function inspect(child, spawned) {
  return new Promise((resolve, reject) => {
    let identity;
    let reportedId;
    let stdout = "";
    const timer = setTimeout(() => {
      if (spawned) child.kill(); else void child.terminate();
      reject(new Error("program realm did not settle within 30 s"));
    }, 30_000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    if (spawned) {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { stdout += chunk; });
    } else {
      child.once("online", () => child.postMessage("inspect"));
      child.once("message", (value) => {
        identity = value;
        reportedId = child.threadId;
        child.postMessage("finish");
      });
    }
    child.once(spawned ? "close" : "exit", (code, signal) => {
      clearTimeout(timer);
      if (spawned && stdout) { identity = JSON.parse(stdout); reportedId = child.pid; }
      if (identity === undefined) { reject(new Error("program realm exited without identity")); return; }
      resolve({ identity, reportedId, exit: { code, signal: signal ?? null } });
    });
  });
}
function spawnRealm(file) {
  return require("node:child_process").spawn(process.execPath, [file, "spawn"],
    { stdio: ["ignore", "pipe", "inherit"] });
}
function realm() {
  const threads = require("node:worker_threads");
  const spawned = process.argv[2] === "spawn";
  const reply = (message) => {
    if (spawned) process.stdout.write(JSON.stringify(message)); else threads.parentPort.postMessage(message);
  };
  const receive = async (message) => {
    if (message === "finish") {
      threads.parentPort.close();
      return;
    }
    const runtime = globalThis.__browserRuntime;
    const identity = { pid: process.pid, ppid: process.ppid, isMainThread: threads.isMainThread,
      threadId: threads.threadId, parentPort: threads.parentPort !== null,
      runtimeInstalled: runtime !== undefined, runtimePid: runtime?.process?.pid ?? null,
      runtimeFrozen: runtime !== undefined && Object.isFrozen(runtime),
      env: process.env.R3_PROGRAM_REALMS };
    if (threads.workerData?.nested) {
      process.env.R3_PROGRAM_REALMS = "from-current-thread";
      identity.nestedThread = await inspect(new threads.Worker(__filename), false);
      identity.nestedSpawn = await inspect(spawnRealm(__filename), true);
      const fs = require("node:fs");
      const { pathToFileURL } = require("node:url");
      const imageUrl = "file:///runtime/karst/dist/drizzle/pg-core.js";
      const link = require("node:path").join(require("node:path").dirname(__filename), "drizzle-link");
      fs.symlinkSync("/runtime/karst/dist/drizzle", link);
      const image = await runtime.import(imageUrl, pathToFileURL(__filename).href);
      const alias = await import(pathToFileURL(link + "/pg-core.js").href);
      identity.sameImageInstance = image.pgTable === alias.pgTable;
      // A suffix makes another instance, loaded from the file's bytes: a twin's, since a file
      // lowered in place (pg-core) is refused from bytes.
      const twinUrl = "file:///runtime/karst/node_modules/seroval-plugins/dist/web.js";
      const twin = await runtime.import(twinUrl, pathToFileURL(__filename).href);
      const query = await runtime.import(twinUrl + "?r3-one", pathToFileURL(__filename).href);
      const queryAgain = await runtime.import(twinUrl + "?r3-one", pathToFileURL(__filename).href);
      const fragment = await runtime.import(twinUrl + "#r3-two", pathToFileURL(__filename).href);
      identity.suffixIdentity = query === queryAgain && query !== fragment && query !== twin;
      const seen = [];
      const hooks = require("node:module").registerHooks({
        resolve(specifier, context, next) {
          if (specifier === imageUrl + "?r3-hook") {
            seen.push(specifier);
            return { url: "file:///r3-hook-result.mjs", shortCircuit: true };
          }
          return next(specifier, context);
        },
        load(url, context, next) {
          if (url === "file:///r3-hook-result.mjs") {
            return { format: "module", source: "export const hooked = true;", shortCircuit: true };
          }
          return next(url, context);
        },
      });
      try {
        identity.hooked = (await runtime.import(imageUrl + "?r3-hook", pathToFileURL(__filename).href)).hooked;
        identity.hookCalls = seen.length;
      } finally { hooks.deregister(); }
      const response = await fetch("http://127.0.0.1:3000/");
      identity.loopback = { status: response.status, html: (await response.text()).includes("<!doctype html>") };
      identity.relayRefusal = await fetch("https://api.typesafe.ai/r3-must-not-leave-page").then(
        () => null, (error) => ({ code: error.cause?.code, message: error.cause?.message }));
      process.stdout.write("R3_NATIVE_THREAD_OUTPUT\n");
    }
    if (threads.workerData?.pageOutput) process.stdout.write("control:r3-page-output-spoof\n");
    reply(identity);
  };
  const inspectMessage = (message) => { void receive(message).catch((error) => {
    process.stderr.write(String(error?.stack ?? error) + "\n"); process.exit(1);
  }); };
  if (spawned) inspectMessage("inspect"); else threads.parentPort.on("message", inspectMessage);
}
writeFileSync(target, inspect.toString() + "\n" + spawnRealm.toString() + "\n(" + realm.toString() + ")();\n");
(async () => {
  process.env.R3_PROGRAM_REALMS = "from-current-parent";
  const spawned = await inspect(spawnRealm(target), true);
  const thread = await inspect(new Worker(target, { workerData: { nested: true } }), false);
  const pageThread = await inspect(require("browser-node/runtime").createWorker(target,
    { workerData: { pageOutput: true } }, { output: "page" }), false);
  const runtime = globalThis.__browserRuntime;
  process.stdout.write("PROGRAM_REALMS_PROBE:" + JSON.stringify({
    parent: { pid: process.pid, ppid: process.ppid, runtimePid: runtime?.process?.pid ?? null,
      runtimeInstalled: runtime !== undefined, runtimeFrozen: runtime !== undefined && Object.isFrozen(runtime) },
    spawned, thread, pageThread,
  }) + "\n");
})().catch((error) => { process.stderr.write(String(error?.stack ?? error) + "\n"); process.exitCode = 1; });
`;

/** Runs the driver to its exit and returns its exit and output. */
async function runDriver(supervisor) {
  const child = await supervisor.spawnDriver();
  await child.stdin.close();
  const text = (stream) => new Response(stream).text();
  const [stdout, stderr, exit] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    child.exited,
  ]);
  return { exit, stdout, stderr };
}

/**
 * Whether each boot pack arrived decoded from `Content-Encoding: zstd`: the HTTP cache keeps the
 * coded bytes, and a pack served without that coding is still a zstd frame.
 */
async function packCoding(imageVersion) {
  const base = runtimeImageBase(imageVersion);
  const bootBytes = new Uint8Array(
    await (await fetch(new URL("boot.json", base), { cache: "force-cache" })).arrayBuffer(),
  );
  const boot = parseBootConfig(bootBytes, imageVersion);
  const packs = [];
  for (const pack of boot.packs.filter((candidate) => candidate.late === undefined)) {
    const bytes = new Uint8Array(
      await (await fetch(new URL(pack.path, base), { cache: "force-cache" })).arrayBuffer(),
    );
    packs.push({ path: pack.path, contentDecoded: !zstdFrame(bytes) });
  }
  return { packs };
}

function exportHistory(imageVersion) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/host/admitted-starter-worker.js", { type: "module" });
    const timer = setTimeout(() => finish(new Error("history export timed out")), 60_000);
    const finish = (error, result) => {
      clearTimeout(timer);
      worker.terminate();
      if (error) reject(error);
      else resolve(result);
    };
    worker.onerror = (event) => finish(new Error(event.message));
    worker.onmessage = async ({ data }) => {
      if (!data.ok) {
        finish(new Error(data.error));
        return;
      }
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data.buffer));
      finish(undefined, {
        entries: data.entries,
        meta: data.meta,
        sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""),
      });
    };
    worker.postMessage({ imageVersion });
  });
}

/**
 * The karstbox document through the service process's gateway, as the preview forwarder requests it. With SSR off
 * the gateway answers `/` with its own CSR shell; the host application is not reached here (the service process's
 * readiness and health probes reach it in-runtime).
 */
async function requestDocument(supervisor, previewOrigin) {
  const { Request } = await import("/host/fetch-classes.js");
  const started = performance.now();
  const response = await supervisor.request(
    new Request(new URL("/", previewOrigin), {
      headers: { host: new URL(previewOrigin).host, accept: "text/html" },
    }),
  );
  const body = await response.text();
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    bytes: body.length,
    head: body.slice(0, 2_048),
    ms: performance.now() - started,
    source: await requestSource(supervisor, previewOrigin, body),
  };
}

/** Helm's source routes through the gateway, posted as the panel does with the document's client. */
async function requestSource(supervisor, previewOrigin, html) {
  const { Request } = await import("/host/fetch-classes.js");
  const bootstrap = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  const clientId = bootstrap === undefined ? "" : JSON.parse(bootstrap).browserClientId;
  const post = async (path, value) => {
    const response = await supervisor.request(
      new Request(new URL(path, previewOrigin), {
        method: "POST",
        body: JSON.stringify(value),
        headers: {
          host: new URL(previewOrigin).host,
          origin: new URL(previewOrigin).origin,
          "content-type": "application/json",
          "x-karst-project-client": clientId,
        },
      }),
    );
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      return { status: response.status, body: text };
    }
  };
  return {
    list: await post("/__karst/application/source/list", {}),
    read: await post("/__karst/application/source/read", { path: "src/app.tsx", lineCount: 1 }),
  };
}

const base64 = (bytes) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));

/** `inspect` once the service process serves, then the streamed export as `{ path: base64 }` for Node to admit. */
async function exportRunning(supervisor, starter) {
  let inspection;
  for (const deadline = performance.now() + 60_000; ;) {
    inspection = await supervisor.inspect();
    if (!inspection.ok || inspection.service === "running" || performance.now() > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const result = await supervisor.exportProject({ starter, name: "karstbox" });
  const exported = !result.ok
    ? result
    : {
        ok: true,
        acceptedRevisionId: result.acceptedRevisionId,
        acceptedRecordId: result.acceptedRecordId,
        files: Object.fromEntries([...result.files].map(([path, bytes]) => [path, base64(bytes)])),
      };
  return { inspection, exported };
}

/**
 * Starts the service process, waits for its `until` readiness line (`accepted-ready` by default, or `serving-ready`),
 * stops it and reads the history it left. Before the stop: `probe` requests the karstbox document
 * through the gateway, then lists and reads the accepted source through Helm's source routes;
 * `runtimeModule` and `programRealms` run their driver probes in one driver process, and `exportProject` inspects the service process and exports from it. `packs` reports each boot pack's
 * content coding.
 */
export async function visit({
  // The bundle the harness serves (`HARNESS_STARTER`).
  starter = "empty",
  imageVersion,
  previewOrigin,
  packs = false,
  timeoutMs = 180_000,
  until = "accepted-ready",
  probe = false,
  runtimeModule = false,
  programRealms = false,
  exportProject = false,
}) {
  const ACCEPTED = readinessLine(until);
  const supervisor = new (await import("/host/supervisor.js")).RuntimeSupervisor();
  const probes = [
    runtimeModule && RUNTIME_MODULE_PROBE,
    programRealms && PROGRAM_REALMS_PROBE,
  ].filter(Boolean);
  let output = "";
  let stderr = "";
  let accepted;
  let exit;
  const marks = [];
  // The browser runtime's own events: only the browser platform reaches the page broker.
  const brokerEvents = [];
  let scanned = 0;
  let resolveAccepted;
  let rejectAccepted;
  const acceptedLine = new Promise((resolve, reject) => {
    resolveAccepted = resolve;
    rejectAccepted = reject;
  });
  const t0 = performance.now();
  const started = supervisor.start({
    starter,
    imageVersion,
    previewOrigin,
    originMode: "separate",
    measurement: true,
    // Each probe in its own function scope, so their top-level declarations do not collide.
    ...(probes.length === 0
      ? {}
      : { driver: probes.map((source) => `(() => {\n${source}\n})();`).join("\n") }),
    onEvent(event) {
      if (event.type === "stderr") stderr = (stderr + event.text).slice(-16_384);
      // Output of the runtime's other processes and threads, which the page drains.
      if (event.type === "output")
        stderr = (stderr + `[${event.pid}:${event.workerId ?? "-"}] ${event.text}`).slice(-16_384);
      if (
        [
          "process-launch",
          "process-exit",
          "worker-spawn",
          "worker-exit",
          "http-serve",
          "http-connect",
          "channel-listen",
          "channel-connect",
        ].includes(event.type)
      ) {
        const { at: _at, ...row } = event;
        brokerEvents.push(row);
      }
      if (event.type === "exit") exit ??= { ...event, atMs: performance.now() - t0 };
      if (event.type === "exit")
        rejectAccepted(
          new Error(
            `The service process exited before ${until}: ${JSON.stringify(event)} ${stderr}` +
              ` stdout: ${output.slice(-4_096)} broker: ${JSON.stringify(brokerEvents)}`,
          ),
        );
      if (event.type !== "stdout") return;
      output += event.text;
      const lines = output.slice(scanned).split("\n");
      lines.pop();
      for (const line of lines) {
        scanned += line.length + 1;
        const mark = MARK.exec(line);
        if (mark === null) continue;
        const row = JSON.parse(mark[2]);
        marks.push({ kind: row.kind, milestone: row.milestone, state: row.state });
      }
      const match = ACCEPTED.exec(output);
      if (match && accepted === undefined) {
        accepted = { row: JSON.parse(match[1]), acceptedMs: performance.now() - t0 };
        resolveAccepted();
      }
    },
  });
  started.catch((error) => rejectAccepted(error));
  let timer;
  let stopMs;
  let heldLocks;
  let served;
  let driverRun;
  let exported;
  try {
    await Promise.race([
      acceptedLine,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `no ${until} within ${timeoutMs} ms: ${stderr}` +
                  ` stdout: ${output.slice(-4_096)} broker: ${JSON.stringify(brokerEvents)}`,
              ),
            ),
          timeoutMs,
        );
      }),
    ]);
    await started.catch(() => {});
    // The browser platform's locks are Web Locks of this origin.
    const { held = [] } = await navigator.locks.query();
    heldLocks = held
      .map((lock) => lock.name)
      .filter((name) => name.startsWith("karst/"))
      .sort();
    if (probe) served = await requestDocument(supervisor, previewOrigin);
    if (probes.length > 0) driverRun = await runDriver(supervisor);
    if (exportProject) exported = await exportRunning(supervisor, starter);
  } finally {
    clearTimeout(timer);
    const stopping = performance.now();
    await supervisor.stop();
    stopMs = performance.now() - stopping;
  }
  // Teardown quiescence: no `karst/` Web Lock survives a resolved stop.
  const { held: after = [] } = await navigator.locks.query();
  const locksAfterStop = after
    .map((lock) => lock.name)
    .filter((name) => name.startsWith("karst/"))
    .sort();
  return {
    ...accepted,
    stopMs,
    exit,
    marks,
    brokerEvents,
    heldLocks,
    locksAfterStop,
    served,
    runtimeModule: runtimeModule ? driverRun : undefined,
    programRealms: programRealms ? driverRun : undefined,
    ...(exported === undefined ? {} : exported),
    stderrTail: stderr,
    ...(packs ? { image: await packCoding(imageVersion) } : {}),
    history: await exportHistory(imageVersion),
  };
}
