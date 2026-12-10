#!/usr/bin/env node
/**
 * Live interpreted-edit work harness (shares `live-common.mjs` with `live-edit.mjs`).
 *
 *   node tools/work-counters/interpreter-edit.mjs --output NEW_DIR --workload project|mixed|program|deep|wide
 *     [--units 4] [--executor interpreter|esm] [--persistence durable|ephemeral]
 *     [--edits plain,helper,server,fill,preview,collection-screen,esm-helper,app-export,root,leaf,card,title] [--runs 3]
 *     [--lifetime true] [--data true] [--reprime-counter true] [--cpu-profile 1]
 *
 * `project`: an ordinary Router-free project of `units` page groups (page, shared client/server
 * helper, server module) plus `app.tsx`, a project template and a schema, CSR, executed by
 * `--executor`. `mixed`: the same interpreted project, with an explicit ESM App and an
 * independent ESM label helper, exercising ESM-to-interpreted component imports and ESM edits
 * alongside interpreted client/server code. `program`: an ESM application that mounts one program (`--persistence`)
 * of `units` groups (component, helper, server module) plus `Main.tsx` and one shared module; the
 * application owns a label export the program imports. `deep`: one Root over ten Sections of
 * `units / 10` Rows each (Row, Label and Badge per row; `interpreter-workloads.mjs` `deepProjectFiles`), CSR,
 * executed by `--executor`; its edits are `root` (Root's class and text: the whole tree re-runs) and
 * `leaf` (the once-rendered Footer's class and text). `wide`: one interpreted module of `units` (default 15)
 * cards with a module-level native query and a server call, and an ESM header reading the module's
 * `export const` (`wideProjectFiles`), CSR; its edits are `card` (Card0's heading text)
 * and `title` (the `export const` the ESM header reads).
 *
 * Edits (each `runs + 1` times, the first a warm-up): `plain` changes visible component text;
 * `helper` changes the shared helper (project: imported by the page and its server module;
 * program: `shared.ts`, imported by every component); `server` changes a server function body and
 * then calls it from the page, timing submission to the first changed reply; `fill` fills the
 * project's Banner template into the visible component through an `application_write` `instance.create`, then restores the
 * component outside the timed sample; `preview` streams a `source_edit` as source-preview
 * notifications and cancels it after it is visible; `app-export` (program) changes the application
 * label export. `esm-helper` (mixed) changes the ESM label helper imported by App.
 * `collection-screen` (opt-in project/mixed) saves a new collection and its fixed server operation,
 * then fills a new project screen template with its own server button and reply signal into Page0.
 * The optional lifetime counter remains live. It preserves the collection→screen sequence inside timing and takes one
 * fresh-basis sample per new output directory, without a warm-up, so creation uses a new table.
 * `--lifetime true` observes browser heap after GC and document disposal outside timed samples;
 * it adds a page/program counter, increments it once, then observes continuity across updates.
 * `--reprime-counter true` restores a lost counter to 1 outside timing after recording the loss,
 * so later samples each start from the same live-state basis.
 * `--data true` (program) makes ping0 insert/read a real project-owned Note before its reply.
 * Every edit is the attached agent's MCP call (`source_edit`, `application_write` or
 * source-preview notifications): with an agent attached, native folder writes are not authoring.
 *
 * `--executor` writes `execution.defaultExecutor` for both hosts: `"interpreter"` (default; `mixed`
 * accepts only it) or `"esm"` (`program` accepts only it).
 *
 * `--cpu-profile 1` writes V8 CPU profiles of the service and its children to `cpu/` (slice one edit
 * window with `profile-window.mjs`).
 *
 * Each sample records the page's CDP `Performance.getMetrics` script, layout, style and task time
 * over its window (`browserTimeMs`); the opening records its element count.
 *
 * A sample that is not visible within its bound records its outcome and the service's activity
 * diagnostics instead of aborting the run.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { arch, cpus, platform, totalmem } from "node:os";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { register } from "tsx/esm/api";

import {
  BROWSER_INIT,
  HERE,
  REPOSITORY,
  SOURCE_CLI,
  chromium,
  inspect,
  now,
  pause,
  readWork,
  reservePort,
  sourceRuntimeIdentity,
  windowWork,
} from "./live-common.mjs";
import { workDelta } from "./sink.mjs";
import {
  DEEP,
  PROGRAM,
  PROGRAM_ROOT,
  PROJECT,
  SCHEMA,
  WIDE,
  deepProjectFiles,
  programApplicationFiles,
  programFiles,
  projectFiles,
  wideProjectFiles,
  word,
} from "./interpreter-workloads.mjs";

register();
const { openAgent } =
  await import("../../packages/project-service/test/helpers/ephemeral-runtime.ts");
const { locateProjectRoot } = await import("../../packages/project-service/src/project-root.ts");

const PROJECT_EDITS = ["plain", "helper", "server", "fill", "preview"];
const PROGRAM_EDITS = ["plain", "helper", "server", "fill", "preview", "app-export"];
const DEEP_EDITS = ["root", "leaf"];
const WIDE_EDITS = ["card", "title"];

function options(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) values.set(argv[index], argv[index + 1]);
  const output = values.get("--output");
  if (output === undefined) throw new Error("--output NEW_DIR is required");
  const workload = values.get("--workload");
  if (!["project", "mixed", "program", "deep", "wide"].includes(workload))
    throw new Error("--workload is project, mixed, program, deep or wide");
  const executor = values.get("--executor") ?? (workload === "program" ? "esm" : "interpreter");
  if (!["esm", "interpreter", "split"].includes(executor))
    throw new Error("--executor is esm, interpreter or split");
  if (workload === "mixed" && executor !== "interpreter")
    throw new Error("mixed uses --executor interpreter");
  // The program workload's application is ESM; its program is interpreted regardless.
  if (workload === "program" && executor !== "esm") throw new Error("program uses --executor esm");
  const persistence = values.get("--persistence") ?? "durable";
  if (persistence !== "durable" && persistence !== "ephemeral")
    throw new Error("--persistence is durable or ephemeral");
  const defaults =
    workload === "program"
      ? PROGRAM_EDITS
      : workload === "deep"
        ? DEEP_EDITS
        : workload === "wide"
          ? WIDE_EDITS
          : workload === "mixed"
            ? [...PROJECT_EDITS, "esm-helper"]
            : PROJECT_EDITS;
  const allowed = ["program", "deep", "wide"].includes(workload)
    ? defaults
    : [...defaults, "collection-screen"];
  const edits = (values.get("--edits") ?? defaults.join(",")).split(",");
  if (new Set(edits).size !== edits.length) throw new Error("each edit kind may appear only once");
  for (const edit of edits)
    if (!allowed.includes(edit)) throw new Error(`unknown ${workload} edit ${edit}`);
  const reprime = values.get("--reprime-counter") ?? "false";
  if (reprime !== "true" && reprime !== "false")
    throw new Error("--reprime-counter is true or false");
  if (reprime === "true" && values.get("--lifetime") !== "true")
    throw new Error("--reprime-counter true requires --lifetime true");
  return {
    output: resolve(output),
    workload,
    executor,
    persistence,
    edits,
    reprimeCounter: reprime === "true",
    lifetime: values.get("--lifetime") === "true",
    data: values.get("--data") === "true",
    units: Number(values.get("--units") ?? (workload === "wide" ? "15" : "4")),
    runs: Number(values.get("--runs") ?? "3"),
    cpuProfile: values.get("--cpu-profile") === "1",
  };
}

// ---- Harness ----------------------------------------------------------------------------------

async function writeProjectRoot(root, settings) {
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify(
      {
        data: { database: { kind: "pglite" } },
        agent: {
          protocols: ["patch", "source-edit"],
        },
        authoring: { nativeFilesystem: true },
        delivery: { ssr: false, authoredSourceMaps: false },
        // The executor is always named: an absent one is the per-host split.
        execution: {
          previews: true,
          defaultExecutor:
            settings.executor === "split"
              ? { client: "interpreter", server: "esm" }
              : settings.executor,
          ...(settings.executor === "esm" ? {} : { interpreterProfile: "relaxed" }),
        },
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(root, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
        },
        include: ["src"],
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(join(root, "src/App.css"), '@import "tailwindcss";\n');
  const files =
    settings.workload === "program"
      ? programApplicationFiles({ "app-export": 0 })
      : settings.workload === "deep"
        ? deepProjectFiles(settings.units, { root: 0, leaf: 0 })
        : settings.workload === "wide"
          ? wideProjectFiles(settings.units, { card: 0, title: 0 })
          : projectFiles(
              settings.units,
              { plain: 0, helper: 0, server: 0, "esm-helper": 0 },
              settings,
            );
  for (const [path, source] of Object.entries(files)) await writeFile(join(root, path), source);
}

const settings = options(process.argv.slice(2));
const projectRoot = join(settings.output, "project");
const workDirectory = join(settings.output, "work");
await mkdir(settings.output);
await writeProjectRoot(projectRoot, settings);
const report = {
  schema: "karst.interpreter-edit-work.v1",
  startedAt: new Date().toISOString(),
  workload: settings.workload,
  executor: settings.executor,
  persistence: settings.persistence,
  units: settings.units,
  runs: settings.runs,
  lifetimeEnabled: settings.lifetime,
  counterReprimeEnabled: settings.reprimeCounter,
  data: settings.data,
  node: process.version,
  machine: {
    platform: platform(),
    architecture: arch(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    totalMemoryBytes: totalmem(),
  },
  configuration: JSON.parse(readFileSync(join(projectRoot, "karst.config.json"), "utf8")),
  sourceRuntime: null,
  checkoutHead: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: REPOSITORY,
    encoding: "utf8",
  }).trim(),
  checkoutTrackedDiffSha256: createHash("sha256")
    .update(execFileSync("git", ["diff", "--binary", "HEAD"], { cwd: REPOSITORY }))
    .digest("hex"),
  harnessSha256: createHash("sha256")
    .update(readFileSync(new URL(import.meta.url)))
    .digest("hex"),
  edits: {},
};
const serviceLog = createWriteStream(join(settings.output, "service.log"));
const port = await reservePort();
const launchedMs = now();
const child = spawn(process.execPath, [SOURCE_CLI, "start", "--port", String(port)], {
  cwd: projectRoot,
  env: {
    ...process.env,
    NO_COLOR: "1",
    NODE_OPTIONS: [
      `--import=${join(HERE, "preload.mjs")}`,
      ...(settings.cpuProfile
        ? [
            "--cpu-prof",
            `--cpu-prof-dir=${join(settings.output, "cpu")}`,
            "--cpu-prof-interval=500",
          ]
        : []),
    ].join(" "),
    KARST_WORK_OUTPUT: workDirectory,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(serviceLog, { end: false });
child.stderr.pipe(serviceLog, { end: false });

const activityLog = () => {
  const path = join(projectRoot, ".karst/logs/activity.log");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};
/** Activity lines written after `fromLength` that report a refusal, hold or browser diagnostic. */
const activityProblems = (fromLength) =>
  activityLog()
    .slice(fromLength)
    .split("\n")
    .filter((line) => /KST_[A-Z0-9_]+|held|refused|failed/u.test(line))
    .slice(0, 20)
    .map((line) => line.slice(0, 1500));

