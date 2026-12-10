// `karst create [dir] --from-backup <backup.zip>` at the command: routing beside plain create,
// usage, the refusals that leave the target untouched (an unreadable archive, a starter this release
// does not offer, an occupied directory), and a failure after the directory was made, which removes
// what the restore made. The archive checks are `packages/project-service/test/browser-backup.test.ts`;
// a restore of a backup Chrome built, through the upgrade and a native start, is
// `packages/browser-runtime/harness/test/karstbox-journey.test.ts`.
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  closeStarterHistory,
  createStarterHistory,
} from "../../project-service/src/admitted-starter-history.js";
import { nodeCreateDependencies } from "../src/create.js";
import { runCli } from "../src/bin.js";
import {
  runCreateFromBackupCli,
  type CreateFromBackupDependencies,
} from "../src/create-from-backup.js";
import type { UpgradeDependencies } from "../src/upgrade.js";

const { zipSync } = createRequire(new URL("../../project-service/package.json", import.meta.url))(
  "fflate",
) as { zipSync(entries: Record<string, Uint8Array>): Uint8Array };
const VERSION = `0.0.0-dev.g${"a".repeat(40)}`;
const HISTORY =
  "history/host-accepted-history-01/workspace/.karst/state/accepted-history/history.sqlite";

let cwd: string;
let history: Uint8Array;

beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "karst-restore-backup-"));
  const root = join(cwd, ".history");
  await closeStarterHistory(
    root,
    createStarterHistory(root, "ab".repeat(32), `sha256:${"cd".repeat(32)}`),
  );
  const database = new DatabaseSync(join(root, "history.sqlite"));
  database.exec("PRAGMA journal_mode=WAL");
  database.close();
  history = new Uint8Array(await readFile(join(root, "history.sqlite")));
});
afterAll(() => rm(cwd, { recursive: true, force: true }));

async function backup(name: string, starter: string): Promise<string> {
  const manifest = {
    schema: "karst.browser-backup.v1",
    imageVersion: "image",
    starter,
    files: [
      {
        path: HISTORY,
        bytes: history.byteLength,
        sha256: createHash("sha256").update(history).digest("hex"),
      },
    ],
    unreadable: [],
  };
  const path = join(cwd, name);
  await writeFile(
    path,
    zipSync({
      "karst-backup.json": new TextEncoder().encode(JSON.stringify(manifest)),
      [HISTORY]: history,
    }),
  );
  return path;
}

function dependencies(lines: string[]): CreateFromBackupDependencies {
  const io = { out: (line: string) => lines.push(line), error: (line: string) => lines.push(line) };
  return {
    cwd,
    io,
    create: {
      ...nodeCreateDependencies({ version: VERSION, lifecycleScripts: [], closurePins: [] }),
      cwd,
      interactive: false,
      registryUrl: "http://127.0.0.1:1/",
      localRelease: undefined,
      io,
      processRunner: {
        run: async (_command, args) =>
          args[0] === "--version" ? { exitCode: 0, stdout: "11.6.0\n" } : { exitCode: 1 },
      },
      warmReleaseCompileCache: async () => undefined,
    },
    // Every case fails before the upgrade.
    upgrade: {} as UpgradeDependencies,
  };
}

const USAGE = "usage: karst create [project-directory] --from-backup <backup.zip>";

