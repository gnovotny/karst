import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { open, readFile, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ActivationLockUnavailableError } from "../src/index.js";
import {
  nodeAcceptedHistoryDatabase,
  nodeActivationLock,
  nodeOwnedDirectory,
  nodeProcessIdentity,
  nodeRuntimePaths,
} from "../src/node/index.js";
import {
  darwinProcessIdentity,
  parsePsStart,
  processIdentityOf,
  psCommand,
  psEnvironment,
  type PsCommand,
  type ProcessIdentityReads,
} from "../src/node/identity.js";

const directories: string[] = [];
function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "karst-platform-"));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("ProcessIdentity (node)", () => {
  it("reports the same record for self() and of(process.pid)", async () => {
    const self = nodeProcessIdentity.self();
    expect(self).not.toBeNull();
    expect(await nodeProcessIdentity.of(process.pid)).toEqual(self);
    expect(self!.processId).toBe(process.pid);
    expect(self!.startTime).toMatch(/^\d+$/u);
    expect(self!.executable.path).toBe(basename(process.execPath));
  });

  it("reads the start time alone, including for a process whose executable is unreadable", async () => {
    expect(await nodeProcessIdentity.startTime(process.pid)).toBe(
      nodeProcessIdentity.self()!.startTime,
    );
    expect(await nodeProcessIdentity.startTime(1)).toMatch(/^\d+$/u);
    expect(await nodeProcessIdentity.startTime(2 ** 22 + 17)).toBeNull();
  });

  it("returns null for an absent process", async () => {
    expect(await nodeProcessIdentity.of(2 ** 22 + 17)).toBeNull();
    expect(await nodeProcessIdentity.commandLine(2 ** 22 + 17)).toBeNull();
  });

  it("reads again when the exe link answers EACCES: a reaped pid is null, a live one its record, a lasting refusal throws", async () => {
    const coded = (code: string) => Object.assign(new Error(code), { code });
    const real: ProcessIdentityReads = {
      stat: (path) => readFile(path, "utf8"),
      exePath: (path) => realpath(path),
      exe: (path) => stat(path),
    };
    // Reaped between the /proc lookup and the access check: EACCES, then ENOENT on the next read.
    let reads = 0;
    expect(
      await processIdentityOf(process.pid, {
        stat: async (path) => {
          reads += 1;
          if (reads > 1) throw coded("ENOENT");
          return real.stat(path);
        },
        exePath: async () => {
          throw coded("EACCES");
        },
        exe: real.exe,
      }),
    ).toBeNull();
    expect(reads).toBe(2);
    // Still live: the next read answers its record, which equals self().
    let refused = false;
    expect(
      await processIdentityOf(process.pid, {
        ...real,
        exePath: async (path) => {
          if (refused) return real.exePath(path);
          refused = true;
          throw coded("EACCES");
        },
      }),
    ).toEqual(nodeProcessIdentity.self());
    // An exe link that stays unreadable is a refusal, after a bounded number of reads.
    let attempts = 0;
    await expect(
      processIdentityOf(process.pid, {
        ...real,
        exePath: async () => {
          attempts += 1;
          throw coded("EACCES");
        },
      }),
    ).rejects.toMatchObject({ code: "EACCES" });
    expect(attempts).toBe(3);
  });

  it("reads the command line of this process", async () => {
    expect((await nodeProcessIdentity.commandLine(process.pid))?.[0]).toBeTypeOf("string");
  });
});

