import { constants } from "node:fs";
import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_STARTER } from "@karst/catalog/starters";
import { sha512Integrity } from "@karst/crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { spawn } from "node:child_process";
import { builtinModules } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { stdin, stdout } from "node:process";

import { nodeRuntimePaths } from "@karst/os/node";
import { UNSPLASH_KEY_ENV } from "@karst/os/photo-search";
import {
  recordInstalledDependencyFiles,
  warmProjectReleaseCompileCache,
} from "@karst/project-service";

import {
  embeddedTemplate,
  exampleStarters,
  templateEntries,
  type EmbeddedTemplate,
  type ReleaseClosurePin,
} from "./create-templates.js";
import {
  npmPublishTime,
  npmConfiguredBound,
  releaseResolutionEnvironment,
  resolutionCutoffOf,
} from "./release-resolution.js";

/** The exact `karst` version a created project depends on (or the local release archive). */
export const FULL_RELEASE_VERSION = /^0\.0\.0-dev\.g[0-9a-f]{40}$/u;
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const SUPPORTED_MANAGER_MAJORS: Readonly<Record<PackageManagerName, ReadonlySet<string>>> =
  Object.freeze({
    npm: new Set(["11", "12"]),
    pnpm: new Set(["11", "12"]),
  });
const BOOLEAN_FLAGS = new Set(["use-pnpm", "use-npm", "no-native-filesystem"]);
const STRING_FLAGS = new Set(["example"]);
const INCOMPLETE_MARKER = ".karst-create.incomplete";
/**
 * Finder's per-folder view file. macOS writes it into a folder Finder shows, so create ignores it
 * on every platform: a folder copied from a Mac holds one on Linux too.
 */
export const FINDER_METADATA = ".DS_Store";

/** The names in `directory` other than Finder's metadata file. */
async function ownEntries(directory: string): Promise<string[]> {
  return (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.name !== FINDER_METADATA || !entry.isFile())
    .map((entry) => entry.name);
}
const LOCAL_RELEASE_DIRECTORY = ".karst-release";
const LOCAL_RELEASE_ARCHIVE = `${LOCAL_RELEASE_DIRECTORY}/karst.tgz`;
const LOCAL_RELEASE_SPECIFIER = `file:${LOCAL_RELEASE_ARCHIVE}`;
const LOCAL_RELEASE_SCHEMA = "karst.local-release.v1";
const BOOTSTRAP_ONLY_ENVIRONMENT_KEYS = Object.freeze([
  "NODE_OPTIONS",
  "npm_config_allow_scripts",
  "NPM_CONFIG_ALLOW_SCRIPTS",
  "npm_config_dangerously_allow_all_scripts",
  "NPM_CONFIG_DANGEROUSLY_ALLOW_ALL_SCRIPTS",
  "npm_config_strict_allow_scripts",
  "NPM_CONFIG_STRICT_ALLOW_SCRIPTS",
  "npm_config_allow_build",
  "NPM_CONFIG_ALLOW_BUILD",
  "pnpm_config_allow_build",
  "PNPM_CONFIG_ALLOW_BUILD",
  "pnpm_config_allow_builds",
  "PNPM_CONFIG_ALLOW_BUILDS",
  // The one-off `pnpm dlx` acquisition runs with strict builds off; the project install does not.
  "pnpm_config_strict_dep_builds",
  "PNPM_CONFIG_STRICT_DEP_BUILDS",
  "npm_config_package",
  "NPM_CONFIG_PACKAGE",
  "npm_config_call",
  "NPM_CONFIG_CALL",
  "npm_config_yes",
  "NPM_CONFIG_YES",
  "npm_config_global",
  "NPM_CONFIG_GLOBAL",
  "npm_config_prefix",
  "NPM_CONFIG_PREFIX",
  "npm_config_local_prefix",
  "NPM_CONFIG_LOCAL_PREFIX",
  "npm_config_global_prefix",
  "NPM_CONFIG_GLOBAL_PREFIX",
  "npm_config_node_gyp",
  "NPM_CONFIG_NODE_GYP",
  "npm_config_npm_version",
  "NPM_CONFIG_NPM_VERSION",
  "npm_execpath",
  "NPM_EXECPATH",
  "npm_node_execpath",
  "NPM_NODE_EXECPATH",
  "npm_config_workspace",
  "NPM_CONFIG_WORKSPACE",
  "npm_config_workspaces",
  "NPM_CONFIG_WORKSPACES",
  "npm_config_include_workspace_root",
  "NPM_CONFIG_INCLUDE_WORKSPACE_ROOT",
  "npm_config_argv",
  "NPM_CONFIG_ARGV",
  "npm_config_user_agent",
  "NPM_CONFIG_USER_AGENT",
  "pnpm_config_user_agent",
  "PNPM_CONFIG_USER_AGENT",
  "pnpm_config_workspace_dir",
  "PNPM_CONFIG_WORKSPACE_DIR",
  "pnpm_config_workspace",
  "PNPM_CONFIG_WORKSPACE",
  "pnpm_config_filter",
  "PNPM_CONFIG_FILTER",
  "pnpm_config_recursive",
  "PNPM_CONFIG_RECURSIVE",
  "pnpm_config_argv",
  "PNPM_CONFIG_ARGV",
]);

