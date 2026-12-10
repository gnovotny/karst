/**
 * How a trial's project starts: from a release of the arm's commit (`release`, the default) or
 * from source (`source`, `--source`). The preparers come in as functions, so a test can check the
 * selection without a build.
 */
import { spawn } from "node:child_process";
import { delimiter, join } from "node:path";

/** The start a run uses, from its `--source` flag. */
export const startOf = (source) => (source ? "source" : "release");

/**
 * Each distinct commit of `commits` prepared for `start`, one commit at a time, before any trial:
 * `source(commit)` for `source` (its checkout, `{checkout}`), else `release(commit)` (its private
 * install, `{bin, version, cache}`). Returns commit to `{start, ...prepared}`. `signal` is checked
 * between commits; a build in progress runs to its end.
 */
export async function prepareStarts({ commits, start, source, release, signal }) {
  const prepared = new Map();
  for (const commit of new Set(commits)) {
    signal?.throwIfAborted();
    prepared.set(
      commit,
      start === "source"
        ? { start, ...(await source(commit)) }
        : { start, ...(await release(commit)) },
    );
  }
  signal?.throwIfAborted();
  return prepared;
}

/**
 * The service command for a prepared start on `port`: `tools/karst-source.mjs start` from the
 * arm's checkout, or the private release's `karst start` with its `bin` first on PATH, so any
 * `karst` the service runs is that release, never the global one.
 */
export function serviceCommand(prepared, port, env = process.env) {
  if (prepared.start === "source")
    return {
      command: process.execPath,
      args: [join(prepared.checkout, "tools/karst-source.mjs"), "start", "--port", String(port)],
      env,
    };
  return {
    command: join(prepared.bin, "karst"),
    args: ["start", "--port", String(port)],
    env: { ...env, PATH: `${prepared.bin}${delimiter}${env.PATH ?? ""}` },
  };
}

/**
 * Runs `command` in its own process group and resolves when it exits 0; rejects with its stderr
 * otherwise. On `signal` or after `timeout` ms the whole group gets SIGKILL, so a child it started
 * (`karst create`'s package manager install) dies with it, and the promise rejects.
 */
export function runInGroup(command, args, { cwd, env, signal, timeout } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    let stopped;
    const killGroup = (reason) => {
      stopped ??= reason;
      // No pid: the spawn failed, and its `error` rejects.
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    };
    const onAbort = () => killGroup(signal.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer =
      timeout === undefined
        ? undefined
        : setTimeout(
            () => killGroup(new Error(`${command} did not finish within ${String(timeout)} ms`)),
            timeout,
          );
    child.once("error", fail);
    child.once("close", (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      // The group's other members may outlive the leader's exit; none may outlive a stop.
      if (stopped !== undefined) killGroup(stopped);
      if (stopped !== undefined) fail(stopped);
      else if (code === 0) done();
      else
        fail(
          new Error(
            `${command} ${args.join(" ")}: ${stderr.trim() || `exited ${String(code ?? exitSignal)}`}`,
          ),
        );
    });
    if (signal?.aborted) onAbort();
  });
}
