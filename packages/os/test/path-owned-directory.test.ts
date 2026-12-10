import { constants } from "node:fs";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { OwnedDirectory, ProcessLocks } from "../src/index.js";
import { nodeProcessLocks } from "../src/node/locks.js";
import { createNodeOwnedDirectory } from "../src/node/owned-directory.js";
import { createPathOwnedDirectory } from "../src/path-owned-directory.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const variants: Array<[string, ProcessLocks]> = [
  ...(process.platform === "linux" || process.platform === "darwin"
    ? [["native process locks", nodeProcessLocks] as [string, ProcessLocks]]
    : []),
];

describe("createNodeOwnedDirectory", () => {
  it("resolves through /proc/self/fd on Linux and retains the opened path on macOS", async () => {
    expect(createNodeOwnedDirectory("linux").resolvesThroughDescriptor).toBe(true);
    const darwin = createNodeOwnedDirectory("darwin");
    expect(darwin.resolvesThroughDescriptor).toBe(false);
    const root = await realpath(await mkdtemp(join(tmpdir(), "karst-path-owned-")));
    roots.push(root);
    const handle = await darwin.openPath(root, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      expect(darwin.pathWithin(handle, "name")).toBe(join(root, "name"));
    } finally {
      await handle.close();
    }
  });
});

describe.each(variants)("createPathOwnedDirectory publishNoReplace (%s)", (_label, locks) => {
  const owned: OwnedDirectory = createPathOwnedDirectory(locks, 5_000);

  async function directory(): Promise<{
    root: string;
    handle: Awaited<ReturnType<OwnedDirectory["openPath"]>>;
  }> {
    const root = await realpath(await mkdtemp(join(tmpdir(), "karst-path-owned-")));
    roots.push(root);
    return { root, handle: await owned.openPath(root, constants.O_RDONLY | constants.O_DIRECTORY) };
  }

  it("moves a complete source to an absent name", async () => {
    const { root, handle } = await directory();
    try {
      await writeFile(join(root, "source"), "bytes");
      expect(await owned.publishNoReplace(handle, "source", "destination")).toBe("moved");
      expect(await readFile(join(root, "destination"), "utf8")).toBe("bytes");
      expect(await readdir(root)).toEqual(["destination"]);
    } finally {
      await handle.close();
    }
  });

  it("refuses an existing destination with EEXIST and keeps both files", async () => {
    const { root, handle } = await directory();
    try {
      await writeFile(join(root, "source"), "new");
      await writeFile(join(root, "destination"), "old");
      await expect(owned.publishNoReplace(handle, "source", "destination")).rejects.toMatchObject({
        code: "EEXIST",
      });
      expect(await readFile(join(root, "destination"), "utf8")).toBe("old");
      expect(await readFile(join(root, "source"), "utf8")).toBe("new");
    } finally {
      await handle.close();
    }
  });

  it("admits exactly one of concurrent publishers of one name", async () => {
    const { root, handle } = await directory();
    try {
      const names = Array.from({ length: 6 }, (_, index) => `source-${index}`);
      await Promise.all(names.map((name) => writeFile(join(root, name), name)));
      const results = await Promise.allSettled(
        names.map((name) => owned.publishNoReplace(handle, name, "destination")),
      );
      const moved = results.filter((result) => result.status === "fulfilled");
      expect(moved).toHaveLength(1);
      for (const result of results) {
        if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "EEXIST" });
      }
      const winner = await readFile(join(root, "destination"), "utf8");
      expect((await readdir(root)).sort()).toEqual(
        [...names.filter((name) => name !== winner), "destination"].sort(),
      );
    } finally {
      await handle.close();
    }
  });

  it("refuses with EBUSY while another holder keeps the destination's publish lock", async () => {
    const { root, handle } = await directory();
    const impatient = createPathOwnedDirectory(locks, 30);
    const own = await impatient.openPath(root, constants.O_RDONLY | constants.O_DIRECTORY);
    const held = await locks.acquire(`karst/publish/${join(root, "destination")}`);
    try {
      await writeFile(join(root, "source"), "bytes");
      await expect(impatient.publishNoReplace(own, "source", "destination")).rejects.toMatchObject({
        code: "EBUSY",
      });
      const waiting = owned.publishNoReplace(handle, "source", "destination");
      setTimeout(() => void held?.release(), 50);
      await expect(waiting).resolves.toBe("moved");
    } finally {
      await held?.release();
      await own.close();
      await handle.close();
    }
  });
});
