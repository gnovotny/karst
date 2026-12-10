/**
 * The dependency transaction (`docs/specs/project.md#packages`). Every change to `package.json`, the lockfile
 * or `.karst/vendor/` takes one path, whether it comes from a `dependency_*` operation, a change
 * observed on disk or a restore:
 *
 * 1. keep the current dependency-file bytes;
 * 2. under `packages.approval: "explicit"`, resolve the candidate lockfile alone and hold a change
 *    that adds package names for confirmation;
 * 3. install in place with the project's manager, strict script policy off, and run the
 *    release check;
 * 4. admit the candidate: the runtime serves the candidate dependency state and assesses the
 *    accepted source with the candidate files under it;
 * 5. accept: a revision recording the files is accepted and the service keeps serving the new
 *    dependency identity, without closing;
 * 6. refuse or decline: write the kept bytes back and run a frozen incremental install. While a
 *    start is held nothing serves, so its session keeps a refused candidate instead (`kept`).
 *
 * Steps 3–6 run with no other gate mutation in flight (`exclusive`), so no patch is type-checked
 * against a candidate. Transactions run one at a time.
 *
 * Vendoring URL imports is a change of the same kind: its install step fetches the
 * URLs into `.karst/vendor/` (`url-vendoring.ts`) instead of running the manager, and a refusal
 * writes the kept files back without an install, since `node_modules` did not change.
 */
import { spawn } from "node:child_process";
import { existsSync, watch, type FSWatcher } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectDependencyFileV1 } from "@karst/atlas";
import type { AcceptedProjectRevisionV3 } from "@karst/authoring/project-session";
import { canonicalJsonBytes, hashCanonicalId, sha512Integrity } from "@karst/crypto";
import { DependencyRefusal } from "@karst/dependencies/diagnostics";
import { inPool } from "@karst/dependencies/installer";
import {
  NPM_REGISTRY,
  parseLockfile,
  parseProjectManifest,
  type Lockfile,
  type ProjectManifest,
} from "@karst/dependencies/lockfile";
import { releasePeerWarnings } from "@karst/dependencies/release";
import { LOCAL_KARST_RELEASE_SPECIFIER } from "@karst/dependencies/specifier";
import {
  MAX_ENDED,
  MAX_VERSION,
  type DependencyChangeDiagnosticV1,
  type DependencyChangeOriginV1,
  type DependencyChangeResultV2,
  type DependencyChangeStatusV2,
  type DependencyNewPackageV1,
  type DependencyOperationV1,
  type DependencyVersionChangeV2,
  type DirectDependencyV1,
} from "@karst/authoring-surface/dependency-change-contract";
import type { ProjectActivityEmit } from "./activity.js";
import { projectInspectDiagnosticFrom, type ProjectInspectDiagnostic } from "./control-protocol.js";
import type { KarstPackageApproval } from "./definition.js";
import {
  dependencyContentIds,
  type DependencyContentIds,
  identifyDependencyFiles,
  type IdentifiedDependencyFilesV1,
  readProjectDependencyFiles,
  sameProjectDependencyFiles,
  writeProjectDependencyFiles,
} from "./dependency-files.js";
import { errorDetail, isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  dependencyChangeNotApproved,
  dependencyChangeRefused,
  dependencyFilesUnreadable,
  dependencyInstallFailed,
  dependencyInstallScriptSkipped,
  dependencyRequestRefused,
  projectRuntimeFailed,
  releaseArchiveMismatch,
} from "./diagnostics.js";
import { UNSPLASH_KEY_ENV } from "@karst/os/photo-search";
import type { FinalAuthoringDeliveryV1 } from "./project-authoring-invocation.js";
import { HistoryStateError } from "./project-history-diagnostics.js";
import { vendorUrlImports, type UrlFetch } from "./url-vendoring.js";
import {
  karstArchiveIntegrityOf,
  readProjectDependenciesOf,
  type ProjectDependencies,
  type RunningReleaseDependencies,
} from "./project-dependencies.js";
import { RELEASE_DIRECT_PACKAGES } from "./release-direct-packages.js";

export type DependencyManager = "pnpm" | "npm";

/** Runs `manager args` in `root`; throws KST_DEPENDENCY_NOT_INSTALLED `install-failed` with the output's tail. */
export type DependencyManagerRunner = (
  root: string,
  manager: DependencyManager,
  args: readonly string[],
) => Promise<void>;

/** The outcome of admitting an installed candidate (step 4–5), from the runtime. */
export type DependencyAdmissionOutcomeV1 =
  | {
      readonly kind: "accepted";
      readonly acceptedRevisionId: string;
      /** Deliver the accepted revision; called after the exclusive section ends. */
      deliver(): Promise<void>;
    }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly DependencyChangeDiagnosticV1[];
    }
  /**
   * A held start's session refused the candidate and keeps it: nothing serves, so nothing is written
   * back, and the session's context and basis files follow the candidate. `diagnostics` is the
   * start's hold row, then the refusal's rows.
   */
  | {
      readonly kind: "kept";
      readonly diagnostics: readonly DependencyChangeDiagnosticV1[];
    };

/** The candidate dependency state served while a restore admits under it. */
interface DependencyAdoptionV1<Host, Context> {
  readonly host: Host;
  readonly derivationContext: Context;
  /** Delivers the restored revision inside the exclusive section, without waiting on its gate. */
  readonly deliver: DependencySectionDeliveryV1;
  /** Keep serving the adopted state and release the prior one. */
  keep(): Promise<void>;
  /** Serve the prior state again and release the adopted one. */
  revert(): Promise<void>;
}

/** What the runtime gives the transaction inside its exclusive section. */
export interface DependencyAdmissionPortV1<Host = unknown, Context = unknown> {
  /** Serve `dependencies`, assess the accepted source with `files` under them, and commit. */
  admit(input: {
    readonly files: readonly ProjectDependencyFileV1[];
    readonly dependencies: ProjectDependencies;
    readonly changeId: string;
    readonly origin: DependencyChangeOriginV1;
  }): Promise<DependencyAdmissionOutcomeV1>;
  /** Serve `dependencies` for an admission the caller runs (restore). */
  adopt(dependencies: ProjectDependencies): Promise<DependencyAdoptionV1<Host, Context>>;
}

interface DependencySessionPortV1<Host = unknown, Context = unknown> {
  /**
   * The dependency files the serving dependency state was installed from: the latest accepted
   * revision's, or the last change a held start's session kept; null before the first accepted
   * revision.
   */
  acceptedFiles(): Promise<readonly ProjectDependencyFileV1[] | null>;
  /** The dependency identity the service serves. */
  currentIdentity(): string;
  /** A coded error while no dependency change can be admitted (a historical view is selected). */
  deferral(): Promise<Error | undefined>;
  /**
   * Resolves once no held start is resuming a repair (one committed, and the start has not ended):
   * an operation, an observed change and a confirmation wait for it before their turn, so none
   * moves the head under the start's recovery. Vendoring and restore do not wait: the start's end
   * may wait for them (a resumed folder save's URL imports).
   */
  settled?(): Promise<void>;
  /**
   * Run `operation` with no other gate mutation in flight. With `yieldTurn`, a held start that
   * resumes its repair makes it throw {@link DependencyTurnYieldV1} before `operation` runs.
   */
  exclusive<T>(
    operation: (admission: DependencyAdmissionPortV1<Host, Context>) => Promise<T>,
    options?: { readonly yieldTurn?: boolean },
  ): Promise<T>;
}

/**
 * What a change's turns share: the change's id, kept across turns (an observed change's while its
 * files stay the same), and the id whose start they announced.
 */
interface SettledTurnV1 {
  started?: string;
  changeId?: string;
  files?: readonly ProjectDependencyFileV1[];
}

/**
 * Thrown by the session port's `exclusive` before its gate section, when a held start's repair
 * committed while the change waited for it: the change leaves its transaction turn, waits for the
 * start to end (`settled`) and runs again in a new turn. Nothing irreversible ran: the install
 * runs inside the gate section.
 */
export class DependencyTurnYieldV1 extends Error {
  constructor() {
    super("a held start resumes its repair; the dependency change runs again once it ended");
    this.name = "DependencyTurnYieldV1";
  }
}

/**
 * How a transaction changes the dependency files and `node_modules`: the project's
 * manager (`managerInstaller`), or the Karst installer in the browser runtime. `files` are the
 * dependency files the step starts from; each method refuses coded when it cannot run on them.
 */
export interface DependencyInstaller {
  /** Refuses when no step can run on `files` (KST_DEPENDENCY_NOT_INSTALLED `no-lockfile`; the browser runtime's pnpm KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED). */
  check(files: readonly ProjectDependencyFileV1[]): void;
  /** Install the files on disk as they are, completing a lockfile that does not satisfy `package.json`. */
  installAsFound(files: readonly ProjectDependencyFileV1[]): Promise<void>;
  /** Write the candidate files of `operation` (null: complete the lockfile) and leave `node_modules` as it is. */
  resolveOnly(
    files: readonly ProjectDependencyFileV1[],
    operation: DependencyOperationV1 | null,
    declared: ReadonlySet<string>,
  ): Promise<void>;
  /** Write and install the candidate files of `operation`. */
  apply(
    files: readonly ProjectDependencyFileV1[],
    operation: DependencyOperationV1,
    declared: ReadonlySet<string>,
  ): Promise<void>;
}

