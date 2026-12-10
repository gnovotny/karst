import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createOwnedImmutableFile,
  isOwnedImmutableConflict,
  openOwnedDirectory,
  ownedFileIdentity,
  removeOwnedEntry,
  writeOwnedImmutableFile,
} from "../src/owned-filesystem.js";

const encoder = new TextEncoder();

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root() {
  const path = await mkdtemp(join(tmpdir(), "karst-owned-filesystem-"));
  roots.push(path);
  return path;
}

it.each(["file", "directory"])(
  "retains an exchanged %s at the atomic quarantine boundary",
  async (kind) => {
    const home = await root();
    const path = join(home, "owned");
    if (kind === "file") await writeFile(path, "owned");
    else {
      await mkdir(path);
      await writeFile(join(path, "owned"), "owned");
    }
    const expected = ownedFileIdentity(await stat(path));
    const parent = await openOwnedDirectory(home);
    try {
      await expect(
        removeOwnedEntry(parent, "owned", {
          expected,
          beforeQuarantine: async (name) => {
            if (name !== "owned") return;
            await rename(path, join(home, "original"));
            if (kind === "file") await writeFile(path, "unrelated sentinel");
            else {
              await mkdir(path);
              await writeFile(join(path, "sentinel"), "unrelated sentinel");
            }
          },
        }),
      ).rejects.toMatchObject({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        repair: { params: { reason: "artifact-path-refused" } },
      });
      const quarantine = (await readdir(home)).find((name) => name.startsWith(".karst-discard-"))!;
      expect(
        await readFile(
          join(home, quarantine, "entry", ...(kind === "file" ? [] : ["sentinel"])),
          "utf8",
        ),
      ).toBe("unrelated sentinel");
      expect(
        await readFile(join(home, "original", ...(kind === "file" ? [] : ["owned"])), "utf8"),
      ).toBe("owned");
    } finally {
      await parent.close();
    }
  },
);

it.each(["file", "directory"])(
  "does not delete a new public %s immediately before final unlink/rmdir",
  async (kind) => {
    const home = await root();
    const path = join(home, "owned");
    if (kind === "file") await writeFile(path, "owned");
    else await mkdir(path);
    const expected = ownedFileIdentity(await stat(path));
    const parent = await openOwnedDirectory(home);
    try {
      await removeOwnedEntry(parent, "owned", {
        expected,
        beforeDelete: async (name) => {
          if (name !== "owned") return;
          if (kind === "file") await writeFile(path, "unrelated sentinel");
          else {
            await mkdir(path);
            await writeFile(join(path, "sentinel"), "unrelated sentinel");
          }
        },
      });
      expect(await readFile(join(path, ...(kind === "file" ? [] : ["sentinel"])), "utf8")).toBe(
        "unrelated sentinel",
      );
    } finally {
      await parent.close();
    }
  },
);

it("syncs a directory's detachment and its operation directory, not each detached member", async () => {
  const home = await root();
  const path = join(home, "owned");
  await mkdir(path);
  for (const name of ["a", "b", "c", "d", "e"]) await writeFile(join(path, name), name);
  const expected = ownedFileIdentity(await stat(path));
  const parent = await openOwnedDirectory(home);
  const sync = vi.spyOn(Object.getPrototypeOf(parent) as { sync(): Promise<void> }, "sync");
  try {
    await removeOwnedEntry(parent, "owned", { expected });
    await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(home)).toEqual([]);
    expect(sync).toHaveBeenCalledTimes(4);
  } finally {
    sync.mockRestore();
    await parent.close();
  }
});

it("syncs an immutable file and its directory once, not the removal of its write name", async () => {
  const home = await root();
  const parent = await openOwnedDirectory(home);
  const sync = vi.spyOn(Object.getPrototypeOf(parent) as { sync(): Promise<void> }, "sync");
  try {
    await writeOwnedImmutableFile(parent, "record.json", "{}\n");
    expect(await readdir(home)).toEqual(["record.json"]);
    expect(await readFile(join(home, "record.json"), "utf8")).toBe("{}\n");
    expect(sync).toHaveBeenCalledTimes(2);
  } finally {
    sync.mockRestore();
    await parent.close();
  }
});

it.each([
  ["writeOwnedImmutableFile", writeOwnedImmutableFile],
  ["createOwnedImmutableFile", createOwnedImmutableFile],
] as const)(
  "%s publishes complete bytes, passes equal bytes and refuses different ones",
  async (_name, write) => {
    const home = await root();
    const parent = await openOwnedDirectory(home);
    try {
      await expect(write(parent, "record.json", "{}\n")).resolves.toBe("written");
      await expect(write(parent, "record.json", encoder.encode("{}\n"))).resolves.toBe("present");
      const refused = await write(parent, "record.json", "[]\n").catch((error: unknown) => error);
      expect(refused).toMatchObject({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        message: expect.stringMatching(/already holds different bytes/),
      });
      expect(isOwnedImmutableConflict(refused)).toBe(true);
      // No candidate name is left beside the record, and the record keeps its first bytes.
      expect(await readdir(home)).toEqual(["record.json"]);
      expect(await readFile(join(home, "record.json"), "utf8")).toBe("{}\n");
    } finally {
      await parent.close();
    }
  },
);

it("unlinks an owned symlink without touching its target", async () => {
  const home = await root();
  const outside = join(await root(), "sentinel");
  await writeFile(outside, "retained");
  const link = join(home, "owned-link");
  await symlink(outside, link);
  const expected = ownedFileIdentity(await lstat(link));
  const parent = await openOwnedDirectory(home);
  try {
    await removeOwnedEntry(parent, "owned-link", { expected });
    await expect(lstat(link)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(outside, "utf8")).toBe("retained");
  } finally {
    await parent.close();
  }
});
