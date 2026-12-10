#!/usr/bin/env node
/**
 * Opt-in browser retained-heap observations, outside timed edit windows.
 * Also reopens an existing saved measurement project on a fresh service:
 *
 * node tools/work-counters/interpreter-lifetime.mjs --project EXISTING_PROJECT --output NEW_DIR
 *   --expected-text EXACT_PAGE_TEXT --expected-reply EXACT_SERVER_REPLY
 *   [--workload project|program] [--program-id tool]
 *   [--read-selector SELECTOR --read-reply-selector SELECTOR --expected-record EXACT_ROW_TITLE]
 *
 * This is browser-document JS heap after an explicit collection, not process memory or a leak
 * proof. Replacing the document disposes its runtime; it does not observe program-only disposal.
 */
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BROWSER_INIT,
  HERE,
  REPOSITORY,
  SOURCE_CLI,
  chromium,
  inspect,
  now,
  pause,
  reservePort,
  sourceRuntimeIdentity,
  windowWork,
} from "./live-common.mjs";

/** Capture only after the caller has finished visibility, cancellation and restoration. */
export async function createBrowserLifetimeProbe(context, page) {
  const session = await context.newCDPSession(page);
  await session.send("Performance.enable");
  const capture = async (label, { counterSelector, expectedCounter } = {}) => {
    await session.send("HeapProfiler.collectGarbage");
    const { metrics } = await session.send("Performance.getMetrics");
    const values = Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
    const counter =
      counterSelector === undefined ? undefined : await page.locator(counterSelector).textContent();
    return {
      label,
      atMs: now(),
      documentTimeOrigin: await page.evaluate(() => performance.timeOrigin),
      jsHeapUsedBytes: values.JSHeapUsedSize,
      jsHeapTotalBytes: values.JSHeapTotalSize,
      documents: values.Documents,
      nodes: values.Nodes,
      ...(counterSelector === undefined
        ? {}
        : {
            counter: {
              selector: counterSelector,
              text: counter,
              ...(expectedCounter === undefined
                ? {}
                : { expected: expectedCounter, preserved: counter === expectedCounter }),
            },
          }),
    };
  };
  return {
    capture,
    async dispose() {
      await page.goto("about:blank");
      return {
        ...(await capture("document-disposed")),
        method: "document-replacement",
        scope: "new browser document; excludes the previous document and service heap",
      };
    },
    close: () => session.detach(),
  };
}

/** Read before the ordinary call can insert anything; fixture replies contain one title per line. */
export async function readRestartRecord(page, { readSelector, readReplySelector, expectedRecord }) {
  const readAtMs = now();
  await page.locator(readSelector).click();
  await page
    .locator(readReplySelector)
    .filter({ hasText: expectedRecord })
    .waitFor({ timeout: 60_000 });
  const reply = await page.locator(readReplySelector).textContent();
  if (!reply.split(/\r?\n/u).includes(expectedRecord))
    throw new Error(`reopened data has no exact expected record: ${JSON.stringify(reply)}`);
  return {
    readAfterClickMs: +(now() - readAtMs).toFixed(1),
    reply,
    expectedRecord,
    existingRecordFoundBeforeWrite: true,
  };
}

function options(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) values.set(argv[index], argv[index + 1]);
  const project = values.get("--project");
  const output = values.get("--output");
  if (project === undefined || output === undefined)
    throw new Error("--project EXISTING_PROJECT --output NEW_DIR required");
  const workload = values.get("--workload") ?? "project";
  if (workload !== "project" && workload !== "program")
    throw new Error("--workload is project or program");
  if (workload === "program" && values.get("--program-id") === undefined)
    throw new Error("Program restart requires --program-id of an existing durable program");
  const expectedText = values.get("--expected-text");
  const expectedReply = values.get("--expected-reply");
  if (expectedText === undefined || expectedReply === undefined)
    throw new Error("--expected-text and --expected-reply required to verify exact saved recovery");
  const readSelector = values.get("--read-selector");
  const readReplySelector = values.get("--read-reply-selector");
  const expectedRecord = values.get("--expected-record");
  const readValues = [readSelector, readReplySelector, expectedRecord];
  if (
    readValues.some((value) => value !== undefined) &&
    readValues.some((value) => value === undefined || value === "")
  ) {
    throw new Error(
      "data recovery requires --read-selector, --read-reply-selector and --expected-record together",
    );
  }
  return {
    project: resolve(project),
    output: resolve(output),
    workload,
    programId: values.get("--program-id"),
    expectedText,
    expectedReply,
    readSelector,
    readReplySelector,
    expectedRecord,
  };
}