/** The project's manager as the transaction's installer; `runManager` spawns it. */
function managerInstaller(
  root: string,
  runManager: DependencyManagerRunner = runDependencyManager,
): DependencyInstaller {
  return Object.freeze<DependencyInstaller>({
    check: (files) => {
      dependencyManagerOf(files);
    },
    installAsFound: async (files) => {
      const manager = dependencyManagerOf(files);
      await recordedInstall(root, () =>
        runManager(root, manager, dependencyInstallArgs(manager, root)),
      );
    },
    resolveOnly: async (files, operation, declared) => {
      const manager = dependencyManagerOf(files);
      await runManager(root, manager, lockfileOnlyArgs(manager, operation, declared));
      // npm 12.0.2: `--package-lock-only` also rewrites the hidden lockfile
      // (`node_modules/.package-lock.json`) to the candidate tree although nothing was installed.
      // A later `npm install` trusts it and reports "up to date": `npm install ms@2.1.3
      // --package-lock-only` over an installed ms@2.1.2, then `npm install`, keeps 2.1.2. Without
      // the hidden lockfile npm reads the installed folders.
      if (manager === "npm")
        await rm(join(root, "node_modules", ".package-lock.json"), { force: true });
    },
    apply: async (files, operation, declared) => {
      const manager = dependencyManagerOf(files);
      await recordedInstall(root, () =>
        runManager(root, manager, operationArgs(manager, operation, declared)),
      );
    },
  });
}

/**
 * Karst's record of the dependency files a package manager last installed into `node_modules`
 * on a local project. A start whose files match it and the accepted
 * revision runs no manager. Every manager run that changes `node_modules` removes it first and
 * writes it after success, so an interrupted install leaves none; it lives in `node_modules`, so
 * removing the tree removes it too.
 */
const LOCAL_INSTALL_RECORD = "node_modules/.karst-installed.json";
const LOCAL_INSTALL_RECORD_SCHEMA = "karst.local-install.v2";

async function clearInstalledDependencyFiles(root: string): Promise<void> {
  await rm(join(root, ...LOCAL_INSTALL_RECORD.split("/")), { force: true });
}

/**
 * Record the dependency files on disk as installed, after a manager install succeeded, and answer
 * them with their content ids; a file equal to one of `known` keeps its id. Without a
 * `node_modules` the manager installed nothing: nothing is read or recorded, and the answer is
 * undefined.
 */
export async function recordInstalledDependencyFiles(
  root: string,
  known: IdentifiedDependencyFilesV1 | null = null,
): Promise<IdentifiedDependencyFilesV1 | undefined> {
  if (!existsSync(join(root, "node_modules"))) return undefined;
  const files = await identifyDependencyFiles(await readProjectDependencyFiles(root), known);
  await writeFile(
    join(root, ...LOCAL_INSTALL_RECORD.split("/")),
    `${JSON.stringify({ schema: LOCAL_INSTALL_RECORD_SCHEMA, files: installedFilesDigest(files) })}\n`,
  );
  return files;
}

/** The install record's digest: each file's path and content id, in roster order. */
function installedFilesDigest(files: IdentifiedDependencyFilesV1): string {
  return hashCanonicalId(
    "b3:",
    canonicalJsonBytes(files.files.map((file) => [file.path, files.contentIds.get(file.path)!])),
  );
}

/** Whether the install record names exactly `files`. */
async function installedDependencyFilesAre(
  root: string,
  files: IdentifiedDependencyFilesV1,
): Promise<boolean> {
  let record: unknown;
  try {
    record = JSON.parse(await readFile(join(root, ...LOCAL_INSTALL_RECORD.split("/")), "utf8"));
  } catch {
    return false;
  }
  const row = record as { schema?: unknown; files?: unknown } | null;
  return row?.schema === LOCAL_INSTALL_RECORD_SCHEMA && row.files === installedFilesDigest(files);
}

/**
 * Refuses KST_RELEASE_ARCHIVE_MISMATCH when the lockfile on disk locks `karst` to the release
 * archive at an integrity the project's `.karst-release/karst.tgz` does not have (#6549): npm and
 * pnpm install a `file:` tarball from their content cache by that integrity, so the install would
 * run another build. `karst create` and `karst upgrade` write the archive and its entry together.
 */
async function assertOwnReleaseArchive(
  root: string,
  parsed: Lockfile | null | undefined,
): Promise<void> {
  let lockfile = parsed;
  if (lockfile === undefined) {
    const lockfiles: { "package-lock.json"?: Uint8Array; "pnpm-lock.yaml"?: Uint8Array } = {};
    for (const file of await readProjectDependencyFiles(root))
      if (file.path === "package-lock.json" || file.path === "pnpm-lock.yaml")
        lockfiles[file.path] = file.bytes;
    try {
      lockfile = parseLockfile(lockfiles);
    } catch (error) {
      // The release check, which runs before every install, refuses a lockfile that does not parse.
      if (error instanceof DependencyRefusal) return;
      throw error;
    }
  }
  if (lockfile === null) return;
  const recorded = karstArchiveIntegrityOf(lockfile);
  if (recorded === null) return;
  let archive: string | null;
  try {
    archive = sha512Integrity(
      await readFile(join(root, LOCAL_KARST_RELEASE_SPECIFIER.slice("file:".length))),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    archive = null;
  }
  if (archive === recorded) return;
  throw releaseArchiveMismatch(
    lockfile.manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json",
    recorded,
    archive,
  );
}

/**
 * A manager run that changes `node_modules`, between removing and writing the install record;
 * answers the files on disk after it (`recordInstalledDependencyFiles`). It first refuses a lock
 * entry for another `karst` build (`assertOwnReleaseArchive`), from `lockfile` when the caller's
 * release check already parsed the files on disk.
 */
async function recordedInstall(
  root: string,
  run: () => Promise<void>,
  known: IdentifiedDependencyFilesV1 | null = null,
  lockfile?: Lockfile | null,
): Promise<IdentifiedDependencyFilesV1 | undefined> {
  await assertOwnReleaseArchive(root, lockfile);
  await clearInstalledDependencyFiles(root);
  await run();
  return recordInstalledDependencyFiles(root, known);
}

export interface DependencyTransactionInput<Host = unknown, Context = unknown> {
  readonly root: string;
  readonly release: RunningReleaseDependencies | null;
  readonly approval: () => KarstPackageApproval;
  readonly session: DependencySessionPortV1<Host, Context>;
  readonly emit: ProjectActivityEmit;
  /** Test seam of `managerInstaller`; production spawns the manager. */
  readonly runManager?: DependencyManagerRunner;
  /** Where the transaction installs; defaults to `managerInstaller(root, runManager)`. */
  readonly installer?: DependencyInstaller;
  /** Registry maintainer names of `name` (test seam); production reads the registry. */
  readonly maintainers?: (name: string) => Promise<readonly string[]>;
  /** The dependency state of `files` with the release check (test seam). */
  readonly resolve?: (files: readonly ProjectDependencyFileV1[]) => Promise<ProjectDependencies>;
  /** The fetch of URL imports (test seam); production uses the global `fetch`. */
  readonly fetch?: UrlFetch;
  /**
   * The content ids the service knows (the start's); each read of candidate or kept files hashes
   * only a file whose bytes it holds no id for, and keeps that id.
   */
  readonly contentIds?: DependencyContentIds;
}

/** An accepted delivery that does not wait on the gate the exclusive section holds. */
export type DependencySectionDeliveryV1 = (
  accepted: AcceptedProjectRevisionV3,
) => Promise<FinalAuthoringDeliveryV1>;

export interface DependencyRestoreInput<Host, Context, T> {
  /** The restored revision's dependency files, before their release entries are rebased. */
  readonly files: readonly ProjectDependencyFileV1[];
  /** Admit the restore under the installed files; receives the files it must record. */
  admit(input: {
    readonly host: Host;
    readonly derivationContext: Context;
    readonly files: readonly ProjectDependencyFileV1[];
    /**
     * Call once the restore committed, before it delivers: the service then serves the restored
     * dependency state, which the accepted revision names.
     */
    readonly committed: () => Promise<void>;
    /** Delivers the restored revision: the restore runs inside the exclusive section. */
    readonly deliver: DependencySectionDeliveryV1;
  }): Promise<T>;
  /** Whether `value` accepted a revision; otherwise the kept files are written back. */
  committed(value: T): boolean;
}

export interface DependencyTransactionsV1<Host = unknown, Context = unknown> {
  /** Run one operation; resolves when it is accepted, unchanged, held for approval or refused. */
  run(operation: DependencyOperationV1): Promise<DependencyChangeResultV2>;
  /** Resolve the held change `changeId`: install it (`accept`) or write the kept files back. */
  confirm(changeId: string, accept: boolean): Promise<DependencyChangeResultV2>;
  /** Compare the files on disk with the accepted ones and run an observed change. */
  check(retry?: boolean): Promise<void>;
  /**
   * Vendor the authored URL imports `urls` as a change with origin `"vendor"`. It
   * resolves when the change is accepted or refused; an accepted revision is delivered after.
   * The gate calls it for a source change it refused with KST_URL_IMPORT_NOT_VENDORED, outside any gate hold.
   */
  vendor(urls: readonly string[]): Promise<DependencyChangeResultV2>;
  /** Restore dependency files through the transaction. */
  restore<T>(input: DependencyRestoreInput<Host, Context, T>): Promise<T>;
  status(): Pick<DependencyChangeStatusV2, "pending" | "last" | "ended" | "waiting">;
  /** The latest accepted revision's direct dependencies ({@link directDependenciesOf}); empty before one. */
  direct(): Promise<readonly DirectDependencyV1[]>;
  /** The held diagnostic of the last observed change that could not run. */
  diagnostics(): readonly ProjectInspectDiagnostic[];
  close(): Promise<void>;
}

const RELEASE_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(RELEASE_DIRECT_PACKAGES),
  "karst",
]);
const DEPENDENCY_GROUPS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
/** Installs of one observed change while its files keep changing under the install. */
const MAX_INSTALLS = 3;
const OUTPUT_TAIL_BYTES = 4096;

