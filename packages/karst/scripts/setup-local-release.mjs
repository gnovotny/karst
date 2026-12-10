#!/usr/bin/env node
/** Assemble, cache, and globally install one local Karst test release. */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isSupportedNodeRuntimeVersion } from "./assemble-release.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../..");
// The build runs the repository's pinned npm, whatever PATH holds: its version keys the release
// build cache, and callers with another npm first on PATH would evict each other's entries.
const BUILD_NPM = join(REPO, "node_modules", ".bin", "npm");
export const LOCAL_RELEASE_SCHEMA = "karst.local-release.v1";
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const RELEASE_PACKAGE_NAME = "karst";
const RELEASE_VERSION = /^0\.0\.0-dev\.g[0-9a-f]{40}$/u;
// A created project copies its archive, so only `karst create` and `karst upgrade` of an installed
// CLI read a cached release: the global install's is always kept.
const KEPT_LOCAL_RELEASES = 10;
/**
 * A cached release (or a tool's private install, `tools/private-release.mjs`) used this recently
 * is never removed: a running live-brief run marks its arms' releases at each trial start, and its
 * installs' `karst create` reads them, while other builds go on.
 */
export const RECENT_RELEASE_USE_MS = 24 * 60 * 60 * 1000;

function run(command, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    execFile(
      command,
      args,
      {
        cwd: REPO,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        ...options,
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          rejectRun(
            new Error(
              `${command} ${args.join(" ")} failed: ${(stderr || stdout || error.message).trim()}`,
            ),
          );
          return;
        }
        resolveRun({ stdout, stderr });
      },
    );
  });
}

/** A progress reporter: `progress(label)` prints the label with the time since the reporter began. */
export function progressReporter(write = (line) => process.stderr.write(line)) {
  const started = performance.now();
  return (label) => {
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    write(`karst-local-release [${seconds.padStart(6)}s] ${label}\n`);
  };
}

const quiet = () => {};

function sha512Integrity(bytes) {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

export function localReleaseCacheDirectory(version, home = homedir()) {
  if (!RELEASE_VERSION.test(version)) {
    throw new TypeError("local release cache requires a full immutable Karst version");
  }
  return join(home, ".local", "share", "karst", "releases", version);
}

function normalizePackReceipt(parsed) {
  if (Array.isArray(parsed)) {
    const receipt = parsed.length === 1 ? parsed[0] : undefined;
    return receipt !== null &&
      typeof receipt === "object" &&
      !Array.isArray(receipt) &&
      receipt.name === RELEASE_PACKAGE_NAME
      ? receipt
      : undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const packageNames = Object.keys(parsed);
  if (packageNames.length !== 1) return undefined;
  const packageName = packageNames[0];
  if (packageName !== RELEASE_PACKAGE_NAME || !Object.hasOwn(parsed, packageName)) {
    return undefined;
  }
  const receipt = parsed[packageName];
  if (
    receipt === null ||
    typeof receipt !== "object" ||
    Array.isArray(receipt) ||
    receipt.name !== packageName
  ) {
    return undefined;
  }
  return receipt;
}

export function parsePackReceipt(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new TypeError("npm pack returned invalid JSON", { cause: error });
  }
  const receipt = normalizePackReceipt(parsed);
  if (
    typeof receipt?.filename !== "string" ||
    receipt.filename.length === 0 ||
    receipt.filename === "." ||
    receipt.filename === ".." ||
    receipt.filename.includes("\\") ||
    receipt.filename !== basename(receipt.filename) ||
    typeof receipt?.integrity !== "string" ||
    !/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(receipt.integrity)
  ) {
    throw new TypeError("npm pack returned no unique archive receipt");
  }
  return Object.freeze({ filename: receipt.filename, integrity: receipt.integrity });
}

/**
 * The archive's resolution cutoff (`release-metadata.json` `resolutionCutoff`), which every install
 * of it passes to npm as `--before`. A release of a commit from before assembly recorded one has
 * none, and installs as it did then.
 */
function resolutionCutoffOf(metadata) {
  const value = metadata.resolutionCutoff;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)))
    throw new TypeError("assembled release has an invalid resolution cutoff");
  return value;
}

/** npm's arguments installing `release`'s archive globally (the caller may add `--prefix`). */
export function npmGlobalReleaseInstallArguments(release) {
  return [
    "install",
    "--global",
    release.lifecyclePolicyArgument,
    ...(release.resolutionCutoff === undefined ? [] : ["--before", release.resolutionCutoff]),
    join(release.cache, "karst.tgz"),
  ];
}

