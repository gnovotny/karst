/**
 * A release of one commit installed privately for a tool's run (replay's `--service head`,
 * live-brief's default start), never globally: built by `pnpm release:local`'s build or taken from
 * its cache (`buildLocalRelease`, `~/.local/share/karst/releases/<version>/`), then installed once
 * per version under `~/.local/share/karst/private-releases/<version>/`.
 *
 * Eviction: an install is removed only when it is beyond the three used last and was not used
 * within `RECENT_RELEASE_USE_MS` (24 hours); the release cache's prune spares the same recency. A
 * tool that holds a release for a long run marks it at each use (`markReleaseUsed`), so no other
 * run's install or build removes it while that run goes on.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * The release build module, loaded only when a release is installed or pruned: it loads the whole
 * release assembly, which a replay's source start must not pay for.
 */
const releaseBuild = () => import("../packages/karst/scripts/setup-local-release.mjs");

/** How many private installs stay beyond the recently used ones (about 550 MB each). */
const KEPT_RELEASES = 3;

const INSTALL_ROOT = join(homedir(), ".local/share/karst/private-releases");

/**
 * Builds or reuses the release of `commit` (default HEAD; any commit this repository holds) and
 * installs it privately. Returns `{bin, version, cache}`: `bin` holds its `karst`, `version` names
 * the commit (`0.0.0-dev.g<commit>`, checked against the archive's metadata by the build) and
 * `cache` is the release cache entry its `karst create` reads. Uncommitted changes are never in
 * it; a new commit's first build takes minutes. `progress(label)` receives the build's phases.
 */
export async function installPrivateRelease({ commit, progress } = {}) {
  const { buildLocalRelease, npmGlobalReleaseInstallArguments } = await releaseBuild();
  const release = await buildLocalRelease({ commit, progress });
  const prefix = join(INSTALL_ROOT, release.version);
  const bin = join(prefix, "bin");
  if (!existsSync(join(bin, "karst"))) {
    // Installed beside the target and renamed into place, so a concurrent run never sees half of it.
    await fs.mkdir(dirname(prefix), { recursive: true });
    const staging = await fs.mkdtemp(`${prefix}.staging-`);
    try {
      await new Promise((done, fail) =>
        execFile(
          "npm",
          [...npmGlobalReleaseInstallArguments(release), "--prefix", staging],
          { timeout: 900_000 },
          (error) => (error === null ? done() : fail(error)),
        ),
      );
      await fs.rename(staging, prefix).catch((error) => {
        // Another run installed the same version first.
        if (!existsSync(join(bin, "karst"))) throw error;
      });
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }
  await keepNewestReleases(prefix);
  return { bin, version: release.version, cache: release.cache };
}

/** Marks a release `{bin, cache}` from `installPrivateRelease` as just used: its install and cache. */
export async function markReleaseUsed({ bin, cache }) {
  const now = new Date();
  await fs.utimes(dirname(bin), now, now);
  await fs.utimes(cache, now, now);
}

/**
 * Marks `used` as just used and removes the installs beside it that are beyond the three used last
 * and unused for `RECENT_RELEASE_USE_MS`; a staging folder is another run's install in progress
 * and stays.
 */
export async function keepNewestReleases(used) {
  const now = new Date();
  await fs.utimes(used, now, now);
  const root = dirname(used);
  const installs = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true }))
    if (entry.isDirectory() && !entry.name.includes(".staging-"))
      installs.push({
        path: join(root, entry.name),
        at: (await fs.stat(join(root, entry.name))).mtimeMs,
      });
  installs.sort((a, b) => b.at - a.at);
  const { RECENT_RELEASE_USE_MS } = await releaseBuild();
  const recent = now.getTime() - RECENT_RELEASE_USE_MS;
  for (const { path, at } of installs.slice(KEPT_RELEASES))
    if (at <= recent) await fs.rm(path, { recursive: true, force: true });
}
