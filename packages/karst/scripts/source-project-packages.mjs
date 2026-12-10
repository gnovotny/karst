#!/usr/bin/env node
/**
 * Source mode's project packages. A project whose starter has its own packages (a `package.json`)
 * is its own dependency root: its `package.json` and `package-lock.json` hold only those packages,
 * installed in its `node_modules`. The source runtime's authority (`prepare-source-runtime.mjs`)
 * supplies `karst` and the release packages: each start links them into the project's
 * `node_modules`, and the dependency read joins the authority's lock rows to the project's
 * (`readProjectDependencies` `sourceRuntimeLock`). A project without a `package.json` runs on the
 * authority alone.
 *
 * The install (`installSourceProjectPackages`) needs tsx: it loads the Karst installer from source.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Package names directly under a `node_modules` directory, scoped names expanded. */
function packageNames(modules) {
  const names = [];
  for (const entry of readdirSync(modules, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@") && entry.isDirectory()) {
      for (const scoped of readdirSync(join(modules, entry.name)))
        if (!scoped.startsWith(".")) names.push(`${entry.name}/${scoped}`);
    } else names.push(entry.name);
  }
  return names;
}

/** The command that installs a source project's lock, runnable from any directory. */
function installCommand(projectRoot) {
  return `node --import ${import.meta.resolve("tsx/esm")} ${fileURLToPath(import.meta.url)} ${projectRoot}`;
}

/** `karst` and the release packages: the source runtime serves the one copy of each. */
async function runtimePackageNames() {
  const { RELEASE_DIRECT_PACKAGES } =
    await import("../../project-service/src/release-direct-packages.ts");
  return new Set(["karst", ...Object.keys(RELEASE_DIRECT_PACKAGES)]);
}

/** The lock locations of `karst` or a release package in a `package-lock.json` `packages` map. */
function runtimePackageRows(packages, runtimeNames) {
  return Object.keys(packages ?? {}).filter(
    (location) =>
      location !== "" &&
      runtimeNames.has(location.slice(location.lastIndexOf("node_modules/") + 13)),
  );
}

/** Whether `link` is a link this module made: one into a source runtime's authority. */
function runtimeLink(link, name) {
  const held = lstatSync(link, { throwIfNoEntry: false });
  return (
    held?.isSymbolicLink() === true &&
    readlinkSync(link).endsWith(`/authority/node_modules/${name}`)
  );
}

/**
 * Link the authority's packages into a source project with its own packages, once its start holds
 * the project's mutation lease (`NodeProjectServiceDependencies.sourceRuntime`). Refuses KST_DEPENDENCY_NOT_INSTALLED
 * first (it loads the project service's modules from source): `release-package` when the project's lock records `karst` or a release package or its
 * `node_modules` holds its own entry at such a name, since a second copy would shadow the
 * runtime's; `not-installed` when a lock row that is not optional is absent or installed at another
 * version. Then each of the authority's top-level packages is a link at the same name, unless the
 * project installed that name itself; links to an earlier runtime are re-pointed, and this
 * module's links for a name the authority no longer holds are removed. Resolves false, changing
 * nothing, for a project without a `package.json`.
 */