describe("ProcessIdentity (darwin, ps)", () => {
  // Linux procps `ps` prints `lstart` and `args` in the macOS formats, so these run the darwin
  // reads against a real `ps`; only `comm` differs (a short name on Linux, a path on macOS).
  const ps = psCommand("ps");
  const identity = darwinProcessIdentity(ps);
  const absent = 2 ** 22 + 17;
  const bootedAt = Math.floor(Date.now() / 1000 - process.uptime());

  it("parses lstart as UTC epoch seconds, with or without a trailing comm", () => {
    expect(parsePsStart("Mon Dec  7 13:22:04 2026\n")).toEqual({
      startTime: String(Date.UTC(2026, 11, 7, 13, 22, 4) / 1000),
    });
    expect(parsePsStart("Thu Jan 15 01:02:03 2026    /opt/My Node/bin/node\n")).toEqual({
      startTime: String(Date.UTC(2026, 0, 15, 1, 2, 3) / 1000),
      rest: "/opt/My Node/bin/node",
    });
    expect(() => parsePsStart("Mo  7 Dez 13:22:04 2026")).toThrow(TypeError);
  });

  it("reads this process's start time through ps, the same for self() and startTime()", async () => {
    const self = identity.self()!;
    expect(self.processId).toBe(process.pid);
    expect(self.executable.path).toBe(basename(realpathSync(process.execPath)));
    expect(self.executable.identity.ino).toBe(statSync(process.execPath).ino);
    expect(Math.abs(Number(self.startTime) - bootedAt)).toBeLessThanOrEqual(2);
    expect(await identity.startTime(process.pid)).toBe(self.startTime);
    expect(await identity.startTime(1)).toMatch(/^\d+$/u);
  });

  it("splits args on whitespace and answers null for an absent process", async () => {
    expect((await identity.commandLine(process.pid))?.[0]).toBe(
      (await nodeProcessIdentity.commandLine(process.pid))?.[0],
    );
    expect(await identity.startTime(absent)).toBeNull();
    expect(await identity.commandLine(absent)).toBeNull();
    expect(await identity.of(absent)).toBeNull();
    expect(darwinProcessIdentity({ ...ps, runSync: () => null }).self()).toBeNull();
  });

  it("of() resolves comm to the executable and equals self()", async () => {
    const line = `${(await ps.run(["-o", "lstart=", "-p", String(process.pid)]))!.trimEnd()} ${process.execPath}\n`;
    const darwin = darwinProcessIdentity({ ...ps, run: async () => line });
    expect(await darwin.of(process.pid)).toEqual(identity.self());
    await expect(
      darwinProcessIdentity({ ...ps, run: async () => "Mon Dec  7 13:22:04 2026 node\n" }).of(1),
    ).rejects.toThrow(TypeError);
    await expect(
      darwinProcessIdentity({ ...ps, run: async () => "Mon Dec  7 13:22:04 2026 (node)\n" }).of(1),
    ).rejects.toThrow(TypeError);
  });

  /** `ps` answering `lstart=,comm=` with `comm`, then `lstart=` with `later` (null: gone). */
  const answering = (comm: string, later: string | null): PsCommand => ({
    ...ps,
    run: async (args) =>
      args.includes("lstart=,comm=")
        ? `Mon Dec  7 13:22:04 2026 ${comm}\n`
        : later === null
          ? null
          : `${later}\n`,
  });

  it("of() answers null for a missing executable only when ps then finds the process gone or replaced", async () => {
    const missing = "/nonexistent/karst-node";
    expect(await darwinProcessIdentity(answering(missing, null)).of(1)).toBeNull();
    expect(
      await darwinProcessIdentity(answering(missing, "Mon Dec  7 13:22:05 2026")).of(1),
    ).toBeNull();
    // Still running from a deleted executable (`brew upgrade node`): not absent.
    await expect(
      darwinProcessIdentity(answering(missing, "Mon Dec  7 13:22:04 2026")).of(1),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("answers a zombie (<defunct>) as absent, as Linux does", async () => {
    const zombie = darwinProcessIdentity({
      ...ps,
      run: async (args) =>
        args.includes("args=") ? "<defunct>\n" : "Mon Dec  7 13:22:04 2026 <defunct>\n",
    });
    expect(await zombie.of(1)).toBeNull();
    expect(await zombie.commandLine(1)).toBeNull();
  });

  it("runs ps with C time and UTF-8 characters, whatever the caller's LC_ALL", () => {
    const env = psEnvironment({ LC_ALL: "de_DE.UTF-8", LANG: "de_DE.UTF-8", PATH: "/bin" });
    expect(env).toEqual({
      LANG: "de_DE.UTF-8",
      PATH: "/bin",
      LC_TIME: "C",
      LC_CTYPE: "UTF-8",
      TZ: "UTC0",
    });
  });

  it("rethrows a ps failure that is not an absent process", async () => {
    await expect(psCommand("/nonexistent/ps").run(["-p", "1"])).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(ps.run(["--karst-no-such-option"])).rejects.toBeInstanceOf(Error);
  });
});

describe("ActivationLock (node)", () => {
  it("acquires, times out against a held lock, and is free again after release", async () => {
    const path = join(scratch(), "lock");
    writeFileSync(path, "", { mode: 0o600 });
    const first = await open(path, constants.O_RDWR);
    const second = await open(path, constants.O_RDWR);
    try {
      const held = await nodeActivationLock.acquire(first, { timeoutSeconds: 10 });
      await expect(
        nodeActivationLock.acquire(second, { timeoutSeconds: 1 }),
      ).rejects.toBeInstanceOf(ActivationLockUnavailableError);
      await held.release();
      const again = await nodeActivationLock.acquire(second, { timeoutSeconds: 1 });
      await again.release();
    } finally {
      await first.close();
      await second.close();
    }
  }, 20_000);
});

describe("OwnedDirectory (node)", () => {
  it("resolves names inside the held directory and honors O_NOFOLLOW for a symlink at the name", async () => {
    const root = scratch();
    writeFileSync(join(root, "target"), "secret");
    symlinkSync(join(root, "target"), join(root, "link"));
    writeFileSync(join(root, "plain"), "plain");
    const directory = await open(
      root,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      expect(statSync(nodeOwnedDirectory.pathWithin(directory, "plain")).ino).toBe(
        statSync(join(root, "plain")).ino,
      );
      expect(statSync(nodeOwnedDirectory.directoryPath(directory)).ino).toBe(statSync(root).ino);
      const plain = await nodeOwnedDirectory.open(
        directory,
        "plain",
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      expect(await plain.readFile("utf8")).toBe("plain");
      await plain.close();
      await expect(
        nodeOwnedDirectory.open(directory, "link", constants.O_RDONLY | constants.O_NOFOLLOW),
      ).rejects.toMatchObject({ code: "ELOOP" });
      const created = await nodeOwnedDirectory.open(
        directory,
        "created",
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      await created.close();
      expect(existsSync(join(root, "created"))).toBe(true);
    } finally {
      await directory.close();
    }
  });

  // Every flag combination a runtime caller passes together with O_NOFOLLOW. A symlink at `name`
  // is refused whether it points at an existing file, an existing directory, or nowhere, and the
  // refusal leaves the symlink's target untouched (and uncreated when dangling).
  const { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } =
    constants;
  const callerFlags = [
    {
      label: "read-only file open",
      flags: O_RDONLY | O_NOFOLLOW | O_NONBLOCK,
      mode: undefined,
      refusal: "ELOOP",
    },
    // Linux checks O_DIRECTORY against the unfollowed symlink inode first, so this refusal is ENOTDIR.
    {
      label: "directory open",
      flags: O_RDONLY | O_DIRECTORY | O_NOFOLLOW,
      mode: undefined,
      refusal: "ENOTDIR",
    },
    {
      label: "exclusive create",
      flags: O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
      mode: 0o600,
      refusal: "EEXIST",
    },
    {
      label: "read-write create-or-open",
      flags: O_RDWR | O_CREAT | O_NOFOLLOW | O_NONBLOCK,
      mode: 0o600,
      refusal: "ELOOP",
    },
  ] as const;
  const symlinkTargets = ["file", "directory", "dangling"] as const;

  for (const { label, flags, mode, refusal } of callerFlags) {
    for (const target of symlinkTargets) {
      it(`refuses a symlink at name to a ${target} under ${label} (${refusal})`, async () => {
        const root = scratch();
        const inside = join(root, "held");
        mkdirSync(inside);
        const targetPath = join(root, `target-${target}`);
        if (target === "file") writeFileSync(targetPath, "secret", { mode: 0o600 });
        if (target === "directory") mkdirSync(targetPath);
        symlinkSync(targetPath, join(inside, "name"));
        const before = target === "dangling" ? null : lstatSync(targetPath);
        const directory = await open(inside, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
        try {
          await expect(
            nodeOwnedDirectory.open(directory, "name", flags, mode),
          ).rejects.toMatchObject({ code: refusal });
          // Callers that hand the pathWithin string to another opener (openSync) get the same refusal.
          await expect(
            open(nodeOwnedDirectory.pathWithin(directory, "name"), flags, mode),
          ).rejects.toMatchObject({ code: refusal });
        } finally {
          await directory.close();
        }
        expect(lstatSync(join(inside, "name")).isSymbolicLink()).toBe(true);
        if (before === null) {
          expect(existsSync(targetPath)).toBe(false);
        } else {
          const after = lstatSync(targetPath);
          expect({ ino: after.ino, size: after.size, mtimeMs: after.mtimeMs }).toEqual({
            ino: before.ino,
            size: before.size,
            mtimeMs: before.mtimeMs,
          });
          if (target === "file") expect(readFileSync(targetPath, "utf8")).toBe("secret");
          else expect(readdirSync(targetPath)).toEqual([]);
        }
      });
    }
  }

  it("resolves names through the held descriptor after the directory's public path is replaced", async () => {
    const root = scratch();
    const held = join(root, "held");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(held);
    mkdirSync(elsewhere);
    writeFileSync(join(held, "name"), "held");
    writeFileSync(join(elsewhere, "name"), "elsewhere");
    const directory = await open(held, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    try {
      renameSync(held, join(root, "moved"));
      symlinkSync(elsewhere, held);
      const file = await nodeOwnedDirectory.open(
        directory,
        "name",
        O_RDONLY | O_NOFOLLOW | O_NONBLOCK,
      );
      try {
        expect(await file.readFile("utf8")).toBe("held");
      } finally {
        await file.close();
      }
      expect(readdirSync(nodeOwnedDirectory.directoryPath(directory))).toEqual(["name"]);
      expect(readFileSync(nodeOwnedDirectory.pathWithin(directory, "name"), "utf8")).toBe("held");
    } finally {
      await directory.close();
    }
  });
});

describe("RuntimePaths (node)", () => {
  it("creates a new unique scratch directory per call", () => {
    const first = nodeRuntimePaths.scratchDirectory("karst-platform-scratch-");
    const second = nodeRuntimePaths.scratchDirectory("karst-platform-scratch-");
    directories.push(first, second);
    expect(first).not.toBe(second);
    expect(basename(first).startsWith("karst-platform-scratch-")).toBe(true);
    expect(statSync(first).isDirectory()).toBe(true);
    expect(nodeRuntimePaths.homeDirectory().length).toBeGreaterThan(0);
  });
});

describe("AcceptedHistoryDatabase (node)", () => {
  it("creates, writes, and reopens read-only immutable", () => {
    const path = join(scratch(), "history.sqlite");
    const database = nodeAcceptedHistoryDatabase.open(path, "create");
    database.exec("PRAGMA journal_mode=DELETE");
    database.exec("PRAGMA synchronous=FULL");
    expect(database.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
    database.exec("CREATE TABLE item (id INTEGER PRIMARY KEY, body BLOB NOT NULL)");
    database.prepare("INSERT INTO item (id, body) VALUES (?, ?)").run(1, new Uint8Array([1, 2, 3]));
    database.close();
    const readOnly = nodeAcceptedHistoryDatabase.open(path, "readOnlyImmutable");
    expect(readOnly.prepare("SELECT id, body FROM item").all()).toEqual([
      { id: 1, body: new Uint8Array([1, 2, 3]) },
    ]);
    expect(() => readOnly.exec("INSERT INTO item (id, body) VALUES (2, x'00')")).toThrow();
    readOnly.close();
  });
});
