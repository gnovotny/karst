import { existsSync, readdirSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import { isProjectBoundaryDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  acquireProjectMutationLease,
  nodeProjectRootFileSystem,
  requireProjectSourceMode,
  validateProjectRoot,
  warmProjectReleaseCompileCache,
} from "@karst/project-service";
import { openFileAcceptedProjectHistory } from "@karst/authoring/project-session";
import { sha512Integrity } from "@karst/crypto";
import { parseLockfile } from "@karst/dependencies/lockfile";
import { karstArchiveIntegrityOf } from "@karst/project-service/project-dependencies";
import { readmitProjectUnderInstalledRelease } from "@karst/project-service/project-upgrade";
import { recordInstalledDependencyFiles } from "@karst/project-service";
import {
  defaultReleaseInputs,
  discoverLocalRelease,
  FROZEN_LOCKFILE_CHECK,
  nodeProcessRunner,
  probePackageManager,
  sanitizeInstallEnvironment,
  type CreateIo,
  type LocalReleaseArchive,
  type PackageManagerName,
  type ProcessRunner,
  closurePinsOf,
} from "./create.js";
import {
  npmApplierPatchPaths,
  releasePatchFiles,
  replaceNpmClosurePins,
  replacePnpmClosurePins,
  replacePnpmReleasePatches,
  starterDependencies,
  type ReleaseClosurePin,
  type ReleasePatch,
} from "./create-templates.js";
import {
  npmPublishTime,
  npmConfiguredBound,
  releaseResolutionEnvironment,
} from "./release-resolution.js";

export const UPGRADE_USAGE = "usage: karst upgrade [project-directory]";

export interface UpgradeDependencies {
  readonly cwd: string;
  readonly releaseVersion: string;
  /** The release's library partition closure pins, which replace the installed release's. */
  readonly closurePins: readonly ReleaseClosurePin[];
  /** The release's resolution cutoff (`release-resolution.ts`); a source checkout has none. */
  readonly resolutionCutoff: string | undefined;
  /**
   * The direct release packages `karst create` declares besides `karst`, at this release's
   * versions (`releaseDirectDependencies`). Upgrade declares each one the manifest lacks.
   */
  readonly directReleasePackages: Readonly<Record<string, string>>;
  /** The release patches (`RELEASE_PATCHES`), which replace the installed release's. */
  readonly releasePatches: readonly ReleasePatch[];
  readonly localRelease?: LocalReleaseArchive | undefined;
  readonly processRunner: ProcessRunner;
  readonly warmReleaseCompileCache: (root: string) => Promise<void>;
  readonly readmit: typeof readmitProjectUnderInstalledRelease;
  readonly io: CreateIo;
}

type UpgradeReason =
  | "release-unavailable"
  | "installation-invalid"
  | "install-failed"
  | "admission-failed";

export class ProjectUpgradeError extends Error {
  readonly code = "KST_PROJECT_UPGRADE_FAILED";
  readonly fault = "user";
  readonly repair: {
    readonly id: "retry-project-upgrade";
    readonly params: {
      readonly path: string;
      readonly reason: UpgradeReason;
      readonly backup?: string;
    };
  };

  constructor(path: string, reason: UpgradeReason, detail: string, backup?: string) {
    super(`KST_PROJECT_UPGRADE_FAILED: ${detail}`);
    this.repair = {
      id: "retry-project-upgrade",
      params: { path, reason, ...(backup === undefined ? {} : { backup }) },
    };
  }
}

class ProjectUpgradeHistoricalModeError extends Error {
  readonly code = "KST_HISTORY_STATE_CONFLICT";
  readonly fault = "user";
  readonly repair = { id: "resolve-history-state", params: { reason: "historical-mode" } } as const;
  constructor() {
    super("KST_HISTORY_STATE_CONFLICT: Return to latest before upgrading project source.");
  }
}

async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function realDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error(`${path} must be a real directory`);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * An npm lockfile's text without its `karst` entry, so `npm update karst` resolves `karst` from
 * the release archive. With the entry, npm keeps a locked build whose version orders above the
 * archive's (a dev version orders by its commit hash) and installs it from its cache. pnpm locks
 * the archive by its path and rereads it, so its lockfile stays.
 */
function withoutNpmKarstEntry(text: string): string {
  const lock: unknown = JSON.parse(text);
  if (
    !record(lock) ||
    !record(lock.packages) ||
    !Object.hasOwn(lock.packages, "node_modules/karst")
  )
    return text;
  const { "node_modules/karst": _locked, ...packages } = lock.packages;
  return `${JSON.stringify({ ...lock, packages }, null, 2)}\n`;
}

/** What `karst create` declares at the running release besides `karst` itself. */
export function releaseDirectDependencies(): Readonly<Record<string, string>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(starterDependencies("")).filter(([name]) => name !== "karst"),
    ),
  );
}

