/**
 * `karst create [dir] --from-backup <backup.zip>`: a karstbox backup made into a native
 * history-sourced project. It checks the whole archive first (`readBrowserBackup`), then makes the
 * shell `karst create <dir> --example <starter> --no-native-filesystem --use-npm` makes, places
 * the backup's files, and runs `karst upgrade`'s install and re-admission over the history's
 * dependency files. A failure after the directory is made removes what it made.
 */
import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { nodeProjectRootFileSystem, validateProjectRoot } from "@karst/project-service";
import {
  acceptedHeadSequence,
  BrowserBackupRefusal,
  placeBrowserBackup,
  readBrowserBackup,
} from "@karst/project-service/browser-backup";

import { exampleStarters } from "./create-templates.js";
import {
  createFailureReport,
  createProject,
  FINDER_METADATA,
  nodeCreateDependencies,
  type CreateDependencies,
  type CreatedTarget,
  type CreateIo,
} from "./create.js";
import { nodeUpgradeDependencies, upgradeProject, type UpgradeDependencies } from "./upgrade.js";

export const CREATE_FROM_BACKUP_USAGE =
  "usage: karst create [project-directory] --from-backup <backup.zip>";
const FROM_BACKUP = "--from-backup";

export interface CreateFromBackupDependencies {
  readonly cwd: string;
  readonly create: CreateDependencies;
  readonly upgrade: UpgradeDependencies;
  readonly io: CreateIo;
}

function nodeCreateFromBackupDependencies(io: CreateIo): CreateFromBackupDependencies {
  return {
    cwd: process.cwd(),
    create: { ...nodeCreateDependencies({ io }), interactive: false },
    upgrade: nodeUpgradeDependencies(io),
    io,
  };
}

/** A coded failure with its repair, as `karst upgrade` prints one; anything else plainly. */
function failureLine(error: unknown): string {
  const coded = error as {
    readonly fault?: unknown;
    readonly repair?: { readonly id?: unknown; readonly params?: unknown };
  } | null;
  if (
    error instanceof Error &&
    typeof coded?.fault === "string" &&
    typeof coded.repair?.id === "string"
  )
    return `${error.message} [fault=${coded.fault} repair=${coded.repair.id} params=${JSON.stringify(coded.repair.params)}]`;
  return `karst create: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Removes what the restore wrote into `target`, the directory create reported: the directory if
 * create made it, else its contents (it was empty, or held only Finder's `.DS_Store`, which
 * stays). False when `target.path` is no longer that directory, which is left as it is.
 */
async function removeCreated(target: CreatedTarget): Promise<boolean> {
  const current = await lstat(target.path).catch(() => undefined);
  if (
    current === undefined ||
    !current.isDirectory() ||
    current.dev !== target.device ||
    current.ino !== target.inode
  )
    return false;
  if (target.made) await rm(target.path, { recursive: true, force: true });
  else
    for (const entry of await readdir(target.path, { withFileTypes: true }))
      if (entry.name !== FINDER_METADATA || !entry.isFile())
        await rm(join(target.path, entry.name), { recursive: true, force: true });
  return true;
}

async function restore(
  dependencies: CreateFromBackupDependencies,
  archivePath: string,
  directory: string | undefined,
): Promise<number> {
  const { io } = dependencies;
  let bytes: Uint8Array;
  try {
    bytes = await readFile(archivePath);
  } catch (error) {
    throw new BrowserBackupRefusal(
      archivePath,
      "archive-unreadable",
      `cannot read the archive: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const plan = await readBrowserBackup(bytes, archivePath);
  const offered = exampleStarters(dependencies.create.starters);
  if (!offered.includes(plan.starter))
    throw new BrowserBackupRefusal(
      archivePath,
      "starter-unknown",
      `the backup's starter ${JSON.stringify(plan.starter)} is not one this release offers (${offered.join(", ")})`,
    );
  const target = resolve(dependencies.cwd, directory ?? plan.starter);
  // The directory create writes into, as create reports it before its first write.
  let owned: CreatedTarget | undefined;
  let phase = "creating the project";
  try {
    const created = await createProject(
      [target, "--example", plan.starter, "--no-native-filesystem", "--use-npm"],
      {
        ...dependencies.create,
        cwd: dependencies.cwd,
        materializeHooks: {
          ...dependencies.create.materializeHooks,
          targetReady: (ready) => {
            owned = ready;
            dependencies.create.materializeHooks?.targetReady?.(ready);
          },
        },
      },
    );
    phase = "placing the backup's files";
    await placeBrowserBackup(
      await validateProjectRoot(created.targetPath, nodeProjectRootFileSystem),
      plan,
    );
    phase = "installing and re-admitting under this release";
    await upgradeProject(dependencies.upgrade, created.targetPath);
  } catch (error) {
    const report = createFailureReport(error);
    // A refusal of the target itself (occupied, not empty, a bad name) comes before create writes.
    // One while it writes means something else wrote into the target: it stays, as plain create
    // leaves it.
    if (report.exitCode === 2) {
      for (const line of report.lines) io.error(line);
      if (owned !== undefined)
        io.error(
          `The restore failed; ${target} was left as it is, because something else wrote into it.`,
        );
      return 2;
    }
    // The cause only: a repair would name the directory just removed (upgrade's retry and backup).
    const cause = (error instanceof Error ? error.message : String(error)).replace(
      /; retry karst upgrade after fixing the reported problem$/u,
      "",
    );
    io.error(`karst create --from-backup: ${phase} failed: ${cause}`);
    let removed: boolean;
    try {
      removed = owned === undefined || (await removeCreated(owned));
    } catch (cleanup) {
      io.error(
        `The restore failed, and removing what it made in ${target} failed too: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`,
      );
      return 1;
    }
    io.error(
      removed
        ? `The restore failed and nothing was kept in ${target}; the backup is unchanged.`
        : `The restore failed; ${target} is no longer the directory it made, so it was left as it is.`,
    );
    return 1;
  }
  const project = await validateProjectRoot(target, nodeProjectRootFileSystem);
  io.out(
    `Restored ${target}, which serves revision ${String(await acceptedHeadSequence(project))}.`,
  );
  for (const { part, paths } of plan.leftOut) io.out(`Not restored: ${part}: ${paths.join(", ")}`);
  io.out("Run karst start from the project directory.");
  return 0;
}

/**
 * `args` are `karst create`'s. The backup decides the starter, the source mode and the package
 * manager, so any other option is a usage error.
 */
export async function runCreateFromBackupCli(
  args: readonly string[],
  supplied?: CreateFromBackupDependencies,
): Promise<number> {
  const io = supplied?.io ?? { out: console.log, error: console.error };
  const at = args.indexOf(FROM_BACKUP);
  const archive = args[at + 1];
  const rest = [...args.slice(0, at), ...args.slice(at + 2)];
  const other = rest.find((arg) => arg.startsWith("-"));
  if (archive === undefined || archive.startsWith("-") || other !== undefined || rest.length > 1) {
    if (other !== undefined && other !== FROM_BACKUP)
      io.error(`${other} cannot be combined with ${FROM_BACKUP}: the backup decides it`);
    io.error(CREATE_FROM_BACKUP_USAGE);
    return 2;
  }
  try {
    const dependencies = supplied ?? nodeCreateFromBackupDependencies(io);
    return await restore(dependencies, resolve(dependencies.cwd, archive), rest[0]);
  } catch (error) {
    io.error(failureLine(error));
    return 1;
  }
}
