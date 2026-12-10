/**
 * What a live trial touches: a private release install of the arm's commit (or, with `--source`, a
 * checkout of it), a project from `--example empty`, its service, Chrome. `run.mjs` imports this
 * only past the spend guard, and no test imports it.
 */
import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  serviceSourceRuntimeKey,
  sourceRuntimeStore,
} from "../../packages/karst/scripts/source-runtime-store.mjs";
import { installPrivateRelease, markReleaseUsed } from "../private-release.mjs";
import { chromium, reservePort } from "../work-counters/live-common.mjs";

import { enableAccounts, signUpAdmin, waitForAdminLink, withCookies } from "./accounts.mjs";
import { auditRound } from "./browser-audit.mjs";
import { fetchBrowserClientId, openConversation } from "./driver.mjs";
import { frameLine } from "./helpers.mjs";
import { seedRowsOf } from "./metrics.mjs";
import { openHelmPage } from "./page-context.mjs";
import { prepareStarts, runInGroup, serviceCommand } from "./start.mjs";

/**
 * A source runtime build, cold checkout included: the bound a first service start had when it
 * built the runtime itself.
 */
const RUNTIME_BUILD_TIMEOUT_MS = 900_000;
/** The source runtime is built before the first start; the bound is for a starved machine. */
const START_TIMEOUT_MS = 900_000;
/** `karst create` of a release: its files and a pnpm install of the release archive. */
const CREATE_TIMEOUT_MS = 600_000;
const SOURCE_RUNTIME_MARKER = ".karst-source-runtime.json";
const STOP_GRACE_MS = 10_000;
const READY_MARKER = ".live-brief-ready";

function run(command, args, options = {}) {
  return new Promise((done, fail) => {
    execFile(
      command,
      args,
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options },
      (error, stdout, stderr) => {
        if (error !== null) {
          const timedOut =
            error.killed === true &&
            options.timeout !== undefined &&
            options.signal?.aborted !== true;
          const detail = timedOut
            ? `did not finish within ${String(options.timeout)} ms`
            : (stderr || error.message).trim();
          fail(new Error(`${command} ${args.join(" ")}: ${detail}`));
        } else {
          done(stdout.trim());
        }
      },
    );
  });
}

/**
 * The arm's source: its own clean checkout of the commit. Other sessions' uncommitted files in the
 * main checkout must not reach an arm, and arm A's product code must not run under arm B. Not
 * concurrent-safe for one commit (it removes a partial checkout before cloning): the run prepares
 * every checkout before its first trial.
 */
export async function prepareArmCheckout({ repository, workRoot, commit, log, signal }) {
  const checkout = join(workRoot, "checkouts", commit);
  if (existsSync(join(checkout, READY_MARKER))) return checkout;
  log(`preparing a checkout of ${commit}`);
  await rm(checkout, { recursive: true, force: true });
  await mkdir(join(workRoot, "checkouts"), { recursive: true });
  await run("git", ["clone", "--shared", "--no-checkout", repository, checkout], { signal });
  await run("git", ["checkout", "--detach", commit], { cwd: checkout, signal });
  await run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"], {
    cwd: checkout,
    signal,
  });
  await writeFile(join(checkout, READY_MARKER), `${commit}\n`);
  return checkout;
}

/**
 * Build or reuse the checkout's stored source runtime, as `tools/karst-source.mjs start` would:
 * prompt fragments first, then the runtime for the checkout's bytes. Done before any service
 * starts, so concurrent starts from one checkout all reuse it; two starts that both found it
 * missing would build it at once over one build cache.
 */
async function prepareCheckoutRuntime({ checkout, commit, log, signal }) {
  log(`preparing the source runtime of ${commit}`);
  await run(process.execPath, ["scripts/gen-prompt-fragments.mjs"], { cwd: checkout, signal });
  await run(
    process.execPath,
    ["--import", "tsx/esm", "packages/karst/scripts/prepare-source-runtime.mjs"],
    { cwd: checkout, signal, timeout: RUNTIME_BUILD_TIMEOUT_MS },
  );
}

