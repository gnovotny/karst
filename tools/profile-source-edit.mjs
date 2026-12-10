#!/usr/bin/env node
/**
 * Profile one exact edit in an existing project through checkout source.
 *
 * The edit is `--after FILE`, the new bytes of `--file`, or `--write FILE`, a JSON array of
 * application operations posted to `/__karst/application/write` at the current graph basis, as
 * the visual editor saves; `--file` is then the file the write changes. A site handle names one
 * basis, so an operation's `target` is `{ "node": NODE_ID, "tag": TAG }` instead: the first element
 * of that intrinsic tag or component local name in the node's read, as of the opened revision.
 * Startup restores the accepted head's sources, so a repeated run needs a fresh project copy.
 * `--runtime checkout` serves
 * a project without installed Karst packages on the checkout's runtime; the default is the
 * project's installed runtime (`--project-runtime`).
 *
 * The service runs the caller's `KARST_BOUNDARY_MODE`, else its default (`worker`), recorded as
 * `boundaryMode`. Each service thread is profiled on its own: `edit.main.cpuprofile` and, in
 * `worker` mode, `edit.karst-authoring.cpuprofile` (`cpuProfiles`), with its event-loop delay
 * (`eventLoop`); milestones and `loopDelays` name the `thread` that observed them.
 */
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serviceThreadsOf } from "./work-counters/service-thread.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceCli = join(repository, "tools/karst-source.mjs");
const preload = join(repository, "tools/profile-source-edit-preload.mjs");
const nowNs = () => process.hrtime.bigint();
const elapsedMs = (from, to) => Number(to - from) / 1e6;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const controlRevision = Number(
  (
    await readFile(join(repository, "packages/project-service/src/control-protocol.ts"), "utf8")
  ).match(/^export const PROJECT_CONTROL_REVISION = (\d+) as const;$/mu)?.[1],
);
if (!Number.isSafeInteger(controlRevision)) throw new Error("checkout control revision not found");

function argumentsOf(values) {
  const usage =
    "usage: node tools/profile-source-edit.mjs --project DIR --file RELATIVE_PATH " +
    "(--after FILE | --write OPERATIONS_JSON) --output NEW_DIR [--runtime project|checkout]";
  const options = new Map();
  for (let index = 0; index < values.length; index += 2) {
    const flag = values[index];
    if (
      !["--project", "--file", "--after", "--write", "--output", "--runtime"].includes(flag) ||
      !values[index + 1] ||
      options.has(flag)
    ) {
      throw new Error(usage);
    }
    options.set(flag, values[index + 1]);
  }
  if (
    !["--project", "--file", "--output"].every((key) => options.has(key)) ||
    options.has("--after") === options.has("--write") ||
    !["project", "checkout"].includes(options.get("--runtime") ?? "project")
  ) {
    throw new Error(usage);
  }
  return options;
}

async function bootstrapClient(origin) {
  const html = await (await fetch(origin)).text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("project bootstrap is absent");
  return JSON.parse(payload).browserClientId;
}

async function applicationPost(origin, clientId, path, body) {
  const response = await fetch(new URL(path, origin), {
    method: "POST",
    body: JSON.stringify(body),
    headers: { origin, "content-type": "application/json", "x-karst-project-client": clientId },
  });
  const reply = await response.json();
  if (response.status !== 200)
    throw new Error(`${path} answered ${response.status}: ${JSON.stringify(reply).slice(0, 800)}`);
  return reply;
}

/** The handle of the first `tag` element (intrinsic tag or component local name) of `node`. */
async function elementHandle(origin, clientId, { node, tag }) {
  const { register } = await import("tsx/esm/api");
  register();
  const { formatAuthoredSiteHandle } = await import(
    join(repository, "packages/atlas/src/index.ts")
  );
  let request = { node, elements: true };
  for (;;) {
    const page = (await applicationPost(origin, clientId, "/__karst/application/read", { request }))
      .result;
    const site = (page.elements ?? []).find(
      (candidate) =>
        (candidate.head.kind === "intrinsic" && candidate.head.tag === tag) ||
        (candidate.head.kind === "component" && candidate.head.binding.localName === tag),
    );
    if (site !== undefined) return formatAuthoredSiteHandle(site.address);
    if (page.continuation === undefined) throw new Error(`${node} has no ${tag} element`);
    request = page.continuation;
  }
}

async function reservePort() {
  const server = createServer();
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("port reservation failed");
  await new Promise((done) => server.close(done));
  return address.port;
}

