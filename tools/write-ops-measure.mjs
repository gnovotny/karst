#!/usr/bin/env node
/**
 * Timed application writes on the catalog-heavy page, with the service's work spans per write.
 *
 *   node tools/write-ops-measure.mjs --output NEW_DIR [--runs 5] [--ops fill,assembly,update,content,property,class-rule,source,server,restore,view]
 *     [--catalog-writes N] [--settle-ms 300] [--cpu-profile 1] [--executor esm|interpreter|split]
 *
 * Writes the heavy page of `visual-editor-fixtures.mjs` to `NEW_DIR/project`, serves it from checkout
 * source (`tools/karst-source.mjs start`) with every Node process and worker observed by
 * `work-counters/preload.mjs`, applies the page's catalog writes (untimed setup), then times each
 * operation kind `runs` times as an attached agent's `application_write` MCP call, as the product
 * agent sends it (Helm's write route refuses removals):
 *
 *   `fill`      `instance.create` of the RecordList template placed last in App (a template fill),
 *               then `fill-remove`, its `instance.remove`, which returns the project to its start;
 *   `assembly`  `assembly.create` of a CRUD blueprint in a new area and collection, then
 *               `assembly-remove` with its collections;
 *   `update`    `instance.update` of the first setup RecordList's `presentation` fill (cards, table), alternating;
 *   `content`   `jsx.content.set` of the App `<h1>` text;
 *   `property`  `jsx.property.set` of the App `<h1>` `class`, alternating between two names that
 *               are not Tailwind utilities, so the write adds no style rule;
 *   `class-rule` `jsx.property.set` of the App `<h1>` `class` to a new arbitrary Tailwind utility per
 *               run (`p-[101px]`, `p-[102px]`, ...), so each write adds a real style rule;
 *   `source`    the control for `content`: the same `<h1>` text change as an `apply_patch` call (the fixture's patch protocol);
 *   `server`    (opt-in) an `apply_patch` changing the return value of a server function in
 *               `src/server-op.ts`, a module with a load effect, so re-import refuses and the edit
 *               starts a new server Worker; an untimed patch adds the module before the first run;
 *   `restore`   (opt-in) an untimed `assembly.create`, then `restore_revision` of the revision before it,
 *               which returns the project to its start;
 *   `view`      (opt-in) an untimed `apply_patch` adding a server module with a load effect, then
 *               `view_revision` of the revision before it (a new Worker) and `view-latest` back (each
 *               timed to its reply, which follows the activation), then an untimed patch deleting the
 *               module. Run `restore` and `view` in separate invocations.
 *
 * Per sample: write to saved reply (`replyMs`), write to the service's `serving` milestone for the
 * saved head (`servingMs`), and every process's work counters and spans from the write to served
 * plus a quiet period (`processes`; nested spans are not additive). Before each sample the accepted
 * head is served and settled (`--settle-ms` after it is served, default 300), so samples do not
 * overlap. `report.json` holds the samples;
 * `summary.txt` the medians and the largest spans per kind.
 *
 * `--executor` writes `execution.defaultExecutor`: `"esm"`, `"interpreter"`, or the per-host split
 * `{ client: "interpreter", server: "esm" }` (the default before 2026-11-12). Absent, the config
 * names none and the project default applies.
 *
 * `--cpu-profile 1` profiles each thread of the service over the timed loop only, through its
 * inspector: `cpu/service.main.cpuprofile` and, in `worker` boundary mode, the authoring Worker's
 * `cpu/service.karst-authoring.cpuprofile` (`report.cpuProfiles`: the files, and any thread `lost`
 * with its reason); other Workers and host children are not in it. A
 * profiled run is not latency evidence. The service runs the caller's `KARST_BOUNDARY_MODE`, else its
 * default (`worker`), recorded as `report.boundaryMode`.
 */
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { join, resolve } from "node:path";

import { register } from "tsx/esm/api";

import {
  CATALOG_WRITES,
  CONFIGURATION,
  HEAVY_APP,
  HEAVY_ROW,
  TSCONFIG,
  lastInApp,
} from "./visual-editor-fixtures.mjs";
import {
  HERE,
  REPOSITORY,
  SOURCE_CLI,
  inspect,
  inspectorProfiler,
  now,
  pause,
  readWork,
  reservePort,
  windowWork,
} from "./work-counters/live-common.mjs";