const MANIFEST_GROUPS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/** The dependency group of `manifest` that declares `name`, if any. */
function declaringGroup(
  manifest: Record<string, unknown>,
  name: string,
): (typeof MANIFEST_GROUPS)[number] | undefined {
  return MANIFEST_GROUPS.find((group) => {
    const declared = manifest[group];
    return record(declared) && Object.hasOwn(declared, name);
  });
}

/**
 * The direct release packages the manifest lacks or declares at another specifier, at the
 * release's versions: the release check refuses a lock that holds a release package at another
 * version, and a project created before the release added a package lacks it.
 */
function releasePackageChanges(
  manifest: Record<string, unknown>,
  release: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(release)
      .filter(([name, version]) => {
        const group = declaringGroup(manifest, name);
        return (
          group === undefined || (manifest[group] as Record<string, unknown>)[name] !== version
        );
      })
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}

/** `manifest` with each changed release package at its version, in the group that declares it. */
function declareReleasePackages(
  manifest: Record<string, unknown>,
  changes: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const next = { ...manifest };
  for (const [name, version] of Object.entries(changes)) {
    const group = declaringGroup(next, name) ?? "dependencies";
    next[group] = { ...(next[group] as Record<string, unknown>), [name]: version };
  }
  return next;
}

/**
 * npm overrides with each release package's rule at the release version: `karst create` holds
 * `@solidjs/signals` at the version it declares, and npm refuses an override that holds a direct
 * dependency at another spec. Key order stays.
 */
function holdNpmReleaseOverrides(
  overrides: Readonly<Record<string, unknown>>,
  release: Readonly<Record<string, string>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(overrides).map(([key, value]) => [
      key,
      typeof value === "string" && Object.hasOwn(release, key) ? release[key] : value,
    ]),
  );
}

/**
 * `pnpm-workspace.yaml` with each override whose target is a release package at the release
 * version (`solid-js>@solidjs/signals`, as `karst create` writes it).
 */
function holdPnpmReleaseOverrides(
  workspace: string,
  release: Readonly<Record<string, string>>,
): string {
  let inOverrides = false;
  return workspace
    .split("\n")
    .map((line) => {
      if (!line.startsWith("  ")) {
        inOverrides = line === "overrides:";
        return line;
      }
      const rule = inOverrides ? /^ {2}('?)([^'\s]+)\1: (\S+)$/u.exec(line) : null;
      if (rule === null) return line;
      const [, quote, key] = rule as unknown as [string, string, string];
      const target = key.slice(key.lastIndexOf(">") + 1).replace(/(?<=.)@[^@/]*$/u, "");
      return Object.hasOwn(release, target) ? `  ${quote}${key}${quote}: ${release[target]}` : line;
    })
    .join("\n");
}

/** A project patch path upgrade may replace or remove: a relative path under `patches/`. */
function releasePatchPath(path: string): boolean {
  const parts = path.split("/");
  return (
    parts.length > 1 &&
    parts[0] === "patches" &&
    !parts.some((part) => part === "" || part === "." || part === "..")
  );
}

/**
 * Refuses a rewritten `pnpm-workspace.yaml` whose `patchedDependencies` is not exactly `patches`'s:
 * the line rewrite reads only the block `karst create` writes, so an inline map, a comment on the
 * key line, CRLF endings or a column-0 line inside the block leave invalid YAML or stale entries.
 */