async function inspect(socketPath) {
  const startedNs = nowNs();
  return new Promise((resolveInspect) => {
    const socket = createConnection(socketPath);
    const chunks = [];
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      socket.destroy();
      resolveInspect({ startedNs, endedNs: nowNs(), ...value });
    };
    socket.setTimeout(2_000);
    socket.once("connect", () =>
      socket.end(
        JSON.stringify({
          protocol: "project-control",
          revision: controlRevision,
          method: "inspect",
        }) + "\n",
      ),
    );
    socket.on("data", (bytes) => chunks.push(bytes));
    socket.once("end", () => {
      try {
        const reply = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!reply.ok || reply.result?.kind !== "inspect") throw new Error("invalid inspect reply");
        finish({ status: reply.result.status });
      } catch (error) {
        finish({ error: String(error) });
      }
    });
    socket.once("error", (error) => finish({ error: String(error) }));
    socket.once("timeout", () => finish({ error: "two-second timeout" }));
  });
}

async function stopChild(child) {
  if (child.pid === undefined) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((done) => child.once("exit", done));
  const timeout = (ms) => new Promise((done) => setTimeout(done, ms).unref());
  child.kill("SIGINT");
  await Promise.race([exited, timeout(10_000)]);
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([exited, timeout(5_000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await exited;
}

const options = argumentsOf(process.argv.slice(2));
const project = await realpath(resolve(options.get("--project")));
const selected = options.get("--file");
if (isAbsolute(selected) || selected === "." || selected.startsWith("..")) {
  throw new Error("--file must be a project-relative file");
}
const file = resolve(project, selected);
if (relative(project, file).startsWith("..")) throw new Error("--file escapes the project");
const stat = await lstat(file);
if (!stat.isFile() || stat.isSymbolicLink())
  throw new Error("--file must name a regular source file");
if (relative(project, await realpath(file)).startsWith("..")) {
  throw new Error("--file resolves outside the project");
}
const before = await readFile(file);
const after = options.has("--after") ? await readFile(resolve(options.get("--after"))) : undefined;
if (after !== undefined && before.equals(after))
  throw new Error("--after has the same bytes as the project file");
const operations = options.has("--write")
  ? JSON.parse(await readFile(resolve(options.get("--write")), "utf8"))
  : undefined;
if (operations !== undefined && (!Array.isArray(operations) || operations.length === 0)) {
  throw new Error("--write must hold a non-empty JSON array of application operations");
}
const output = resolve(options.get("--output"));
await mkdir(output);
await writeFile(join(output, "before.bin"), before);
if (after !== undefined) await writeFile(join(output, "after.bin"), after);

// The caller's boundary mode, else the native service default. The preload profiles each service
// thread (main, and the authoring Worker in `worker` mode) and hears milestones in whichever
// publishes them.
const boundaryMode = process.env.KARST_BOUNDARY_MODE || "worker";
const threads = serviceThreadsOf(boundaryMode);
const report = {
  schema: "karst.source-edit-profile.v2",
  startedAt: new Date().toISOString(),
  boundaryMode,
  project,
  file: relative(project, file),
  edit: operations === undefined ? "source-bytes" : "application-write",
  runtime: options.get("--runtime") ?? "project",
  beforeSha256: sha256(before),
  afterSha256: after === undefined ? undefined : sha256(after),
  ...(operations === undefined ? {} : { operations }),
  checkoutHead: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim(),
  node: process.version,
  timingClock: "process.hrtime.bigint, monotonic nanoseconds shared by processes on this device",
  statusSamples: [],
  loopDelays: [],
  milestones: {},
  eventLoop: {},
  cpuProfiles: {},
};
const serviceLog = createWriteStream(join(output, "service.log"));
let child;
let profileStarted = false;
try {
  const port = await reservePort();
  const env = {
    ...process.env,
    NO_COLOR: "1",
    NODE_OPTIONS: `--import=${preload}`,
    KARST_BOUNDARY_MODE: boundaryMode,
    KARST_SOURCE_EDIT_PROFILE_OUTPUT: output,
  };
  child = spawn(
    process.execPath,
    [
      sourceCli,
      ...(report.runtime === "project" ? ["--project-runtime"] : []),
      "start",
      "--port",
      String(port),
    ],
    {
      cwd: project,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  report.servicePid = child.pid;
  report.port = port;
  const messages = [];
  let spawnError;
  child.on("message", (message) => messages.push(message));
  child.on("error", (error) => {
    spawnError = error;
  });
  let serviceOutput = "";
  child.stdout.on("data", (bytes) => {
    serviceOutput += bytes.toString("utf8");
  });
  child.stdout.pipe(serviceLog, { end: false });
  child.stderr.pipe(serviceLog, { end: false });
  const waitMessage = async (predicate, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const message = messages.find(predicate);
      if (message !== undefined) return message;
      if (spawnError !== undefined) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error("source service exited early");
      await pause(20);
    }
    throw new Error("source service message timed out");
  };
  await waitMessage((message) => message.kind === "profile-ready", 90_000);
  const readyDeadline = Date.now() + 90_000;
  // The service prints its control socket: a project path too long for a Unix socket gets one
  // outside the project.
  let socketPath;
  while (socketPath === undefined && Date.now() < readyDeadline) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("source service exited during startup");
    socketPath = /^control: (\S+)$/mu.exec(serviceOutput)?.[1];
    if (socketPath === undefined) await pause(50);
  }
  if (socketPath === undefined) throw new Error("source service printed no control socket");
  let opening;
  while (Date.now() < readyDeadline) {
    if (spawnError !== undefined) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("source service exited during startup");
    const result = await inspect(socketPath);
    const status = result.status;
    if (
      status?.session?.head?.seq !== undefined &&
      status.promotion?.acceptedHead?.seq === status.session.head.seq
    ) {
      opening = status;
      break;
    }
    await pause(100);
  }
  if (opening === undefined) throw new Error("source project did not reach serving readiness");
  if (!(await readFile(file)).equals(before))
    throw new Error("startup changed the selected source file");
  report.initialSeq = opening.session.head.seq;
  report.targetSeq = report.initialSeq + 1;
  const origin = `http://127.0.0.1:${String(port)}`;
  const clientId = operations === undefined ? undefined : await bootstrapClient(origin);
  const basis =
    operations === undefined
      ? undefined
      : (await applicationPost(origin, clientId, "/__karst/application/graph", {})).basis;
  const resolved =
    operations === undefined
      ? undefined
      : await Promise.all(
          operations.map(async (operation) =>
            typeof operation.target === "object" && operation.target !== null
              ? { ...operation, target: await elementHandle(origin, clientId, operation.target) }
              : operation,
          ),
        );
  if (resolved !== undefined) report.operations = resolved;

  const ready = new Set(
    messages.filter((message) => message.kind === "profile-ready").map((message) => message.thread),
  );
  if (threads.some((thread) => !ready.has(thread)))
    throw new Error(
      `service threads ready: ${[...ready].join(", ")}; expected ${threads.join(", ")}`,
    );
  /** Each service thread's answer to a request: its `done` message, or the first error. */
  const answers = async (done, timeoutMs) => {
    const rows = {};
    for (const thread of threads) {
      const message = await waitMessage(
        (row) => row.thread === thread && (row.kind === done || row.kind === "profile-error"),
        timeoutMs,
      );
      if (message.kind === "profile-error") throw new Error(`${thread}: ${message.error}`);
      rows[thread] = message;
    }
    return rows;
  };
  child.send({ kind: "profile-start" });
  profileStarted = true;
  const started = await answers("profile-started", 10_000);
  report.profileStartedAtNs = started.main.observedAtNs;
  const editStartedNs = nowNs();
  report.editStartedAtNs = editStartedNs.toString();
  if (operations === undefined) {
    await writeFile(file, after);
    report.sourceWriteCompletedAtNs = nowNs().toString();
  } else {
    const saved = await applicationPost(origin, clientId, "/__karst/application/write", {
      requestId: `profile-source-edit-${randomUUID()}`,
      basis,
      operations: resolved,
    });
    report.writeRepliedAtNs = nowNs().toString();
    report.writeReplyMs = elapsedMs(editStartedNs, BigInt(report.writeRepliedAtNs));
    if (saved.outcome !== "saved")
      throw new Error(`write did not save: ${JSON.stringify(saved).slice(0, 800)}`);
  }

  const deadline = Date.now() + 60_000;
  let served = false;
  while (Date.now() < deadline) {
    const row = await inspect(socketPath);
    const sample = {
      startedAfterEditMs: elapsedMs(editStartedNs, row.startedNs),
      completedAfterEditMs: elapsedMs(editStartedNs, row.endedNs),
      durationMs: elapsedMs(row.startedNs, row.endedNs),
      acceptedSeq: row.status?.session?.head?.seq,
      servedSeq: row.status?.promotion?.acceptedHead?.seq,
      servedAcceptedRevisionId: row.status?.promotion?.acceptedRevisionId,
      servedAcceptedRecordId: row.status?.promotion?.acceptedRecordId,
      ...(row.error === undefined ? {} : { error: row.error }),
    };
    report.statusSamples.push(sample);
    if (sample.servedSeq === report.targetSeq) {
      served = true;
      break;
    }
    await pause(100);
  }
  if (!served) throw new Error("edited revision was not served within 60 seconds");
  const selectedMilestones = () =>
    messages.filter(
      (message) =>
        message.kind === "milestone" &&
        message.event?.projectRoot === project &&
        message.event.acceptedHead?.seq === report.targetSeq,
    );
  const milestoneDeadline = Date.now() + 10_000;
  while (
    Date.now() < milestoneDeadline &&
    !["acceptance", "serving"].every((name) =>
      selectedMilestones().some((message) => message.event.milestone === name),
    )
  ) {
    await pause(20);
  }
  child.send({ kind: "profile-stop" });
  const stopped = await answers("profile-stopped", 20_000);
  profileStarted = false;
  report.profileStoppedAtNs = stopped.main.observedAtNs;
  // Per thread: its event-loop delay and CPU profile, offset from its own start and stop markers.
  for (const thread of threads) {
    const stop = stopped[thread];
    report.eventLoop[thread] = stop.loop;
    report.cpuProfiles[thread] = {
      file: relative(output, stop.file),
      startTimeUs: stop.profileStartTimeUs,
      endTimeUs: stop.profileEndTimeUs,
      startMarkerOffsetMs: elapsedMs(
        BigInt(stop.profileStartTimeUs) * 1000n,
        BigInt(started[thread].observedAtNs),
      ),
      stopMarkerOffsetMs: elapsedMs(
        BigInt(stop.profileEndTimeUs) * 1000n,
        BigInt(stop.observedAtNs),
      ),
    };
  }
  // Each thread's delays up to its own stop marker.
  report.loopDelays = messages
    .filter(
      (message) =>
        message.kind === "loop-delay" &&
        BigInt(message.observedAtNs) >= editStartedNs &&
        stopped[message.thread] !== undefined &&
        BigInt(message.observedAtNs) <= BigInt(stopped[message.thread].observedAtNs),
    )
    .map((message) => ({
      thread: message.thread,
      startedAfterEditMs: elapsedMs(editStartedNs, BigInt(message.expectedAtNs)),
      delayMs: message.delayMs,
    }));
  for (const message of selectedMilestones()) {
    const name = message.event.milestone;
    if (["acceptance", "serving"].includes(name) && report.milestones[name] === undefined) {
      report.milestones[name] = {
        thread: message.thread,
        afterEditMs: elapsedMs(editStartedNs, BigInt(message.event.observedAtNs)),
        acceptedHead: message.event.acceptedHead,
        acceptedRevisionId: message.event.acceptedRevisionId,
        acceptedRecordId: message.event.acceptedRecordId,
      };
    }
  }
  report.statusObservedServedAfterEditMs = report.statusSamples.find(
    (sample) => sample.servedSeq === report.targetSeq,
  ).completedAfterEditMs;
  report.servedAfterEditMs = report.milestones.serving?.afterEditMs;
  report.twoSecondInspectionTimeouts = report.statusSamples.filter(
    (sample) => sample.error === "two-second timeout",
  ).length;
  if (!["acceptance", "serving"].every((name) => report.milestones[name] !== undefined)) {
    throw new Error("source service omitted an exact edit milestone");
  }
  const identities = Object.values(report.milestones).map((row) =>
    JSON.stringify([row.acceptedHead, row.acceptedRevisionId, row.acceptedRecordId]),
  );
  if (new Set(identities).size !== 1)
    throw new Error("edit milestones selected different revisions");
  const edited = await readFile(file);
  if (after !== undefined && !edited.equals(after))
    throw new Error("selected source file changed after the edit");
  if (after === undefined && edited.equals(before))
    throw new Error("the write left the selected source file unchanged");
  if (after === undefined) await writeFile(join(output, "after.bin"), edited);
  report.outcome = "served";
} catch (error) {
  report.outcome = "failed";
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  if (child !== undefined) {
    if (profileStarted && child.exitCode === null && child.signalCode === null) {
      child.send({ kind: "profile-stop" });
      await pause(500);
    }
    await stopChild(child);
  }
  await new Promise((done) => serviceLog.end(done));
  const log = await readFile(join(output, "service.log"), "utf8");
  report.sourceDigest = /source: checkout=\S+ source=(sha256:[0-9a-f]+)/u.exec(log)?.[1];
  report.finishedAt = new Date().toISOString();
  await writeFile(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify({
      output,
      outcome: report.outcome,
      servedAfterEditMs: report.servedAfterEditMs,
      twoSecondInspectionTimeouts: report.twoSecondInspectionTimeouts,
      error: report.error,
    })}\n`,
  );
}