register();
const { formatAuthoredSiteHandle } = await import("../packages/atlas/src/index.ts");
const { PROJECT_BROWSER_CLIENT_HEADER } =
  await import("../packages/browser-shell/src/project-browser-protocol.ts");
const { APPLICATION_PROJECTION_PATHS_V1, parseApplicationProjectionReplyV1 } =
  await import("../packages/helm/src/projection-protocol.ts");
const { openAgent } = await import("../packages/project-service/test/helpers/ephemeral-runtime.ts");
const { locateProjectRoot } = await import("../packages/project-service/src/project-root.ts");
const { read, graph, write } = APPLICATION_PROJECTION_PATHS_V1;

const KINDS = [
  "fill",
  "assembly",
  "update",
  "content",
  "property",
  "class-rule",
  "source",
  "server",
  "restore",
  "view",
];
// `class-rule` is opt-in: it adds a style rule per run, which changes the state later ops see, so a
// default run stays comparable with receipts from before it existed. `server`, `restore` and `view`
// are opt-in for the same reason.
const DEFAULT_KINDS = KINDS.filter(
  (kind) => !["class-rule", "server", "restore", "view"].includes(kind),
);
const USAGE =
  "usage: node tools/write-ops-measure.mjs --output NEW_DIR [--runs 5] [--ops fill,assembly,update,content,property,class-rule,source,server,restore,view] [--catalog-writes N] [--settle-ms 300] [--cpu-profile 1] [--executor esm|interpreter|split]";

function options(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    if (
      ![
        "--output",
        "--runs",
        "--ops",
        "--catalog-writes",
        "--settle-ms",
        "--cpu-profile",
        "--executor",
      ].includes(argv[index]) ||
      argv[index + 1] === undefined
    )
      throw new Error(USAGE);
    values.set(argv[index], argv[index + 1]);
  }
  const output = values.get("--output");
  if (output === undefined) throw new Error(USAGE);
  if (existsSync(output)) throw new Error("--output names a new directory");
  const runs = Number(values.get("--runs") ?? 5);
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("--runs is a positive integer");
  const ops = (values.get("--ops") ?? DEFAULT_KINDS.join(",")).split(",");
  for (const op of ops) if (!KINDS.includes(op)) throw new Error(`unknown op ${op}`);
  const catalogWrites = Number(values.get("--catalog-writes") ?? CATALOG_WRITES.length);
  if (
    !Number.isSafeInteger(catalogWrites) ||
    catalogWrites < 0 ||
    catalogWrites > CATALOG_WRITES.length
  )
    throw new Error(`--catalog-writes is 0 to ${String(CATALOG_WRITES.length)}`);
  const settleMs = Number(values.get("--settle-ms") ?? 300);
  if (!Number.isSafeInteger(settleMs) || settleMs < 0)
    throw new Error("--settle-ms is a non-negative integer");
  if (ops.includes("update") && catalogWrites < 4)
    throw new Error("`update` needs the first RecordList setup write (--catalog-writes 4 or more)");
  const executor = values.get("--executor");
  if (executor !== undefined && !["esm", "interpreter", "split"].includes(executor))
    throw new Error("--executor is esm, interpreter or split");
  return {
    output: resolve(output),
    runs,
    ops,
    catalogWrites,
    settleMs,
    cpuProfile: values.get("--cpu-profile") === "1",
    executor,
  };
}
const settings = options(process.argv.slice(2));
// The caller's boundary mode, else the native service default.
const boundaryMode = process.env.KARST_BOUNDARY_MODE || "worker";

// ---------------------------------------------------------------------------------------------
// The source service

async function until(label, probe, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await probe())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await pause(25);
  }
}

const project = join(settings.output, "project");
const workDirectory = join(settings.output, "work");
await mkdir(join(project, "src"), { recursive: true });
const configuration =
  settings.executor === undefined
    ? CONFIGURATION
    : {
        ...CONFIGURATION,
        execution: {
          defaultExecutor:
            settings.executor === "split"
              ? { client: "interpreter", server: "esm" }
              : settings.executor,
        },
      };
await writeFile(join(project, "karst.config.json"), `${JSON.stringify(configuration, null, 2)}\n`);
await writeFile(join(project, "tsconfig.json"), `${JSON.stringify(TSCONFIG, null, 2)}\n`);
await writeFile(join(project, "src/app.tsx"), HEAVY_APP);
await writeFile(join(project, "src/row.tsx"), HEAVY_ROW);