export async function linkSourceRuntimePackages(projectRoot, authorityRoot) {
  if (!existsSync(join(projectRoot, "package.json"))) return false;
  const [{ sourceProjectPackagesRefused }, runtimeNames] = await Promise.all([
    import("../../project-service/src/diagnostics.ts"),
    runtimePackageNames(),
  ]);
  const modules = join(projectRoot, "node_modules");
  const lockPath = join(projectRoot, "package-lock.json");
  const own =
    (existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")).packages : {}) ?? {};
  const shadowing = [
    ...runtimePackageRows(own, runtimeNames),
    ...[...runtimeNames]
      .map((name) => `node_modules/${name}`)
      .filter(
        (location) =>
          !Object.hasOwn(own, location) &&
          lstatSync(join(projectRoot, location), { throwIfNoEntry: false }) !== undefined &&
          !runtimeLink(join(projectRoot, location), location.slice(13)),
      ),
  ];
  if (shadowing.length > 0)
    throw sourceProjectPackagesRefused("release-package", shadowing, installCommand(projectRoot));
  const unmatched = [];
  for (const [location, row] of Object.entries(own)) {
    if (location === "" || row.optional === true) continue;
    let installed;
    try {
      installed = JSON.parse(
        readFileSync(join(projectRoot, location, "package.json"), "utf8"),
      ).version;
    } catch {
      unmatched.push(location);
      continue;
    }
    if (installed !== row.version)
      unmatched.push(`${location} (installed ${installed}, locked ${row.version})`);
  }
  if (unmatched.length > 0)
    throw sourceProjectPackagesRefused("not-installed", unmatched, installCommand(projectRoot));
  const authority = join(authorityRoot, "node_modules");
  const names = new Set(packageNames(authority));
  mkdirSync(modules, { recursive: true });
  for (const name of names) {
    const link = join(modules, name);
    const target = join(authority, name);
    const held = lstatSync(link, { throwIfNoEntry: false });
    // The project's own entry wins; an unchanged link stays.
    if (held !== undefined && (!runtimeLink(link, name) || readlinkSync(link) === target)) continue;
    if (name.includes("/"))
      mkdirSync(join(modules, name.slice(0, name.indexOf("/"))), { recursive: true });
    const temporary = `${link}.karst-link-${process.pid}`;
    rmSync(temporary, { force: true });
    symlinkSync(target, temporary, "dir");
    renameSync(temporary, link);
  }
  for (const name of packageNames(modules)) {
    if (!names.has(name) && runtimeLink(join(modules, name), name)) rmSync(join(modules, name));
  }
  return true;
}

/**
 * Install a source project's own packages. Without a `package-lock.json` they are resolved from
 * `package.json` first: the Karst installer resolves them as the browser runtime does, a peer on a
 * release package taking the release's version (KST_PEER_EXCLUDES_RELEASE_VERSION), then the release packages and what only
 * they reach leave the lock, since the runtime's copies serve them; a release package another edge
 * reaches at a version other than the release's refuses. With a lock (a copied project), that lock
 * is installed as it is, unless it records `karst` or a release package (KST_DEPENDENCY_NOT_INSTALLED
 * `release-package`). Returns the resolution's warnings. `fetch` replaces the registry access.
 */
export async function installSourceProjectPackages(projectRoot, { fetch } = {}) {
  const [installer, { diskFileStore }] = await Promise.all([
    import("../../dependencies/src/installer.ts"),
    import("../../dependencies/src/files-node.ts"),
  ]);
  const registry = fetch === undefined ? {} : { fetch };
  const lockPath = join(projectRoot, "package-lock.json");
  const resolved = existsSync(lockPath)
    ? { lockfile: readFileSync(lockPath), warnings: [] }
    : await resolveSourceProjectLock(projectRoot, installer, registry);
  const shadowing = runtimePackageRows(
    JSON.parse(new TextDecoder().decode(resolved.lockfile)).packages,
    await runtimePackageNames(),
  );
  if (shadowing.length > 0) {
    const { sourceProjectPackagesRefused } =
      await import("../../project-service/src/diagnostics.ts");
    throw sourceProjectPackagesRefused("release-package", shadowing, installCommand(projectRoot));
  }
  await installer.installFrozen({
    ...registry,
    root: projectRoot,
    files: diskFileStore(),
    lockfile: resolved.lockfile,
    previous: null,
    host: { os: process.platform, cpu: process.arch },
  });
  return resolved.warnings;
}

async function resolveSourceProjectLock(projectRoot, installer, registry) {
  const [{ parseLockfile }, { RELEASE_DIRECT_PACKAGES }] = await Promise.all([
    import("../../dependencies/src/lockfile.ts"),
    import("../../project-service/src/release-direct-packages.ts"),
  ]);
  const resolved = await installer.resolveLockfile({
    ...registry,
    manifest: readFileSync(join(projectRoot, "package.json")),
    lockfile: null,
    release: { packages: RELEASE_DIRECT_PACKAGES, pins: [], patches: [], extensions: [] },
  });
  const model = parseLockfile({ "package-lock.json": resolved.lockfile });
  for (const instance of model.instances.values()) {
    const release = RELEASE_DIRECT_PACKAGES[instance.name];
    if (release !== undefined && instance.version !== release) {
      throw new Error(
        `source project ${projectRoot}: ${instance.key} is ${instance.name}@${instance.version}, ` +
          `not the runtime's ${release}`,
      );
    }
  }
  const kept = new Set();
  for (const pending = Object.values(model.root); pending.length > 0;) {
    const instance = model.instances.get(pending.pop());
    if (instance === undefined || kept.has(instance.key)) continue;
    if (Object.hasOwn(RELEASE_DIRECT_PACKAGES, instance.name)) continue;
    kept.add(instance.key);
    pending.push(...Object.values(instance.dependencies));
  }
  const lock = JSON.parse(new TextDecoder().decode(resolved.lockfile));
  lock.packages = Object.fromEntries(
    Object.entries(lock.packages).filter(([location]) => location === "" || kept.has(location)),
  );
  const lockfile = new TextEncoder().encode(`${JSON.stringify(lock, null, 2)}\n`);
  await writeFile(join(projectRoot, "package-lock.json"), lockfile);
  return { lockfile, warnings: resolved.warnings };
}

if (
  process.argv[1] !== undefined &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const warnings = await installSourceProjectPackages(resolve(process.argv[2] ?? "."));
  for (const warning of warnings)
    process.stderr.write(`${warning.code} ${JSON.stringify(warning.params)}\n`);
}
