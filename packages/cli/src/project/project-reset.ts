import { lstat, mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateKarstAuth } from "@karst/project-service/definition";
import {
  acquireProjectMutationLease,
  type ProjectMutationLease,
} from "@karst/project-service/mutation-lease";
import { errorDetail, isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  projectHostFailed,
  projectResetAuthUnreadable,
  projectResetIncomplete,
  projectResetNotPending,
  projectStarterRecordMissing,
} from "@karst/project-service/diagnostics";
import {
  STARTER_RECORD_PATH,
  parseStarterRecord,
  readStarter,
  startersDirectory,
  type StarterRecord,
} from "@karst/catalog/starters";
import { starterAssetFiles, starterFiles } from "../create-templates.js";

/**
 * Local Reset (`docs/specs/project.md#service-lifecycle`): delete the project's source,
 * history, conversations, database and configuration, then write the starter `karst create`
 * recorded. Runs while the service is closed.
 */

/** Present from before the first deletion until the starter is written; a start refuses while it exists. */
const RESET_PENDING_PATH = ".karst/reset-pending";
/** Runs Reset again from the terminal; KST_RESET_INCOMPLETE names it. */
const RESET_COMMAND = "karst start --reset";

/**
 * `.karst` entries Reset keeps: the logs, the starter record, the marker itself, vendored
 * URL imports, which are dependency files kept with `package.json` and the lockfile,
 * `karst upgrade`'s records, and the mutation lease's `claims` and the `sockets` beside them.
 */
const KEPT_KARST_ENTRIES = new Set([
  "logs",
  "starter.json",
  "reset-pending",
  "vendor",
  "upgrades",
  "claims",
  "sockets",
]);
/**
 * `.karst/state` entries Reset keeps: the classifier and agent-provider settings, as karstbox
 * keeps its own, and `auth`, the account store, so every account and its role survive. Kept by name:
 * a symbolic link named `auth` is kept as a link, never followed.
 */
const KEPT_STATE_ENTRIES = new Set(["classifier.json", "agent-provider.json", "auth"]);
/** The account store; its presence makes the `auth` block something Reset must not lose. */
const AUTH_STORE_PATH = ".karst/state/auth";
const CONFIGURATION_PATH = "karst.config.json";
/** The project's source folders (the workspace capture roots) and its configuration. */
const DELETED_ROOT_ENTRIES = ["src", "public", "karst.config.json"] as const;

function missing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

/** `relative` under `root` with no symbolic link on the way, so nothing outside the root is reached. */
async function inside(root: string, relative: string): Promise<string> {
  const parts = relative.split("/");
  let path = root;
  for (const part of parts.slice(0, -1)) {
    path = join(path, part);
    try {
      if ((await lstat(path)).isSymbolicLink()) throw new Error(`${path} is a symbolic link`);
    } catch (error) {
      if (!missing(error)) throw error;
      break;
    }
  }
  return join(root, ...parts);
}