const logPath = join(settings.output, "service.log");
const serviceLog = createWriteStream(logPath);
const port = await reservePort();
const child = spawn(
  process.execPath,
  [
    ...(settings.cpuProfile ? ["--inspect=127.0.0.1:0"] : []),
    SOURCE_CLI,
    "start",
    "--port",
    String(port),
  ],
  {
    cwd: project,
    env: {
      ...process.env,
      NO_COLOR: "1",
      NODE_OPTIONS: `--import=${join(HERE, "preload.mjs")}`,
      KARST_BOUNDARY_MODE: boundaryMode,
      KARST_WORK_OUTPUT: workDirectory,
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
child.stdout.pipe(serviceLog, { end: false });
child.stderr.pipe(serviceLog, { end: false });
const logText = () => (existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
const controlPath = () =>
  /^control: (\S+)$/mu.exec(logText())?.[1] ?? join(project, ".karst/sockets/control.sock");
const status = async () => {
  if (child.exitCode !== null)
    throw new Error(`the source service exited (${String(child.exitCode)}); see ${logPath}`);
  return inspect(controlPath());
};
const base = `http://127.0.0.1:${String(port)}/`;

/** The served accepted head, then a quiet period. */
async function settle(timeoutMs) {
  await until(
    "the accepted head to be served",
    async () => {
      const s = await status();
      return (
        s?.delivery?.kind === "served" &&
        s.session.kind === "accepted" &&
        s.delivery.acceptedHead.seq === s.session.head.seq
      );
    },
    timeoutMs,
  );
  await pause(settings.settleMs);
}

async function routesOf() {
  const deadline = Date.now() + 60_000;
  let clientId;
  for (;;) {
    try {
      const html = await (await fetch(base)).text();
      const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
      if (payload === undefined) throw new Error("project bootstrap is absent");
      clientId = JSON.parse(payload).browserClientId;
      break;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await pause(100);
    }
  }
  return {
    async post(path, body) {
      const start = performance.now();
      const response = await fetch(new URL(path, base), {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          origin: new URL(base).origin,
          "content-type": "application/json",
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
        },
      });
      const text = await response.text();
      return {
        ms: performance.now() - start,
        status: response.status,
        body: parseApplicationProjectionReplyV1(path, JSON.parse(text)),
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Writes

let requestId = 0;
let routes;

async function basis() {
  const reply = await routes.post(graph, {});
  if (reply.status !== 200 || reply.body.outcome !== "graph")
    throw new Error(`graph: ${JSON.stringify(reply.body).slice(0, 400)}`);
  return reply.body.basis;
}

async function send(operations) {
  const reply = await routes.post(write, {
    requestId: `write-ops-${String(++requestId)}`,
    basis: await basis(),
    operations,
  });
  if (reply.status !== 200 || reply.body.outcome !== "saved")
    throw new Error(`write: ${JSON.stringify(reply.body).slice(0, 800)}`);
  return reply;
}

/** The first `serving` milestone after `afterMs` for head `seq` or later. */
function servingMark(afterMs, seq) {
  let found;
  for (const lines of readWork(workDirectory).values())
    for (const line of lines)
      for (const mark of line.marks)
        if (
          mark.name === "milestone.serving" &&
          mark.atMs >= afterMs &&
          (mark.fields?.seq ?? seq) >= seq &&
          (found === undefined || mark.atMs < found.atMs)
        )
          found = mark;
  return found;
}

let agent;
let invocation = 0;

/**
 * An untimed `application_write` by the attached agent, served before it returns. After a restore
 * the agent's observed head is stale (KST_SOURCE_TARGET_STALE): it reads the application once and writes again.
 */
async function agentWrite(operations) {
  const write = () =>
    agent.call(
      "application_write",
      { target: { kind: "project" }, operations },
      ++invocation,
      "write-ops",
    );
  let reply = await write();
  if (reply.diagnostics?.[0]?.code === "KST_SOURCE_TARGET_STALE") {
    await agent.call(
      "application_read",
      { target: { kind: "project" } },
      ++invocation,
      "write-ops",
    );
    reply = await write();
  }
  if (reply.status !== "saved" && reply.status !== "accepted")
    throw new Error(`setup write: ${JSON.stringify(reply).slice(0, 800)}`);
  await settle();
  return reply.entries[0];
}

/** An untimed `apply_patch` by the attached agent, served before it returns. */
async function agentPatch(patch) {
  const reply = await agent.call("apply_patch", { patch }, ++invocation, "write-ops");
  if (reply.status !== "saved" && reply.status !== "accepted")
    throw new Error(`setup patch: ${JSON.stringify(reply).slice(0, 800)}`);
  await settle();
}

/** The accepted selector of the latest revision, from `read_history`. */
async function latestRevision() {
  const reply = await agent.call(
    "read_history",
    { query: { kind: "revisions", limit: 1 } },
    ++invocation,
    "write-ops",
  );
  const text = JSON.stringify(reply);
  const revision = /"acceptedRevisionId":"(apr2_b3:[0-9a-f]{32})"/u.exec(text)?.[1];
  const record = /"acceptedRecordId":"(aprr3_b3:[0-9a-f]{32})"/u.exec(text)?.[1];
  if (revision === undefined || record === undefined)
    throw new Error(`read_history: ${text.slice(0, 800)}`);
  return { acceptedRevisionId: revision, acceptedRecordId: record };
}

/** One timed view selection: its reply follows the selected revision's activation. */
async function timedView(kind, target, mode) {
  await settle();
  const startMs = now();
  const reply = await agent.call(
    "view_revision",
    { operationId: `write-ops-view-${String(++requestId)}`, target },
    ++invocation,
    "write-ops",
  );
  const replyMs = now() - startMs;
  let viewing;
  try {
    await until(
      `${kind} active`,
      async () => {
        viewing = (await status())?.viewing;
        return viewing?.selection?.mode === mode && viewing.activation?.kind === "active";
      },
      30_000,
    );
  } catch (error) {
    throw new Error(`${kind}: ${JSON.stringify({ reply, viewing }).slice(0, 1200)}`, {
      cause: error,
    });
  }
  await pause(400);
  const sample = {
    kind,
    replyMs: +replyMs.toFixed(1),
    servingMs: +replyMs.toFixed(1),
    load: loadavg()[0],
    reply: JSON.stringify(reply).slice(0, 400),
    processes: windowWork(workDirectory, startMs, now()),
  };
  process.stdout.write(`${kind}: reply ${String(sample.replyMs)} ms\n`);
  return sample;
}

/** One timed write: settle, call `application_write`, wait for its head to be served, then read the work window. */
async function timed(kind, operations, tool = "application_write") {
  await settle();
  const before = await status();
  const args =
    tool === "application_write" ? { target: { kind: "project" }, operations } : await operations();
  const startMs = now();
  const reply = await agent.call(tool, args, ++invocation, "write-ops");
  const replyMs = now() - startMs;
  if (
    reply.status !== "saved" &&
    reply.status !== "accepted" &&
    !(tool === "restore_revision" && reply.outcome === "served")
  )
    throw new Error(`${kind}: ${JSON.stringify(reply).slice(0, 800)}`);
  const entry = reply.entries?.[0];
  if (tool === "application_write" && entry?.outcome !== "changed")
    throw new Error(`${kind} did not change: ${JSON.stringify(reply).slice(0, 400)}`);
  const seq = before.session.head.seq + 1;
  let served;
  await until(`${kind} served`, async () => {
    served = servingMark(startMs, seq);
    const s = await status();
    return (
      served !== undefined && s.delivery.kind === "served" && s.delivery.acceptedHead.seq >= seq
    );
  });
  // The preload flushes within 100 ms; let the delivery's tail land in the window.
  await pause(400);
  const endMs = now();
  const sample = {
    kind,
    replyMs: +replyMs.toFixed(1),
    servingMs: +(served.atMs - startMs).toFixed(1),
    servedSeq: served.fields?.seq,
    ...(reply.skippedChecks === undefined ? {} : { skippedChecks: reply.skippedChecks }),
    load: loadavg()[0],
    processes: windowWork(workDirectory, startMs, endMs),
  };
  process.stdout.write(
    `${kind}: reply ${String(sample.replyMs)} ms, serving ${String(sample.servingMs)} ms\n`,
  );
  return { sample, entry };
}

const report = {
  schema: "karst.write-ops-measure.v1",
  startedAt: new Date().toISOString(),
  boundaryMode,
  loadAtStart: loadavg(),
  settings,
  repository: REPOSITORY,
  samples: [],
};
let failed = true;
try {
  await settle(900_000);
  routes = await routesOf();
  const created = [];
  for (const operations of CATALOG_WRITES.slice(0, settings.catalogWrites)) {
    created.push((await send(operations)).body.application.entries[0]);
    await settle();
  }
  const recordList = created[3]?.instance?.id;
  agent = await openAgent(await locateProjectRoot(project, fs));

  const h1 = async () => {
    const reply = await routes.post(read, { request: { node: "decl:app#App", elements: true } });
    const site = (reply.body.result.elements ?? []).find(
      (candidate) => candidate.head.kind === "intrinsic" && candidate.head.tag === "h1",
    );
    if (site === undefined) throw new Error("no App h1");
    return formatAuthoredSiteHandle(site.address);
  };

  if (settings.ops.includes("server"))
    await agentPatch(
      `*** Begin Patch\n*** Add File: src/server-op.ts\n+const startedAt = Date.now();\n+export async function serverOp() {\n+  "use server";\n+  return startedAt + 0;\n+}\n*** End Patch`,
    );
  const prof = settings.cpuProfile ? await inspectorProfiler(logText(), 500) : undefined;
  for (let run = 0; run < settings.runs; run += 1) {
    for (const op of settings.ops) {
      if (op === "fill") {
        const { sample, entry } = await timed("fill", [
          {
            kind: "instance.create",
            template: { library: "RecordList" },
            placement: lastInApp,
            fills: {
              collection: { kind: "literal", value: "clients" },
              titleField: { kind: "field-path", path: ["name"] },
              sortDescending: { kind: "literal", value: true },
              presentation: { kind: "literal", value: "cards" },
            },
          },
        ]);
        report.samples.push(sample);
        const removed = await timed("fill-remove", [
          { kind: "instance.remove", id: entry.instance.id },
        ]);
        report.samples.push(removed.sample);
      } else if (op === "assembly") {
        const name = `notes${String(run)}`;
        const { sample, entry } = await timed("assembly", [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            area: name,
            params: {
              collection: name,
              titleField: "title",
              withRecordPage: true,
              fields: [
                { name: "title", type: "text", required: true },
                { name: "body", type: "text" },
              ],
            },
          },
        ]);
        report.samples.push(sample);
        const removed = await timed("assembly-remove", [
          { kind: "assembly.remove", id: entry.assembly.id, collections: "remove" },
        ]);
        report.samples.push(removed.sample);
      } else if (op === "restore") {
        const before = await latestRevision();
        await agentWrite([
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            area: `restore${String(run)}`,
            params: {
              collection: `restore${String(run)}`,
              titleField: "title",
              withRecordPage: true,
              fields: [
                { name: "title", type: "text", required: true },
                { name: "body", type: "text" },
              ],
            },
          },
        ]);
        const { sample } = await timed(
          "restore",
          async () => ({
            operationId: `write-ops-restore-${String(run)}`,
            target: { kind: "revision", selector: before },
          }),
          "restore_revision",
        );
        report.samples.push(sample);
      } else if (op === "view") {
        // A view of a revision without the assembly's collection is held (KST_DATABASE_EXECUTION_FAILED), so the
        // revision viewed lacks a server module whose load effect refuses a re-import instead.
        const before = await latestRevision();
        const path = `src/view${String(run)}.ts`;
        await agentPatch(
          `*** Begin Patch\n*** Add File: ${path}\n+const startedAt = Date.now();\n+export async function view${String(run)}() {\n+  "use server";\n+  return startedAt;\n+}\n*** End Patch`,
        );
        report.samples.push(
          await timedView("view", { kind: "revision", selector: before }, "historical"),
        );
        report.samples.push(await timedView("view-latest", { kind: "latest" }, "latest"));
        await agentPatch(`*** Begin Patch\n*** Delete File: ${path}\n*** End Patch`);
      } else if (op === "update") {
        const { sample } = await timed("update", [
          {
            kind: "instance.update",
            id: recordList,
            changes: {
              fills: { presentation: { kind: "literal", value: run % 2 ? "table" : "cards" } },
            },
          },
        ]);
        report.samples.push(sample);
      } else if (op === "content") {
        const { sample } = await timed("content", [
          {
            kind: "jsx.content.set",
            target: await h1(),
            content: { kind: "text", text: `Orders ${String(run)}` },
          },
        ]);
        report.samples.push(sample);
      } else if (op === "source") {
        const { sample } = await timed(
          "source",
          async () => {
            const app = await fs.readFile(join(project, "src/app.tsx"), "utf8");
            // The h1's text, wherever the printer put it (a `property` write splits the element over lines).
            const text = /<h1[^>]*>([^<]*)<\/h1>/u.exec(app)?.[1]?.trim();
            if (!text) throw new Error("no App h1 text in src/app.tsx");
            const line = app.split("\n").find((candidate) => candidate.includes(text));
            const next = line.replace(text, `Orders source ${String(run)}`);
            return {
              patch: `*** Begin Patch\n*** Update File: src/app.tsx\n@@\n-${line}\n+${next}\n*** End Patch`,
            };
          },
          "apply_patch",
        );
        report.samples.push(sample);
      } else if (op === "server") {
        const { sample } = await timed(
          "server",
          async () => {
            const text = await fs.readFile(join(project, "src/server-op.ts"), "utf8");
            const line = text
              .split("\n")
              .find((candidate) => candidate.includes("return startedAt"));
            if (line === undefined) throw new Error("no return line in src/server-op.ts");
            return {
              patch: `*** Begin Patch\n*** Update File: src/server-op.ts\n@@\n-${line}\n+  return startedAt + ${String(run + 1)};\n*** End Patch`,
            };
          },
          "apply_patch",
        );
        report.samples.push(sample);
      } else if (op === "property") {
        const { sample } = await timed("property", [
          {
            kind: "jsx.property.set",
            target: await h1(),
            name: "class",
            valueExpression: run % 2 ? '"title"' : '"heading"',
          },
        ]);
        report.samples.push(sample);
      } else if (op === "class-rule") {
        const { sample } = await timed("class-rule", [
          {
            kind: "jsx.property.set",
            target: await h1(),
            name: "class",
            valueExpression: `"p-[${String(101 + run)}px]"`,
          },
        ]);
        report.samples.push(sample);
      }
    }
  }
  if (prof !== undefined) {
    await mkdir(join(settings.output, "cpu"), { recursive: true });
    report.cpuProfiles = await prof.stop(join(settings.output, "cpu/service"));
    process.stdout.write(`CPU profiles ${JSON.stringify(report.cpuProfiles)}\n`);
  }
  failed = false;
} finally {
  report.finishedAt = new Date().toISOString();
  report.loadAtEnd = loadavg();
  await writeFile(join(settings.output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (child.exitCode === null) {
    child.kill("SIGINT");
    await Promise.race([new Promise((done) => child.once("exit", done)), pause(30_000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  agent?.close();
  await new Promise((done) => serviceLog.end(done));
  if (failed) process.stderr.write(`write-ops-measure: failed; see ${settings.output}\n`);
}

// ---------------------------------------------------------------------------------------------
// Summary

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const lines = [];
for (const kind of [...new Set(report.samples.map((sample) => sample.kind))]) {
  const samples = report.samples.filter((sample) => sample.kind === kind);
  lines.push(
    `${kind}: n ${String(samples.length)}, reply median ${median(samples.map((s) => s.replyMs)).toFixed(0)} ms [${samples.map((s) => s.replyMs.toFixed(0)).join(" ")}], serving median ${median(samples.map((s) => s.servingMs)).toFixed(0)} ms [${samples.map((s) => s.servingMs.toFixed(0)).join(" ")}]`,
  );
  const spans = new Map();
  for (const sample of samples) {
    const perSample = new Map();
    for (const [processName, work] of Object.entries(sample.processes)) {
      const role = processName.split(" ")[0];
      for (const [span, value] of Object.entries(work.spans ?? {})) {
        const key = `${role} ${span}`;
        perSample.set(key, (perSample.get(key) ?? 0) + value.ms);
      }
    }
    for (const [key, ms] of perSample) (spans.get(key) ?? spans.set(key, []).get(key)).push(ms);
  }
  const rows = [...spans]
    .map(([key, values]) => [
      key,
      median([...values, ...Array(samples.length - values.length).fill(0)]),
    ])
    .filter(([, ms]) => ms >= 5)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40);
  for (const [key, ms] of rows) lines.push(`  ${ms.toFixed(1).padStart(8)}  ${key}`);
}
await writeFile(join(settings.output, "summary.txt"), `${lines.join("\n")}\n`);
process.stdout.write(`${lines.join("\n")}\n`);