const CREATE_USAGE =
  "usage: karst create [project-directory] [--example <name>] [--use-pnpm | --use-npm] [--no-native-filesystem]\n" +
  "usage: karst create [project-directory] --from-backup <backup.zip>";

export type PackageManagerName = "npm" | "pnpm";

class CreateCancelledError extends Error {
  constructor() {
    super("Project creation cancelled");
    this.name = "CreateCancelledError";
  }
}

class CreateUsageError extends Error {
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = "CreateUsageError";
  }
}

class CreateInstallError extends Error {
  readonly exitCode = 1;
  readonly recoveryCommand: string;

  constructor(message: string, recoveryCommand: string) {
    super(message);
    this.name = "CreateInstallError";
    this.recoveryCommand = recoveryCommand;
  }
}

interface ProcessResult {
  readonly exitCode: number;
  readonly stdout?: string;
}

export interface ProcessRunner {
  run(
    command: string,
    args: readonly string[],
    cwd: string,
    environment?: NodeJS.ProcessEnv,
    /** `quiet` keeps the child's stdout from the terminal; it is still returned. */
    options?: { readonly quiet?: boolean },
  ): Promise<ProcessResult>;
}

/**
 * The children are package managers Karst runs unattended: one that would ask a question fails
 * instead of waiting on the terminal.
 */
export const PROCESS_RUNNER_STDIO = ["ignore", "pipe", "inherit"] as const;

export const nodeProcessRunner: ProcessRunner = {
  run(command, args, cwd, environment = process.env, options = {}) {
    return new Promise((resolveRun, rejectRun) => {
      const child = spawn(command, [...args], {
        cwd,
        env: environment,
        shell: false,
        stdio: [...PROCESS_RUNNER_STDIO],
      });
      let capturedStdout = "";
      child.stdout?.on("data", (chunk: Buffer | string) => {
        const text = chunk.toString();
        capturedStdout += text;
        if (options.quiet !== true) stdout.write(text);
      });
      let settled = false;
      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        rejectRun(error);
      });
      child.once("close", (code, signal) => {
        if (settled) return;
        settled = true;
        if (signal !== null) {
          rejectRun(new Error(`${command} terminated by ${signal}`));
          return;
        }
        resolveRun({ exitCode: code ?? 1, stdout: capturedStdout });
      });
    });
  },
};

/**
 * A package manager's environment: `environment` without the bootstrap's own manager settings or the
 * host's photo search key, which a package script could read.
 */
export function sanitizeInstallEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const sanitized = { ...environment };
  for (const key of [...BOOTSTRAP_ONLY_ENVIRONMENT_KEYS, UNSPLASH_KEY_ENV]) delete sanitized[key];
  return sanitized;
}

interface CreateEnvironment {
  readonly platform: string;
  readonly architecture: string;
  readonly libc: string;
  readonly nodeVersion: string;
}

export interface CreatePrompts {
  projectName(): Promise<string | null>;
  intro(version: string): void;
  resolvedConfiguration(message: string): void;
  withProgress<T>(task: () => Promise<T>): Promise<T>;
  nextSteps(message: string): void;
  cancelled(message: string): void;
}

export interface CreateIo {
  out(message: string): void;
  error(message: string): void;
}

export interface CreateDependencies {
  readonly cwd: string;
  readonly interactive: boolean;
  readonly environment: CreateEnvironment;
  readonly releaseVersion: string;
  readonly registryUrl: string;
  readonly localRelease?: LocalReleaseArchive;
  readonly lifecycleScripts: readonly string[];
  /** The release's library-partition closure pins, written as package-manager overrides. */
  readonly closurePins: readonly ReleaseClosurePin[];
  /** The release's resolution cutoff (`resolutionCutoffOf`); a source checkout has none. */
  readonly resolutionCutoff: string | undefined;
  readonly warmReleaseCompileCache: (projectRoot: string) => Promise<void>;
  readonly prompts: CreatePrompts;
  readonly processRunner: ProcessRunner;
  readonly materializeHooks?: MaterializeHooks;
  readonly io: CreateIo;
  /** The directory of the starters `--example` selects; default the release's `starters/`. */
  readonly starters?: string;
}

export interface CreateDependencyOverrides extends Partial<CreateDependencies> {
  /** `version` is a short override for tests and release wrappers. */
  readonly version?: string;
}

export interface ResolvedCreate {
  readonly targetDirectory: string;
  readonly targetName: string;
  readonly targetPath: string;
  readonly starter: string;
  readonly packageManager: PackageManagerName;
  readonly packageManagerVersion: string;
  readonly releaseVersion: string;
  readonly registryUrl?: string;
  readonly karstDependency: string;
  /** False writes a history-sourced project: sources live only in `.karst/`. */
  readonly nativeFilesystem: boolean;
  readonly localRelease?: LocalReleaseArchive;
}

export interface LocalReleaseArchive {
  readonly path: string;
  readonly integrity: string;
  readonly version: string;
}

export interface CreateResult {
  readonly options: ResolvedCreate;
  readonly files: readonly string[];
}

export interface MaterializeHooks {
  readonly beforePublish?: (targetPath: string) => void | Promise<void>;
  /**
   * The target create writes into, just before its first write: `made` when create made the
   * directory, else the empty one it found; `device` and `inode` name that directory.
   */
  readonly targetReady?: (target: CreatedTarget) => void;
}

export interface CreatedTarget {
  readonly path: string;
  readonly made: boolean;
  readonly device: number;
  readonly inode: number;
}

