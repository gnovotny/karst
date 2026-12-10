#!/usr/bin/env node
/**
 * Build the browser image's release and installed starter from one workspace source snapshot.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { PATCHED_JSDOC_SCANNER_LOOP } from "../../karst/scripts/assemble-release.mjs";
import {
  prepareSelectedCommitCheckout,
  parsePackReceipt,
} from "../../karst/scripts/setup-local-release.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY = resolve(HERE, "../../..");
const PNPM_BIN = join(REPOSITORY, "node_modules/.bin/pnpm");

function run(command, args, options = {}) {
  return new Promise((done, fail) => {
    execFile(
      command,
      args,
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options },
      (error, stdout, stderr) =>
        error === null
          ? done({ stdout, stderr })
          : fail(
              new Error(
                `${command} ${args.join(" ")} failed: ${(stderr || stdout || error.message).trim()}`,
              ),
            ),
    );
  });
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
function sha512Integrity(bytes) {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

async function removeBinFacades(root) {
  async function walk(dir) {
    for (const row of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, row.name);
      if (row.name === ".bin") {
        await rm(path, { recursive: true, force: true });
        continue;
      }
      if (row.isDirectory()) await walk(path);
    }
  }
  await walk(root);
}

async function stripPnpmHostMetadata(root) {
  for (const path of [".modules.yaml", ".pnpm-workspace-state-v1.json", ".package-map.json"]) {
    await rm(join(root, path), { force: true });
  }
  const internal = join(root, ".pnpm");
  const entries = await readdir(internal).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  if (entries.some((name) => name !== "lock.yaml")) {
    throw new TypeError("hoisted pnpm layout contains unexpected package files");
  }
  await rm(join(internal, "lock.yaml"), { force: true });
  if (entries.length > 0) await rmdir(internal);
}

/**
 * Paths the workspace snapshot leaves out, so an edit there names the same payload. The release
 * build reads none of them (checked with a file trace of an uncached build); the snapshot's
 * checkout lacks them, so a build that starts reading one fails instead of going stale.
 */
export const BROWSER_PAYLOAD_SOURCE_EXCLUDED = Object.freeze([
  "docs",
  "packages/catalog/starters",
  "packages/*/test/*",
  "packages/*/bench/*",
  "packages/browser-runtime/harness",
  "tools",
  ".claude",
  ".agents",
]);
/**
 * Folders the release reads only a few files of, with those files; the snapshot leaves out the
 * rest. The image takes the other `web/` files from the checkout (`ASSEMBLY_SOURCES` in
 * `src/image.ts`) or never ships them, and builds browser-node from the checkout itself
 * (`src/browser-node-image.ts`).
 */
const PARTLY_READ = Object.freeze({
  // The page-side files the release bundles.
  "packages/browser-runtime/web": ["browser-node-runtime.js", "fetch-classes.js", "protocol.js"],
  // `web/browser-node-runtime.js` re-exports `shared/shared.js`; the release notices name `LICENSE`.
  "packages/browser-runtime/src/node": ["shared/shared.js", "LICENSE"],
  // Release assembly imports `ascii-javascript.mjs` from the root scripts/ (no package owns it).
  scripts: ["ascii-javascript.mjs"],
});
/** browser-node's build recipe, which only the image's browser-node build reads. */
const BROWSER_NODE_RECIPE = Object.freeze(
  [
    "node-pins.json",
    "node-patches",
    "scripts/build-browser-node.mjs",
    "scripts/build-browser-node.d.mts",
    "scripts/browser-node-build-options.mjs",
    "scripts/prepare-node-source.mjs",
  ].map((path) => `:(literal)packages/browser-runtime/${path}`),
);

/** `BROWSER_PAYLOAD_SOURCE_EXCLUDED`, browser-node's recipe, and every `PARTLY_READ` file the release does not read. */
async function snapshotExcluded(repository, env) {
  const unread = [];
  for (const [folder, read] of Object.entries(PARTLY_READ)) {
    const kept = new Set(read.map((name) => `${folder}/${name}`));
    const listed = (
      await run(
        "git",
        ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", folder],
        {
          cwd: repository,
          env,
        },
      )
    ).stdout.split("\0");
    unread.push(...listed.filter((path) => path !== "" && !kept.has(path)));
  }
  return [
    ...BROWSER_PAYLOAD_SOURCE_EXCLUDED,
    ...BROWSER_NODE_RECIPE,
    ...unread.map((path) => `:(literal)${path}`),
  ];
}
/** Fixed commit metadata: the snapshot commit is a function of its tree alone. */
const SNAPSHOT_IDENTITY = Object.freeze({
  GIT_AUTHOR_NAME: "Karst payload source",
  GIT_AUTHOR_EMAIL: "payload-source@karst.invalid",
  GIT_AUTHOR_DATE: "@0 +0000",
  GIT_COMMITTER_NAME: "Karst payload source",
  GIT_COMMITTER_EMAIL: "payload-source@karst.invalid",
  GIT_COMMITTER_DATE: "@0 +0000",
});