const progress = (text) =>
  process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${text}\n`);
let browser;
let agent;
let lifetimeProbe;
const pageErrors = [];
const consoleProblems = [];
const failedResponses = [];
try {
  let opened;
  while (opened === undefined) {
    if (child.exitCode !== null)
      throw new Error("source service exited during startup; see service.log");
    if (now() - launchedMs > 900_000) throw new Error("project did not serve within 15 minutes");
    const printed = /^control: (\S+)$/mu.exec(
      existsSync(join(settings.output, "service.log"))
        ? readFileSync(join(settings.output, "service.log"), "utf8")
        : "",
    )?.[1];
    const status = await inspect(printed ?? join(projectRoot, ".karst/sockets/control.sock"));
    if (
      status?.session?.head?.seq !== undefined &&
      status.promotion?.acceptedHead?.seq === status.session.head.seq
    ) {
      opened = status;
    } else {
      if (/held at lifecycle-pending/u.test(activityLog())) {
        report.opening = { outcome: "held", problems: activityProblems(0) };
        throw new Error("opening revision was held; see report.opening");
      }
      await pause(250);
    }
  }
  report.sourceRuntime = await sourceRuntimeIdentity(projectRoot);
  progress("opening served");
  report.opening = {
    outcome: "served",
    servedAfterLaunchMs: +(now() - launchedMs).toFixed(1),
    seq: opened.session.head.seq,
  };
  const located = await locateProjectRoot(projectRoot, fs);
  agent = await openAgent(located);
  progress("agent attached");
  let invocation = 0;
  const call = async (name, args) => agent.call(name, args, ++invocation, "p01-harness");

  // A program workload creates its program before the browser opens: the opening is its first mount.
  let programId = "tool";
  let programRevision = { plain: 0, helper: 0, server: 0 };
  if (settings.workload === "program") {
    const files = programFiles(programId, settings.units, programRevision, settings);
    const createdMs = now();
    const created = await call("source_edit", {
      target:
        settings.persistence === "durable" ? { kind: "program", programId } : { kind: "program" },
      basis: {
        kind: "program",
        intent: "create",
        head: null,
        ...(settings.persistence === "ephemeral" ? { persistence: "ephemeral" } : {}),
      },
      files: Object.entries(files).map(([path, source]) => ({ kind: "write", path, source })),
    });
    programId = created.target?.programId ?? programId;
    progress(`program created: ${created.status ?? created.outcome}`);
    report.programCreate = {
      response: created,
      ms: +(now() - createdMs).toFixed(1),
      status: created.status,
      outcome: created.outcome,
      diagnostics: created.diagnostics?.slice(0, 5),
    };
    if (created.status !== "saved")
      throw new Error(`program creation: ${JSON.stringify(created).slice(0, 2000)}`);
    report.programCreate.programId = programId;
  }

  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext();
  const browserMarks = [];
  const unloadSnapshots = [];
  await context.exposeBinding("__w01Mark", (_source, mark) => {
    browserMarks.push(mark);
  });
  await context.exposeBinding("__w01Unload", (_source, snapshot) => {
    unloadSnapshots.push(snapshot);
  });
  await context.addInitScript({ content: BROWSER_INIT });
  const page = await context.newPage();
  const metricsSession = await context.newCDPSession(page);
  await metricsSession.send("Performance.enable");
  /** The page's cumulative main-thread durations in ms (CDP reports seconds). */
  const browserTime = async () => {
    const { metrics } = await metricsSession.send("Performance.getMetrics");
    const value = (name) => (metrics.find((metric) => metric.name === name)?.value ?? 0) * 1000;
    return {
      script: value("ScriptDuration"),
      layout: value("LayoutDuration"),
      style: value("RecalcStyleDuration"),
      task: value("TaskDuration"),
    };
  };
  page.on("pageerror", (error) => pageErrors.push(String(error?.message)));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()) && consoleProblems.length < 200) {
      consoleProblems.push(`${message.type()}: ${message.text().slice(0, 4000)}`);
    }
  });
  progress("browser opening");
  page.on("response", async (response) => {
    if (response.status() < 400 || failedResponses.length >= 100) return;
    let body = "";
    try {
      body = (await response.text()).slice(0, 2000);
    } catch {
      /* body unavailable */
    }
    failedResponses.push({ atMs: now(), status: response.status(), url: response.url(), body });
  });
  const gotoMs = now();
  await page.goto(
    `http://127.0.0.1:${port}/${settings.workload === "program" ? `?program=${encodeURIComponent(programId)}` : ""}`,
  );
  const openingSelector =
    settings.workload === "program"
      ? "#mtext0"
      : settings.workload === "deep"
        ? "#footer-text"
        : settings.workload === "wide"
          ? "#card0-title"
          : "#text0";
  try {
    await page.locator(openingSelector).waitFor({ timeout: 120_000 });
    report.opening.visibleAfterGotoMs = +(now() - gotoMs).toFixed(1);
    report.opening.elements = await page.evaluate(() => document.querySelectorAll("*").length);
    progress(`opening visible after ${report.opening.visibleAfterGotoMs} ms`);
  } catch (error) {
    report.opening.visible = false;
    report.opening.problems = activityProblems(0);
    throw new Error(`opening not visible: ${String(error).slice(0, 500)}`);
  }

  if (settings.lifetime) {
    report.lifetime = { samples: [], continuityFailures: [] };
    const { createBrowserLifetimeProbe } = await import("./interpreter-lifetime.mjs");
    lifetimeProbe = await createBrowserLifetimeProbe(context, page);
    const program = settings.workload === "program";
    await page.locator(program ? "#mincrement0" : "#increment0").click();
    await page
      .locator(program ? "#mcounter0" : "#counter0")
      .filter({ hasText: "1" })
      .waitFor({ timeout: 10_000 });
    report.lifetime.opening = await lifetimeProbe.capture("opening", {
      counterSelector: program ? "#mcounter0" : "#counter0",
      expectedCounter: "1",
    });
  }

  const projectRevision = {
    plain: 0,
    helper: 0,
    server: 0,
    "esm-helper": 0,
    root: 0,
    leaf: 0,
    card: 0,
    title: 0,
  };
  const applicationRevision = { "app-export": 0 };
  const appliedMark =
    settings.workload === "program"
      ? "browser.program-revision-applied"
      : "browser.revision-applied";

  /** One timed sample: `submit` performs the edit; the sample ends at visibility or its bound. */
  async function sample(
    id,
    {
      selector,
      text,
      call: callSelector,
      callResultSelector = selector,
      callText = text,
      retryCall = true,
    },
    submit,
  ) {
    await page.evaluate(
      ({ id, selector, text }) =>
        sessionStorage.setItem("w01-expect", JSON.stringify({ id, selector, text })),
      { id, selector, text },
    );
    const browserBefore = await page.evaluate(() => ({
      origin: performance.timeOrigin,
      snapshot: globalThis.__karstWorkSinkV1.snapshot(),
    }));
    const timeBefore = await browserTime();
    const activityBefore = activityLog().length;
    await pause(300);
    const editMs = now();
    let response;
    try {
      response = await submit();
    } catch (error) {
      response = { harnessError: String(error).slice(0, 2000) };
    }
    const respondedMs = now();
    let outcome = "visible";
    let firstCallMs;
    // A refused or failed submission cannot become visible: record it instead of waiting.
    if (
      response?.harnessError !== undefined ||
      ["refused", "drafted", "uncertain", "confirmation-required"].includes(response?.status) ||
      response?.outcome === "refused"
    ) {
      outcome = "refused";
    } else
      try {
        if (callSelector !== undefined) {
          // Submission to the first successful changed server call: click until the reply changes.
          // A click issued before the update applies is refused coded (KST_PROGRAM_DISPATCH_REFUSED); retry every 250 ms
          // so the retry interval does not dominate the measurement.
          if (callResultSelector !== selector)
            await page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 60_000 });
          const deadline = editMs + 60_000;
          for (;;) {
            await page.locator(callSelector).click({ timeout: 10_000 });
            try {
              await page
                .locator(callResultSelector)
                .filter({ hasText: callText })
                .waitFor({ timeout: retryCall ? 250 : 60_000 });
              firstCallMs = now();
              break;
            } catch {
              if (!retryCall || now() > deadline)
                throw new Error("server call never returned the changed reply");
            }
          }
        } else {
          await page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 60_000 });
        }
      } catch {
        outcome = "not-visible";
      }
    const visibleAt = Number(
      await page.evaluate((id) => sessionStorage.getItem(`w01-visible-${id}`), id),
    );
    let quietSince = now();
    let lastSize = -1;
    while (
      now() - quietSince < 1_000 &&
      now() - editMs < 20_000 + (outcome === "visible" ? 0 : 0)
    ) {
      const size = [...readWork(workDirectory).values()].reduce(
        (sum, lines) => sum + lines.length,
        0,
      );
      if (size !== lastSize) {
        lastSize = size;
        quietSince = now();
      }
      await pause(150);
    }
    const endMs = now();
    const browserAfter = await page.evaluate(() => ({
      origin: performance.timeOrigin,
      snapshot: globalThis.__karstWorkSinkV1.snapshot(),
    }));
    const timeAfter = await browserTime();
    const reloaded = browserAfter.origin !== browserBefore.origin;
    const appliedRevision =
      response?.status === "saved" && response.savedBasis?.kind === "program"
        ? response.savedBasis.head
        : undefined;
    const applied =
      appliedRevision === undefined
        ? undefined
        : browserMarks.find(
            (mark) =>
              mark.name === appliedMark &&
              mark.atMs >= editMs &&
              mark.atMs <= endMs &&
              mark.fields?.programId === response.target?.programId &&
              mark.fields?.revision === appliedRevision,
          );
    const result = {
      id,
      outcome,
      editAtMs: editMs,
      responseMs: +(respondedMs - editMs).toFixed(1),
      response:
        response === undefined ? null : { ...response, covered: response.entries?.[0]?.covered },
      appliedCorrelation:
        applied === undefined
          ? {
              outcome: "unknown",
              reason:
                appliedRevision === undefined
                  ? "response supplies no revision identity shared with the browser applied mark"
                  : "no matching program revision mark observed",
            }
          : { outcome: "matched", programId: response.target.programId, revision: appliedRevision },
      editToVisibleMs:
        outcome === "visible" && visibleAt > 0 ? +(visibleAt - editMs).toFixed(1) : null,
      editToFirstChangedCallMs:
        firstCallMs === undefined ? null : +(firstCallMs - editMs).toFixed(1),
      editToAppliedMs: applied === undefined ? null : +(applied.atMs - editMs).toFixed(1),
      reloaded,
      browserTimeMs: reloaded
        ? null
        : Object.fromEntries(
            Object.keys(timeAfter).map((name) => [
              name,
              +(timeAfter[name] - timeBefore[name]).toFixed(1),
            ]),
          ),
      browser: {
        ...workDelta(reloaded ? undefined : browserBefore.snapshot, browserAfter.snapshot),
        marks: browserMarks
          .filter((mark) => mark.atMs >= editMs && mark.atMs <= endMs)
          .map((mark) => ({ ...mark, afterEditMs: +(mark.atMs - editMs).toFixed(1) })),
      },
      processes: windowWork(workDirectory, editMs, endMs),
      ...(outcome === "visible" ? {} : { problems: activityProblems(activityBefore) }),
    };
    process.stdout.write(
      `${id}: ${outcome} response ${result.responseMs} ms, visible ${result.editToVisibleMs} ms, first call ${result.editToFirstChangedCallMs} ms, applied ${result.editToAppliedMs} ms\n`,
    );
    return result;
  }

  // An attached agent owns authoring: its edits go through `source_edit`, as the product agent's do.
  const projectEdits =
    settings.workload === "deep" ? DEEP : settings.workload === "wide" ? WIDE : PROJECT;
  const projectWrite = async (kind) => {
    projectRevision[kind]++;
    const path = projectEdits[kind].path;
    const files =
      settings.workload === "deep"
        ? deepProjectFiles(settings.units, projectRevision)
        : settings.workload === "wide"
          ? wideProjectFiles(settings.units, projectRevision)
          : projectFiles(settings.units, projectRevision, settings);
    return call("source_edit", {
      target: { kind: "project" },
      files: [{ kind: "write", path, source: files[path] }],
    });
  };
  const programEdit = async (kind) => {
    programRevision[kind]++;
    const path = PROGRAM[kind].file(programId);
    return call("source_edit", {
      target: { kind: "program", programId },
      files: [
        {
          kind: "write",
          path,
          source: programFiles(programId, settings.units, programRevision, settings)[path],
        },
      ],
    });
  };
  const target =
    settings.workload === "program" ? { kind: "program", programId } : { kind: "project" };
  const fillComponent =
    settings.workload === "program"
      ? { kind: "component", path: `${PROGRAM_ROOT(programId)}/c0.tsx`, name: "C0" }
      : { kind: "component", path: "src/page0.tsx", name: "Page0" };
  const fillSelector = settings.workload === "program" ? "#m0" : "#page0";
  /** Restores the filled component's file to its unfilled source (outside every timed sample). */
  const restoreFilled = async () => {
    if (settings.workload === "program") {
      const path = `${PROGRAM_ROOT(programId)}/c0.tsx`;
      return call("source_edit", {
        target,
        files: [
          {
            kind: "write",
            path,
            source: programFiles(programId, settings.units, programRevision, settings)[path],
          },
        ],
      });
    }
    return call("source_edit", {
      target,
      files: [
        {
          kind: "write",
          path: "src/page0.tsx",
          source: projectFiles(settings.units, projectRevision, settings)["src/page0.tsx"],
        },
      ],
    });
  };

  for (const kind of settings.edits) {
    const samples = [];
    report.edits[kind] = samples;
    for (let run = 0; run <= (kind === "collection-screen" ? 0 : settings.runs); run++) {
      const id = `${kind}-${run}`;
      let result;
      if (kind === "collection-screen") {
        const marker = `collection ${word(run)} ${run}`;
        const steps = [];
        result = await sample(
          id,
          {
            selector: "#collection-label",
            text: marker,
            call: "#collection-call",
            callResultSelector: "#collection-reply",
            callText: marker,
            retryCall: false,
          },
          async () => {
            const started = now();
            const collection = await call("source_edit", {
              target,
              files: [
                {
                  kind: "write",
                  path: "src/schema.ts",
                  source: `${SCHEMA}export const Fresh = collection("fresh", { title: { type: "text", required: true } });\n`,
                },
                {
                  kind: "write",
                  path: "src/ops0.ts",
                  source: `"use server";
import { create, find } from "karst/db";
export async function echo0(value: string): Promise<string> {
  await create({ collection: "fresh", data: { title: value }, select: { id: true } });
  const rows = await find({ collection: "fresh", where: { title: { equals: value } }, select: { title: true }, limit: null });
  if (!rows.some(row => row.title === value)) return "missing collection record";
  return value + " ${marker}";
}
`,
                },
                {
                  kind: "write",
                  path: "src/collection-screen-template.tsx",
                  source: `import { createSignal } from "solid-js";
import { echo0 } from "./ops0";
import { hole } from "karst/templates";
/** A new collection screen with a server write/read and its own reply state. */
export function CollectionScreen() {
  const [reply, setReply] = createSignal("idle");
  return <section id="collection-screen">
    <h2 id="collection-label">{hole<string>("label", { doc: "The new collection screen label." })}</h2>
    <button id="collection-call" onClick={async () => setReply(await echo0("c"))}>write and read</button>
    <output id="collection-reply">{reply()}</output>
  </section>;
}
`,
                },
              ],
            });
            steps.push({
              kind: "collection-create",
              startedAtMs: started,
              respondedAtMs: now(),
              status: collection.status,
              response: collection,
              diagnostics: collection.diagnostics?.slice(0, 5),
            });
            if (collection.status !== "saved") return collection;
            const filledMs = now();
            const filled = await call("application_write", {
              target,
              operations: [
                {
                  kind: "instance.create",
                  template: {
                    project: {
                      path: "src/collection-screen-template.tsx",
                      export: "CollectionScreen",
                    },
                  },
                  fills: { label: { kind: "literal", value: marker } },
                  placement: { kind: "jsx", parent: fillComponent, placement: { kind: "last" } },
                },
              ],
            });
            steps.push({
              kind: "screen-fill",
              startedAtMs: filledMs,
              respondedAtMs: now(),
              status: filled.status,
              response: filled,
              covered: filled.entries?.[0]?.covered,
              diagnostics: filled.diagnostics?.slice(0, 5),
            });
            return filled;
          },
        );
        result.sequence = steps;
        result.basis = {
          fresh: true,
          sampleKind: "independent-fresh-collection",
          warmupExcluded: false,
        };
        result.screenFill =
          "covered CollectionScreen with its own server button and reply signal inside Page0";
        if (result.outcome === "visible" && settings.lifetime)
          result.counterAfterServerCall = await page.locator("#counter0").textContent();
      } else if (kind === "fill") {
        const text = `fill ${word(run)} ${run}`;
        result = await sample(id, { selector: fillSelector, text }, () =>
          call("application_write", {
            target,
            operations: [
              {
                kind: "instance.create",
                template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
                fills: { text: { kind: "literal", value: text } },
                placement: { kind: "jsx", parent: fillComponent, placement: { kind: "last" } },
              },
            ],
          }),
        );
        const restoreMs = now();
        const restored = await restoreFilled();
        let absent = false;
        if (restored?.status === "saved")
          absent = await page
            .locator(fillSelector)
            .filter({ hasNotText: text })
            .waitFor({ timeout: 60_000 })
            .then(
              () => true,
              () => false,
            );
        result.restore = {
          ms: +(now() - restoreMs).toFixed(1),
          response: restored,
          status: restored?.status,
          visibleAbsence: absent,
        };
        if (restored?.status !== "saved" || !absent) {
          samples.push({ ...result, warmup: run === 0 });
          report.basisFailure = {
            id,
            kind: "fill-restoration",
            status: restored?.status,
            visibleAbsence: absent,
          };
          throw new Error(
            `fill basis restoration failed after ${id}: ${restored?.status}, absent=${absent}`,
          );
        }
      } else if (
        kind === "preview" &&
        settings.workload === "project" &&
        settings.executor === "esm"
      ) {
        result = {
          id,
          outcome: "not-applicable",
          reason: "executing previews require interpreted client material",
        };
      } else if (kind === "preview") {
        const edit = settings.workload === "program" ? PROGRAM.plain : PROJECT.plain;
        const path =
          settings.workload === "program" ? PROGRAM.plain.file(programId) : PROJECT.plain.path;
        const nextRevision =
          (settings.workload === "program" ? programRevision.plain : projectRevision.plain) + 1;
        const current =
          settings.workload === "program"
            ? programFiles(programId, settings.units, programRevision, settings)[path]
            : projectFiles(settings.units, projectRevision, settings)[path];
        const next =
          settings.workload === "program"
            ? programFiles(
                programId,
                settings.units,
                { ...programRevision, plain: nextRevision },
                settings,
              )[path]
            : projectFiles(settings.units, { ...projectRevision, plain: nextRevision }, settings)[
                path
              ];
        const previewInvocation = ++invocation;
        result = await sample(
          id,
          { selector: edit.selector, text: edit.text(nextRevision) },
          async () => {
            agent.notify(
              { phase: "start", toolName: "source_edit" },
              previewInvocation,
              "p01-harness",
            );
            agent.notify(
              {
                phase: "delta",
                delta: JSON.stringify({ target, files: [{ kind: "write", path, source: next }] }),
              },
              previewInvocation,
              "p01-harness",
            );
            agent.notify({ phase: "arguments-end" }, previewInvocation, "p01-harness");
            return { status: "notified" };
          },
        );
        agent.notify({ phase: "cancel" }, previewInvocation, "p01-harness");
        const revertMs = now();
        const reverted = await page
          .locator(edit.selector)
          .filter({ hasNotText: edit.text(nextRevision) })
          .waitFor({ timeout: 60_000 })
          .then(
            () => true,
            () => false,
          );
        result.revert = {
          reverted,
          ms: +(now() - revertMs).toFixed(1),
          sourceChanged: current !== next,
        };
        if (!reverted) {
          samples.push({ ...result, warmup: run === 0 });
          report.basisFailure = { id, kind: "preview-revert", reverted };
          throw new Error(`preview basis did not revert after ${id}`);
        }
      } else if (settings.workload !== "program") {
        const edit = projectEdits[kind];
        result = await sample(
          id,
          { selector: edit.selector, text: edit.text(projectRevision[kind] + 1), call: edit.call },
          () => projectWrite(kind),
        );
      } else if (kind === "app-export") {
        const edit = PROGRAM["app-export"];
        result = await sample(
          id,
          { selector: edit.selector, text: edit.text(applicationRevision["app-export"] + 1) },
          async () => {
            applicationRevision["app-export"]++;
            return call("source_edit", {
              target: { kind: "project" },
              files: [
                {
                  kind: "write",
                  path: edit.path,
                  source: programApplicationFiles(applicationRevision)[edit.path],
                },
              ],
            });
          },
        );
      } else {
        const edit = PROGRAM[kind];
        result = await sample(
          id,
          { selector: edit.selector, text: edit.text(programRevision[kind] + 1), call: edit.call },
          () => programEdit(kind),
        );
      }
      if (lifetimeProbe !== undefined) {
        const capture = await lifetimeProbe.capture(id, {
          counterSelector: settings.workload === "program" ? "#mcounter0" : "#counter0",
          expectedCounter: "1",
        });
        const lifetimeSample = { id, afterSettledEdit: capture };
        report.lifetime.samples.push(lifetimeSample);
        if (capture.counter?.preserved === false) {
          const failure = {
            id,
            kind: "counter-continuity",
            expected: capture.counter.expected,
            observed: capture.counter.text,
          };
          report.lifetime.continuityFailures.push(failure);
          result.continuity = { outcome: "failed", ...failure };
          if (settings.reprimeCounter) {
            const primeMs = now();
            let primed = false;
            let error;
            try {
              if (capture.counter.text !== "0")
                throw new Error(`cannot re-prime counter from ${capture.counter.text}`);
              await page
                .locator(settings.workload === "program" ? "#mincrement0" : "#increment0")
                .click();
              await page
                .locator(capture.counter.selector)
                .filter({ hasText: /^1$/ })
                .waitFor({ timeout: 10_000 });
              primed = (await page.locator(capture.counter.selector).textContent()) === "1";
            } catch (cause) {
              error = String(cause).slice(0, 1000);
            }
            lifetimeSample.reprime = {
              outsideTimedSample: true,
              from: capture.counter.text,
              to: "1",
              primed,
              startedAtMs: primeMs,
              ms: +(now() - primeMs).toFixed(1),
              ...(error === undefined ? {} : { error }),
            };
            result.continuity.reprime = lifetimeSample.reprime;
            if (!primed) {
              samples.push({ ...result, warmup: kind !== "collection-screen" && run === 0 });
              report.basisFailure = { id, kind: "counter-reprime", primed };
              throw new Error(`counter basis could not be re-primed after ${id}`);
            }
          }
        } else result.continuity = { outcome: "preserved" };
      }
      samples.push({ ...result, warmup: kind !== "collection-screen" && run === 0 });
    }
    report.edits[kind] = samples;
  }
  report.outcome = "measured";
} catch (error) {
  report.outcome = "failed";
  report.error = error instanceof Error ? error.stack : String(error);
  process.exitCode = 1;
} finally {
  const measured = Object.values(report.edits).flat();
  report.observations = {
    meaning: "measurement outcomes; not a whole-tree or product conformance result",
    sampleCounts: Object.fromEntries(
      ["visible", "refused", "not-visible", "not-applicable"].map((outcome) => [
        outcome,
        measured.filter((sample) => sample.outcome === outcome).length,
      ]),
    ),
    failures: [
      ...measured
        .filter((sample) => sample.outcome !== "visible" && sample.outcome !== "not-applicable")
        .map((sample) => ({ id: sample.id, kind: sample.outcome })),
      ...(report.lifetime?.continuityFailures ?? []),
      ...(report.basisFailure === undefined ? [] : [report.basisFailure]),
    ],
  };
  report.observations.completed = report.outcome === "measured";
  report.observations.outcome = !report.observations.completed
    ? "incomplete"
    : report.observations.failures.length > 0
      ? "observed-failures"
      : "no-observed-failures";
  if (report.outcome === "measured" && report.observations.failures.length > 0)
    report.outcome = "measured-with-failures";
  if (report.lifetime !== undefined)
    report.lifetime.continuityOutcome =
      report.lifetime.continuityFailures.length > 0
        ? "failed"
        : report.lifetime.samples.length === 0
          ? "not-observed"
          : "preserved";
  report.pageErrors = pageErrors;
  report.consoleProblems = consoleProblems;
  report.failedResponses = failedResponses;
  agent?.close();
  if (lifetimeProbe !== undefined) {
    try {
      report.lifetime.disposal = await lifetimeProbe.dispose();
    } catch (error) {
      report.lifetime.disposalError = String(error);
    }
    await lifetimeProbe.close().catch(() => undefined);
  }
  await browser?.close();
  if (child.exitCode === null) {
    child.kill("SIGINT");
    await Promise.race([new Promise((done) => child.once("exit", done)), pause(15_000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  await new Promise((done) => serviceLog.end(done));
  report.finishedAt = new Date().toISOString();
  await writeFile(join(settings.output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify({ output: settings.output, outcome: report.outcome, error: report.error?.slice(0, 2000) })}\n`,
  );
}