export interface MaterializeResult {
  readonly targetPath: string;
  readonly files: readonly string[];
}

interface ParsedOptions {
  readonly projectDirectory?: string;
  readonly example?: string;
  readonly "use-pnpm"?: boolean;
  readonly "use-npm"?: boolean;
  readonly "no-native-filesystem"?: boolean;
}

interface TargetAbsent {
  readonly kind: "absent";
}

interface TargetEmpty {
  readonly kind: "empty";
  readonly device: number;
  readonly inode: number;
}

type TargetState = TargetAbsent | TargetEmpty;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cancelled<T>(value: T | null): T {
  if (value === null) throw new CreateCancelledError();
  return value;
}

function validUnscopedPackageName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 214 &&
    name === name.toLowerCase() &&
    name !== "node_modules" &&
    name !== "favicon.ico" &&
    !builtinModules.includes(name) &&
    !name.startsWith(".") &&
    !name.startsWith("-") &&
    !name.startsWith("_") &&
    !name.includes("/") &&
    !/[~'!()*]/u.test(name) &&
    encodeURIComponent(name) === name
  );
}

function validateRawArguments(rawArgs: readonly string[]): void {
  const seen = new Set<string>();
  let positionals = 0;
  for (let index = 0; index < rawArgs.length; index += 1) {
    const token = rawArgs[index]!;
    if (!token.startsWith("-")) {
      positionals += 1;
      continue;
    }
    if (!token.startsWith("--") || token === "--") {
      throw new CreateUsageError(`unknown argument ${JSON.stringify(token)}`);
    }
    const equals = token.indexOf("=");
    const name = token.slice(2, equals === -1 ? undefined : equals);
    if (!BOOLEAN_FLAGS.has(name) && !STRING_FLAGS.has(name)) {
      throw new CreateUsageError(`unknown option --${name}`);
    }
    if (seen.has(name)) throw new CreateUsageError(`option --${name} may be supplied only once`);
    seen.add(name);
    if (BOOLEAN_FLAGS.has(name) && equals !== -1) {
      throw new CreateUsageError(`option --${name} does not take a value`);
    }
    if (STRING_FLAGS.has(name)) {
      if (equals !== -1) {
        if (token.slice(equals + 1).length === 0) {
          throw new CreateUsageError(`option --${name} requires a value`);
        }
      } else {
        const value = rawArgs[index + 1];
        if (value === undefined || value.startsWith("-")) {
          throw new CreateUsageError(`option --${name} requires a value`);
        }
        index += 1;
      }
    }
  }
  if (positionals > 1) throw new CreateUsageError("only one project directory may be supplied");
}

function parseOptions(rawArgs: readonly string[]): ParsedOptions {
  validateRawArguments(rawArgs);
  const parsed: {
    projectDirectory?: string;
    example?: string;
    "use-pnpm"?: boolean;
    "use-npm"?: boolean;
    "no-native-filesystem"?: boolean;
  } = {};
  for (let index = 0; index < rawArgs.length; index += 1) {
    const token = rawArgs[index]!;
    if (!token.startsWith("-")) {
      parsed.projectDirectory = token;
      continue;
    }
    const equals = token.indexOf("=");
    const name = token.slice(2, equals === -1 ? undefined : equals) as keyof ParsedOptions;
    if (STRING_FLAGS.has(name)) {
      const value = equals === -1 ? rawArgs[++index] : token.slice(equals + 1);
      parsed[name] = value as never;
    } else {
      parsed[name] = true as never;
    }
  }
  return parsed;
}

export function canonicalRegistryUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new CreateUsageError("registry URL is invalid");
  }
  const rawPath = /^[^?#]*:\/\/[^/?#]*(\/[^?#]*)?(?:[?#].*)?$/u.exec(value)?.[1] ?? "";
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.port === "" ||
    parsed.pathname !== "/" ||
    (rawPath !== "" && rawPath !== "/") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new CreateUsageError(
      "registry must be plain HTTP on numeric IPv4 loopback without credentials",
    );
  }
  return parsed.href;
}

function releaseVersion(value: string): string {
  if (!FULL_RELEASE_VERSION.test(value)) {
    throw new Error("the running Karst release has no full immutable version");
  }
  return value;
}

export function localReleaseDirectory(
  version: string,
  home = nodeRuntimePaths.homeDirectory(),
): string {
  return join(home, ".local", "share", "karst", "releases", releaseVersion(version));
}

export function discoverLocalRelease(
  version: string,
  home = nodeRuntimePaths.homeDirectory(),
): LocalReleaseArchive | undefined {
  const directory = localReleaseDirectory(version, home);
  const descriptorPath = join(directory, "release.json");
  const archivePath = join(directory, "karst.tgz");
  if (!existsSync(descriptorPath) && !existsSync(archivePath)) return undefined;
  let descriptor: unknown;
  let archive: Buffer;
  try {
    descriptor = JSON.parse(readFileSync(descriptorPath, "utf8"));
    archive = readFileSync(archivePath);
  } catch (error) {
    throw new Error(`local Karst release ${version} is incomplete: ${errorMessage(error)}`);
  }
  if (descriptor === null || typeof descriptor !== "object" || Array.isArray(descriptor)) {
    throw new Error(`local Karst release ${version} has invalid metadata`);
  }
  const record = descriptor as Record<string, unknown>;
  if (
    record.schema !== LOCAL_RELEASE_SCHEMA ||
    record.version !== version ||
    typeof record.integrity !== "string" ||
    record.integrity !== sha512Integrity(archive)
  ) {
    throw new Error(`local Karst release ${version} failed integrity verification`);
  }
  return Object.freeze({ path: archivePath, integrity: record.integrity, version });
}

