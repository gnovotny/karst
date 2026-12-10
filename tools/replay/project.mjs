/**
 * The fresh project a replay runs against, and its service. Both drivers start the same way:
 * `writeProject(project, scenario.start, options)`, then `startService(project, {logPath,
 * ...options})`, then `service.served(ms)` before the first call. README.md in this folder, "Run",
 * states the start.
 */
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The folders a starter's source lives in; a scenario's `start.files` replaces each it names. */
const SOURCE_ROOTS = Object.freeze(["src", "public"]);
const STOP_GRACE_MS = 30_000;
const PRELOAD = fileURLToPath(new URL("../work-counters/preload.mjs", import.meta.url));

/**
 * The environment a profiled service adds to `env` (`--spans`, `--cpu-profile`): the work-counter
 * preload in every Node process and thread, writing to `<output>/work/`, with every span marked by
 * its start and length (`KARST_WORK_SPAN_MARKS=.`) and each MCP call's first read marked; with
 * `cpu`, a V8 CPU profile per thread into `<output>/cpu/` at a 500 µs interval. `MALLOC_ARENA_MAX`
 * keeps `tools/karst-source.mjs` from re-executing itself, which a `--cpu-prof` process does not
 * survive. As in `live-edit.mjs`, neither is latency evidence.
 */
export function profileEnv(env, { output, cpu }) {
  return {
    NODE_OPTIONS: [
      env.NODE_OPTIONS,
      `--import=${PRELOAD}`,
      ...(cpu
        ? ["--cpu-prof", `--cpu-prof-dir=${join(output, "cpu")}`, "--cpu-prof-interval=500"]
        : []),
    ]
      .filter((part) => part !== undefined && part !== "")
      .join(" "),
    MALLOC_ARENA_MAX: "2",
    KARST_WORK_OUTPUT: join(output, "work"),
    KARST_WORK_SPAN_MARKS: ".",
    KARST_WORK_CALL_READ_MARKS: "1",
  };
}

/** Throws when `start` asks for what this start cannot write. */
export function checkStart(start) {
  if (start.sourceMode !== undefined && start.sourceMode !== "folder")
    throw new Error(
      `start.sourceMode ${JSON.stringify(start.sourceMode)}: a replay writes a folder-sourced project only; remove sourceMode or set it to "folder"`,
    );
}

/**
 * What `start` sets beyond its starter, on a project the starter is already written to: with
 * `files`, each source root (`src/`, `public/`) a path names is emptied of the starter's files
 * before `files` is written; with `database`, `data.database.kind` of `karst.config.json`. The
 * caller has checked `start` (`checkStart`).
 */
export async function applyStart(project, start) {
  if (start.files !== undefined) {
    const paths = Object.keys(start.files);
    for (const root of SOURCE_ROOTS)
      if (paths.some((path) => path.startsWith(`${root}/`)))
        await fs.rm(join(project, root), { recursive: true, force: true });
    for (const [path, text] of Object.entries(start.files)) {
      await fs.mkdir(dirname(join(project, path)), { recursive: true });
      await fs.writeFile(join(project, path), text);
    }
  }
  if (start.database !== undefined) {
    const configPath = join(project, "karst.config.json");
    const config = JSON.parse(await fs.readFile(configPath, "utf8"));
    if (config.data?.database?.kind !== start.database) {
      config.data = {
        ...config.data,
        database: { ...config.data?.database, kind: start.database },
      };
      await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
    }
  }
}

/**
 * Writes the project of a scenario's `start` at `project`, a path that does not exist yet, as
 * `scripts/spawn.mjs` writes one: for `service: "source"` (the default) the starter's files
 * (`writeSourceProject`), for `"release"` or `"head"` `karst create` of the `karst` on PATH
 * (`projectCreateArguments`). With `executor` (`esm` or `interpreted`) it sets the project's
 * default executor (`setProjectExecutor`).
 */
export async function writeProject(project, start, { service = "source", executor } = {}) {
  checkStart(start);
  const spawnScript = await import("../../scripts/spawn.mjs");
  if (service !== "source")
    await new Promise((done, fail) =>
      execFile(
        "karst",
        spawnScript.projectCreateArguments(project, start.starter),
        { timeout: 600_000 },
        (error) => (error === null ? done() : fail(error)),
      ),
    );
  else await spawnScript.writeSourceProject(project, start.starter ?? "");
  await applyStart(project, start);
  if (executor !== undefined) await spawnScript.setProjectExecutor(project, executor);
}