describe("karst create --from-backup", () => {
  it("is create with --from-backup; every other create is plain", async () => {
    const lines: string[] = [];
    const io = {
      out: (line: string) => lines.push(line),
      error: (line: string) => lines.push(line),
    };
    expect(
      await runCli(["create", "app", "--from-backup", join(cwd, "absent.zip")], {
        createFromBackup: { ...dependencies(lines), io },
      }),
    ).toBe(1);
    expect(lines[0]).toMatch(
      /^KST_BROWSER_BACKUP_REFUSED: .*absent\.zip: cannot read the archive/u,
    );
  });

  it("refuses an option the backup decides, a missing archive and a second directory", async () => {
    const lines: string[] = [];
    const run = (args: string[]) => runCreateFromBackupCli(args, dependencies(lines));
    for (const option of ["--example", "--use-pnpm", "--use-npm", "--no-native-filesystem"]) {
      lines.length = 0;
      expect(await run(["app", "--from-backup", "b.zip", option])).toBe(2);
      expect(lines).toEqual([
        `${option} cannot be combined with --from-backup: the backup decides it`,
        USAGE,
      ]);
    }
    for (const args of [["--from-backup"], ["a", "b", "--from-backup", "b.zip"]]) {
      lines.length = 0;
      expect(await run(args), JSON.stringify(args)).toBe(2);
      expect(lines).toEqual([USAGE]);
    }
  });

  it("refuses an archive it cannot read, and a starter this release does not offer, writing nothing", async () => {
    const lines: string[] = [];
    expect(
      await runCreateFromBackupCli(["absent", "--from-backup", "absent.zip"], dependencies(lines)),
    ).toBe(1);
    expect(lines.join("\n")).toMatch(
      /^KST_BROWSER_BACKUP_REFUSED: .*absent\.zip: cannot read the archive: .*nothing was written \[fault=user repair=use-restorable-backup params=\{"path":".*absent\.zip","reason":"archive-unreadable"\}\]$/u,
    );

    lines.length = 0;
    const archive = await backup("unoffered.zip", "pinball");
    expect(await runCreateFromBackupCli(["--from-backup", archive], dependencies(lines))).toBe(1);
    expect(lines).toEqual([
      expect.stringMatching(
        /^KST_BROWSER_BACKUP_REFUSED: .*starter "pinball" is not one this release offers \(.*empty.*\); nothing was written \[fault=user repair=use-restorable-backup params=\{"path":".*unoffered\.zip","reason":"starter-unknown"\}\]$/u,
      ),
    ]);
    expect((await readdir(cwd)).sort()).toEqual([".history", "unoffered.zip"]);
  });

  it("refuses an occupied directory as karst create does, before writing into it", async () => {
    const lines: string[] = [];
    const archive = await backup("occupied.zip", "empty");
    await mkdir(join(cwd, "occupied"));
    await writeFile(join(cwd, "occupied/keep.txt"), "kept\n");
    expect(
      await runCreateFromBackupCli(["occupied", "--from-backup", archive], dependencies(lines)),
    ).toBe(2);
    expect(lines).toEqual([`target is not empty: ${join(cwd, "occupied")}`]);
    expect(await readdir(join(cwd, "occupied"))).toEqual(["keep.txt"]);
  });

  // The stub package manager fails create's install, after the shell is written.
  it("removes what it made when the restore fails after making the directory", async () => {
    const archive = await backup("karst-backup-empty.zip", "empty");
    const archived = await readFile(archive);
    const lines: string[] = [];
    expect(await runCreateFromBackupCli(["--from-backup", archive], dependencies(lines))).toBe(1);
    expect(lines).toEqual([
      expect.stringMatching(/^karst create --from-backup: creating the project failed: /u),
      `The restore failed and nothing was kept in ${join(cwd, "empty")}; the backup is unchanged.`,
    ]);
    expect(lines.join("\n")).not.toContain("To retry");
    expect(existsSync(join(cwd, "empty"))).toBe(false);

    // A directory that was there and empty stays, empty.
    lines.length = 0;
    await mkdir(join(cwd, "kept-empty"));
    expect(
      await runCreateFromBackupCli(["kept-empty", "--from-backup", archive], dependencies(lines)),
    ).toBe(1);
    expect(await readdir(join(cwd, "kept-empty"))).toEqual([]);
    expect(await readFile(archive)).toEqual(archived);

    // A Finder folder holding only .DS_Store is empty to create, and keeps that file.
    lines.length = 0;
    await mkdir(join(cwd, "finder"));
    await writeFile(join(cwd, "finder/.DS_Store"), "finder\n");
    expect(
      await runCreateFromBackupCli(["finder", "--from-backup", archive], dependencies(lines)),
    ).toBe(1);
    expect(lines.at(-1)).toBe(
      `The restore failed and nothing was kept in ${join(cwd, "finder")}; the backup is unchanged.`,
    );
    expect(await readdir(join(cwd, "finder"))).toEqual([".DS_Store"]);

    // Only a regular file is Finder's: a directory of that name the restore made is removed.
    lines.length = 0;
    const named = dependencies(lines);
    const folder = join(cwd, "finder-directory");
    await mkdir(folder);
    expect(
      await runCreateFromBackupCli(["finder-directory", "--from-backup", archive], {
        ...named,
        create: {
          ...named.create,
          processRunner: {
            run: async (_command, args) => {
              if (args[0] === "--version") return { exitCode: 0, stdout: "11.6.0\n" };
              await mkdir(join(folder, ".DS_Store"));
              await writeFile(join(folder, ".DS_Store/made.txt"), "made\n");
              return { exitCode: 1 };
            },
          },
        },
      }),
    ).toBe(1);
    expect(await readdir(folder)).toEqual([]);
  });

  it("leaves a directory that is no longer the one create made, or that something else wrote into", async () => {
    const archive = await backup("raced.zip", "empty");
    const lines: string[] = [];
    // Another process replaces the directory while create installs; the restore must not remove it.
    const raced = dependencies(lines);
    const replaced = join(cwd, "raced");
    expect(
      await runCreateFromBackupCli(["raced", "--from-backup", archive], {
        ...raced,
        create: {
          ...raced.create,
          processRunner: {
            run: async (_command, args) => {
              if (args[0] === "--version") return { exitCode: 0, stdout: "11.6.0\n" };
              await rm(replaced, { recursive: true, force: true });
              await mkdir(replaced);
              await writeFile(join(replaced, "theirs.txt"), "theirs\n");
              return { exitCode: 1 };
            },
          },
        },
      }),
    ).toBe(1);
    expect(lines.at(-1)).toBe(
      `The restore failed; ${replaced} is no longer the directory it made, so it was left as it is.`,
    );
    expect(await readdir(replaced)).toEqual(["theirs.txt"]);

    // Create refuses (exit 2) after making the directory: a stray file appears while it writes.
    lines.length = 0;
    const midWrite = dependencies(lines);
    const target = join(cwd, "mid-write");
    expect(
      await runCreateFromBackupCli(["mid-write", "--from-backup", archive], {
        ...midWrite,
        create: {
          ...midWrite.create,
          materializeHooks: {
            targetReady: ({ path }) => writeFileSync(join(path, "stray.txt"), "stray\n"),
          },
        },
      }),
    ).toBe(2);
    expect(lines).toEqual([
      `target changed while the project was written: ${target}`,
      `The restore failed; ${target} was left as it is, because something else wrote into it.`,
    ]);
    expect(await readdir(target)).toContain("stray.txt");
  });
});