export function lifecycleAllowlist(rows: readonly string[]): readonly string[] {
  const names = new Set<string>();
  for (const name of rows) {
    if (!PACKAGE_NAME.test(name)) throw new Error(`lifecycle policy entry is invalid: ${name}`);
    if (names.has(name)) throw new Error(`lifecycle policy repeats ${name}`);
    names.add(name);
  }
  return Object.freeze(
    [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}

function shellCommand(
  manager: PackageManagerName,
  args: readonly string[],
  targetPath: string,
): string {
  return `cd ${targetPath} && ${manager} ${args.join(" ")}`;
}

async function runInstallStep(
  manager: PackageManagerName,
  args: readonly string[],
  targetPath: string,
  runner: ProcessRunner,
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  const recoveryCommand = shellCommand(manager, args, targetPath);
  let result: ProcessResult;
  try {
    result = await runner.run(manager, args, targetPath, environment);
  } catch (error) {
    throw new CreateInstallError(
      `${manager} ${args.join(" ")} could not start: ${errorMessage(error)}`,
      recoveryCommand,
    );
  }
  if (result.exitCode !== 0) {
    throw new CreateInstallError(
      `${manager} ${args.join(" ")} failed with exit code ${result.exitCode}`,
      recoveryCommand,
    );
  }
}

/** The manager's frozen-install check of the lockfile against `package.json`; it installs nothing. */
export const FROZEN_LOCKFILE_CHECK: Readonly<Record<PackageManagerName, readonly string[]>> = {
  npm: ["ci", "--dry-run"],
  pnpm: ["install", "--frozen-lockfile", "--lockfile-only"],
};

/**
 * One install, then proof that a frozen install (a clone's `npm ci`) accepts the lockfile. Both
 * resolve within the release's cutoff (`resolution`, from `releaseResolutionEnvironment`).
 */
export async function installDependencies(
  manager: PackageManagerName,
  targetPath: string,
  runner: ProcessRunner,
  resolution: Readonly<Record<string, string>>,
): Promise<void> {
  const environment = { ...sanitizeInstallEnvironment(), ...resolution };
  await runInstallStep(manager, ["install"], targetPath, runner, environment);
  await runInstallStep(manager, FROZEN_LOCKFILE_CHECK[manager], targetPath, runner, environment);
}

async function existingTargetState(targetPath: string): Promise<TargetState> {
  let info;
  try {
    info = await lstat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    throw new Error(`cannot inspect target ${JSON.stringify(targetPath)}: ${errorMessage(error)}`);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new CreateUsageError(`target is occupied: ${targetPath}`);
  }
  if ((await ownEntries(targetPath)).length !== 0) {
    throw new CreateUsageError(`target is not empty: ${targetPath}`);
  }
  return { kind: "empty", device: info.dev, inode: info.ino };
}

function assertEmbeddedTemplate(template: EmbeddedTemplate): void {
  const paths = new Set<string>();
  for (const entry of templateEntries(template)) {
    if (
      entry.path.length === 0 ||
      entry.path.startsWith("/") ||
      entry.path.includes("\\") ||
      entry.path === "." ||
      entry.path.startsWith("../") ||
      entry.path.includes("/../") ||
      entry.path.startsWith("./") ||
      entry.path.endsWith("/") ||
      entry.path.split("/").some((part) => part === "")
    )
      throw new Error(`embedded template has an invalid path: ${entry.path}`);
    if (paths.has(entry.path)) throw new Error(`embedded template repeats path ${entry.path}`);
    paths.add(entry.path);
    if (entry.path.split("/").some((part) => part === "" || part === "." || part === "..")) {
      throw new Error(`embedded template has an unsafe path: ${entry.path}`);
    }
  }
}

async function writeStaging(staging: string, template: EmbeddedTemplate): Promise<void> {
  assertEmbeddedTemplate(template);
  const entries = templateEntries(template);
  for (const entry of entries) {
    const destination = join(staging, ...entry.path.split("/"));
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, entry.bytes, { flag: "wx" });
  }
  for (const entry of entries) {
    const content = await readFile(join(staging, ...entry.path.split("/")));
    if (!entry.bytes.equals(content)) {
      throw new Error(`staged template bytes changed: ${entry.path}`);
    }
  }
}

async function listPlainEntries(root: string, directory = root): Promise<string[]> {
  const entries: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === FINDER_METADATA && entry.isFile()) continue;
    const absolute = join(directory, entry.name);
    const path = relative(root, absolute).split(sep).join("/");
    if (entry.isSymbolicLink()) {
      throw new CreateUsageError(
        `target changed while the project was written: ${path} is a symlink`,
      );
    }
    if (entry.isDirectory()) {
      entries.push(`${path}/`, ...(await listPlainEntries(root, absolute)));
    } else if (entry.isFile()) {
      entries.push(path);
    } else {
      throw new CreateUsageError(
        `target changed while the project was written: ${path} is not a plain file`,
      );
    }
  }
  return entries;
}