/** The process group of each started service that has not been stopped. */
const liveGroups = new Set();

/**
 * SIGKILL to the process group `pid` names: the launcher, its runtime child, the host child and Pi.
 * A group that is gone already is no fault.
 */
function killGroup(pid) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

/** SIGINT or SIGTERM to this process kills every live service's group and exits 130 or 143. */
function onSignal(signal) {
  for (const pid of liveGroups) killGroup(pid);
  process.stderr.write(`replay: stopped by ${signal}\n`);
  process.exit(signal === "SIGINT" ? 130 : 143);
}

/**
 * Starts `project` in its own process group: from checkout source (`tools/karst-source.mjs start`,
 * with `--watch` when `watch`), or for `service: "release"` or `"head"` with the `karst start` on PATH; then
 * `--port <free port>` and `args`; with `env` (default this process's), `profileEnv` of `profile`
 * (`{output, cpu}`) when given, and `NO_COLOR`. Its output
 * goes to `logPath`, which the service holds open itself, so it outlives this process when kept.
 * SIGINT or SIGTERM to this process kills every started service's process group that is not kept
 * and exits 130 or 143. Returns:
 *
 * - `port`: the port passed to `--port`; `pid`: the launcher's, which leads the process group.
 * - `controlPath()`: the control socket the service printed, else the project's default one.
 * - `served(timeoutMs)`: resolves once the accepted head is served; throws when the service exits
 *   or the time runs out.
 * - `exited()`: whether the service process has exited.
 * - `stop()`: SIGINT, then once the launcher exits or after 30 s, SIGKILL to the process group,
 *   so no child outlives it. Idempotent.
 * - `keep()`: leaves the service running past this process: no stop, no signal path kills it.
 *   It prints the service's URL and process group to stderr at once.
 */
export async function startService(
  project,
  { logPath, env = process.env, args = [], service = "source", watch = false, profile },
) {
  const { SOURCE_CLI, inspect, pause, reservePort } =
    await import("../work-counters/live-common.mjs");
  const port = await reservePort();
  const [command, ...start] =
    service !== "source"
      ? ["karst", "start"]
      : [process.execPath, SOURCE_CLI, "start", ...(watch ? ["--watch"] : [])];
  const log = openSync(logPath, "a");
  const child = spawn(command, [...start, "--port", String(port), ...args], {
    cwd: project,
    env: { ...env, ...(profile === undefined ? {} : profileEnv(env, profile)), NO_COLOR: "1" },
    stdio: ["ignore", log, log],
    // Its own process group, so the closing kill reaches the service's children too.
    detached: true,
  });
  closeSync(log);
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (liveGroups.size === 0) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  liveGroups.add(child.pid);

  const controlPath = () =>
    /^control: (\S+)$/mu.exec(existsSync(logPath) ? readFileSync(logPath, "utf8") : "")?.[1] ??
    join(project, ".karst/sockets/control.sock");

  const served = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (exited())
        throw new Error(
          `the source service exited (${String(child.exitCode ?? child.signalCode)}); see ${logPath}`,
        );
      const s = await inspect(controlPath());
      if (
        s?.delivery?.kind === "served" &&
        s.session.kind === "accepted" &&
        s.delivery.acceptedHead.seq === s.session.head.seq
      )
        return;
      if (Date.now() > deadline)
        throw new Error(`timed out waiting for the served head; see ${logPath}`);
      await pause(50);
    }
  };

  let stopping;
  const stop = () => {
    stopping ??= (async () => {
      if (!exited()) {
        child.kill("SIGINT");
        let timer;
        await Promise.race([
          new Promise((done) => child.once("exit", done)),
          new Promise((done) => {
            timer = setTimeout(done, STOP_GRACE_MS);
          }),
        ]);
        clearTimeout(timer);
      }
      killGroup(child.pid);
      forget();
    })();
    return stopping;
  };
  const forget = () => {
    liveGroups.delete(child.pid);
    if (liveGroups.size === 0) {
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
    }
  };
  const keep = () => {
    forget();
    child.unref();
    // Named at once, so a later failure of this process cannot leave an unnamed service behind.
    process.stderr.write(
      `replay: kept the service at http://127.0.0.1:${String(port)}/; stop it: kill -INT ${String(child.pid)}; anything left: kill -KILL -- -${String(child.pid)}\n`,
    );
  };

  return { port, pid: child.pid, controlPath, served, exited, stop, keep };
}