function requirePnpmReleasePatches(
  root: string,
  workspace: string,
  patches: readonly ReleasePatch[],
): void {
  const refuse = (detail: string): never => {
    throw new ProjectUpgradeError(
      root,
      "installation-invalid",
      `pnpm-workspace.yaml: ${detail}; write patchedDependencies as karst create does, one \`key: path\` line per patch`,
    );
  };
  let parsed: unknown;
  try {
    parsed = parseYaml(workspace);
  } catch (error) {
    refuse(
      `replacing patchedDependencies leaves invalid YAML (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const actual = record(parsed) ? (parsed.patchedDependencies ?? {}) : undefined;
  const expected = patches.map((patch) => [`${patch.name}@${patch.version}`, patch.path] as const);
  if (
    !record(actual) ||
    Object.keys(actual).length !== expected.length ||
    expected.some(([key, path]) => actual[key] !== path)
  )
    refuse("patchedDependencies would not be exactly this release's patches");
}

/**
 * Replaces the installed release's patch files with `patches`'s: writes each new file, removes
 * each `previous` path no new file has, and copies every file it replaces or removes into `backup`
 * first. Other files under `patches/` are the project's and stay.
 */
async function replaceReleasePatchFiles(
  root: string,
  backup: string,
  manager: PackageManagerName,
  patches: readonly ReleasePatch[],
  previous: readonly string[],
): Promise<void> {
  const files = releasePatchFiles(manager, patches);
  const next = new Set(files.map((file) => file.path));
  const save = async (path: string) => {
    if (!(await present(join(root, path)))) return false;
    await mkdir(dirname(join(backup, path)), { recursive: true });
    await copyFile(join(root, path), join(backup, path));
    return true;
  };
  for (const path of previous) {
    if (next.has(path) || !releasePatchPath(path)) continue;
    if (await save(path)) await rm(join(root, path));
  }
  for (const file of files) {
    await save(file.path);
    await mkdir(dirname(join(root, file.path)), { recursive: true });
    await writeFile(join(root, file.path), file.content);
  }
}

/**
 * `karst upgrade` of the project at `requested`: installs the running release and re-admits the
 * source. Answers the project root; throws a coded refusal or KST_PROJECT_UPGRADE_FAILED.
 */
export async function upgradeProject(
  dependencies: UpgradeDependencies,
  requested: string,
): Promise<string> {
  const project = await validateProjectRoot(requested, nodeProjectRootFileSystem);
  const root = project.root;
  await realDirectory(project.karstDirectory);
  const lease = await acquireProjectMutationLease(project);
  let backup: string | undefined;
  let phase: "install-failed" | "admission-failed" = "install-failed";
  try {
    const historyRoot = join(project.karstDirectory, "state", "accepted-history");
    if (existsSync(historyRoot) && readdirSync(historyRoot).length > 0) {
      const history = openFileAcceptedProjectHistory(historyRoot).history;
      let failure: { readonly error: unknown } | undefined;
      try {
        requireProjectSourceMode(project, history.nativeFilesystem);
        const recovered = await history.recover();
        if (recovered.kind !== "recovered") throw new Error("accepted history recovery refused");
        if ((await history.readViewSelection()).mode === "historical")
          throw new ProjectUpgradeHistoricalModeError();
      } catch (error) {
        failure = { error };
      }
      try {
        await history.close();
      } catch (closeError) {
        // A close failure must not mask the refusal: keep the refusal as the cause.
        if (failure === undefined) throw closeError;
        throw new AggregateError(
          [failure.error, closeError],
          "accepted history preflight refusal and close both failed",
          { cause: failure.error },
        );
      }
      if (failure !== undefined) throw failure.error;
    }
    const manifestBytes = await readFile(join(root, "package.json"));
    const manifest: unknown = JSON.parse(manifestBytes.toString("utf8"));
    if (
      !record(manifest) ||
      !record(manifest.dependencies) ||
      typeof manifest.dependencies.karst !== "string"
    ) {
      throw new ProjectUpgradeError(
        root,
        "installation-invalid",
        "project must declare a direct karst dependency",
      );
    }
    const pnpm = await present(join(root, "pnpm-lock.yaml"));
    const npm = await present(join(root, "package-lock.json"));
    if (pnpm === npm) {
      throw new ProjectUpgradeError(
        root,
        "installation-invalid",
        "project must have exactly one npm or pnpm lockfile",
      );
    }
    const manager: PackageManagerName = pnpm ? "pnpm" : "npm";
    const lockName = pnpm ? "pnpm-lock.yaml" : "package-lock.json";
    const version = dependencies.releaseVersion;
    if (!/^0\.0\.0-dev\.g[0-9a-f]{40}$/u.test(version)) {
      throw new ProjectUpgradeError(
        root,
        "release-unavailable",
        "run upgrade with an installed immutable Karst release",
      );
    }
    const local = manifest.dependencies.karst.startsWith("file:");
    if (local && manifest.dependencies.karst !== "file:.karst-release/karst.tgz") {
      throw new ProjectUpgradeError(
        root,
        "installation-invalid",
        "local projects must use file:.karst-release/karst.tgz",
      );
    }
    const release = local ? dependencies.localRelease : undefined;
    let archive: Buffer | undefined;
    if (local) {
      if (release === undefined || release.version !== version) {
        throw new ProjectUpgradeError(
          root,
          "release-unavailable",
          `local release archive for ${version} is unavailable; reinstall the global release with pnpm release:local`,
        );
      }
      archive = await readFile(release.path);
      const integrity = sha512Integrity(archive);
      if (integrity !== release.integrity) {
        throw new ProjectUpgradeError(
          root,
          "release-unavailable",
          "local release archive failed integrity verification",
        );
      }
    }

    await probePackageManager(manager, root, dependencies.processRunner);
    // The release's cutoff bounds what npm resolves, read before anything is written. A registry
    // `karst` is published after it: npm takes that one's publish time under the project's config.
    const baseEnvironment = sanitizeInstallEnvironment();
    const environment = {
      ...baseEnvironment,
      ...(await releaseResolutionEnvironment(
        manager,
        dependencies.resolutionCutoff,
        archive === undefined ? [{ name: "karst", version }] : [],
        {
          publishTime: npmPublishTime(dependencies.processRunner, root, baseEnvironment),
          configured: npmConfiguredBound(dependencies.processRunner, root, baseEnvironment),
        },
      )),
    };
    // The project installs the files the new release's library partition compiled.
    const installedMetadata: unknown = JSON.parse(
      await readFile(join(root, "node_modules/karst/release-metadata.json"), "utf8"),
    );
    const before = closurePinsOf(
      record(installedMetadata) && record(installedMetadata.libraryPartition)
        ? installedMetadata.libraryPartition.pins
        : undefined,
    );
    // Each release package takes the release version: one added since the project was created
    // resolves from the project root (pnpm does not hoist karst's own copy there), and the release
    // check refuses one locked at an older release's version.
    const added = releasePackageChanges(manifest, dependencies.directReleasePackages);
    const declared =
      Object.keys(added).length === 0 ? manifest : declareReleasePackages(manifest, added);
    if (declared !== manifest) {
      dependencies.io.out(
        `Declaring release packages: ${Object.entries(added)
          .map(([name, version]) => `${name}@${version}`)
          .join(", ")}`,
      );
    }
    // The release patches take the new release's set: pnpm refuses a patch of a package version
    // the install no longer holds, and npm's applier would skip it. Everything is computed and
    // checked before the backup, so a refusal writes nothing.
    const workspacePath = join(root, "pnpm-workspace.yaml");
    const applierPath = join(root, "patches/apply.mjs");
    let workspace: string | undefined;
    let previousPatches: readonly string[];
    if (pnpm) {
      const replaced = replacePnpmReleasePatches(
        holdPnpmReleaseOverrides(
          replacePnpmClosurePins(
            await readFile(workspacePath, "utf8"),
            before,
            dependencies.closurePins,
          ),
          dependencies.directReleasePackages,
        ),
        dependencies.releasePatches,
      );
      requirePnpmReleasePatches(root, replaced.text, dependencies.releasePatches);
      workspace = replaced.text;
      previousPatches = replaced.previous;
    } else {
      previousPatches = (await present(applierPath))
        ? npmApplierPatchPaths(await readFile(applierPath, "utf8"))
        : [];
    }

    await realDirectory(join(project.karstDirectory, "upgrades"));
    backup = await mkdtemp(join(project.karstDirectory, "upgrades", "before-"));
    await writeFile(join(backup, "package.json"), manifestBytes, { flag: "wx" });
    await copyFile(join(root, lockName), join(backup, lockName));
    if (pnpm)
      await copyFile(join(root, "pnpm-workspace.yaml"), join(backup, "pnpm-workspace.yaml"));
    dependencies.io.out(`Upgrade backup: ${backup}`);

    await replaceReleasePatchFiles(
      root,
      backup,
      manager,
      dependencies.releasePatches,
      previousPatches,
    );
    if (workspace !== undefined) {
      await writeFile(workspacePath, workspace);
      if (declared !== manifest)
        await writeFile(join(root, "package.json"), `${JSON.stringify(declared, null, 2)}\n`);
    } else {
      const overrides = record(manifest.overrides) ? manifest.overrides : {};
      await writeFile(
        join(root, "package.json"),
        `${JSON.stringify(
          {
            ...declared,
            overrides: holdNpmReleaseOverrides(
              replaceNpmClosurePins(overrides, before, dependencies.closurePins),
              dependencies.directReleasePackages,
            ),
          },
          null,
          2,
        )}\n`,
      );
    }

    let specifier = version;
    if (archive !== undefined) {
      await realDirectory(join(root, ".karst-release"));
      const archiveName = ".karst-release/karst.tgz";
      const archivePath = join(root, archiveName);
      if (await present(archivePath)) {
        await copyFile(archivePath, join(backup, "karst.tgz"));
      }
      await writeFile(archivePath, archive);
      specifier = `file:${archiveName}`;
      if (!pnpm) {
        const lockPath = join(root, lockName);
        await writeFile(lockPath, withoutNpmKarstEntry(await readFile(lockPath, "utf8")));
      }
    }
    // `pnpm add --force` can retain the old tarball's lock integrity. Explicit
    // update refreshes the same file: dependency in both native lock formats.
    const args = local
      ? ["update", "karst"]
      : [pnpm ? "add" : "install", "--save-exact", `karst@${specifier}`];
    dependencies.io.out(`Upgrading ${root} to ${version} with ${manager}`);
    const installed = await dependencies.processRunner.run(manager, args, root, environment);
    if (installed.exitCode !== 0)
      throw new Error(`${manager} installation failed with exit code ${installed.exitCode}`);
    const lockBytes = await readFile(join(root, lockName));
    const frozen = await dependencies.processRunner.run(
      manager,
      FROZEN_LOCKFILE_CHECK[manager],
      root,
      environment,
    );
    if (frozen.exitCode !== 0)
      throw new Error(`${manager} frozen lockfile check failed with exit code ${frozen.exitCode}`);
    if (!(await readFile(join(root, lockName))).equals(lockBytes))
      throw new Error("the frozen lockfile check changed the lockfile");
    await recordInstalledDependencyFiles(root);
    const updated: unknown = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    if (
      !record(updated) ||
      !record(updated.dependencies) ||
      updated.dependencies.karst !== specifier
    ) {
      throw new Error(`project karst dependency differs from ${specifier}`);
    }
    for (const [name, version] of Object.entries(added)) {
      const group = declaringGroup(updated, name);
      if (group === undefined || (updated[group] as Record<string, unknown>)[name] !== version)
        throw new Error(`project ${name} dependency differs from ${version}`);
    }
    const selected: unknown = JSON.parse(
      await readFile(join(root, "node_modules/karst/package.json"), "utf8"),
    );
    if (!record(selected) || selected.name !== "karst" || selected.version !== version) {
      throw new Error(
        `installed karst version differs: expected ${version}, actual ${record(selected) ? String(selected.version) : "invalid manifest"}`,
      );
    }
    // Another build of the same version passes that check; a start refuses its lock
    // (`assertOwnReleaseArchive`), so the lock must name the archive's build.
    if (release !== undefined) {
      const lock = parseLockfile({ [lockName]: lockBytes });
      const locked = lock === null ? null : karstArchiveIntegrityOf(lock);
      if (locked !== release.integrity)
        throw new Error(
          `${lockName} locks karst at ${locked ?? "no integrity"}, not the release archive's ${release.integrity}`,
        );
    }
    await dependencies.warmReleaseCompileCache(root);
    dependencies.io.out("Re-admitting project source under the installed release");
    phase = "admission-failed";
    await dependencies.readmit(project, lease);
  } catch (error) {
    if (
      error instanceof AggregateError &&
      backup === undefined &&
      (isProjectBoundaryDiagnosticError(error.cause) ||
        error.cause instanceof ProjectUpgradeHistoricalModeError)
    ) {
      // Preflight refusal plus a close failure: report the close failure, keep the coded refusal.
      dependencies.io.error(`accepted history close also failed: ${String(error.errors[1])}`);
      throw error.cause;
    }
    if (error instanceof ProjectUpgradeError || error instanceof ProjectUpgradeHistoricalModeError)
      throw error;
    // Before the backup nothing changed, so a coded refusal (e.g. KST_SOURCE_MODE_MISMATCH) keeps its own repair.
    if (backup === undefined && isProjectBoundaryDiagnosticError(error)) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProjectUpgradeError(
      root,
      phase,
      `${detail}; retry karst upgrade after fixing the reported problem`,
      backup,
    );
  } finally {
    await lease.close();
  }
  return root;
}