const INHERITED_MANAGER_ENVIRONMENT =
  /^(?:npm|pnpm)_(?:config|package|lifecycle)_|^(?:npm_execpath|npm_node_execpath|npm_command|INIT_CWD|PNPM_SCRIPT_SRC_DIR|NODE_OPTIONS)$/iu;

/**
 * The manager's environment: the service's own, without settings a parent manager run injected or
 * the photo search key (a package script could read it), and with strict script policy off, so an
 * unreviewed script is skipped.
 */
export function dependencyInstallEnvironment(
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (key !== UNSPLASH_KEY_ENV && !INHERITED_MANAGER_ENVIRONMENT.test(key))
      environment[key] = value;
  }
  environment.npm_config_strict_allow_scripts = "false";
  environment.pnpm_config_strict_dep_builds = "false";
  return environment;
}

/** The production runner: spawn the manager and keep the tail of its output for KST_DEPENDENCY_NOT_INSTALLED. */
export const runDependencyManager: DependencyManagerRunner = async (root, manager, args) => {
  const shell = `${manager} ${args.join(" ")}`;
  const outcome = await new Promise<{ code: number | null; output: string; error?: Error }>(
    (resolve) => {
      let output = "";
      const child = spawn(manager, [...args], {
        cwd: root,
        env: dependencyInstallEnvironment(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      const collect = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL_BYTES);
      };
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      child.once("error", (error) => resolve({ code: null, output, error }));
      child.once("close", (code) => resolve({ code, output }));
    },
  );
  if (outcome.code === 0) return;
  const reason =
    outcome.error === undefined
      ? `exited ${String(outcome.code)}`
      : `could not start: ${outcome.error.message}`;
  const tail = outcome.output.trim().split("\n").slice(-12).join("\n");
  throw dependencyInstallFailed(
    manager,
    "install-failed",
    shell,
    `${shell} ${reason}${tail === "" ? "" : `\n${tail}`}`,
  );
};

/** The manager the lockfile names; KST_DEPENDENCY_NOT_INSTALLED `no-lockfile` without one. Both lockfiles: the release check refuses (KST_MULTIPLE_LOCKFILES). */
function dependencyManagerOf(
  files: readonly Pick<ProjectDependencyFileV1, "path">[],
): DependencyManager {
  if (files.some((file) => file.path === "pnpm-lock.yaml")) return "pnpm";
  if (files.some((file) => file.path === "package-lock.json")) return "npm";
  throw dependencyInstallFailed(
    null,
    "no-lockfile",
    "",
    "the project has no package-lock.json or pnpm-lock.yaml, so no package manager owns its dependencies",
  );
}

/**
 * The install of files as they are: frozen when the lockfile satisfies the manifest, otherwise
 * updating the lockfile in place and keeping unrelated locks. pnpm's freeze is
 * explicit, since pnpm freezes the lockfile under `CI`; npm uses `ci` only without `node_modules`.
 */
export function dependencyInstallArgs(manager: DependencyManager, root: string): readonly string[] {
  if (manager === "pnpm") return ["install", "--no-frozen-lockfile", "--prefer-frozen-lockfile"];
  return existsSync(join(root, "node_modules"))
    ? ["install", "--no-audit", "--no-fund"]
    : ["ci", "--no-audit", "--no-fund"];
}

/**
 * Start: install the latest accepted revision's dependency files, so the service opens on
 * accepted state, and keep the files on disk: when they differ (edited while the service was
 * stopped), the running service runs them as an observed change, with approval and write-back.
 * `check` is the release check of the files it installs. Files that match the install record
 * (`LOCAL_INSTALL_RECORD`) and the accepted revision, or the record alone when there is no accepted
 * revision (a project `karst create` installed), install nothing: no manager runs. Returns the
 * installed files with their content ids; a file equal to an accepted one takes the accepted id,
 * so each file is hashed at most once.
 */
export async function installAcceptedDependencyFiles(input: {
  readonly root: string;
  /** Null without an accepted revision that records them: the files on disk are installed unless the record names them. */
  readonly accepted: IdentifiedDependencyFilesV1 | null;
  readonly runManager: DependencyManagerRunner;
  readonly check: (
    files: IdentifiedDependencyFilesV1,
  ) => Promise<{ readonly lockfile: () => Lockfile | null } | void>;
}): Promise<IdentifiedDependencyFilesV1> {
  const found = await identifyDependencyFiles(
    await readProjectDependencyFiles(input.root),
    input.accepted,
  );
  // `identifyDependencyFiles` answers the accepted roster itself when the files equal it.
  const unchanged = input.accepted === null || found.files === input.accepted.files;
  // Files unchanged since the last install and since the accepted revision, if any: no manager
  // runs, and the caller's read of the returned files performs the release check.
  if (unchanged && (await installedDependencyFilesAre(input.root, found))) return found;
  const install = async (files: IdentifiedDependencyFilesV1) => {
    const checked = await input.check(files);
    const manager = dependencyManagerOf(files.files);
    return (
      (await recordedInstall(
        input.root,
        () => input.runManager(input.root, manager, dependencyInstallArgs(manager, input.root)),
        files,
        checked?.lockfile(),
      )) ??
      // A manager that left no `node_modules`: nothing was recorded, so read the files here.
      identifyDependencyFiles(await readProjectDependencyFiles(input.root), files)
    );
  };
  if (unchanged) return install(found);
  // The edited files are copied out before the accepted ones replace them, so a failed write-back
  // leaves them on disk, not only in memory; the copy goes once they are back.
  const preserved = `.karst/state/dependency-edits/${String(Date.now())}`;
  await writeProjectDependencyFiles(join(input.root, ...preserved.split("/")), found.files);
  let installed: IdentifiedDependencyFilesV1 | undefined;
  let failure: unknown;
  try {
    await writeProjectDependencyFiles(input.root, input.accepted.files);
    installed = await install(input.accepted);
  } catch (error) {
    failure = error;
  }
  try {
    await writeProjectDependencyFiles(input.root, found.files);
  } catch (error) {
    throw dependencyFilesUnreadable(
      preserved,
      "write-back-failed",
      `the dependency files edited while the service was stopped could not be written back; they are kept in ${preserved}`,
      error,
    );
  }
  await rm(join(input.root, ...preserved.split("/")), { recursive: true, force: true });
  if (installed === undefined) throw failure;
  return installed;
}

/** The lockfile-only resolution of an operation or of the files as they are (step 2). */
function lockfileOnlyArgs(
  manager: DependencyManager,
  operation: DependencyOperationV1 | null,
  declared: ReadonlySet<string>,
): readonly string[] {
  if (manager === "pnpm") {
    if (operation === null) return ["install", "--lockfile-only"];
    return [...operationArgs("pnpm", operation, declared), "--lockfile-only"];
  }
  if (operation === null) return ["install", "--package-lock-only", "--no-audit", "--no-fund"];
  return [...operationArgs("npm", operation, declared), "--package-lock-only"];
}

/**
 * The in-place install of an operation (step 3). `add` without a range takes `^<latest>`.
 * `declared` is what the files the manager runs on declare.
 */
function operationArgs(
  manager: DependencyManager,
  operation: DependencyOperationV1,
  declared: ReadonlySet<string>,
): readonly string[] {
  if (operation.kind === "add" || (operation.kind === "update" && operation.range !== undefined)) {
    const spec =
      operation.range === undefined ? operation.name! : `${operation.name!}@${operation.range}`;
    const dev = operation.kind === "add" && operation.dev === true;
    return manager === "pnpm"
      ? ["add", ...(dev ? ["--save-dev"] : []), spec]
      : ["install", ...(dev ? ["--save-dev"] : []), "--no-audit", "--no-fund", spec];
  }
  if (operation.kind === "remove") {
    return manager === "pnpm"
      ? ["remove", operation.name]
      : ["uninstall", "--no-audit", "--no-fund", operation.name];
  }
  // Without a name every project dependency moves inside its declared range. The names are
  // explicit: a bare `update` also moves the release closure's ranged transitive pins, which the
  // release check then refuses.
  const names =
    operation.name === undefined
      ? [...declared].filter((name) => !RELEASE_NAMES.has(name)).sort()
      : [operation.name];
  return manager === "pnpm"
    ? ["update", ...names]
    : ["update", "--no-audit", "--no-fund", ...names];
}

function fileOf(files: readonly ProjectDependencyFileV1[], path: string): Uint8Array | undefined {
  return files.find((file) => file.path === path)?.bytes;
}

function manifestOf(files: readonly ProjectDependencyFileV1[]): Record<string, unknown> {
  const bytes = fileOf(files, "package.json");
  if (bytes === undefined) return {};
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function declaredNames(files: readonly ProjectDependencyFileV1[]): ReadonlySet<string> {
  const manifest = manifestOf(files);
  return new Set(
    DEPENDENCY_GROUPS.flatMap((group) => {
      const row = manifest[group];
      return row !== null && typeof row === "object" && !Array.isArray(row) ? Object.keys(row) : [];
    }),
  );
}

/** Dependency groups in the order a name declared in several takes its specifier from. */
const INSTALLED_GROUPS = [
  "dependencies",
  "optionalDependencies",
  "devDependencies",
  "peerDependencies",
] as const;

/**
 * The direct dependencies `files` declare, sorted by name: each with the specifier of the first
 * group in {@link INSTALLED_GROUPS} that declares it and the version the lockfile's root locks.
 */
export function directDependenciesOf(
  files: readonly ProjectDependencyFileV1[],
): readonly DirectDependencyV1[] {
  const bytes = fileOf(files, "package.json");
  if (bytes === undefined) return Object.freeze([]);
  const npm = fileOf(files, "package-lock.json");
  const pnpm = fileOf(files, "pnpm-lock.yaml");
  return directOf(
    parseProjectManifest(bytes),
    parseLockfile({
      ...(npm === undefined ? {} : { "package-lock.json": npm }),
      ...(pnpm === undefined ? {} : { "pnpm-lock.yaml": pnpm }),
    }),
  );
}

/** {@link directDependenciesOf} over a parsed manifest and lockfile. */
function directOf(
  manifest: ProjectManifest,
  lockfile: Lockfile | null,
): readonly DirectDependencyV1[] {
  const rows = new Map<string, DirectDependencyV1>();
  for (const group of INSTALLED_GROUPS) {
    for (const [name, range] of Object.entries(manifest[group])) {
      if (rows.has(name)) continue;
      const key = lockfile?.root[name];
      rows.set(
        name,
        Object.freeze({
          name,
          range,
          version: (key === undefined ? undefined : lockfile!.instances.get(key)?.version) ?? null,
          dev: group === "devDependencies",
          release: RELEASE_NAMES.has(name),
        }),
      );
    }
  }
  return Object.freeze([...rows.values()].sort((a, b) => (a.name < b.name ? -1 : 1)));
}

/** The direct dependencies of a parsed dependency state. */
function directOfDependencies(dependencies: ProjectDependencies): readonly DirectDependencyV1[] {
  return directOf(dependencies.manifest, dependencies.lockfile());
}

/**
 * The direct dependencies whose locked version an accepted change moved, a package it declared or
 * removed included (`DependencyChangeResultV2.changed`), sorted by name. One no lockfile locks on
 * either side is not listed. Empty when the kept state did not resolve (accepted files from before
 * this release) or a lockfile does not parse: the change is accepted either way. A restore's result
 * lists none: nothing reads it, and its kept state is not resolved.
 */
function directVersionChanges(
  before: ProjectDependencies | null,
  after: ProjectDependencies,
): readonly DependencyVersionChangeV2[] {
  if (before === null) return Object.freeze([]);
  let from: Map<string, string | null>;
  let to: Map<string, string | null>;
  try {
    from = new Map(directOfDependencies(before).map((row) => [row.name, row.version]));
    to = new Map(directOfDependencies(after).map((row) => [row.name, row.version]));
  } catch {
    return Object.freeze([]);
  }
  const changes: DependencyVersionChangeV2[] = [];
  for (const name of new Set([...from.keys(), ...to.keys()])) {
    const was = from.get(name) ?? null;
    const now = to.get(name) ?? null;
    // A version past the contract's bound (a long tarball locator) is left out, not refused.
    if (was !== now && (was?.length ?? 0) <= MAX_VERSION && (now?.length ?? 0) <= MAX_VERSION)
      changes.push(Object.freeze({ name, from: was, to: now }));
  }
  return Object.freeze(changes.sort((a, b) => (a.name < b.name ? -1 : 1)));
}

/** KST_DEPENDENCY_REQUEST_INVALID for an operation that cannot run: release packages change only through `karst upgrade`. */
function requestRefusal(
  operation: DependencyOperationV1,
  files: readonly ProjectDependencyFileV1[],
): Error | undefined {
  const name = operation.name;
  if (name !== undefined && RELEASE_NAMES.has(name)) {
    return dependencyRequestRefused(
      operation.kind,
      name,
      "release-package",
      `${name} is a release package; it changes only with \`karst upgrade\``,
    );
  }
  if (
    (operation.kind === "remove" || (operation.kind === "update" && name !== undefined)) &&
    !declaredNames(files).has(name!)
  ) {
    return dependencyRequestRefused(
      operation.kind,
      name!,
      "not-declared",
      `package.json declares no dependency ${name!}`,
    );
  }
  if (
    operation.kind === "update" &&
    name === undefined &&
    [...declaredNames(files)].every((declared) => RELEASE_NAMES.has(declared))
  ) {
    return dependencyRequestRefused(
      "update",
      "",
      "no-dependencies",
      "package.json declares no project dependency to update",
    );
  }
  return undefined;
}

/** `name@version` of every lockfile instance. */
function instanceIds(lockfile: Lockfile | null): ReadonlySet<string> {
  return new Set(
    [...(lockfile?.instances.values() ?? [])].map((row) => `${row.name}@${row.version}`),
  );
}

/** pnpm records the builds it skipped in `node_modules/.modules.yaml` (JSON since pnpm 11). */
async function pnpmIgnoredBuilds(root: string): Promise<ReadonlySet<string>> {
  try {
    const text = await readFile(join(root, "node_modules", ".modules.yaml"), "utf8");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = (await import("yaml")).parse(text);
    }
    const ignored = (value as { ignoredBuilds?: unknown } | null)?.ignoredBuilds;
    return new Set(
      Array.isArray(ignored) ? ignored.filter((row): row is string => typeof row === "string") : [],
    );
  } catch {
    return new Set();
  }
}

/** Skipped-script and peer-range warnings of the packages `next` adds over `kept`. */
async function installWarnings(
  root: string,
  kept: ProjectDependencies | null,
  next: ProjectDependencies,
  files: readonly ProjectDependencyFileV1[],
  release: RunningReleaseDependencies | null,
): Promise<readonly DependencyChangeDiagnosticV1[]> {
  const lockfile = next.lockfile();
  if (lockfile === null) return [];
  const before = instanceIds(kept?.lockfile() ?? null);
  const added = [...lockfile.instances.values()].filter(
    (row) => !before.has(`${row.name}@${row.version}`),
  );
  const warnings: DependencyChangeDiagnosticV1[] = [];
  const seen = new Set<string>();
  if (lockfile.manager === "npm") {
    const allowed = manifestOf(files).allowScripts;
    const allows = (name: string) =>
      allowed !== null &&
      typeof allowed === "object" &&
      (allowed as Record<string, unknown>)[name] === true;
    for (const row of added) {
      const id = `${row.name}@${row.version}`;
      if (row.hasInstallScript === true && !allows(row.name) && !seen.has(id)) {
        seen.add(id);
        warnings.push(
          projectInspectDiagnosticFrom(dependencyInstallScriptSkipped(row.name, row.version)),
        );
      }
    }
  } else {
    const ignored = await pnpmIgnoredBuilds(root);
    for (const row of added) {
      const id = `${row.name}@${row.version}`;
      if (ignored.has(id) && !seen.has(id)) {
        seen.add(id);
        warnings.push(
          projectInspectDiagnosticFrom(dependencyInstallScriptSkipped(row.name, row.version)),
        );
      }
    }
  }
  const versions = release?.packages.packages ?? { ...RELEASE_DIRECT_PACKAGES };
  for (const warning of releasePeerWarnings(
    lockfile,
    versions,
    added.map((row) => row.key),
  )) {
    warnings.push(diagnosticOf(new DependencyRefusal(warning)));
  }
  return Object.freeze(warnings);
}

/** Registry maintainer lookups in flight at once. */
const MAINTAINER_LOOKUPS = 8;

/**
 * `lookup` of every name, in `names` order, at most `MAINTAINER_LOOKUPS` at once. A failure
 * rejects with the error of the first failing name in `names` order, as one lookup at a time
 * would: `inPool` starts names in order and none after a failure, so every earlier name has
 * settled when it rejects.
 */
async function maintainersOf(
  names: readonly string[],
  lookup: (name: string) => Promise<readonly string[]>,
): Promise<readonly (readonly string[])[]> {
  const found: (readonly string[])[] = [];
  const failures = new Map<number, unknown>();
  try {
    await inPool(
      names.map((name, index) => ({ name, index })),
      MAINTAINER_LOOKUPS,
      async ({ name, index }) => {
        try {
          found[index] = await lookup(name);
        } catch (error) {
          failures.set(index, error);
          throw error;
        }
      },
    );
  } catch {
    throw failures.get(Math.min(...failures.keys()));
  }
  return found;
}

async function registryMaintainers(name: string): Promise<readonly string[]> {
  const url = `${NPM_REGISTRY}${name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name)}`;
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return [];
    const body = (await response.json()) as { maintainers?: unknown };
    return Object.freeze(
      Array.isArray(body.maintainers)
        ? body.maintainers.flatMap((row) =>
            row !== null &&
            typeof row === "object" &&
            typeof (row as { name?: unknown }).name === "string"
              ? [(row as { name: string }).name]
              : [],
          )
        : [],
    );
  } catch {
    return [];
  }
}