function expectedTargetEntries(template: EmbeddedTemplate): string[] {
  const entries = new Set<string>([INCOMPLETE_MARKER]);
  for (const file of templateEntries(template)) {
    entries.add(file.path);
    const parts = file.path.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      entries.add(`${parts.slice(0, index).join("/")}/`);
    }
  }
  return [...entries].sort();
}

async function installStaging(
  staging: string,
  targetPath: string,
  initial: TargetState,
  template: EmbeddedTemplate,
  targetReady?: MaterializeHooks["targetReady"],
): Promise<void> {
  try {
    if (initial.kind === "absent") {
      await mkdir(targetPath);
      if (targetReady !== undefined) {
        const made = await lstat(targetPath);
        targetReady({ path: targetPath, made: true, device: made.dev, inode: made.ino });
      }
    } else {
      const current = await lstat(targetPath);
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== initial.device ||
        current.ino !== initial.inode ||
        (await ownEntries(targetPath)).length !== 0
      )
        throw new CreateUsageError(`target changed while the project was staged: ${targetPath}`);
      targetReady?.({
        path: targetPath,
        made: false,
        device: initial.device,
        inode: initial.inode,
      });
    }

    await writeFile(join(targetPath, INCOMPLETE_MARKER), "incomplete\n", { flag: "wx" });
    const written = templateEntries(template);
    for (const file of written) {
      const destination = join(targetPath, ...file.path.split("/"));
      await mkdir(dirname(destination), { recursive: true });
      const directoryInfo = await lstat(dirname(destination));
      if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
        throw new CreateUsageError(
          `target changed while the project was written: ${dirname(destination)}`,
        );
      }
      await copyFile(join(staging, ...file.path.split("/")), destination, constants.COPYFILE_EXCL);
    }

    const expected = expectedTargetEntries(template);
    const actual = (await listPlainEntries(targetPath)).sort();
    if (
      actual.length !== expected.length ||
      actual.some((path, index) => path !== expected[index])
    ) {
      throw new CreateUsageError(`target changed while the project was written: ${targetPath}`);
    }
    for (const file of written) {
      const content = await readFile(join(targetPath, ...file.path.split("/")));
      if (!file.bytes.equals(content))
        throw new Error(`published template bytes changed: ${file.path}`);
    }
    await rm(join(targetPath, INCOMPLETE_MARKER));
  } catch (error) {
    if (error instanceof CreateUsageError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "ENOTDIR" || code === "ENOENT") {
      throw new CreateUsageError(`target changed while the project was written: ${targetPath}`);
    }
    throw new Error(
      `could not write project at ${JSON.stringify(targetPath)}: ${errorMessage(error)}`,
    );
  }
}

export async function materializeTemplate(
  targetPath: string,
  template: EmbeddedTemplate,
  hooks: MaterializeHooks = {},
): Promise<MaterializeResult> {
  const requestedTarget = resolve(targetPath);
  await mkdir(dirname(requestedTarget), { recursive: true });
  const parent = await realpath(dirname(requestedTarget));
  const canonicalTarget = join(parent, basename(requestedTarget));
  const targetBase = basename(canonicalTarget);
  const claimPath = join(parent, `.${targetBase}.karst-create.claim`);
  let claim;
  try {
    claim = await open(claimPath, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new CreateUsageError(`target is already being created: ${canonicalTarget}`);
    }
    throw new Error(
      `could not claim target ${JSON.stringify(canonicalTarget)}: ${errorMessage(error)}`,
    );
  }

  let staging: string | undefined;
  try {
    const initial = await existingTargetState(canonicalTarget);
    staging = await mkdtemp(join(parent, `.${targetBase}.karst-`));
    await writeStaging(staging, template);
    await hooks.beforePublish?.(canonicalTarget);
    await installStaging(staging, canonicalTarget, initial, template, hooks.targetReady);
    return {
      targetPath: canonicalTarget,
      files: templateEntries(template).map((file) => file.path),
    };
  } finally {
    if (staging !== undefined) await rm(staging, { recursive: true, force: true });
    await claim.close();
    await rm(claimPath, { force: true });
  }
}

function ask(question: string, defaultValue: string): Promise<string> {
  stdout.write(`${question} [${defaultValue}] `);
  return new Promise((resolveAnswer, rejectAnswer) => {
    const cleanup = () => {
      stdin.removeListener("data", onData);
      stdin.removeListener("error", onError);
      stdin.pause();
    };
    const onData = (chunk: Buffer | string) => {
      cleanup();
      const answer = chunk.toString().trim();
      resolveAnswer(answer === "" ? defaultValue : answer);
    };
    const onError = (error: Error) => {
      cleanup();
      rejectAnswer(error);
    };
    stdin.once("data", onData);
    stdin.once("error", onError);
    stdin.resume();
  });
}

const defaultPrompts: CreatePrompts = {
  projectName: async () => ask("Project name", "my-karst-app"),
  intro: (version) => console.log(`Create Karst project v${version}`),
  resolvedConfiguration: (message) => console.log(message),
  withProgress: async (task) => task(),
  nextSteps: (message) => console.log(message),
  cancelled: (message) => console.log(message),
};

function configurationSummary(options: ResolvedCreate): string {
  return [
    `directory: ${options.targetDirectory}`,
    `starter: ${options.starter}`,
    "language: TypeScript",
    "styling: Tailwind CSS",
    "database: SQLite",
    `package manager: ${options.packageManager}@${options.packageManagerVersion}`,
    "install: yes",
    "git: no",
    ...(options.nativeFilesystem ? [] : ["sources: history only (no src/ folder)"]),
  ].join("\n");
}