/**
 * A port for one service, none other in the run has had. `reservePort` releases its port before
 * the service binds, so two trials starting together could otherwise be given one port, and one's
 * readiness probe would find the other's service.
 */
async function distinctPort(given) {
  for (;;) {
    const port = await reservePort();
    if (given.has(port)) continue;
    given.add(port);
    return port;
  }
}

async function stopService(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((done) => child.once("exit", done));
  const signalGroup = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // Already gone.
    }
  };
  signalGroup("SIGTERM");
  const timer = setTimeout(() => signalGroup("SIGKILL"), STOP_GRACE_MS);
  await exited;
  clearTimeout(timer);
  // The host child and Pi are in the group too, and may outlive the service.
  signalGroup("SIGKILL");
}

/**
 * Write the trial's project from `--example empty` under `trialDir`: with the release's
 * `karst create`, or for a source start the arm checkout's `writeSourceProject`. Returns its path.
 */
async function createProject({ prepared, repository, commit, trialDir, signal }) {
  if (prepared.start === "source") {
    const spawnScript = await import(
      pathToFileURL(join(prepared.checkout, "scripts/spawn.mjs")).href
    );
    if (typeof spawnScript.writeSourceProject !== "function") {
      throw new Error(`${commit} has no writeSourceProject to create a project with`);
    }
    const project = join(trialDir, spawnScript.generatedProjectName());
    await spawnScript.writeSourceProject(project, "empty");
    return project;
  }
  // A long run holds its arms' releases: marked at each use, no other run's prune removes them.
  await markReleaseUsed(prepared);
  const spawnScript = await import(pathToFileURL(join(repository, "scripts/spawn.mjs")).href);
  const project = join(trialDir, spawnScript.generatedProjectName());
  const { command, env } = serviceCommand(prepared, 0);
  // Its own group: a stop also kills the package manager install `karst create` runs.
  await runInGroup(command, spawnScript.projectCreateArguments(project, "empty"), {
    cwd: trialDir,
    env,
    signal,
    timeout: CREATE_TIMEOUT_MS,
  });
  return project;
}

/**
 * The source digest the started service runs: for a source start its stored source runtime's
 * marker's; a release has none (its version names its commit).
 */
async function servedSourceDigest(prepared, project) {
  if (prepared.start !== "source") return null;
  const store = sourceRuntimeStore(prepared.checkout);
  const key = await serviceSourceRuntimeKey(store, await realpath(project));
  if (key === undefined) throw new Error("the service's source runtime is not recorded");
  return JSON.parse(readFileSync(join(store, key, SOURCE_RUNTIME_MARKER), "utf8")).sourceDigest;
}

/**
 * Create and start one project on the arm's prepared start (`prepareStarts`); returns once the
 * page serves. `project` is its directory, whose `.karst/logs/` the arm check reads. With
 * `accounts` the project starts with `auth.enabled: true` and the harness signs up as its admin
 * (`accounts.mjs`); `cookies` is that session, undefined without accounts.
 */
