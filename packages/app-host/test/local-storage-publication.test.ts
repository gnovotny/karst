import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { localStorageConfiguration } from "../src/local-storage.js";

// Use the browser's real publication strategy on a filesystem that refuses hard links.
// Native process locks provide the same exclusion here without requiring a browser image.
vi.mock("@karst/os/node", async (importOriginal) => {
  const native = await importOriginal<typeof import("@karst/os/node")>();
  const { createPathOwnedDirectory } = await import("../../os/src/path-owned-directory.js");
  return {
    ...native,
    nodeOwnedDirectory: createPathOwnedDirectory(native.nodeProcessLocks, 30_000),
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const native = await importOriginal<typeof import("node:fs/promises")>();
  let staged = 0;
  let bothStaged!: () => void;
  const ready = new Promise<void>((resolve) => {
    bothStaged = resolve;
  });
  return {
    ...native,
    async link() {
      throw Object.assign(new Error("hard links unsupported"), { code: "EPERM" });
    },
    async writeFile(...args: Parameters<typeof native.writeFile>) {
      await native.writeFile(...args);
      // Both initializers must prepare a candidate before either can publish it.
      if (typeof args[0] === "string" && args[0].endsWith(".tmp")) {
        if (++staged === 2) bothStaged();
        await ready;
      }
    },
  };
});

test("concurrent signing initialization without hard links retains one complete identity", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-storage-publication-"));
  const directory = join(root, ".karst/storage");
  const path = join(directory, "signing.json");
  try {
    const results = await Promise.allSettled([
      localStorageConfiguration(root),
      localStorageConfiguration(root),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    if (results[0].status !== "fulfilled" || results[1].status !== "fulfilled") return;
    const first = results[0].value.storageSigning!;
    const second = results[1].value.storageSigning!;
    expect(first.secret === second.secret).toBe(true);
    expect(
      JSON.stringify(await first.store.allJwks()) === JSON.stringify(await second.store.allJwks()),
    ).toBe(true);
    expect(await readdir(directory)).toEqual(["signing.json"]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const bytes = await readFile(path, "utf8");
    const reopened = (await localStorageConfiguration(root)).storageSigning!;
    expect(reopened.secret === first.secret).toBe(true);
    expect((await readFile(path, "utf8")) === bytes).toBe(true);
    await writeFile(path, "broken");
    await expect(localStorageConfiguration(root)).rejects.toMatchObject({
      code: "KST_STORAGE_PROVIDER_INCONSISTENT",
    });
    expect(await readFile(path, "utf8")).toBe("broken");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