export function npmLifecyclePolicyArgument(value) {
  if (
    !Array.isArray(value) ||
    !value.every((name) => typeof name === "string" && PACKAGE_NAME.test(name))
  ) {
    throw new TypeError("assembled release has no valid bootstrap lifecycle policy");
  }
  const sorted = [...new Set(value)].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  if (JSON.stringify(value) !== JSON.stringify(sorted)) {
    throw new TypeError("assembled release bootstrap lifecycle policy is not sorted and unique");
  }
  return `--allow-scripts=${value.join(",")}`;
}

async function publishCache({ sourceArchive, version, integrity, home }) {
  const target = localReleaseCacheDirectory(version, home);
  try {
    const descriptor = JSON.parse(await readFile(join(target, "release.json"), "utf8"));
    const archive = await readFile(join(target, "karst.tgz"));
    if (
      descriptor?.schema !== LOCAL_RELEASE_SCHEMA ||
      descriptor.version !== version ||
      descriptor.integrity !== integrity ||
      sha512Integrity(archive) !== integrity
    ) {
      throw new TypeError(`refusing to replace a different local release cache at ${target}`);
    }
    return target;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    try {
      await stat(target);
      throw new TypeError(`refusing to replace an incomplete local release cache at ${target}`);
    } catch (targetError) {
      if (targetError?.code !== "ENOENT") throw targetError;
    }
  }

  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, ".local-release-"));
  try {
    await copyFile(sourceArchive, join(staging, "karst.tgz"));
    await writeFile(
      join(staging, "release.json"),
      `${JSON.stringify(
        {
          schema: LOCAL_RELEASE_SCHEMA,
          version,
          integrity,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await rename(staging, target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return target;
}

/** Build units reused across local releases of different commits (`release-build-cache.mjs`). */
export function localReleaseBuildCacheDirectory(home = homedir()) {
  return join(home, ".local", "share", "karst", "release-build", "units");
}

/** The version of the globally installed karst, if npm names one. */
async function globalReleaseVersion() {
  try {
    const root = (await run("npm", ["root", "--global"])).stdout.trim();
    const manifest = JSON.parse(await readFile(join(root, "karst", "package.json"), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Remove cached releases beyond the newest `KEPT_LOCAL_RELEASES` (by directory mtime; a reuse
 * renews it), except the globally installed one and any used within `RECENT_RELEASE_USE_MS`, and
 * the `<version>.lock` files (the installed-release test helper's) of releases no longer cached.
 * Runs under the build lock.
 */
async function pruneLocalReleases(parent) {
  const installed = await globalReleaseVersion();
  const names = await readdir(parent);
  const rows = [];
  for (const name of names) {
    if (RELEASE_VERSION.test(name))
      rows.push({ name, mtime: (await stat(join(parent, name))).mtimeMs });
  }
  rows.sort((left, right) => right.mtime - left.mtime);
  const removed = new Set();
  const recent = Date.now() - RECENT_RELEASE_USE_MS;
  for (const { name, mtime } of rows.slice(KEPT_LOCAL_RELEASES)) {
    if (name === installed || mtime > recent) continue;
    await rm(join(parent, name), { recursive: true, force: true });
    removed.add(name);
  }
  const cached = new Set(rows.map(({ name }) => name).filter((name) => !removed.has(name)));
  for (const name of names) {
    const version = name.endsWith(".lock") ? name.slice(0, -".lock".length) : undefined;
    if (version === undefined || !RELEASE_VERSION.test(version) || cached.has(version)) continue;
    // Removed only while free: a holder keeps its file, so no later caller locks another inode.
    // Without flock (macOS) the file stays.
    const path = join(parent, name);
    await run("flock", ["--nonblock", path, "rm", "-f", path]).catch(() => {});
  }
}

async function requireToolchain() {
  if (!isSupportedNodeRuntimeVersion(process.versions.node)) {
    throw new TypeError(
      `local Karst releases require Node >=24.15.0 <25 or 26.x; found ${process.versions.node}`,
    );
  }
  const npmVersion = (await run(BUILD_NPM, ["--version"])).stdout.trim();
  if (!/^(?:11|12)\.\d+\.\d+$/u.test(npmVersion)) {
    throw new TypeError(`local Karst releases require npm 11.x or 12.x; found ${npmVersion}`);
  }
  return npmVersion;
}

async function selectedReleaseCommit(repository, commit) {
  const selected = (
    await run("git", ["rev-parse", `${commit ?? "HEAD"}^{commit}`], {
      cwd: repository,
    })
  ).stdout.trim();
  if (!/^[0-9a-f]{40}$/u.test(selected)) {
    throw new TypeError("selected release commit is not a full lowercase commit");
  }
  return selected;
}

async function cachedLocalRelease({ home, version, commit, npmVersion }) {
  const cache = localReleaseCacheDirectory(version, home);
  try {
    await stat(cache);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const descriptor = JSON.parse(await readFile(join(cache, "release.json"), "utf8"));
    const archive = join(cache, "karst.tgz");
    if (
      descriptor?.schema !== LOCAL_RELEASE_SCHEMA ||
      descriptor.version !== version ||
      typeof descriptor.integrity !== "string" ||
      sha512Integrity(await readFile(archive)) !== descriptor.integrity
    ) {
      throw new TypeError("descriptor or archive integrity differs");
    }
    // Read identity and script authority from the integrity-covered archive, not sidecar hints.
    const manifest = JSON.parse(
      (await run("tar", ["-xOf", archive, "package/package.json"])).stdout,
    );
    const metadata = JSON.parse(
      (await run("tar", ["-xOf", archive, "package/release-metadata.json"])).stdout,
    );
    if (
      manifest.name !== RELEASE_PACKAGE_NAME ||
      manifest.version !== version ||
      metadata.name !== RELEASE_PACKAGE_NAME ||
      metadata.version !== version ||
      metadata.commit !== commit
    ) {
      throw new TypeError("archived release identity differs");
    }
    const lifecyclePolicyArgument = npmLifecyclePolicyArgument(
      metadata.lifecycleScripts?.bootstrap,
    );
    return Object.freeze({
      version,
      integrity: descriptor.integrity,
      cache,
      npmVersion,
      lifecyclePolicyArgument,
      resolutionCutoff: resolutionCutoffOf(metadata),
    });
  } catch (error) {
    throw new TypeError(`refusing invalid local release cache at ${cache}`, { cause: error });
  }
}

export async function prepareSelectedCommitCheckout({
  repository = REPO,
  checkout,
  commit,
  progress = quiet,
  install = async (selectedCheckout) => {
    await run("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"], {
      cwd: selectedCheckout,
    });
  },
}) {
  if (typeof checkout !== "string" || checkout === "") {
    throw new TypeError("selected release checkout path is required");
  }
  const selected = await selectedReleaseCommit(repository, commit);
  progress(`clone ${selected.slice(0, 10)}`);
  await run("git", ["clone", "--shared", "--no-checkout", repository, checkout], {
    cwd: dirname(checkout),
  });
  await run("git", ["checkout", "--detach", selected], { cwd: checkout });
  progress("install dependencies");
  await install(checkout);
  return selected;
}

/** Prepare immutable archive bytes without changing the global CLI installation. */
export async function buildLocalRelease({ home = homedir(), commit, progress = quiet } = {}) {
  // Pin HEAD before waiting: a concurrent repository commit must not change this request.
  const selected = await selectedReleaseCommit(REPO, commit);
  const version = `0.0.0-dev.g${selected}`;
  const npmVersion = await requireToolchain();
  const parent = dirname(localReleaseCacheDirectory(version, home));
  await mkdir(parent, { recursive: true });
  const cacheRoot = await realpath(parent);
  // Serialize different versions too: checkout and dependency installation share disk capacity.
  return withFileLock(join(cacheRoot, ".build.lock"), "local Karst build", progress, async () => {
    const cached = await cachedLocalRelease({ home, version, commit: selected, npmVersion });
    if (cached !== undefined) {
      progress(`reuse cached ${version}`);
      const now = new Date();
      await utimes(cached.cache, now, now);
      return cached;
    }
    const temporary = await mkdtemp(join(tmpdir(), "karst-local-release-"));
    try {
      const checkout = join(temporary, "checkout");
      const staging = join(temporary, "staging");
      const packed = join(temporary, "packed");
      await mkdir(packed);
      await prepareSelectedCommitCheckout({ checkout, commit: selected, progress });
      const selectedAssembly = await import(
        pathToFileURL(join(checkout, "packages/karst/scripts/assemble-release.mjs")).href
      );
      const pnpmVersion = (await run("pnpm", ["--version"])).stdout.trim();
      const release = await selectedAssembly.assembleRelease({
        staging,
        commit: selected,
        buildCache: {
          directory: localReleaseBuildCacheDirectory(home),
          toolchain: { node: process.version, npm: npmVersion, pnpm: pnpmVersion },
        },
        progress: (label) => progress(`assemble: ${label}`),
      });
      const metadata = JSON.parse(await readFile(join(staging, "release-metadata.json"), "utf8"));
      if (
        release.version !== version ||
        metadata.name !== RELEASE_PACKAGE_NAME ||
        metadata.version !== version ||
        metadata.commit !== selected
      ) {
        throw new TypeError("assembled local Karst release differs from the selected commit");
      }
      const lifecyclePolicyArgument = npmLifecyclePolicyArgument(
        metadata.lifecycleScripts?.bootstrap,
      );
      const resolutionCutoff = resolutionCutoffOf(metadata);
      progress("pack archive");
      const packResult = await run(BUILD_NPM, [
        "pack",
        staging,
        "--json",
        "--pack-destination",
        packed,
      ]);
      const receipt = parsePackReceipt(packResult.stdout);
      const archive = join(packed, receipt.filename);
      if (
        !(await stat(archive)).isFile() ||
        sha512Integrity(await readFile(archive)) !== receipt.integrity
      ) {
        throw new TypeError("packed local Karst release differs from the npm archive receipt");
      }
      const cache = await publishCache({
        sourceArchive: archive,
        version: release.version,
        integrity: receipt.integrity,
        home,
      });
      await pruneLocalReleases(cacheRoot);
      return Object.freeze({
        version: release.version,
        integrity: receipt.integrity,
        cache,
        npmVersion,
        lifecyclePolicyArgument,
        resolutionCutoff,
      });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
}

async function withFileLock(path, label, progress, work) {
  // Keep the lock file: unlinking it would split contenders across inodes.
  // The sentinel releases the OS lock when its stdin closes or either process exits.
  const lock = spawn(
    "flock",
    [
      "--exclusive",
      "--no-fork",
      path,
      process.execPath,
      "-e",
      'process.stdout.write("locked\\n"); process.stdin.resume();',
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let stderr = "";
  lock.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  lock.stdin.on("error", () => {});
  const exited = new Promise((resolveExit) => {
    lock.once("error", (error) => resolveExit({ error }));
    lock.once("exit", (code, signal) => resolveExit({ code, signal }));
  });
  let output = "";
  const ready = new Promise((resolveReady) =>
    lock.stdout.on("data", (chunk) => {
      output += chunk.toString();
      if (output === "locked\n") resolveReady();
    }),
  );
  // Name the wait only when another run holds the lock.
  const waiting = setTimeout(() => progress(`wait for the ${label} lock`), 500);
  try {
    // The lock only guards concurrent runs; a host without a working flock (macOS) runs unlocked.
    const failure = await Promise.race([
      ready,
      exited.then(({ error, code, signal }) =>
        error?.code === "ENOENT"
          ? "flock is unavailable"
          : `flock failed: ${error?.message ?? (stderr.trim() || signal || code)}`,
      ),
    ]);
    clearTimeout(waiting);
    if (failure !== undefined) {
      process.stderr.write(`${label} runs without a lock: ${failure}\n`);
    }
    return await work();
  } finally {
    clearTimeout(waiting);
    lock.stdin.end();
    await exited;
  }
}

async function installedReleaseMatches(root, version) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(root, "karst", "package.json"), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return false;
    throw error;
  }
  if (manifest.name !== RELEASE_PACKAGE_NAME || manifest.version !== version) return false;
  try {
    const answer = await run(process.execPath, [
      join(root, "karst", "dist", "bin.js"),
      "create",
      "--version",
    ]);
    if (answer.stdout.trim() !== version) return false;
    const command = await run("karst", ["create", "--version"]);
    return command.stdout.trim() === version;
  } catch {
    // A failed install can leave a matching manifest without its executable or public command link.
    return false;
  }
}

/** Serialize installation in the selected npm global namespace, independently of archive builds. */
export async function installLocalRelease(result, { progress = quiet } = {}) {
  const selectedRoot = (await run("npm", ["root", "--global"])).stdout.trim();
  if (!isAbsolute(selectedRoot))
    throw new TypeError("npm returned no absolute global installation root");
  await mkdir(selectedRoot, { recursive: true });
  const root = await realpath(selectedRoot);
  await withFileLock(
    join(root, ".karst-local-release-install.lock"),
    "global Karst install",
    progress,
    async () => {
      if (await installedReleaseMatches(root, result.version)) {
        progress(`${result.version} is already installed`);
        return;
      }
      progress("install globally");
      await run("npm", npmGlobalReleaseInstallArguments(result));
      if (!(await installedReleaseMatches(root, result.version))) {
        throw new Error(`global Karst installation does not match ${result.version}`);
      }
    },
  );
}

export async function setupLocalRelease(options = {}) {
  const result = await buildLocalRelease(options);
  await installLocalRelease(result, options);
  options.progress?.("done");
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setupLocalRelease({ progress: progressReporter() }).then(
    (result) =>
      process.stdout.write(
        `installed karst ${result.version} from ${result.cache}\nrun: karst create <project-directory>\n`,
      ),
    (error) => {
      process.stderr.write(
        `karst-local-release: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}