async function startProject({
  prepared,
  repository,
  commit,
  trialDir,
  manifest,
  port,
  accounts,
  signal,
}) {
  const project = await createProject({ prepared, repository, commit, trialDir, signal });
  if (accounts) await enableAccounts(project);
  const baseUrl = `http://127.0.0.1:${port}/`;
  const logPath = join(trialDir, "service.log");
  const log = createWriteStream(logPath, { flags: "a" });
  await new Promise((done, fail) => log.once("open", done).once("error", fail));
  const launch = serviceCommand(prepared, port);
  const environment = { ...launch.env, NO_COLOR: "1" };
  delete environment.FORCE_COLOR;
  const child = spawn(launch.command, launch.args, {
    cwd: project,
    env: environment,
    stdio: ["ignore", log, log],
    detached: true,
  });
  const stop = async () => {
    await stopService(child);
    log.end();
  };
  try {
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      signal?.throwIfAborted();
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`the service exited; see ${logPath}`);
      }
      if (Date.now() > deadline) throw new Error(`the service did not serve; see ${logPath}`);
      try {
        const clientId = await fetchBrowserClientId(baseUrl, {
          signal: AbortSignal.timeout(5_000),
        });
        if (clientId !== undefined) break;
      } catch {
        // Not listening yet.
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    // The project's launch owner (`agent-provider-preferences.ts`), read at Pi's first start. The
    // settings route would also rewrite the developer's global Pi default.
    await mkdir(join(project, ".karst/state"), { recursive: true });
    await writeFile(
      join(project, ".karst/state/agent-provider.json"),
      `${JSON.stringify({
        format: 1,
        harness: manifest.provider.harness,
        model: manifest.provider.model,
        reasoning: manifest.provider.reasoning,
      })}\n`,
    );
    const cookies = accounts
      ? await signUpAdmin({ baseUrl, link: await waitForAdminLink(logPath, { signal }) })
      : undefined;
    return {
      baseUrl,
      project,
      sourceDigest: await servedSourceDigest(prepared, project),
      cookies,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/**
 * One browser for the run, and the `runTrial` deps of each trial. Each of `commits` (the arms'
 * commits) is prepared for `start` here, one at a time, before the browser starts
 * (`prepareStarts`): for `release` its release is built or reused and installed privately
 * (`installPrivateRelease`), for `source` its checkout and source runtime. A trial starts only
 * from a prepared commit. `releases` maps each commit to its release version (null for source).
 */
export async function createLiveEnvironment({
  repository,
  runDir,
  workRoot,
  manifest,
  commits,
  start,
  signal,
  log,
}) {
  const starts = await prepareStarts({
    commits,
    start,
    signal,
    source: async (commit) => {
      const checkout = await prepareArmCheckout({ repository, workRoot, commit, log, signal });
      await prepareCheckoutRuntime({ checkout, commit, log, signal });
      return { checkout };
    },
    release: async (commit) => {
      log(`preparing the release of ${commit}`);
      return installPrivateRelease({
        commit,
        progress: (label) => log(`release ${commit.slice(0, 10)}: ${label}`),
      });
    },
  });
  const ports = new Set();
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  return {
    releases: new Map([...starts].map(([commit, { version }]) => [commit, version ?? null])),
    async depsFor(trial) {
      const prepared = starts.get(trial.arm.commit);
      const trialDir = resolve(runDir, trial.id);
      await mkdir(trialDir, { recursive: true });
      const framesPath = join(trialDir, "frames.ndjson");
      // In order, so the raw record is the stream as it arrived.
      let frames = Promise.resolve();
      /** The admin session of a project started with accounts, which every turn's request carries. */
      let cookies;
      return {
        startProject: async ({ accounts = false } = {}) => {
          const started = await startProject({
            prepared,
            repository,
            commit: trial.arm.commit,
            trialDir,
            manifest,
            port: await distinctPort(ports),
            accounts,
            signal,
          });
          cookies = started.cookies;
          return started;
        },
        openConversation: (options) =>
          openConversation({
            ...options,
            ...(cookies === undefined ? {} : { fetchImpl: withCookies(fetch, cookies) }),
            onFrame: (frame) => {
              // Timed on arrival, not when the ordered append runs.
              const line = frameLine(frame, performance.timeOrigin + performance.now());
              frames = frames.then(() => appendFile(framesPath, line));
            },
          }),
        openPage: (options) => openHelmPage(browser, { ...options, cookies }),
        audit: (options) =>
          auditRound({ browser, screensDir: join(trialDir, "screens"), ...options }),
        seedRows: seedRowsOf,
        rawDirectory: trialDir,
        flush: () => frames,
      };
    },
    close: () => browser.close(),
  };
}