/** The coded diagnostic of `error`; an uncoded failure is a system fault. */
function diagnosticOf(error: unknown): DependencyChangeDiagnosticV1 {
  if (error instanceof DependencyRefusal) {
    return projectInspectDiagnosticFrom({ ...error.diagnostic, message: error.message });
  }
  if (isProjectDiagnosticError(error) || error instanceof HistoryStateError)
    return projectInspectDiagnosticFrom(error);
  return projectInspectDiagnosticFrom(
    projectRuntimeFailed("dependency-transaction", errorDetail(error)),
  );
}

/** `error` as a thrown coded error: a restore's caller reports it as its refusal. */
function codedError(error: unknown): unknown {
  if (!(error instanceof DependencyRefusal)) return error;
  const diagnostic = diagnosticOf(error);
  return Object.assign(new Error(diagnostic.message), diagnostic);
}

/** A hold that can clear without a change of the files: a failed install, a historical view. */
function retryable(error: unknown): boolean {
  return (
    error instanceof HistoryStateError ||
    (isProjectDiagnosticError(error) &&
      error.code === "KST_DEPENDENCY_NOT_INSTALLED" &&
      (error.repair.params as { reason?: unknown }).reason !== "no-lockfile")
  );
}

function filesDigest(files: readonly ProjectDependencyFileV1[]): string {
  const parts: Uint8Array[] = [];
  const encoder = new TextEncoder();
  for (const file of files) {
    parts.push(encoder.encode(`${file.path}\0${String(file.bytes.byteLength)}\0`), file.bytes);
  }
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  return hashCanonicalId("b3:", joined);
}