/** The running release's upgrade dependencies, reporting to `io`. */
export function nodeUpgradeDependencies(io: CreateIo): UpgradeDependencies {
  const { releaseVersion, closurePins, resolutionCutoff } = defaultReleaseInputs();
  return {
    cwd: process.cwd(),
    releaseVersion,
    closurePins,
    resolutionCutoff,
    directReleasePackages: releaseDirectDependencies(),
    releasePatches: RELEASE_PATCHES,
    localRelease: discoverLocalRelease(releaseVersion),
    processRunner: nodeProcessRunner,
    warmReleaseCompileCache: warmProjectReleaseCompileCache,
    readmit: readmitProjectUnderInstalledRelease,
    io,
  };
}

export async function runUpgradeCli(
  args: readonly string[],
  supplied?: UpgradeDependencies,
): Promise<number> {
  const io = supplied?.io ?? { out: console.log, error: console.error };
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    io.out(UPGRADE_USAGE);
    return 0;
  }
  if (args.length > 1 || args.some((arg) => arg.startsWith("-"))) {
    io.error(UPGRADE_USAGE);
    return 2;
  }
  const requested = resolve(supplied?.cwd ?? process.cwd(), args[0] ?? ".");
  try {
    const dependencies = supplied ?? nodeUpgradeDependencies(io);
    const root = await upgradeProject(dependencies, requested);
    dependencies.io.out(
      `Upgraded ${root} to ${dependencies.releaseVersion}. Run karst start from the project directory.`,
    );
    return 0;
  } catch (error) {
    const diagnostic =
      error instanceof ProjectUpgradeError ||
      error instanceof ProjectUpgradeHistoricalModeError ||
      isProjectBoundaryDiagnosticError(error)
        ? error
        : new ProjectUpgradeError(
            requested,
            "installation-invalid",
            error instanceof Error ? error.message : String(error),
          );
    io.error(
      `${diagnostic.message} [fault=${diagnostic.fault} repair=${diagnostic.repair.id} params=${JSON.stringify(diagnostic.repair.params)}]`,
    );
    return 1;
  }
}