/** Removes the entry itself; a symbolic link is unlinked, never followed. False when it was absent. */
async function remove(root: string, relative: string): Promise<boolean> {
  const path = await inside(root, relative);
  try {
    await lstat(path);
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
  await rm(path, { recursive: true, force: true });
  return true;
}

async function directory(root: string, relative: string): Promise<boolean> {
  try {
    return (await lstat(await inside(root, relative))).isDirectory();
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/** The names in a real directory; none for a symbolic link or a file. */
async function entries(root: string, relative: string): Promise<readonly string[]> {
  return (await directory(root, relative))
    ? (await readdir(await inside(root, relative))).sort()
    : [];
}

async function write(root: string, relative: string, content: string | Uint8Array): Promise<void> {
  const path = await inside(root, relative);
  await mkdir(join(path, ".."), { recursive: true });
  try {
    if ((await lstat(path)).isSymbolicLink()) await unlink(path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  await writeFile(path, content);
}

/**
 * The starter Reset writes; KST_STARTER_RECORD_UNUSABLE while it is absent or not a record of a starter `starters`
 * (default this release's) has.
 */
export async function readStarterRecord(
  root: string,
  starters: string = startersDirectory(),
): Promise<StarterRecord> {
  const path = join(root, STARTER_RECORD_PATH);
  try {
    if (!(await lstat(path)).isFile()) throw new TypeError("not a regular file");
  } catch (error) {
    throw missing(error)
      ? projectStarterRecordMissing(path)
      : projectStarterRecordMissing(path, errorDetail(error));
  }
  try {
    return parseStarterRecord(await readFile(path, "utf8"), starters);
  } catch (error) {
    throw projectStarterRecordMissing(path, errorDetail(error));
  }
}

async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

/** An `auth` block as the configuration or the marker holds it: a plain object. */
type AuthBlock = Record<string, unknown>;

function isAuthBlock(value: unknown): value is AuthBlock {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether Reset keeps an account store: an `auth` entry under a real `.karst/state`. The entry is
 * tested with `lstat` and never followed, which is how `entries` and `remove` treat it too, so a
 * symbolic link named `auth` counts, as it is kept; a symbolic-link `state` is removed itself and
 * keeps nothing.
 */
async function authStorePresent(root: string): Promise<boolean> {
  if (!(await directory(root, ".karst/state"))) return false;
  return present(await inside(root, AUTH_STORE_PATH));
}

/** The `auth` block of the project's `karst.config.json`; undefined when it has none. */
async function configurationAuth(root: string): Promise<AuthBlock | undefined> {
  const path = join(root, CONFIGURATION_PATH);
  let source: string;
  try {
    if (!(await lstat(path)).isFile()) throw new TypeError("not a regular file");
    source = await readFile(path, "utf8");
  } catch (error) {
    throw projectResetAuthUnreadable(path, errorDetail(error), error);
  }
  // Only the `auth` value is validated: Reset is the way out of a configuration that is invalid elsewhere.
  try {
    const configuration = JSON.parse(source) as unknown;
    if (!isAuthBlock(configuration)) throw new TypeError("not a JSON object");
    const auth = validateKarstAuth(configuration.auth, path);
    return auth === undefined ? undefined : (JSON.parse(JSON.stringify(auth)) as AuthBlock);
  } catch (error) {
    throw projectResetAuthUnreadable(path, errorDetail(error), error);
  }
}

/** The `auth` block of a pending reset's marker; undefined when it has none. */
async function markerAuth(root: string): Promise<AuthBlock | undefined> {
  const path = join(root, RESET_PENDING_PATH);
  try {
    const marker = JSON.parse(await readFile(path, "utf8")) as unknown;
    if (!isAuthBlock(marker)) throw new TypeError("not a JSON object");
    if (marker.auth !== undefined && !isAuthBlock(marker.auth)) {
      throw new TypeError("auth is not a JSON object");
    }
    return marker.auth;
  } catch (error) {
    throw projectResetAuthUnreadable(path, errorDetail(error), error);
  }
}

/**
 * The `auth` block Reset carries into the configuration it writes (ruling 34), read before
 * anything is deleted. A pending reset's marker wins when it exists: the configuration may already
 * be deleted or rewritten. Otherwise the configuration is read. With no account store an
 * unreadable source means no block, as before accounts existed; with one it refuses KST_RESET_AUTH_CONFIGURATION_UNREADABLE.
 * A readable source without a block gives none: the operator disabled auth.
 */
export async function resolveResetAuth(root: string): Promise<AuthBlock | undefined> {
  try {
    const store = await authStorePresent(root);
    try {
      return (await present(join(root, RESET_PENDING_PATH)))
        ? await markerAuth(root)
        : await configurationAuth(root);
    } catch (error) {
      if (!store && isProjectDiagnosticError(error)) return undefined;
      throw error;
    }
  } catch (error) {
    if (isProjectDiagnosticError(error)) throw error;
    // Nothing was deleted: the project is as it was.
    const marker = join(root, RESET_PENDING_PATH);
    throw projectHostFailed(
      marker,
      "session-state-failed",
      `reset could not read the auth block: ${errorDetail(error)}`,
      error,
    );
  }
}

/** The starter's configuration with `auth` added; the starter's bytes when there is no block. */
function starterConfiguration(content: string, auth: AuthBlock | undefined): string {
  if (auth === undefined) return content;
  const configuration = JSON.parse(content) as Record<string, unknown>;
  return `${JSON.stringify({ ...configuration, auth }, null, 2)}\n`;
}

/** A start refuses while a reset did not complete (KST_RESET_INCOMPLETE). */
export async function requireNoPendingReset(root: string): Promise<void> {
  const path = join(root, RESET_PENDING_PATH);
  if (await present(path)) throw projectResetIncomplete(path, RESET_COMMAND);
}

/** `karst start --reset` only finishes a reset that stopped part-way (KST_NO_RESET_PENDING). */
export async function requirePendingReset(root: string): Promise<void> {
  const path = join(root, RESET_PENDING_PATH);
  if (!(await present(path))) throw projectResetNotPending(path);
}

/**
 * The project's mutation lease, which a running service holds: a reset while another service runs
 * refuses KST_MUTATION_LEASE_UNAVAILABLE `held`.
 */
export function acquireResetLease(root: string): Promise<ProjectMutationLease> {
  return acquireProjectMutationLease({ root, karstDirectory: join(root, ".karst") });
}

export interface ProjectResetResult {
  readonly starter: string;
  /** Project-relative paths deleted, in deletion order. */
  readonly deleted: readonly string[];
}

/**
 * Reset the closed project at `root` (canonical) to its recorded starter under its mutation lease:
 * `lease` when the caller took it as its service closed, else acquired here. The lease is released
 * when the reset ends. The marker is written before the first deletion and removed after the last
 * write; it carries the project's `auth` block, so a reset that stopped after deleting
 * `karst.config.json` still finishes with auth enabled. The database goes before history, so a database
 * is never newer than its history. A failure after the marker was written leaves it and throws
 * KST_RESET_INCOMPLETE. `starters` holds the recorded starter (default this release's `starters/`).
 */
export async function resetProject(
  root: string,
  lease?: ProjectMutationLease,
  starters: string = startersDirectory(),
): Promise<ProjectResetResult> {
  let held = lease;
  try {
    const record = await readStarterRecord(root, starters);
    // Read before anything is deleted: a starter the release cannot read fails with nothing changed.
    const starter = readStarter(record.starter, starters);
    const files = [
      ...starterFiles(starter, record.nativeFilesystem),
      ...starterAssetFiles(starter, record.nativeFilesystem).map((asset) => ({
        path: asset.path,
        content: asset.bytes,
      })),
    ];
    held ??= await acquireResetLease(root);
    return await resetUnderLease(root, record, files);
  } finally {
    await held?.close();
  }
}

async function resetUnderLease(
  root: string,
  record: StarterRecord,
  files: readonly { readonly path: string; readonly content: string | Uint8Array }[],
): Promise<ProjectResetResult> {
  const marker = join(root, RESET_PENDING_PATH);
  // Before the marker: a refusal (KST_RESET_AUTH_CONFIGURATION_UNREADABLE) leaves the project as it was.
  const auth = await resolveResetAuth(root);
  try {
    await write(
      root,
      RESET_PENDING_PATH,
      `${JSON.stringify({ starter: record.starter, ...(auth === undefined ? {} : { auth }) })}\n`,
    );
  } catch (error) {
    // Nothing was deleted: the project is as it was.
    throw projectHostFailed(
      marker,
      "session-state-failed",
      `reset marker could not be written: ${errorDetail(error)}`,
      error,
    );
  }
  const deleted: string[] = [];
  try {
    const removeEntry = async (relative: string): Promise<void> => {
      if (await remove(root, relative)) deleted.push(relative);
    };
    await removeEntry(".karst/runtime");
    for (const name of await entries(root, ".karst/state")) {
      if (!KEPT_STATE_ENTRIES.has(name)) await removeEntry(`.karst/state/${name}`);
    }
    // A `state` that is no directory (a symbolic link) is removed itself, never entered.
    const stateDirectory = await directory(root, ".karst/state");
    for (const name of await entries(root, ".karst")) {
      if (!KEPT_KARST_ENTRIES.has(name) && (name !== "state" || !stateDirectory))
        await removeEntry(`.karst/${name}`);
    }
    for (const relative of DELETED_ROOT_ENTRIES) await removeEntry(relative);
    for (const file of files) {
      await write(
        root,
        file.path,
        file.path === CONFIGURATION_PATH && typeof file.content === "string"
          ? starterConfiguration(file.content, auth)
          : file.content,
      );
    }
    await rm(marker);
  } catch (error) {
    if (isProjectDiagnosticError(error)) throw error;
    throw projectResetIncomplete(marker, RESET_COMMAND, errorDetail(error), error);
  }
  return Object.freeze({ starter: record.starter, deleted: Object.freeze(deleted) });
}