function changeIdOf(
  origin: DependencyChangeOriginV1,
  request: unknown,
  kept: readonly ProjectDependencyFileV1[],
): string {
  const digest = hashCanonicalId(
    "b3:",
    new TextEncoder().encode(JSON.stringify([origin, request, filesDigest(kept), Date.now()])),
  );
  return `dep1_b3:${digest.slice(3, 35)}`;
}

/**
 * The restored files with the release-package entries of the running state. Each release
 * package (`names`) the restored `package.json`, and the root entry of its `package-lock.json`,
 * declares takes the specifier `current` declares, and its npm override the value `current`'s
 * override holds; each lock entry of one, or of one of its platform builds (the optional
 * dependencies of `current`'s entry), at a location
 * `current`'s lock records takes `current`'s entry, since a lock of an older release names the
 * older release archive's integrity. An install then completes the lockfile, and the release
 * check verifies the result. Returns `restored` itself when nothing changes.
 */
export function rebaseReleaseEntries(
  restored: readonly ProjectDependencyFileV1[],
  current: readonly ProjectDependencyFileV1[],
  names: ReadonlySet<string> = RELEASE_NAMES,
): readonly ProjectDependencyFileV1[] {
  return rebaseReleaseEntriesParsed(restored, current, names).files;
}

/**
 * {@link rebaseReleaseEntries}, with the answered files' `package.json`, lock and lock root entry
 * (`packages[""]`) and `current`'s lock as it parsed them, so a caller reads them without parsing
 * again; undefined for a file that is absent or not a JSON object.
 */
export function rebaseReleaseEntriesParsed(
  restored: readonly ProjectDependencyFileV1[],
  current: readonly ProjectDependencyFileV1[],
  names: ReadonlySet<string> = RELEASE_NAMES,
): Readonly<{
  files: readonly ProjectDependencyFileV1[];
  manifest: Record<string, unknown> | undefined;
  lock: Record<string, unknown> | undefined;
  lockRoot: Record<string, unknown> | undefined;
  currentLock: Record<string, unknown> | undefined;
}> {
  const groupsOf = (value: Record<string, unknown>) =>
    DEPENDENCY_GROUPS.map((group) => value[group]).filter(
      (row): row is Record<string, unknown> =>
        row !== null && typeof row === "object" && !Array.isArray(row),
    );
  /** Each declared release package of `target` takes the specifier `source` declares; whether any changed. */
  const declare = (target: Record<string, unknown>, source: Record<string, unknown>) => {
    const wanted = new Map(groupsOf(source).flatMap((row) => Object.entries(row)));
    let changed = false;
    for (const row of groupsOf(target)) {
      for (const name of Object.keys(row)) {
        const specifier = wanted.get(name);
        if (names.has(name) && typeof specifier === "string" && row[name] !== specifier) {
          row[name] = specifier;
          changed = true;
        }
      }
    }
    return changed;
  };
  /**
   * Each npm override of a release package in `target` that `source` also overrides takes
   * `source`'s value: `karst create` holds `@solidjs/signals` at its declared version, and npm
   * refuses an override that holds a direct dependency at another spec.
   */
  const override = (target: Record<string, unknown>, source: Record<string, unknown>) => {
    const rules = target.overrides;
    const wanted = source.overrides;
    const object = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === "object" && !Array.isArray(value);
    if (!object(rules) || !object(wanted)) return false;
    let changed = false;
    for (const name of Object.keys(rules)) {
      if (
        names.has(name) &&
        Object.hasOwn(wanted, name) &&
        JSON.stringify(rules[name]) !== JSON.stringify(wanted[name])
      ) {
        rules[name] = wanted[name];
        changed = true;
      }
    }
    return changed;
  };
  const replaced = new Map<string, Uint8Array>();
  const parsedManifest = jsonOf(restored, "package.json");
  const manifest = parsedManifest ?? {};
  const runningManifest = manifestOf(current);
  const declared = declare(manifest, runningManifest);
  const overridden = override(manifest, runningManifest);
  if (declared || overridden) {
    replaced.set(
      "package.json",
      new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
    );
  }
  const lock = jsonOf(restored, "package-lock.json");
  const running = jsonOf(current, "package-lock.json");
  const rows = lock?.packages as Record<string, Record<string, unknown>> | undefined;
  const from = running?.packages as Record<string, Record<string, unknown>> | undefined;
  if (rows !== undefined && from !== undefined && rows !== null && from !== null) {
    let changed = rows[""] !== undefined && from[""] !== undefined && declare(rows[""], from[""]);
    const nameOf = (location: string) =>
      location.slice(location.lastIndexOf("node_modules/") + "node_modules/".length);
    // A release package's platform builds (its running entry's optional dependencies the running
    // lock installs only as optional) follow it; one the project also installs stays its own.
    const moved = new Set(names);
    const onlyOptional = new Set<string>();
    const required = new Set<string>();
    for (const [location, entry] of Object.entries(from))
      if (location !== "")
        (entry?.optional === true ? onlyOptional : required).add(nameOf(location));
    for (const [location, entry] of Object.entries(from)) {
      const optional = entry?.optionalDependencies;
      if (names.has(nameOf(location)) && optional !== null && typeof optional === "object")
        for (const name of Object.keys(optional))
          if (onlyOptional.has(name) && !required.has(name)) moved.add(name);
    }
    for (const [location, row] of Object.entries(rows)) {
      const entry = from[location];
      const name = nameOf(location);
      if (
        location === "" ||
        entry === undefined ||
        !moved.has(name) ||
        JSON.stringify(row) === JSON.stringify(entry)
      )
        continue;
      rows[location] = entry;
      changed = true;
    }
    if (changed)
      replaced.set(
        "package-lock.json",
        new TextEncoder().encode(`${JSON.stringify(lock, null, 2)}\n`),
      );
  }
  const root = rows?.[""];
  const parsed = {
    manifest: parsedManifest,
    lock,
    lockRoot: root !== null && typeof root === "object" && !Array.isArray(root) ? root : undefined,
    currentLock: running,
  };
  if (replaced.size === 0) return Object.freeze({ files: restored, ...parsed });
  return Object.freeze({
    files: Object.freeze(
      restored.map((file) =>
        replaced.has(file.path)
          ? Object.freeze({
              path: file.path,
              kind: "dependency" as const,
              bytes: replaced.get(file.path)!,
            })
          : file,
      ),
    ),
    ...parsed,
  });
}