async function restart(settings) {
  const report = {
    schema: "karst.interpreter-lifetime.v1",
    startedAt: new Date().toISOString(),
    project: settings.project,
    workload: settings.workload,
    programId: settings.programId,
    method: "fresh service and browser over existing saved history",
    node: process.version,
    checkoutHead: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPOSITORY,
      encoding: "utf8",
    }).trim(),
    sourceRuntime: null,
    configuration: JSON.parse(readFileSync(join(settings.project, "karst.config.json"), "utf8")),
    expected: {
      text: settings.expectedText,
      serverReply: settings.expectedReply,
      record: settings.expectedRecord,
    },
    pageErrors: [],
    failedResponses: [],
  };
  await mkdir(settings.output);
  const workDirectory = join(settings.output, "work");
  const serviceLogPath = join(settings.output, "service.log");
  const serviceLog = createWriteStream(serviceLogPath);
  const port = await reservePort();
  const launchedMs = now();
  const child = spawn(process.execPath, [SOURCE_CLI, "start", "--port", String(port)], {
    cwd: settings.project,
    env: {
      ...process.env,
      NO_COLOR: "1",
      NODE_OPTIONS: `--import=${join(HERE, "preload.mjs")}`,
      KARST_WORK_OUTPUT: workDirectory,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(serviceLog, { end: false });
  child.stderr.pipe(serviceLog, { end: false });
  let browser;
  let probe;
  try {
    let served;
    while (served === undefined) {
      if (child.exitCode !== null) throw new Error("source service exited; see service.log");
      if (now() - launchedMs > 900_000)
        throw new Error("saved project did not serve within 15 minutes");
      const printed = /^control: (\S+)$/mu.exec(
        existsSync(serviceLogPath) ? readFileSync(serviceLogPath, "utf8") : "",
      )?.[1];
      const status = await inspect(
        printed ?? join(settings.project, ".karst/sockets/control.sock"),
      );
      if (
        status?.session?.head?.seq !== undefined &&
        status.promotion?.acceptedHead?.seq === status.session.head.seq
      )
        served = status;
      else await pause(250);
    }
    report.sourceRuntime = await sourceRuntimeIdentity(settings.project);
    report.restart = {
      servedAfterLaunchMs: +(now() - launchedMs).toFixed(1),
      seq: served.session.head.seq,
      acceptedHead: served.session.head,
    };
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
    const context = await browser.newContext();
    await context.addInitScript({ content: BROWSER_INIT });
    const page = await context.newPage();
    page.on("pageerror", (error) => report.pageErrors.push(String(error.message)));
    page.on("response", (response) => {
      if (response.status() >= 400 && report.failedResponses.length < 20) {
        report.failedResponses.push({ status: response.status(), url: response.url() });
      }
    });
    const program = settings.workload === "program";
    const gotoMs = now();
    await page.goto(
      `http://127.0.0.1:${port}/${program ? `?program=${encodeURIComponent(settings.programId)}` : ""}`,
    );
    await page.locator(program ? "#mtext0" : "#text0").waitFor({ timeout: 120_000 });
    report.restart.visibleAfterGotoMs = +(now() - gotoMs).toFixed(1);
    report.restart.visibleText = await page.locator(program ? "#mtext0" : "#text0").textContent();
    if (report.restart.visibleText !== settings.expectedText)
      throw new Error(
        `reopened page text differs from expected saved text: ${JSON.stringify(report.restart.visibleText)}`,
      );
    if (settings.readSelector !== undefined)
      report.restart.data = await readRestartRecord(page, settings);
    const callAtMs = now();
    await page.locator(program ? "#mcall0" : "#call0").click();
    await page
      .locator(program ? "#mreply0" : "#reply0")
      .filter({ hasText: "server 0" })
      .waitFor({ timeout: 60_000 });
    report.restart.serverReplyAfterClickMs = +(now() - callAtMs).toFixed(1);
    report.restart.serverReply = await page.locator(program ? "#mreply0" : "#reply0").textContent();
    if (report.restart.serverReply !== settings.expectedReply)
      throw new Error(
        `reopened server reply differs from expected saved reply: ${JSON.stringify(report.restart.serverReply)}`,
      );
    if (report.pageErrors.length > 0 || report.failedResponses.length > 0) {
      throw new Error(
        `recovery observed ${report.pageErrors.length} browser errors and ${report.failedResponses.length} failed HTTP responses`,
      );
    }
    probe = await createBrowserLifetimeProbe(context, page);
    report.heap = {
      opening: await probe.capture("restart-visible"),
      disposal: await probe.dispose(),
    };
    report.outcome = "visible";
  } catch (error) {
    report.outcome = "failed";
    report.error = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
  } finally {
    await probe?.close().catch(() => undefined);
    await browser?.close();
    if (child.exitCode === null) {
      child.kill("SIGINT");
      await Promise.race([new Promise((done) => child.once("exit", done)), pause(15_000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    await new Promise((done) => serviceLog.end(done));
    report.processes = windowWork(workDirectory, launchedMs, now());
    report.finishedAt = new Date().toISOString();
    await writeFile(join(settings.output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(
      `${JSON.stringify({
        output: settings.output,
        outcome: report.outcome,
        restart: report.restart,
        error: report.error?.slice(0, 1500),
      })}\n`,
    );
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await restart(options(process.argv.slice(2)));
}