/**
 * The browser image's payload source identity: a parentless commit of the working tree (tracked,
 * modified and untracked unignored files, less `BROWSER_PAYLOAD_SOURCE_EXCLUDED`), written to the
 * object store through a private index. The checkout's index, refs and files are untouched.
 * Git hashes only files whose stat data changed, so this costs about a second; the same tree
 * always yields the same commit, which names the release (`0.0.0-dev.g<commit>`).
 */
export async function browserPayloadSourceCommit(repository = REPOSITORY) {
  const scratch = await mkdtemp(join(tmpdir(), "karst-payload-source-"));
  try {
    const index = join(scratch, "index");
    const indexPath = (
      await run("git", ["rev-parse", "--path-format=absolute", "--git-path", "index"], {
        cwd: repository,
      })
    ).stdout.trim();
    // A copied index carries stat data, so unchanged files are not re-read. It keeps the original's
    // mtime (rounded down), so Git's racy-entry check still re-reads files changed within the
    // index's own timestamp granularity instead of trusting their stat data.
    const original = await stat(indexPath).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (original !== undefined) {
      await copyFile(indexPath, index);
      await utimes(index, original.atime, original.mtime);
    }
    const env = { ...process.env, GIT_INDEX_FILE: index, ...SNAPSHOT_IDENTITY };
    const excludedPaths = await snapshotExcluded(repository, env);
    const excluded = excludedPaths.map((path) =>
      path.startsWith(":(literal)") ? `:(exclude,literal)${path.slice(10)}` : `:(exclude)${path}`,
    );
    // Excluded paths are never hashed; their entries copied from the checkout's index are dropped.
    await run("git", ["add", "--all", "--", ".", ...excluded], { cwd: repository, env });
    await run("git", ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...excludedPaths], {
      cwd: repository,
      env,
    });
    const tree = (await run("git", ["write-tree"], { cwd: repository, env })).stdout.trim();
    const commit = (
      await run(
        "git",
        ["commit-tree", "--no-gpg-sign", tree, "-m", "Karst browser payload source"],
        { cwd: repository, env },
      )
    ).stdout.trim();
    if (!/^[0-9a-f]{40}$/u.test(tree) || !/^[0-9a-f]{40}$/u.test(commit)) {
      throw new TypeError("workspace snapshot did not produce a full tree and commit");
    }
    return Object.freeze({ tree, commit });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** A lockfile reference to a registry version: `1.2.3(peers)` or an alias's `name@1.2.3(peers)`. */
function registryVersion(ref) {
  const bare = ref.replace(/\(.*$/su, "");
  return /^(?:@?[^@/]+(?:\/[^@]+)?@)?\d/u.test(bare) ? bare : undefined;
}

/**
 * For each `name@version` in the root lock, the version each dependency resolved to (peers
 * included). Peer contexts merge; a dependency that resolved to different versions has no pin (null),
 * and workspace links are not pins.
 */
export function rootLockPins(rootLock) {
  const pins = {};
  for (const [key, snapshot] of Object.entries(rootLock.snapshots ?? {})) {
    const row = (pins[key.replace(/\(.*$/su, "")] ??= {});
    for (const [name, ref] of Object.entries({
      ...snapshot.dependencies,
      ...snapshot.optionalDependencies,
    })) {
      const version = registryVersion(ref);
      if (version !== undefined)
        row[name] = row[name] === undefined || row[name] === version ? version : null;
    }
  }
  return pins;
}

/**
 * pnpm `readPackage` hook source: each pinned package's dependencies, optional dependencies and
 * required peers take the root lock's version, so resolution reuses root's choices while peers
 * resolve in the installing project's own context. Optional peers stay unpinned and uninstalled.
 */
export function rootPinnedHookSource(pins) {
  return `const pins = ${JSON.stringify(pins)};
function pin(range, version) {
  const alias = /^@?[^@/]+(?:\\/[^@]+)?@/u.test(version);
  return alias !== range.startsWith("npm:") ? range : alias ? "npm:" + version : version;
}
module.exports = { hooks: { readPackage(pkg) {
  const row = pins[pkg.name + "@" + pkg.version];
  if (row === undefined) return pkg;
  for (const field of ["dependencies", "optionalDependencies"]) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (typeof row[name] === "string") pkg[field][name] = pin(range, row[name]);
    }
  }
  for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
    if (pkg.peerDependenciesMeta?.[name]?.optional !== true && typeof row[name] === "string") {
      pkg.peerDependencies[name] = pin(range, row[name]);
    }
  }
  return pkg;
} } };
`;
}

/**
 * The generated lock with root's own entry for every package and no hook checksum, so a frozen
 * install needs no hook. A package the root lock lacks refuses; local `file:` entries stay.
 */
export function adoptRootLockEntries(lock, rootLock) {
  const absent = [];
  for (const key of Object.keys(lock.packages ?? {})) {
    if (key.includes("@file:")) continue;
    const entry = rootLock.packages?.[key];
    if (entry === undefined) absent.push(key);
    else lock.packages[key] = entry;
  }
  if (absent.length > 0) {
    throw new TypeError(
      `browser payload installs packages the root lockfile lacks: ${absent.join(", ")}. ` +
        "Declare them in the workspace so the root lockfile pins them",
    );
  }
  const { pnpmfileChecksum: _checksum, ...adopted } = lock;
  return adopted;
}

/** Resolve and write the release root's pnpm lock from the root lock (see `rootPinnedHookSource`). */
async function writeRootPinnedLock(directory, rootLock, pins) {
  const hook = join(directory, ".pnpmfile.cjs");
  await writeFile(hook, rootPinnedHookSource(pins));
  try {
    await run(PNPM_BIN, ["install", "--lockfile-only", "--ignore-scripts", "--prefer-offline"], {
      cwd: directory,
    });
  } finally {
    await rm(hook, { force: true });
  }
  const path = join(directory, "pnpm-lock.yaml");
  const lock = Buffer.from(
    stringifyYaml(adoptRootLockEntries(parseYaml(await readFile(path, "utf8")), rootLock), {
      lineWidth: 0,
    }),
  );
  await writeFile(path, lock);
  return lock;
}

/** The root lock's registry versions, by package name. */
function rootLockVersions(rootLock) {
  const versions = new Map();
  for (const key of Object.keys(rootLock.packages ?? {})) {
    const at = key.indexOf("@", 1);
    const version = key.slice(at + 1);
    if (at < 0 || !/^\d/u.test(version)) continue;
    const name = key.slice(0, at);
    versions.set(name, [...(versions.get(name) ?? []), version]);
  }
  return versions;
}

/** Merges rule `value` into `overrides[key]`; members already there win. */
function mergeOverride(overrides, key, value) {
  const prior = overrides[key];
  if (prior === undefined) overrides[key] = value;
  else if (typeof value === "object") {
    const merged = typeof prior === "string" ? { ".": prior } : prior;
    for (const [child, rule] of Object.entries(value))
      if (merged[child] === undefined) merged[child] = rule;
    overrides[key] = merged;
  }
}

/**
 * The starter's npm `overrides` with the root lock's resolution (the npm form of
 * `rootPinnedHookSource`). npm matches a `name@version` key only against an edge range that
 * `semver.intersects` it, which is false for a caret range and a prerelease key, so every rule is
 * keyed by bare name. A name the root lock holds at one version gets a top-level rule; a name it
 * holds at several is pinned inside each parent's rule, nested as deep as such names chain. The
 * template's own rules come first and win.
 */
export function rootPinnedOverrides(overrides, rootLock, pins = rootLockPins(rootLock)) {
  const next = structuredClone(overrides ?? {});
  const versions = rootLockVersions(rootLock);
  const single = (name) => versions.get(name)?.length === 1;
  const rule = (name, version, seen) => {
    const children = {};
    for (const [dependency, pinned] of Object.entries(pins[`${name}@${version}`] ?? {})) {
      if (
        typeof pinned !== "string" ||
        !/^\d/u.test(pinned) ||
        single(dependency) ||
        !versions.has(dependency) ||
        seen.has(dependency)
      )
        continue;
      children[dependency] = rule(dependency, pinned, new Set([...seen, dependency]));
    }
    return Object.keys(children).length === 0 ? version : { ".": version, ...children };
  };
  for (const [name, list] of versions) {
    if (list.length === 1) mergeOverride(next, name, rule(name, list[0], new Set([name])));
  }
  return next;
}

/**
 * Refuses an npm starter lock that strays from the root lock: an instance the root lock lacks or
 * records with another integrity, or a dependency that resolves (by Node lookup from the instance)
 * to another version than the root lock gave that parent. The local `karst` archive is exempt.
 */
export function assertRootPinnedNpmLock(lock, rootLock, pins = rootLockPins(rootLock)) {
  const packages = lock.packages ?? {};
  const problems = [];
  const nameAt = (location) =>
    packages[location]?.name ??
    location.slice(location.lastIndexOf("node_modules/") + "node_modules/".length);
  const lookup = (from, name) => {
    for (
      let base = from;
      ;
      base = base.includes("/node_modules/")
        ? base.slice(0, base.lastIndexOf("/node_modules/"))
        : ""
    ) {
      const location = base === "" ? `node_modules/${name}` : `${base}/node_modules/${name}`;
      if (packages[location] !== undefined) return packages[location];
      if (base === "") return undefined;
    }
  };
  for (const [location, row] of Object.entries(packages)) {
    if (location === "" || row.link === true || String(row.resolved ?? "").startsWith("file:"))
      continue;
    const key = `${nameAt(location)}@${row.version}`;
    const root = rootLock.packages?.[key];
    if (root === undefined) {
      problems.push(`${location}: ${key} is not in the root lockfile`);
      continue;
    }
    if (root.resolution?.integrity !== row.integrity)
      problems.push(`${location}: ${key} has another integrity`);
    for (const [name, version] of Object.entries(pins[key] ?? {})) {
      if (typeof version !== "string" || !/^\d/u.test(version)) continue;
      const declared =
        row.dependencies?.[name] ??
        row.optionalDependencies?.[name] ??
        row.peerDependencies?.[name];
      if (declared === undefined) continue;
      const target = lookup(location, name);
      if (target === undefined) {
        if (
          row.optionalDependencies?.[name] === undefined &&
          row.peerDependenciesMeta?.[name]?.optional !== true
        ) {
          problems.push(`${location}: ${name} does not resolve`);
        }
      } else if (target.version !== version) {
        problems.push(
          `${location}: ${name} resolves to ${target.version}, the root lockfile to ${version}`,
        );
      }
    }
  }
  if (problems.length > 0) {
    throw new TypeError(
      `browser starter lock differs from the root lockfile:\n${problems.slice(0, 20).join("\n")}`,
    );
  }
}

/**
 * Resolve the starter's `package-lock.json` from the root lock (`rootPinnedOverrides`), then
 * install it with lifecycle scripts off. Returns the lock bytes.
 */
async function installRootPinnedStarter(directory, rootLock, pins) {
  const manifestPath = join(directory, "package.json");
  const shipped = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(shipped);
  const template = manifest.overrides;
  const lockPath = join(directory, "package-lock.json");
  const resolveLock = async (overrides) => {
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, overrides }, null, 2)}\n`);
    await rm(lockPath, { force: true });
    await run(
      "npm",
      [
        "install",
        "--package-lock-only",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--prefer-offline",
      ],
      { cwd: directory },
    );
    return JSON.parse(await readFile(lockPath, "utf8"));
  };
  const lock = await resolveLock(rootPinnedOverrides(template, rootLock, pins));
  assertRootPinnedNpmLock(lock, rootLock, pins);
  // The pins only steer resolution. The starter ships its template's manifest, so an added
  // package resolves its own ranges and eject's `npm install` sees no Karst-only rules; `npm ci`
  // under that manifest proves the lock installs as shipped.
  await writeFile(manifestPath, shipped);
  await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], {
    cwd: directory,
  });
  // The release-owned patch applier, which an npm project runs as its `postinstall`.
  await run(process.execPath, [manifest.scripts.postinstall.replace(/^node /u, "")], {
    cwd: directory,
  });
  return readFile(lockPath);
}

/** The tools whose versions shape payload bytes: Node, npm (`npm pack`) and pnpm (installs). */
export async function browserPayloadToolchain() {
  const [npm, pnpm] = await Promise.all([run("npm", ["--version"]), run(PNPM_BIN, ["--version"])]);
  return Object.freeze({ node: process.version, npm: npm.stdout.trim(), pnpm: pnpm.stdout.trim() });
}

export function browserPayloadLockHash(release, starter) {
  return sha256(
    Buffer.concat([
      Buffer.from("release/pnpm-lock.yaml\0"),
      release,
      Buffer.from("\0starter/package-lock.json\0"),
      starter,
    ]),
  );
}

/** Browser-only install policy for the Pi closure and its hoisted PGlite optional import. */
export function browserPayloadPnpmBuildPolicy(policy) {
  const anchor = "allowBuilds:\n";
  const extension =
    "packageExtensions:\n  '@electric-sql/pglite@0.5.13':\n" +
    "    optionalDependencies:\n      ws: 8.22.0\n";
  const original = policy.replace(extension, "");
  const genai = policy.match(/^  '@google\/genai':.*$/gmu) ?? [];
  const protobuf = policy.match(/^  protobufjs:.*$/gmu) ?? [];
  if (
    policy.split(anchor).length !== 2 ||
    /^packageExtensions:/mu.test(original) ||
    genai.length > 1 ||
    genai.some((row) => row !== "  '@google/genai': false") ||
    protobuf.length > 1 ||
    protobuf.some((row) => !["  protobufjs: true", "  protobufjs: false"].includes(row))
  ) {
    throw new TypeError("browser starter pnpm build policy has changed shape");
  }
  // GenAI's published runtime needs no install hook. protobufjs's postinstall only prints a
  // version warning, so the shell-free browser image narrows the native approval to false.
  // Pi's closure hoists ws into PGlite's resolution path. Record its actual optional import
  // in the lock so installed authority can bind the edge to the same ws 8.22.0 bytes.
  const narrowed = original
    .replace(/^  '@google\/genai': false\n/gmu, "")
    .replace(/^  protobufjs: (?:true|false)\n/gmu, "");
  return narrowed.replace(
    anchor,
    `${extension}${anchor}  '@google/genai': false\n  protobufjs: false\n`,
  );
}

/**
 * The payload's one TypeScript is the release's patched copy, `dist/typescript/`: the release root's
 * and the starter's installed `karst`, whose `dist/` the image maps onto the release's
 * (`INSTALLED_RELEASE_COPIES`). Refuses any other `typescript/lib/typescript.js` under the two roots,
 * such as an installed `typescript` package, and a copy without `patches/typescript@6.0.3.patch`,
 * whose JSDoc scanner hangs on a name ending in `-` (`/** a-*\/`).
 */
export async function assertOnePatchedTypeScript(releaseRoot, starter) {
  const copies = [
    join(releaseRoot, "dist/typescript/lib/typescript.js"),
    join(starter, "node_modules/karst/dist/typescript/lib/typescript.js"),
  ];
  const found = [];
  for (const root of [releaseRoot, starter]) {
    for (const path of await readdir(root, { recursive: true })) {
      if (/(?:^|\/)typescript\/lib\/typescript\.js$/u.test(path)) found.push(join(root, path));
    }
  }
  const others = found.filter((path) => !copies.includes(path));
  if (others.length > 0)
    throw new TypeError(
      `browser payload holds a TypeScript besides the release's: ${others.join(", ")}`,
    );
  for (const path of copies) {
    if (!(await readFile(path, "utf8")).includes(PATCHED_JSDOC_SCANNER_LOOP))
      throw new TypeError(`${path} lacks patches/typescript@6.0.3.patch`);
  }
}

/** A frozen file-tarball lock can install an older release; reject before packaging it. */
export function assertBrowserPayloadReleaseCommit(
  commit,
  releaseMetadata,
  installedMetadata,
  variant = "browser",
) {
  for (const [owner, metadata] of [
    ["release", releaseMetadata],
    ["installed starter", installedMetadata],
  ]) {
    if (metadata?.commit !== commit || metadata?.variant !== variant) {
      throw new TypeError(`browser payload ${owner} differs from selected commit and variant`);
    }
  }
}

/** Version of an install cache entry's layout; bump it when what an entry holds changes. */
const INSTALL_CACHE_SCHEMA = "karst.browser-payload-installs.v1";

/**
 * The key of the payload's third-party installs: the release root's and the starter's
 * `node_modules` as prebundled and stripped, their locks and the prebundle receipt. They depend
 * only on the root lock, the release manifest less its version, the generated template files, the
 * install and prebundle code, and the toolchain, so an edit to Karst's own source keeps the key.
 */
async function installKey({ checkout, manifest, template, toolchain }) {
  const { version: _version, ...release } = manifest;
  const sources = {};
  for (const path of [
    "pnpm-lock.yaml",
    "packages/browser-runtime/scripts/build-payload.mjs",
    "packages/browser-runtime/scripts/cycle-prebundle.mjs",
    "packages/catalog/src/solid-ecosystem.gen.ts",
  ]) {
    sources[path] = sha256(await readFile(join(checkout, path)));
  }
  return sha256(
    JSON.stringify({ schema: INSTALL_CACHE_SCHEMA, release, template, toolchain, sources }),
  );
}

/**
 * Keep the prepared installs under `key` as the only entry. The starter's `karst` is the release
 * itself, not an install: it is left out, and a layout that nests packages under it is not kept.
 */
async function saveInstalls(directory, key, { releaseRoot, starter, cycle }) {
  if (existsSync(join(starter, "node_modules/karst/node_modules"))) return;
  await mkdir(directory, { recursive: true });
  const partial = await mkdtemp(join(directory, "partial-"));
  try {
    await mkdir(join(partial, "release"));
    await mkdir(join(partial, "starter"));
    await run("cp", ["-a", join(releaseRoot, "node_modules"), join(partial, "release")]);
    await copyFile(join(releaseRoot, "pnpm-lock.yaml"), join(partial, "release/pnpm-lock.yaml"));
    await run("cp", ["-a", join(starter, "node_modules"), join(partial, "starter")]);
    await rm(join(partial, "starter/node_modules/karst"), { recursive: true });
    await copyFile(join(starter, "package-lock.json"), join(partial, "starter/package-lock.json"));
    await writeFile(join(partial, "cycle.json"), JSON.stringify(cycle));
    await rename(partial, join(directory, key));
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
  for (const entry of await readdir(directory)) {
    if (entry !== key) await rm(join(directory, entry), { recursive: true, force: true });
  }
}

/** Give an extracted package npm's modes: the archive's mode plus 0o666 (files) or 0o777 (folders), less the umask. */
async function npmExtractedModes(root) {
  const umask = Number.parseInt((await run("sh", ["-c", "umask"])).stdout.trim(), 8);
  const visit = async (path) => {
    const info = await lstat(path);
    if (info.isSymbolicLink()) return;
    await chmod(path, info.mode | ((info.isDirectory() ? 0o777 : 0o666) & ~umask));
    if (info.isDirectory()) {
      for (const name of await readdir(path)) await visit(join(path, name));
    }
  };
  await visit(root);
}

/**
 * Place a cached entry's installs as `buildBrowserPayload`'s install steps would leave them for this
 * release: npm installs the release archive's files as the starter's `node_modules/karst` and locks
 * its version and integrity. The entry's prebundle checked every package but this release, so its
 * ESM cycles are checked here. Returns the entry's prebundle receipt.
 */
async function restoreInstalls(entry, { releaseRoot, starter, archive, version, integrity, scan }) {
  await run("cp", ["-a", join(entry, "release/node_modules"), releaseRoot]);
  await copyFile(join(entry, "release/pnpm-lock.yaml"), join(releaseRoot, "pnpm-lock.yaml"));
  await run("cp", ["-a", join(entry, "starter/node_modules"), starter]);
  const karst = join(starter, "node_modules/karst");
  await mkdir(karst);
  await run("tar", ["-xzf", archive, "-C", karst, "--strip-components=1"]);
  await npmExtractedModes(karst);
  const lock = JSON.parse(await readFile(join(entry, "starter/package-lock.json"), "utf8"));
  const row = lock.packages?.["node_modules/karst"];
  if (row?.resolved !== "file:.karst-release/karst.tgz") {
    throw new TypeError("cached browser starter lock has no release row");
  }
  row.version = version;
  row.integrity = integrity;
  await writeFile(join(starter, "package-lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
  const cycles = await scan(join(starter, "node_modules"), ["karst"]);
  if (cycles.length > 0) {
    throw new TypeError(`browser image has unbundled ESM cycles: ${JSON.stringify(cycles)}`);
  }
  return JSON.parse(await readFile(join(entry, "cycle.json"), "utf8"));
}

/**
 * The output archive contains image-relative karst/ and starter/ trees. Their dependency locks
 * are resolved here from the selected checkout's root lockfile: the release root's pnpm lock
 * (`writeRootPinnedLock`) and the starter's `package-lock.json` (`installRootPinnedStarter`).
 * `releaseBuildCache` reuses the selected release assembly's build units; `installCache` reuses
 * the third-party installs and their prebundling (`installKey`).
 */
export async function buildBrowserPayload({ commit, output, releaseBuildCache, installCache }) {
  const variant = "browser";
  if (typeof output !== "string" || !output.endsWith(".tar")) {
    throw new TypeError("browser payload output must be a .tar path");
  }
  const destination = resolve(output);
  const temporary = await mkdtemp(join(tmpdir(), "karst-browser-payload-"));
  let completed = false;
  try {
    const checkout = join(temporary, "checkout");
    const selected = await prepareSelectedCommitCheckout({
      repository: REPOSITORY,
      checkout,
      commit,
      install: async (selectedCheckout) => {
        await run(
          PNPM_BIN,
          ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"],
          { cwd: selectedCheckout },
        );
      },
    });
    const assembly = await import(
      pathToFileURL(join(checkout, "packages/karst/scripts/assemble-release.mjs")).href
    );
    const { prepareBrowserStarterModules, reachableEsmCycles } = await import(
      pathToFileURL(join(checkout, "packages/browser-runtime/scripts/cycle-prebundle.mjs")).href
    );
    const releaseRoot = join(temporary, "release");
    const toolchain = await browserPayloadToolchain();
    const release = await assembly.assembleRelease({
      staging: releaseRoot,
      commit: selected,
      variant,
      ...(releaseBuildCache === undefined
        ? {}
        : {
            buildCache: { directory: releaseBuildCache, toolchain },
          }),
    });
    const packed = join(temporary, "packed");
    await mkdir(packed);
    const pack = parsePackReceipt(
      (await run("npm", ["pack", releaseRoot, "--json", "--pack-destination", packed])).stdout,
    );
    const archive = join(packed, pack.filename);
    const releaseArchiveBytes = await readFile(archive);
    if (sha512Integrity(releaseArchiveBytes) !== pack.integrity) {
      throw new TypeError("browser release archive differs from npm pack receipt");
    }
    const metadata = JSON.parse(await readFile(join(releaseRoot, "release-metadata.json"), "utf8"));
    const allowScripts = metadata.lifecycleScripts?.bootstrap;
    if (!Array.isArray(allowScripts) || !allowScripts.every((name) => typeof name === "string")) {
      throw new TypeError("browser release has no bootstrap lifecycle policy");
    }
    // The starter installs the closure the release's library partition was compiled from.
    const closurePins = metadata.libraryPartition?.pins;
    if (!Array.isArray(closurePins))
      throw new TypeError("browser release has no library partition pins");
    const starter = join(temporary, "starter");
    const [npmVersion, pnpmVersion] = await Promise.all([
      run("npm", ["--version"]),
      run(PNPM_BIN, ["--version"]),
    ]).then((versions) => versions.map(({ stdout }) => stdout.trim()));
    // The karstbox project is history-sourced: the `--no-native-filesystem`
    // template with no starter, so no src/, public/ or opening, and a configuration with no routing.
    // The supervisor writes the selected starter bundle's configuration (this one with the starter's
    // routing), opening and history over it on every start. It uses `package-lock.json`; the
    // release root keeps pnpm's policy files.
    const templateSource =
      `import { embeddedTemplate, packageManagerPolicy } from ` +
      `${JSON.stringify(join(checkout, "packages/cli/src/create-templates.ts"))};\n` +
      `process.stdout.write(JSON.stringify({ starter: embeddedTemplate("starter", ` +
      `"file:.karst-release/karst.tgz", "npm", ${JSON.stringify(npmVersion)}, ` +
      `undefined, ${JSON.stringify(allowScripts)}, false, null, ${JSON.stringify(closurePins)}).files, ` +
      `release: packageManagerPolicy("pnpm", undefined, ${JSON.stringify(allowScripts)}, ${JSON.stringify(closurePins)}) }));`;
    const template = JSON.parse(
      (
        await run(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", templateSource],
          { cwd: checkout },
        )
      ).stdout,
    );
    const writeTemplate = async (root, files) => {
      for (const file of files) {
        if (
          file.path.startsWith("/") ||
          file.path.split("/").some((part) => part === "" || part === "." || part === "..")
        ) {
          throw new TypeError("browser starter template file is invalid");
        }
        const target = join(root, file.path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(
          target,
          file.path === "pnpm-workspace.yaml"
            ? browserPayloadPnpmBuildPolicy(file.content)
            : file.content,
        );
      }
    };
    await mkdir(starter);
    await writeTemplate(starter, template.starter);
    await mkdir(join(starter, ".karst-release"));
    await copyFile(archive, join(starter, ".karst-release/karst.tgz"));
    // The release's own installed imports and the starter use one pinned release patch policy.
    await writeTemplate(releaseRoot, template.release);
    const manifest = JSON.parse(await readFile(join(releaseRoot, "package.json"), "utf8"));
    const key =
      installCache === undefined
        ? undefined
        : await installKey({ checkout, manifest, template, toolchain });
    let cycle;
    if (key !== undefined && existsSync(join(installCache, key))) {
      cycle = await restoreInstalls(join(installCache, key), {
        releaseRoot,
        starter,
        archive,
        version: manifest.version,
        integrity: pack.integrity,
        scan: reachableEsmCycles,
      });
    } else {
      const rootLock = parseYaml(await readFile(join(checkout, "pnpm-lock.yaml"), "utf8"));
      const pins = rootLockPins(rootLock);
      await writeRootPinnedLock(releaseRoot, rootLock, pins);
      await installRootPinnedStarter(starter, rootLock, pins);
      await run(
        PNPM_BIN,
        [
          "install",
          "--config.node-linker=hoisted",
          "--frozen-lockfile",
          "--dir",
          releaseRoot,
          "--prod",
          "--ignore-scripts",
        ],
        { cwd: temporary },
      );
      cycle = Object.freeze({
        release: await prepareBrowserStarterModules(join(releaseRoot, "node_modules"), {
          requireSignals: false,
        }),
        // The starter takes the release's rebuilt Pi bundle, so the packs store one copy.
        starter: await prepareBrowserStarterModules(join(starter, "node_modules"), {
          piBundleFrom: join(releaseRoot, "node_modules"),
        }),
      });
      // .bin is a symlink-only npm command facade. The service process invokes /runtime/karst directly.
      await removeBinFacades(join(starter, "node_modules"));
      await removeBinFacades(join(releaseRoot, "node_modules"));
      // npm's hidden lockfile describes the build host's tree; the Karst installer keeps its own record.
      await rm(join(starter, "node_modules/.package-lock.json"), { force: true });
      await stripPnpmHostMetadata(join(releaseRoot, "node_modules"));
      if (key !== undefined) await saveInstalls(installCache, key, { releaseRoot, starter, cycle });
    }
    await assertOnePatchedTypeScript(releaseRoot, starter);
    const selectedLockHash = browserPayloadLockHash(
      await readFile(join(releaseRoot, "pnpm-lock.yaml")),
      await readFile(join(starter, "package-lock.json")),
    );
    assertBrowserPayloadReleaseCommit(
      selected,
      metadata,
      JSON.parse(await readFile(join(starter, "node_modules/karst/release-metadata.json"), "utf8")),
      variant,
    );
    // `.karst/` starts empty: install leaves state there, and the starter bundle supplies the rest.
    await rm(join(starter, ".karst"), { recursive: true, force: true });
    await mkdir(join(starter, ".karst"));
    const payload = join(temporary, "payload");
    await mkdir(payload);
    // Moved, not copied: nothing reads the release or starter tree after this point.
    await rename(releaseRoot, join(payload, "karst"));
    await rename(starter, join(payload, "starter"));
    const stagedMetadata = JSON.parse(
      await readFile(join(payload, "karst", "release-metadata.json"), "utf8"),
    );
    if (stagedMetadata.commit !== selected || stagedMetadata.variant !== variant) {
      throw new TypeError(
        "browser payload release metadata differs from selected commit and variant",
      );
    }
    await mkdir(dirname(destination), { recursive: true });
    await run("tar", [
      "--sort=name",
      "--mtime=@0",
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "-cf",
      destination,
      "-C",
      payload,
      "karst",
      "starter",
    ]);
    const receipt = Object.freeze({
      schema: "karst.browser-payload.v1",
      commit: selected,
      variant,
      archive: basename(destination),
      sha256: sha256(await readFile(destination)),
      releaseResultDigest: release.resultDigest,
      releaseIntegrity: pack.integrity,
      lockHash: selectedLockHash,
      node: process.version,
      npm: (await run("npm", ["--version"])).stdout.trim(),
      pnpm: pnpmVersion,
      cycle,
    });
    await writeFile(`${destination}.json`, `${JSON.stringify(receipt, null, 2)}\n`);
    completed = true;
    return receipt;
  } finally {
    if (!completed && process.env.KARST_KEEP_BROWSER_PAYLOAD_FAILURE === "1") {
      process.stderr.write(`browser payload scratch retained at ${temporary}\n`);
    } else {
      await rm(temporary, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== "--commit" || args[2] !== "--output") {
    process.stderr.write(
      "usage: build-payload.mjs --commit <full-commit> --output <archive.tar>\n",
    );
    process.exitCode = 2;
  } else {
    buildBrowserPayload({ commit: args[1], output: args[3] }).then(
      (receipt) => process.stdout.write(`${JSON.stringify(receipt)}\n`),
      (error) => {
        process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
        process.exitCode = 1;
      },
    );
  }
}