/** A JSON object dependency file of `files`, or undefined. */
function jsonOf(
  files: readonly ProjectDependencyFileV1[],
  path: string,
): Record<string, unknown> | undefined {
  const bytes = fileOf(files, path);
  if (bytes === undefined) return undefined;
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

interface PendingChange {
  readonly changeId: string;
  readonly origin: DependencyChangeOriginV1;
  readonly operation: DependencyOperationV1 | null;
  readonly kept: readonly ProjectDependencyFileV1[];
  readonly keptDependencies: ProjectDependencies | null;
  /** The files the lockfile-only resolution left; the confirmed install installs exactly these. */
  readonly candidate: readonly ProjectDependencyFileV1[];
  readonly result: DependencyChangeResultV2;
}

export function createDependencyTransactions<Host, Context>(
  input: DependencyTransactionInput<Host, Context>,
): DependencyTransactionsV1<Host, Context> {
  const installer = input.installer ?? managerInstaller(input.root, input.runManager);
  const maintainers = input.maintainers ?? registryMaintainers;
  let tail: Promise<void> = Promise.resolve();
  let pending: PendingChange | undefined;
  let last: DependencyChangeResultV2 | null = null;
  // Changes that waited for confirmation, and how each ended once it settled (`status().ended`).
  const asked = new Set<string>();
  const ended = new Map<string, DependencyChangeResultV2>();
  let held:
    | {
        readonly diagnostic: ProjectInspectDiagnostic;
        readonly files?: readonly ProjectDependencyFileV1[];
        readonly retry: boolean;
      }
    | undefined;
  let closed = false;
  /** The direct list and the accepted files it was read from; files with other bytes read again. */
  let direct:
    | {
        readonly files: readonly ProjectDependencyFileV1[];
        readonly list: readonly DirectDependencyV1[];
      }
    | undefined;

  /** The delivery of the revision the running turn accepted. */
  let afterTurn: (() => Promise<void>) | undefined;
  /**
   * One transaction at a time. An accepted revision is delivered after its turn ends, so a
   * delivery that waits on the source coordinator never waits behind a restore queued here.
   */
  const serial = async <T>(operation: () => Promise<T>, awaitDelivery = true): Promise<T> => {
    let deliver: (() => Promise<void>) | undefined;
    const turn = tail.then(async () => {
      try {
        return await operation();
      } finally {
        deliver = afterTurn;
        afterTurn = undefined;
      }
    });
    tail = turn.then(
      () => undefined,
      () => undefined,
    );
    const value = await turn;
    // Delivery reports its own coded hold; the accepted revision stands. A caller that holds the
    // source coordinator (vendoring for a source change) does not wait for it.
    if (deliver !== undefined) {
      const delivered = deliver().catch(() => undefined);
      if (awaitDelivery) await delivered;
    }
    return value;
  };
  const read = () => readProjectDependencyFiles(input.root);
  /** The release packages whose entries a restore takes from the running state, the browser runtime's lowered ones included. */
  const releaseNames: ReadonlySet<string> = new Set([
    ...RELEASE_NAMES,
    ...Object.keys(input.release?.checked.packages ?? {}),
  ]);
  const contentIds = input.contentIds ?? dependencyContentIds();
  const resolveFiles =
    input.resolve ??
    ((files: readonly ProjectDependencyFileV1[]) =>
      readProjectDependenciesOf(input.root, files, input.release, { contentIds }));
  const resultOf = (
    fields: Partial<DependencyChangeResultV2> &
      Pick<DependencyChangeResultV2, "outcome" | "changeId" | "origin">,
  ) =>
    Object.freeze<DependencyChangeResultV2>({
      revision: 2,
      dependencyIdentity: input.session.currentIdentity(),
      acceptedRevisionId: null,
      newPackages: Object.freeze([]),
      changed: Object.freeze([]),
      warnings: Object.freeze([]),
      diagnostics: Object.freeze([]),
      ...fields,
    });
  const settle = (result: DependencyChangeResultV2): DependencyChangeResultV2 => {
    last = result;
    // A confirmation in a historical view (`held`) leaves the change waiting; a confirmed change a
    // held start kept (`held`, no longer pending) has ended.
    const waits = result.outcome === "held" && pending?.changeId === result.changeId;
    if (!waits && asked.delete(result.changeId)) {
      ended.set(result.changeId, result);
      if (ended.size > MAX_ENDED) ended.delete(ended.keys().next().value!);
    }
    const failure = result.diagnostics[0];
    input.emit({
      kind: "dependency-change",
      outcome: result.outcome === "confirmation-required" ? "started" : result.outcome,
      changeId: result.changeId,
      origin: result.origin,
      ...(result.dependencyIdentity === null
        ? {}
        : { dependencyIdentity: result.dependencyIdentity }),
      ...(failure === undefined ? {} : { diagnostic: failure }),
      ...(result.warnings.length === 0 ? {} : { warnings: result.warnings }),
    });
    return result;
  };

  /** Install the files on disk as they are (step 3, and the write-back's frozen install). */
  const installAsFound = (files: readonly ProjectDependencyFileV1[]) =>
    installer.installAsFound(files);

  /** Step 6: the kept files and a frozen incremental install of them. A failure is reported, never hidden. */
  const writeBack = async (
    kept: readonly ProjectDependencyFileV1[],
  ): Promise<DependencyChangeDiagnosticV1 | undefined> => {
    try {
      await writeProjectDependencyFiles(input.root, kept);
      await installAsFound(kept);
      return undefined;
    } catch (error) {
      return diagnosticOf(error);
    }
  };

  /** The kept files without an install: `node_modules` still holds them (a lockfile-only pass ran). */
  const writeFilesBack = async (
    kept: readonly ProjectDependencyFileV1[],
  ): Promise<DependencyChangeDiagnosticV1 | undefined> => {
    try {
      await writeProjectDependencyFiles(input.root, kept);
      return undefined;
    } catch (error) {
      return diagnosticOf(error);
    }
  };

  const withRestored = (
    diagnostics: readonly DependencyChangeDiagnosticV1[],
    restored: DependencyChangeDiagnosticV1 | undefined,
  ) => Object.freeze(restored === undefined ? [...diagnostics] : [...diagnostics, restored]);

  /**
   * Under explicit approval, a yielded turn's undo: the files on disk go back to `found` only while
   * they still are the lockfile-only pass's (`written`); a newer save stays for the next turn.
   */
  const undoLockfileOnly =
    (found: readonly ProjectDependencyFileV1[], written: readonly ProjectDependencyFileV1[]) =>
    async () => {
      if (sameProjectDependencyFiles(await read(), written)) await writeFilesBack(found);
    };

  /** Runs `section`; when it yields the turn, `undo` runs before the signal leaves the turn. */
  const yielding = async <T>(
    undo: (() => Promise<unknown>) | undefined,
    section: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await section();
    } catch (error) {
      if (error instanceof DependencyTurnYieldV1) await undo?.();
      throw error;
    }
  };

  /**
   * Steps 3–5 inside the exclusive section, then delivery after it. `install` changes the files
   * and `node_modules`; an observed change installs again while its files keep changing.
   */
  const transact = async (change: {
    readonly changeId: string;
    readonly origin: DependencyChangeOriginV1;
    readonly kept: readonly ProjectDependencyFileV1[];
    readonly keptDependencies: ProjectDependencies | null;
    readonly install: () => Promise<void>;
    readonly repeat: boolean;
    /** Step 6 for a change that did not touch `node_modules` (vendoring); default {@link writeBack}. */
    readonly writeKept?: (
      kept: readonly ProjectDependencyFileV1[],
    ) => Promise<DependencyChangeDiagnosticV1 | undefined>;
    /** Warnings of the install step beyond the manager's. */
    readonly warnings?: () => readonly DependencyChangeDiagnosticV1[];
    /**
     * A change that leaves its turn to a resuming held start ({@link DependencyTurnYieldV1}):
     * `turn` records the change whose start its turns announced, and `undo` reverts what the turn
     * did before the gate section (a lockfile-only pass's files).
     */
    readonly yields?: { readonly turn: SettledTurnV1; readonly undo?: () => Promise<unknown> };
    /** Runs as the gate section begins: on the turn whose change reaches the gate. */
    readonly entered?: () => void;
  }): Promise<DependencyChangeResultV2> => {
    const restoreKept = change.writeKept ?? writeBack;
    if (change.yields?.turn.started !== change.changeId) {
      input.emit({
        kind: "dependency-change",
        outcome: "started",
        changeId: change.changeId,
        origin: change.origin,
      });
      if (change.yields !== undefined) change.yields.turn.started = change.changeId;
    }
    let deliver: (() => Promise<void>) | undefined;
    const result = await yielding(change.yields?.undo, () =>
      input.session.exclusive(
        async (admission) => {
          change.entered?.();
          let files: readonly ProjectDependencyFileV1[];
          let next: ProjectDependencies;
          try {
            let installed: readonly ProjectDependencyFileV1[] | undefined;
            let candidate = await read();
            for (let installs = 0; installed === undefined; installs += 1) {
              if (installs === MAX_INSTALLS) {
                throw dependencyInstallFailed(
                  candidate.some((file) => file.path === "pnpm-lock.yaml") ? "pnpm" : "npm",
                  "files-changed",
                  "",
                  `the dependency files changed during each of ${String(MAX_INSTALLS)} installs`,
                );
              }
              // The release check of an observed change refuses before the install touches node_modules.
              if (change.repeat) await resolveFiles(candidate);
              await (installs === 0 ? change.install() : installAsFound(candidate));
              const after = await read();
              if (!change.repeat || sameProjectDependencyFiles(after, candidate)) installed = after;
              else candidate = after;
            }
            files = installed;
            if (sameProjectDependencyFiles(files, change.kept)) {
              return resultOf({
                outcome: "unchanged",
                changeId: change.changeId,
                origin: change.origin,
              });
            }
            next = await resolveFiles(files);
          } catch (error) {
            const restored = await restoreKept(change.kept);
            return resultOf({
              outcome: "refused",
              changeId: change.changeId,
              origin: change.origin,
              diagnostics: withRestored([diagnosticOf(error)], restored),
            });
          }
          const warnings = Object.freeze([
            ...(await installWarnings(
              input.root,
              change.keptDependencies,
              next,
              files,
              input.release,
            )),
            ...(change.warnings?.() ?? []),
          ]);
          let admitted: DependencyAdmissionOutcomeV1;
          try {
            admitted = await admission.admit({
              files,
              dependencies: next,
              changeId: change.changeId,
              origin: change.origin,
            });
          } catch (error) {
            admitted = { kind: "refused", diagnostics: Object.freeze([diagnosticOf(error)]) };
          }
          if (admitted.kind === "kept") {
            // A held start serves nothing: its session keeps the candidate, so the next candidate
            // (a source repair, another change) builds on it.
            return resultOf({
              outcome: "held",
              changeId: change.changeId,
              origin: change.origin,
              dependencyIdentity: next.identity,
              diagnostics: admitted.diagnostics,
              warnings,
            });
          }
          if (admitted.kind === "refused") {
            // A refusal leaves the prior accepted revision serving: its files go back too.
            const restored = await restoreKept(change.kept);
            const detail = admitted.diagnostics
              .map((row) => `${row.code}: ${row.message}`)
              .join("; ");
            return resultOf({
              outcome: "refused",
              changeId: change.changeId,
              origin: change.origin,
              diagnostics: withRestored(
                [
                  projectInspectDiagnosticFrom(
                    dependencyChangeRefused(change.changeId, change.origin, detail),
                  ),
                  ...admitted.diagnostics,
                ],
                restored,
              ),
            });
          }
          deliver = admitted.deliver;
          return resultOf({
            outcome: "accepted",
            changeId: change.changeId,
            origin: change.origin,
            dependencyIdentity: next.identity,
            acceptedRevisionId: admitted.acceptedRevisionId,
            changed: directVersionChanges(change.keptDependencies, next),
            warnings,
          });
        },
        { yieldTurn: change.yields !== undefined },
      ),
    );
    afterTurn = deliver;
    return settle(result);
  };

  /**
   * Step 2: resolve the candidate lockfile alone; package names the accepted lockfile lacks hold
   * the change. `found` are the files on disk the resolution starts from (an observed edit's, or
   * an operation's base), and `declared` is what they declare.
   */
  const approve = async (change: {
    readonly origin: DependencyChangeOriginV1;
    readonly operation: DependencyOperationV1 | null;
    readonly changeId: string;
    readonly kept: readonly ProjectDependencyFileV1[];
    readonly keptDependencies: ProjectDependencies | null;
    readonly found: readonly ProjectDependencyFileV1[];
    readonly declared: ReadonlySet<string>;
  }): Promise<DependencyChangeResultV2 | undefined> => {
    if (input.approval() !== "explicit") return undefined;
    await installer.resolveOnly(change.found, change.operation, change.declared);
    const candidate = await read();
    const next = await resolveFiles(candidate);
    const before = change.keptDependencies?.installedPackageNames ?? new Set<string>();
    const added = [...next.installedPackageNames].filter((name) => !before.has(name)).sort();
    if (added.length === 0) return undefined;
    const found = await maintainersOf(added, maintainers);
    const newPackages: DependencyNewPackageV1[] = added.map((name, index) => {
      const versions = [
        ...new Set(
          [...next.lockfile()!.instances.values()]
            .filter((row) => row.name === name)
            .map((row) => row.version),
        ),
      ].sort();
      return Object.freeze({ name, versions: Object.freeze(versions), maintainers: found[index]! });
    });
    const result = resultOf({
      outcome: "confirmation-required",
      changeId: change.changeId,
      origin: change.origin,
      newPackages: Object.freeze(newPackages),
    });
    asked.add(change.changeId);
    pending = Object.freeze({
      changeId: change.changeId,
      origin: change.origin,
      operation: change.operation,
      kept: change.kept,
      keptDependencies: change.keptDependencies,
      candidate,
      result,
    });
    last = result;
    input.emit({
      kind: "confirmation-required",
      source: "dependency-change",
      operationId: change.changeId,
      reasons: Object.freeze(
        newPackages.map(
          (row) =>
            `${row.name}@${row.versions.join(",")} (maintainers: ${
              row.maintainers.length === 0 ? "unknown" : row.maintainers.join(", ")
            })`,
        ),
      ),
    });
    return result;
  };

  /** A newer change replaces the held one; an operation's lockfile-only bytes are written back. */
  const supersede = async (writeKept: boolean): Promise<void> => {
    const prior = pending;
    if (prior === undefined) return;
    pending = undefined;
    const restored = writeKept ? await writeFilesBack(prior.kept) : undefined;
    input.emit({
      kind: "confirmation-resolved",
      source: "dependency-change",
      operationId: prior.changeId,
      resolution: "cleared",
    });
    settle(
      resultOf({
        outcome: "superseded",
        changeId: prior.changeId,
        origin: prior.origin,
        diagnostics: withRestored(
          [projectInspectDiagnosticFrom(dependencyChangeNotApproved(prior.changeId, "superseded"))],
          restored,
        ),
      }),
    );
  };

  const refusedEarly = (changeId: string, origin: DependencyChangeOriginV1, error: unknown) =>
    settle(
      resultOf({
        outcome: "refused",
        changeId,
        origin,
        diagnostics: Object.freeze([diagnosticOf(error)]),
      }),
    );

  /** No change can be admitted now (a historical view); nothing changed and a held change stays held. */
  const heldBy = (changeId: string, origin: DependencyChangeOriginV1, error: Error) =>
    settle(
      resultOf({
        outcome: "held",
        changeId,
        origin,
        diagnostics: Object.freeze([diagnosticOf(error)]),
      }),
    );

  const observed = async (retry: boolean, turn: SettledTurnV1): Promise<void> => {
    if (closed) return;
    let files: readonly ProjectDependencyFileV1[];
    try {
      files = await read();
    } catch (error) {
      hold(error, undefined);
      return;
    }
    if (pending !== undefined) {
      if (sameProjectDependencyFiles(files, pending.candidate)) return;
      await supersede(false);
    }
    const accepted = await input.session.acceptedFiles();
    if (accepted === null) return;
    if (sameProjectDependencyFiles(files, accepted)) {
      held = undefined;
      return;
    }
    if (
      held !== undefined &&
      held.files !== undefined &&
      sameProjectDependencyFiles(held.files, files) &&
      !(retry && held.retry)
    )
      return;
    const deferred = await input.session.deferral();
    if (deferred !== undefined) {
      // A deferral (a historical view) clears without a change of the files.
      hold(deferred, files, true);
      return;
    }
    // A turn after a yield that observes the same files runs the same change.
    const changeId =
      turn.files !== undefined && sameProjectDependencyFiles(turn.files, files)
        ? turn.changeId!
        : changeIdOf("observed", null, files);
    turn.files = files;
    turn.changeId = changeId;
    let keptDependencies: ProjectDependencies | null = null;
    try {
      keptDependencies = await resolveFiles(accepted);
    } catch {
      // The accepted files predate this release; the peer-range and skipped-script warnings compare against no packages.
    }
    try {
      const asked = await approve({
        origin: "observed",
        operation: null,
        changeId,
        kept: accepted,
        keptDependencies,
        found: files,
        declared: declaredNames(files),
      });
      if (asked !== undefined) return;
    } catch (error) {
      hold(error, files);
      return;
    }
    // Under explicit approval the edit goes back as found: the next turn resolves it again.
    const written = input.approval() === "explicit" ? await read() : undefined;
    const result = await transact({
      changeId,
      origin: "observed",
      kept: accepted,
      keptDependencies,
      repeat: true,
      install: async () => installAsFound(await read()),
      yields: {
        turn,
        ...(written === undefined ? {} : { undo: undoLockfileOnly(files, written) }),
      },
    });
    if (result.outcome === "refused") {
      const first = result.diagnostics[0]!;
      held = Object.freeze({
        diagnostic: first,
        files,
        retry: result.diagnostics.some((row) => row.code === "KST_DEPENDENCY_NOT_INSTALLED"),
      });
    } else {
      held = undefined;
    }
  };

  const hold = (
    error: unknown,
    files: readonly ProjectDependencyFileV1[] | undefined,
    retry = retryable(error),
  ) => {
    const diagnostic = diagnosticOf(error);
    const repeated =
      held?.diagnostic.code === diagnostic.code &&
      (held.files === undefined || files === undefined
        ? held.files === files
        : sameProjectDependencyFiles(held.files, files));
    held = Object.freeze({
      diagnostic,
      ...(files === undefined ? {} : { files }),
      retry,
    });
    if (!repeated) {
      input.emit({
        kind: "dependency-change",
        outcome: "held",
        changeId: changeIdOf("observed", null, files ?? []),
        origin: "observed",
        diagnostic,
      });
    }
  };

  /**
   * Runs `turn` once no held start resumes its repair (`settled`, outside the transaction turn), and
   * again, in a new turn, each time it yields to one ({@link DependencyTurnYieldV1}); each turn
   * gets the same {@link SettledTurnV1}.
   */
  const settledTurns = async <T>(turn: (state: SettledTurnV1) => Promise<T>): Promise<T> => {
    const state: SettledTurnV1 = {};
    for (;;) {
      await input.session.settled?.();
      try {
        return await turn(state);
      } catch (error) {
        if (!(error instanceof DependencyTurnYieldV1)) throw error;
      }
    }
  };
  return Object.freeze({
    run: (operation: DependencyOperationV1) =>
      settledTurns((turn) =>
        serial(async () => {
          // The accepted files are the change's base and the approval's: the files on disk may hold a
          // change nobody approved (a superseded observed change), which the operation then carries.
          const accepted = await input.session.acceptedFiles();
          const kept = accepted ?? Object.freeze([]);
          // A turn after a yield runs the same request: its id stays.
          const changeId = (turn.changeId ??= changeIdOf(operation.kind, operation, kept));
          // Repeating the held request answers with the held change.
          if (
            pending !== undefined &&
            pending.operation !== null &&
            JSON.stringify(pending.operation) === JSON.stringify(operation)
          )
            return pending.result;
          if (accepted === null) {
            return refusedEarly(
              changeId,
              operation.kind,
              new TypeError("no accepted revision records dependency files"),
            );
          }
          const refusal = requestRefusal(operation, kept);
          if (refusal !== undefined) return refusedEarly(changeId, operation.kind, refusal);
          const deferred = await input.session.deferral();
          if (deferred !== undefined) return heldBy(changeId, operation.kind, deferred);
          if (pending !== undefined) await supersede(pending.operation !== null);
          let keptDependencies: ProjectDependencies;
          let base: readonly ProjectDependencyFileV1[];
          let declared: ReadonlySet<string>;
          try {
            keptDependencies = await resolveFiles(kept);
            base = await read();
            installer.check(base);
            declared = declaredNames(base);
          } catch (error) {
            return refusedEarly(changeId, operation.kind, error);
          }
          try {
            const asked = await approve({
              origin: operation.kind,
              operation,
              changeId,
              kept,
              keptDependencies,
              found: base,
              declared,
            });
            if (asked !== undefined) return asked;
          } catch (error) {
            // The lockfile-only pass changed only the files: node_modules still holds the kept ones.
            const restored = await writeFilesBack(kept);
            return settle(
              resultOf({
                outcome: "refused",
                changeId,
                origin: operation.kind,
                diagnostics: withRestored([diagnosticOf(error)], restored),
              }),
            );
          }
          // Under explicit approval the lockfile-only pass already wrote the approved files.
          const written = input.approval() === "explicit" ? await read() : undefined;
          return transact({
            changeId,
            origin: operation.kind,
            kept,
            keptDependencies,
            repeat: false,
            install: async () =>
              written !== undefined
                ? installAsFound(await read())
                : installer.apply(base, operation, declared),
            yields: {
              turn,
              ...(written === undefined ? {} : { undo: undoLockfileOnly(base, written) }),
            },
          });
        }),
      ),
    confirm: (changeId: string, accept: boolean) =>
      settledTurns((turn) =>
        serial(async () => {
          const held = pending;
          if (held === undefined || held.changeId !== changeId) {
            throw new HistoryStateError(
              "stale-observation",
              `No dependency change ${changeId} waits for confirmation.`,
            );
          }
          // A historical view takes no dependency revision; the change stays held.
          const deferred = await input.session.deferral();
          if (deferred !== undefined) return heldBy(changeId, held.origin, deferred);
          pending = undefined;
          try {
            // Announced on the turn that answers: a turn that yields leaves the change waiting.
            const resolved = () =>
              input.emit({
                kind: "confirmation-resolved",
                source: "dependency-change",
                operationId: changeId,
                resolution: accept ? "confirmed" : "cleared",
              });
            const files = await read();
            if (!sameProjectDependencyFiles(files, held.candidate)) {
              resolved();
              // The files changed while the change waited: the newer files are an observed change.
              return settle(
                resultOf({
                  outcome: "superseded",
                  changeId,
                  origin: held.origin,
                  diagnostics: Object.freeze([
                    projectInspectDiagnosticFrom(
                      dependencyChangeNotApproved(changeId, "superseded"),
                    ),
                  ]),
                }),
              );
            }
            if (!accept) {
              resolved();
              // An operation's lockfile-only pass never touched node_modules; an observed change may have.
              const restored =
                held.operation === null
                  ? await writeBack(held.kept)
                  : await writeFilesBack(held.kept);
              return settle(
                resultOf({
                  outcome: "declined",
                  changeId,
                  origin: held.origin,
                  diagnostics: withRestored(
                    [
                      projectInspectDiagnosticFrom(
                        dependencyChangeNotApproved(changeId, "declined"),
                      ),
                    ],
                    restored,
                  ),
                }),
              );
            }
            return await transact({
              changeId,
              origin: held.origin,
              kept: held.kept,
              keptDependencies: held.keptDependencies,
              repeat: held.operation === null,
              install: () => installAsFound(held.candidate),
              entered: resolved,
              // The change waits for confirmation again until its next turn takes it.
              yields: {
                turn,
                undo: async () => {
                  pending = held;
                },
              },
            });
          } catch (error) {
            // A confirm that throws settles nothing: unless a yielded turn made it pending again,
            // it no longer waits (`status().waiting`).
            if ((pending as PendingChange | undefined)?.changeId !== changeId)
              asked.delete(changeId);
            throw error;
          }
        }),
      ),
    vendor: (urls: readonly string[]) =>
      serial(async () => {
        const accepted = await input.session.acceptedFiles();
        const kept = accepted ?? Object.freeze([]);
        const changeId = changeIdOf("vendor", [...urls].sort(), kept);
        if (accepted === null) {
          return refusedEarly(
            changeId,
            "vendor",
            new TypeError("no accepted revision records dependency files"),
          );
        }
        const deferred = await input.session.deferral();
        if (deferred !== undefined) return heldBy(changeId, "vendor", deferred);
        // A change waiting for approval ends: its candidate files must not be accepted unapproved.
        if (pending !== undefined) await supersede(pending.operation !== null);
        let keptDependencies: ProjectDependencies;
        try {
          // The accepted files are the base: an unaccepted edit on disk is an observed change, which
          // settles on its own path; vendoring must not accept it without its install.
          if (!sameProjectDependencyFiles(await read(), kept)) {
            return heldBy(
              changeId,
              "vendor",
              new HistoryStateError(
                "dirty-workspace",
                "Dependency files on disk differ from the accepted revision; URL imports are vendored once that change settles.",
              ),
            );
          }
          keptDependencies = await resolveFiles(kept);
        } catch (error) {
          return refusedEarly(changeId, "vendor", error);
        }
        const base = keptDependencies;
        let warnings: readonly DependencyChangeDiagnosticV1[] = [];
        return transact({
          changeId,
          origin: "vendor",
          kept,
          keptDependencies,
          repeat: false,
          writeKept: writeFilesBack,
          warnings: () => warnings,
          install: async () => {
            const vendored = await vendorUrlImports({
              root: input.root,
              urls,
              lock: base.vendor,
              releasePackageNames: base.releasePackageNames,
              ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
            });
            warnings = vendored.warnings.map((row) => diagnosticOf(new DependencyRefusal(row)));
          },
        });
      }, false),
    check: (retry = false) => settledTurns((turn) => serial(() => observed(retry, turn))),
    restore: <T>(restore: DependencyRestoreInput<Host, Context, T>) =>
      serial(async () => {
        // An operation waiting for approval left its candidate on disk; it ends and its files go back.
        if (pending?.operation !== null && pending !== undefined) await supersede(true);
        const kept = (await input.session.acceptedFiles()) ?? (await read());
        if (!sameProjectDependencyFiles(await read(), kept)) {
          // As for source (`dirty-workspace`): a restore never overwrites dependency files the
          // project has not accepted; an observed change waiting for approval stays held.
          throw new HistoryStateError(
            "dirty-workspace",
            "Dependency files changed before restore and are not accepted; the edit is preserved.",
          );
        }
        if (pending !== undefined) await supersede(false);
        const changeId = changeIdOf("restore", null, restore.files);
        const rebased = rebaseReleaseEntries(restore.files, kept, releaseNames);
        input.emit({ kind: "dependency-change", outcome: "started", changeId, origin: "restore" });
        return input.session.exclusive(async (admission) => {
          let files: readonly ProjectDependencyFileV1[];
          let next: ProjectDependencies;
          try {
            await writeProjectDependencyFiles(input.root, rebased);
            await installAsFound(rebased);
            files = await read();
            next = await resolveFiles(files);
          } catch (error) {
            const restored = await writeBack(kept);
            settle(
              resultOf({
                outcome: "refused",
                changeId,
                origin: "restore",
                diagnostics: withRestored([diagnosticOf(error)], restored),
              }),
            );
            throw codedError(error);
          }
          const adoption = await admission.adopt(next);
          let adopted = false;
          const committed = async () => {
            if (adopted) return;
            adopted = true;
            await adoption.keep();
          };
          let value: T;
          try {
            value = await restore.admit({
              host: adoption.host,
              derivationContext: adoption.derivationContext,
              files,
              committed,
              deliver: adoption.deliver,
            });
          } catch (error) {
            // A failure after the durable commit (its delivery) leaves the accepted revision and its state.
            if (adopted) throw error;
            await adoption.revert();
            const restored = await writeBack(kept);
            settle(
              resultOf({
                outcome: "refused",
                changeId,
                origin: "restore",
                diagnostics: withRestored([diagnosticOf(error)], restored),
              }),
            );
            throw codedError(error);
          }
          if (!restore.committed(value)) {
            if (adopted)
              throw new TypeError("a restore that kept the dependency state reported no commit");
            await adoption.revert();
            // The restore accepted nothing (it waits for confirmation or was unchanged): only a failed
            // write-back is reported, since the caller's value carries the restore's own outcome.
            const restored = await writeBack(kept);
            if (restored !== undefined) {
              settle(
                resultOf({
                  outcome: "refused",
                  changeId,
                  origin: "restore",
                  diagnostics: Object.freeze([restored]),
                }),
              );
            }
            return value;
          }
          await committed();
          settle(
            resultOf({
              outcome: "accepted",
              changeId,
              origin: "restore",
              dependencyIdentity: next.identity,
              acceptedRevisionId:
                (value as { acceptedRevisionId?: string }).acceptedRevisionId ?? "restore",
            }),
          );
          return value;
        });
      }),
    status: () =>
      Object.freeze({
        pending: pending?.result ?? null,
        last,
        ended: Object.freeze([...ended.values()]),
        waiting: Object.freeze([...asked]),
      }),
    direct: async () => {
      const accepted = await input.session.acceptedFiles();
      if (accepted === null) return Object.freeze([]);
      // A source-only revision records equal dependency files in a new array: it keeps the list.
      if (direct?.files !== accepted) {
        direct =
          direct !== undefined && sameProjectDependencyFiles(direct.files, accepted)
            ? { files: accepted, list: direct.list }
            : { files: accepted, list: directDependenciesOf(accepted) };
      }
      return direct.list;
    },
    diagnostics: () => (held === undefined ? [] : [held.diagnostic]),
    async close() {
      closed = true;
      await tail;
    },
  });
}