async function resolveOptions(
  parsed: ParsedOptions,
  dependencies: CreateDependencies,
): Promise<ResolvedCreate> {
  assertSupportedEnvironment(dependencies.environment);
  if (parsed["use-pnpm"] && parsed["use-npm"]) {
    throw new CreateUsageError("--use-pnpm and --use-npm are mutually exclusive");
  }
  const exactVersion = releaseVersion(dependencies.releaseVersion);
  const localRelease = dependencies.localRelease;
  if (localRelease !== undefined && localRelease.version !== exactVersion) {
    throw new Error("the local release archive version differs from the running Karst release");
  }
  const registryUrl =
    localRelease === undefined ? canonicalRegistryUrl(dependencies.registryUrl) : undefined;
  lifecycleAllowlist(dependencies.lifecycleScripts);

  let targetDirectory = parsed.projectDirectory;
  if (targetDirectory === undefined) {
    if (!dependencies.interactive) {
      throw new CreateUsageError("project directory is required in a non-interactive process");
    }
    targetDirectory = cancelled(await dependencies.prompts.projectName());
  }
  const targetPath = resolve(dependencies.cwd, targetDirectory);
  // As `karst start` refuses it (KST_PROJECT_PATH_UNSUPPORTED): macOS reads a child's command line
  // through `ps`, which joins argv with spaces.
  if (dependencies.environment.platform === "darwin" && /\s/u.test(targetPath)) {
    throw new CreateUsageError(
      `on macOS a Karst project path cannot contain whitespace; move the project to a path without spaces: ${targetPath}`,
    );
  }
  const targetName = basename(targetPath);
  if (!validUnscopedPackageName(targetName)) {
    throw new CreateUsageError(
      `${JSON.stringify(targetName)} from ${JSON.stringify(targetDirectory)} is not a valid unscoped npm package name`,
    );
  }

  const example = parsed.example;
  const examples = exampleStarters(dependencies.starters);
  if (example !== undefined && !examples.includes(example)) {
    throw new CreateUsageError(
      `unknown example ${JSON.stringify(example)}; available examples: ${examples.join(", ")}`,
    );
  }

  const packageManager = parsed["use-npm"] ? "npm" : "pnpm";
  const managerVersion = await probePackageManager(
    packageManager,
    dependencies.cwd,
    dependencies.processRunner,
  );
  return {
    targetDirectory,
    targetName,
    targetPath,
    starter: example ?? DEFAULT_STARTER,
    packageManager,
    packageManagerVersion: managerVersion,
    releaseVersion: exactVersion,
    registryUrl,
    karstDependency: localRelease === undefined ? exactVersion : LOCAL_RELEASE_SPECIFIER,
    nativeFilesystem: parsed["no-native-filesystem"] !== true,
    ...(localRelease === undefined ? {} : { localRelease }),
  };
}

async function copyLocalRelease(
  targetPath: string,
  localRelease: LocalReleaseArchive,
): Promise<void> {
  const directory = join(targetPath, LOCAL_RELEASE_DIRECTORY);
  const destination = join(targetPath, LOCAL_RELEASE_ARCHIVE);
  await mkdir(directory, { recursive: false });
  await copyFile(localRelease.path, destination, constants.COPYFILE_EXCL);
  const copied = await readFile(destination);
  if (sha512Integrity(copied) !== localRelease.integrity) {
    throw new Error("the project-local Karst release archive changed while it was copied");
  }
}

function assertSupportedEnvironment(environment: CreateEnvironment): void {
  const nodeVersion =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(
      environment.nodeVersion,
    );
  const nodeMajor = nodeVersion === null ? undefined : Number(nodeVersion[1]);
  const nodeMinor = nodeVersion === null ? undefined : Number(nodeVersion[2]);
  // macOS has no libc requirement: every native dependency publishes darwin builds.
  if (
    !(
      (environment.platform === "linux" && environment.libc === "glibc") ||
      environment.platform === "darwin"
    ) ||
    (environment.architecture !== "x64" && environment.architecture !== "arm64") ||
    nodeMajor === undefined ||
    (nodeMajor !== 26 && !(nodeMajor === 24 && nodeMinor !== undefined && nodeMinor >= 15))
  ) {
    throw new CreateUsageError(
      "karst create requires Linux x64 or arm64 glibc, or macOS x64 or arm64, with Node >=24.15.0 <25 or 26.x",
    );
  }
}

export async function probePackageManager(
  manager: PackageManagerName,
  cwd: string,
  runner: ProcessRunner,
): Promise<string> {
  const supportedMajors = SUPPORTED_MANAGER_MAJORS[manager];
  const supportedVersion = "11.x or 12.x";
  let result: ProcessResult;
  try {
    result = await runner.run(manager, ["--version"], cwd, sanitizeInstallEnvironment());
  } catch (error) {
    throw new CreateUsageError(
      `${manager}@${supportedVersion} could not be probed: ${errorMessage(error)}`,
    );
  }
  const observedVersion = result.stdout?.trim();
  const match = /^(\d+)\.\d+\.\d+$/u.exec(observedVersion ?? "");
  if (result.exitCode !== 0 || match?.[1] === undefined || !supportedMajors.has(match[1])) {
    const observed = result.stdout === undefined ? "<no stdout>" : JSON.stringify(result.stdout);
    throw new CreateUsageError(
      `${manager}@${supportedVersion} is required; ${manager} --version returned ` +
        `exit code ${result.exitCode} and ${observed}`,
    );
  }
  return observedVersion!;
}

