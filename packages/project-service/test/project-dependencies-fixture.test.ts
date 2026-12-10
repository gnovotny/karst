/**
 * The dependency fixture's two reuse paths. Its release-export builds come from a disk cache: a
 * stored build is reused with its cold value, its record lists the modules the build read, and a
 * changed build parameter (the fixture's own code) rebuilds it. That an edit to a recorded input
 * changes the key is `packages/karst/test/release-build-cache.test.mjs`'s. Its installed packages
 * are hard links into shared read-only templates keyed by the source tree's files: each root has
 * its own directories and dependency files, a write through a link fails instead of reaching
 * another root, and a root links the source's current bytes.
 */
import { link, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

import {
  fixtureBuildParameters,
  forgetPackageTemplates,
  installTestDependencies,
  installTestReleasePackages,
  linkInstalledPackage,
  runFixtureBuilds,
  TEST_TSRS_PLATFORM_PACKAGE,
} from "./project-dependencies-fixture.js";

test("a stored fixture build is reused with its cold value, its record lists the modules it read, and a changed build parameter rebuilds it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "karst-fixture-build-cache-"));
  // The two cheapest units; every unit goes through the same memo.
  const names = ["templates", "programs"] as const;
  const record = async (name: string) => {
    const path = join(directory, `fixture-${name}`, "record.json");
    try {
      return {
        inode: (await stat(path)).ino,
        inputs: (JSON.parse(await readFile(path, "utf8")) as { inputs: string[] }).inputs,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  };
  try {
    // An empty cache misses: each unit is built cold and stored. The cache refuses to store a
    // build whose input changed while it ran (a peer session's edit); build again until stored.
    let cold = await runFixtureBuilds(directory, names);
    for (let attempt = 0; (await Promise.all(names.map(record))).includes(undefined); attempt++) {
      expect(attempt, "a fixture build stored within three attempts").toBeLessThan(2);
      cold = await runFixtureBuilds(directory, names);
    }
    const stored = Object.fromEntries(
      await Promise.all(names.map(async (name) => [name, (await record(name))!] as const)),
    );
    expect(stored.templates!.inputs).toEqual(
      expect.arrayContaining([
        "packages/karst/src/exports/templates.ts",
        "packages/catalog/src/templates/hole.ts",
      ]),
    );
    expect(stored.programs!.inputs).toEqual(
      expect.arrayContaining([
        "packages/karst/src/exports/programs/index.ts",
        "packages/client-runtime/src/programs/provider.ts",
      ]),
    );
    const warm = await runFixtureBuilds(directory, names);
    for (const name of names) {
      // A hit leaves the stored entry in place; a miss would have replaced it.
      expect((await record(name))?.inode, name).toBe(stored[name]!.inode);
      expect(warm[name], name).toEqual(cold[name]);
    }
    const edited = await runFixtureBuilds(directory, ["programs"], {
      ...fixtureBuildParameters(),
      fixture: "edited",
    });
    const rebuilt = await record("programs");
    if (rebuilt !== undefined) expect(rebuilt.inode).not.toBe(stored.programs!.inode);
    expect(edited.programs).toEqual(cold.programs);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

test("a linked package root has its source's current bytes, and sources whose files are the same inodes share a template", async () => {
  const work = await mkdtemp(join(tmpdir(), "karst-fixture-template-source-"));
  try {
    const source = join(work, "source");
    await mkdir(join(source, "dist"), { recursive: true });
    await writeFile(join(source, "package.json"), '{"name":"probe","version":"1.0.0"}');
    await writeFile(join(source, "dist/index.js"), "export const value = 1;\n");
    const first = join(work, "first");
    await linkInstalledPackage(source, first);
    expect(await readFile(join(first, "dist/index.js"), "utf8")).toBe("export const value = 1;\n");
    // A debug edit in place, as to a file under node_modules/.pnpm: the manifest is unchanged.
    await writeFile(join(source, "dist/index.js"), "export const value = 2; // debug\n");
    forgetPackageTemplates();
    const second = join(work, "second");
    await linkInstalledPackage(source, second);
    expect(await readFile(join(second, "dist/index.js"), "utf8")).toBe(
      "export const value = 2; // debug\n",
    );
    expect(await readFile(join(first, "dist/index.js"), "utf8")).toBe("export const value = 1;\n");
    // Another checkout whose package store hard-links the same files links the same template.
    const sibling = join(work, "sibling");
    await mkdir(join(sibling, "dist"), { recursive: true });
    for (const file of ["package.json", "dist/index.js"])
      await link(join(source, file), join(sibling, file));
    const third = join(work, "third");
    await linkInstalledPackage(sibling, third);
    expect((await lstat(join(third, "dist/index.js"))).ino).toBe(
      (await lstat(join(second, "dist/index.js"))).ino,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("installed package files are read-only links shared between roots, and each root's dependency files are its own", async () => {
  const roots = await Promise.all(
    [0, 1].map(() => mkdtemp(join(tmpdir(), "karst-fixture-package-links-"))),
  );
  try {
    for (const root of roots) {
      await installTestReleasePackages(root);
      await installTestDependencies(root);
    }
    const [first, second] = roots as [string, string];
    for (const path of [
      "node_modules/drizzle-orm/package.json",
      `node_modules/${TEST_TSRS_PLATFORM_PACKAGE}/package.json`,
      "node_modules/solid-js/package.json",
    ]) {
      const [left, right] = await Promise.all([
        lstat(join(first, path)),
        lstat(join(second, path)),
      ]);
      expect(left.ino, path).toBe(right.ino);
      expect(left.mode & 0o222, path).toBe(0);
      await expect(writeFile(join(first, path), "{}"), path).rejects.toMatchObject({
        code: "EACCES",
      });
      // Replacing the link changes only this root.
      await rm(join(first, path));
      await writeFile(join(first, path), "{}");
      expect(await readFile(join(second, path), "utf8"), path).not.toBe("{}");
    }
    for (const path of ["package.json", "package-lock.json", "node_modules/karst/package.json"]) {
      const [left, right] = await Promise.all([
        lstat(join(first, path)),
        lstat(join(second, path)),
      ]);
      expect(left.ino, path).not.toBe(right.ino);
    }
  } finally {
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  }
}, 60_000);