const OBSERVED_ROOT_FILES = new Set(["package.json", "package-lock.json", "pnpm-lock.yaml"]);
/** Files a manager writes into `node_modules` on each install: a hand-run install retries a hold. */
const INSTALL_MARKERS = new Set([".modules.yaml", ".package-lock.json"]);

/**
 * Watch the dependency files of `root` (the source watcher excludes them) and call
 * `check` after a quiet period, and on an audit interval when no event arrives.
 */
export function watchDependencyFiles(input: {
  readonly root: string;
  readonly check: (retry: boolean) => Promise<void>;
  /** Quiet period after the last file event; default 1000 ms. */
  readonly quietMs?: number;
  /** Interval of the files' comparison when no event arrives; default 30 s, 0 disables it. */
  readonly auditMs?: number;
}): { close(): void } {
  let timer: NodeJS.Timeout | undefined;
  let retryScheduled = false;
  let closed = false;
  const schedule = (retry: boolean) => {
    if (closed) return;
    retryScheduled ||= retry;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const scheduledRetry = retryScheduled;
      retryScheduled = false;
      void input.check(scheduledRetry).catch(() => undefined);
    }, input.quietMs ?? 1000);
  };
  const watchers: FSWatcher[] = [];
  const observe = (
    path: string,
    recursive: boolean,
    filter: (name: string | null) => boolean,
    retry: boolean,
  ) => {
    try {
      const watcher = watch(path, { recursive, persistent: false }, (_event, name) => {
        if (filter(name)) schedule(retry);
      });
      watcher.on("error", () => undefined);
      watchers.push(watcher);
    } catch {
      // An unobservable path is still compared by the audit.
    }
  };
  observe(input.root, false, (name) => name === null || OBSERVED_ROOT_FILES.has(name), false);
  const vendor = join(input.root, ".karst", "vendor");
  if (existsSync(vendor)) observe(vendor, true, () => true, false);
  const nodeModules = join(input.root, "node_modules");
  if (existsSync(nodeModules))
    observe(nodeModules, false, (name) => name !== null && INSTALL_MARKERS.has(name), true);
  const auditMs = input.auditMs ?? 30_000;
  const audit =
    auditMs > 0
      ? setInterval(() => {
          void input.check(true).catch(() => undefined);
        }, auditMs)
      : undefined;
  audit?.unref();
  return {
    close() {
      closed = true;
      clearTimeout(timer);
      clearInterval(audit);
      for (const watcher of watchers) watcher.close();
    },
  };
}