function renderNextSteps(
  targetName: string,
  manager: PackageManagerName,
  nativeFilesystem = true,
): string {
  const steps = [`cd ${targetName}`, `${manager} start`];
  if (!nativeFilesystem) {
    const eject = manager === "npm" ? "npx karst eject <outDir>" : "pnpm exec karst eject <outDir>";
    steps.push(
      "",
      "This project has no source folder: its sources exist only in .karst/, which git does not track.",
      `After the first start, \`${eject}\` exports them to a folder.`,
    );
  }
  return steps.join("\n");
}

export async function runCreate(
  rawArgs: readonly string[],
  dependencies: CreateDependencies,
): Promise<number> {
  if (rawArgs.length === 1 && (rawArgs[0] === "--help" || rawArgs[0] === "-h")) {
    dependencies.io.out(CREATE_USAGE);
    return 0;
  }
  if (rawArgs.length === 1 && (rawArgs[0] === "--version" || rawArgs[0] === "-v")) {
    try {
      dependencies.io.out(releaseVersion(dependencies.releaseVersion));
      return 0;
    } catch (error) {
      dependencies.io.error(`karst create: ${errorMessage(error)}`);
      return 1;
    }
  }

  dependencies.prompts.intro(dependencies.releaseVersion);
  try {
    const options = await createProject(rawArgs, dependencies);
    dependencies.prompts.nextSteps(
      renderNextSteps(options.targetDirectory, options.packageManager, options.nativeFilesystem),
    );
    return 0;
  } catch (error) {
    if (error instanceof CreateCancelledError) {
      dependencies.prompts.cancelled(error.message);
      return 0;
    }
    const report = createFailureReport(error);
    for (const line of report.lines) dependencies.io.error(line);
    if (error instanceof CreateUsageError) dependencies.io.error(CREATE_USAGE);
    return report.exitCode;
  }
}

/**
 * `karst create`'s whole generation for `rawArgs` (its options, without `--help` or `--version`):
 * resolve, write the template, copy a local release, install, record the installed files and warm
 * the compile cache. Throws what `createFailureReport` reports.
 */
export async function createProject(
  rawArgs: readonly string[],
  dependencies: CreateDependencies,
): Promise<ResolvedCreate> {
  const options = await resolveOptions(parseOptions(rawArgs), dependencies);
  dependencies.prompts.resolvedConfiguration(configurationSummary(options));
  const allowScripts = lifecycleAllowlist(dependencies.lifecycleScripts);
  const template = embeddedTemplate(
    options.targetName,
    options.karstDependency,
    options.packageManager,
    options.packageManagerVersion,
    options.registryUrl,
    allowScripts,
    options.nativeFilesystem,
    options.starter,
    dependencies.closurePins,
    dependencies.starters,
  );
  const materialized = await dependencies.prompts.withProgress(() =>
    materializeTemplate(options.targetPath, template, dependencies.materializeHooks),
  );
  if (options.localRelease !== undefined) {
    await copyLocalRelease(materialized.targetPath, options.localRelease);
  }
  await installDependencies(
    options.packageManager,
    materialized.targetPath,
    dependencies.processRunner,
    // A registry `karst` is published after the release's cutoff.
    await releaseResolutionEnvironment(
      options.packageManager,
      dependencies.resolutionCutoff,
      options.registryUrl === undefined ? [] : [{ name: "karst", version: options.releaseVersion }],
      {
        publishTime: npmPublishTime(
          dependencies.processRunner,
          materialized.targetPath,
          sanitizeInstallEnvironment(),
        ),
        configured: npmConfiguredBound(
          dependencies.processRunner,
          materialized.targetPath,
          sanitizeInstallEnvironment(),
        ),
      },
    ),
  );
  // The first start finds the files it installed and runs no manager.
  await recordInstalledDependencyFiles(materialized.targetPath);
  await dependencies.warmReleaseCompileCache(materialized.targetPath);
  return { ...options, targetPath: materialized.targetPath };
}

/** A `createProject` failure's lines and exit code, as `karst create` reports it (without usage). */
export function createFailureReport(error: unknown): {
  readonly exitCode: number;
  readonly lines: readonly string[];
} {
  if (error instanceof CreateUsageError)
    return { exitCode: error.exitCode, lines: [error.message] };
  if (error instanceof CreateInstallError)
    return {
      exitCode: error.exitCode,
      lines: [error.message, `To retry: ${error.recoveryCommand}`],
    };
  return { exitCode: 1, lines: [`karst create: ${errorMessage(error)}`] };
}

interface ReleaseFileMetadata {
  readonly version?: unknown;
  readonly lifecycleScripts?: {
    readonly generatedProject?: unknown;
  };
  readonly libraryPartition?: {
    readonly pins?: unknown;
  };
  readonly resolutionCutoff?: unknown;
}

const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const EXACT_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

