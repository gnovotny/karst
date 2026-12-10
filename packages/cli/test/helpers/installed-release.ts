/** Share immutable release bytes; callers still own separate installed projects. */
import { execFile as execFileCallback, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { discoverLocalRelease, localReleaseDirectory } from "../../src/create.js";

const execFile = promisify(execFileCallback);
const setupUrl = new URL("../../../karst/scripts/setup-local-release.mjs", import.meta.url).href;

interface ReleaseSetup {
  buildLocalRelease(input: { commit: string; home: string }): Promise<unknown>;
  npmLifecyclePolicyArgument(value: unknown): string;
}

export interface InstalledRelease {
  readonly path: string;
  readonly version: string;
  readonly integrity: string;
  readonly lifecyclePolicyArgument: string;
  readonly metadata: unknown;
}

export async function prepareInstalledRelease(
  commit: string,
  home = homedir(),
): Promise<InstalledRelease> {
  const version = `0.0.0-dev.g${commit}`;
  const directory = localReleaseDirectory(version, home);
  await mkdir(dirname(directory), { recursive: true });
  return withFileLock(`${directory}.lock`, async () => {
    const setup = (await import(setupUrl)) as ReleaseSetup;
    let release = discoverLocalRelease(version, home);
    if (release === undefined) {
      await setup.buildLocalRelease({ commit, home });
      release = discoverLocalRelease(version, home);
    }
    if (release === undefined) throw new Error(`release preparation did not publish ${version}`);
    const readJson = async (file: string) =>
      JSON.parse(
        (
          await execFile("tar", ["-xOf", release.path, `package/${file}`], {
            maxBuffer: 16 * 1024 * 1024,
          })
        ).stdout,
      );
    const manifest = await readJson("package.json");
    const metadata = await readJson("release-metadata.json");
    if (
      manifest.name !== "karst" ||
      manifest.version !== version ||
      metadata.version !== version ||
      metadata.commit !== commit
    ) {
      throw new Error("cached release identity differs from the selected commit");
    }
    return Object.freeze({
      ...release,
      metadata,
      lifecyclePolicyArgument: setup.npmLifecyclePolicyArgument(
        metadata.lifecycleScripts?.bootstrap,
      ),
    });
  });
}

/** Runs `body` while holding an exclusive `flock` on `lockPath`. */
export async function withFileLock<T>(lockPath: string, body: () => Promise<T>): Promise<T> {
  // The OS releases this lock when the holder exits, including a killed test worker.
  // Keep the lock file: unlinking it would let contenders lock different inodes.
  const lock = spawn(
    "flock",
    [lockPath, process.execPath, "-e", 'process.stdout.write("locked"); process.stdin.resume();'],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let lockError = "";
  lock.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    lockError += chunk;
  });
  const exited = once(lock, "exit");
  try {
    await Promise.race([
      once(lock.stdout, "data"),
      exited.then(() => {
        throw new Error(`lock ${lockPath} failed: ${lockError}`);
      }),
    ]);
    return await body();
  } finally {
    lock.stdin.end();
    await exited;
  }
}

/** Bootstrap from the exact archive, never from a global karst executable. */
export async function createInstalledProject(
  release: InstalledRelease,
  parent: string,
  env: NodeJS.ProcessEnv,
  createArguments: readonly string[] = [],
): Promise<string> {
  await execFile(
    "npm",
    [
      "exec",
      "--yes",
      `--package=${release.path}`,
      release.lifecyclePolicyArgument,
      "--",
      "karst",
      "create",
      "app",
      "--example",
      "empty",
      ...createArguments,
    ],
    { cwd: parent, env, timeout: 600_000, maxBuffer: 64 * 1024 * 1024 },
  );
  return join(parent, "app");
}