export function closurePinsOf(value: unknown): readonly ReleaseClosurePin[] {
  if (!Array.isArray(value))
    throw new Error("release metadata has no valid library partition pins");
  return Object.freeze(
    value.map((row: unknown) => {
      const pin = row as Record<string, unknown> | null;
      const keys = pin === null || typeof pin !== "object" ? [] : Object.keys(pin).sort();
      if (
        pin === null ||
        keys.join() !== "dependency,parent,parentVersion,version" ||
        typeof pin.parent !== "string" ||
        !PACKAGE_NAME_PATTERN.test(pin.parent) ||
        typeof pin.parentVersion !== "string" ||
        !EXACT_VERSION_PATTERN.test(pin.parentVersion) ||
        typeof pin.dependency !== "string" ||
        !PACKAGE_NAME_PATTERN.test(pin.dependency) ||
        typeof pin.version !== "string" ||
        !EXACT_VERSION_PATTERN.test(pin.version)
      ) {
        throw new Error("release metadata has an invalid library partition pin");
      }
      return Object.freeze({
        parent: pin.parent,
        parentVersion: pin.parentVersion,
        dependency: pin.dependency,
        version: pin.version,
      });
    }),
  );
}

function readJson(path: URL): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function requiredJson(path: URL, label: string): Record<string, unknown> {
  const value = readJson(path);
  if (value === undefined) throw new Error(`${label} is missing or invalid`);
  return value;
}

function requiredReleaseVersion(value: unknown, label: string): string {
  if (typeof value !== "string" || !FULL_RELEASE_VERSION.test(value)) {
    throw new Error(`${label} must be a full immutable release version`);
  }
  return value;
}

/** The packed release's metadata; a source checkout has none. */
export const RELEASE_METADATA_URL = new URL("../release-metadata.json", import.meta.url);

export function defaultReleaseInputs(): {
  releaseVersion: string;
  lifecycleScripts: readonly string[];
  closurePins: readonly ReleaseClosurePin[];
  resolutionCutoff: string;
} {
  const packageJson = requiredJson(
    new URL("../package.json", import.meta.url),
    "release package.json",
  );
  const metadata = requiredJson(
    RELEASE_METADATA_URL,
    "release-metadata.json",
  ) as ReleaseFileMetadata;
  const packageVersion = requiredReleaseVersion(
    packageJson.version,
    "release package.json version",
  );
  const metadataVersion = requiredReleaseVersion(metadata.version, "release-metadata.json version");
  if (packageVersion !== metadataVersion) {
    throw new Error(
      `release package.json version ${packageVersion} differs from release metadata version ${metadataVersion}`,
    );
  }
  const rows = metadata.lifecycleScripts?.generatedProject;
  if (!Array.isArray(rows) || !rows.every((row): row is string => typeof row === "string")) {
    throw new Error("release metadata has no valid generated lifecycle policy");
  }
  lifecycleAllowlist(rows);
  return {
    releaseVersion: packageVersion,
    lifecycleScripts: rows,
    closurePins: closurePinsOf(metadata.libraryPartition?.pins),
    resolutionCutoff: resolutionCutoffOf(metadata.resolutionCutoff),
  };
}

export function nodeCreateDependencies(
  overrides: CreateDependencyOverrides = {},
): CreateDependencies {
  const explicitReleaseOverride =
    overrides.releaseVersion !== undefined ||
    overrides.version !== undefined ||
    overrides.lifecycleScripts !== undefined ||
    overrides.closurePins !== undefined ||
    overrides.resolutionCutoff !== undefined;
  const release = explicitReleaseOverride
    ? {
        releaseVersion: overrides.releaseVersion ?? overrides.version ?? "",
        lifecycleScripts: overrides.lifecycleScripts ?? [],
        closurePins: overrides.closurePins ?? [],
        resolutionCutoff: overrides.resolutionCutoff,
      }
    : defaultReleaseInputs();
  let libc = "unknown";
  try {
    const report = process.report?.getReport() as { header?: unknown } | undefined;
    const header = report?.header as { glibcVersionRuntime?: unknown } | undefined;
    if (typeof header?.glibcVersionRuntime === "string") libc = "glibc";
  } catch {
    libc = "unknown";
  }
  const releaseVersion = overrides.releaseVersion ?? overrides.version ?? release.releaseVersion;
  const configuredRegistryUrl = process.env.npm_config_registry ?? "";
  return {
    cwd: process.cwd(),
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    environment: {
      platform: process.platform,
      architecture: process.arch,
      libc,
      nodeVersion: process.versions.node,
    },
    registryUrl: configuredRegistryUrl,
    localRelease: configuredRegistryUrl === "" ? discoverLocalRelease(releaseVersion) : undefined,
    lifecycleScripts: release.lifecycleScripts,
    closurePins: release.closurePins,
    resolutionCutoff: release.resolutionCutoff,
    prompts: defaultPrompts,
    processRunner: nodeProcessRunner,
    warmReleaseCompileCache: warmProjectReleaseCompileCache,
    io: {
      out: (message) => console.log(message),
      error: (message) => console.error(message),
    },
    ...overrides,
    releaseVersion,
  };
}

export async function runCreateCli(
  rawArgs: readonly string[],
  overrides: CreateDependencyOverrides = {},
): Promise<number> {
  const dependencies = nodeCreateDependencies(overrides);
  return runCreate(rawArgs, dependencies);
}

export { embeddedTemplate };
export type { EmbeddedTemplate, EmbeddedTemplateFile } from "./create-templates.js";
