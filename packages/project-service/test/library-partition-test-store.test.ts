/**
 * The test runtime's partition store (`library-partition-test-store.ts`) through the start's
 * reuse check (`compiledLibraryPartitionV1`): a stored partition is reused only by a tree that
 * gives every answer its compile read again, under its own root, and equals a cold compile of that
 * tree byte for byte with the same identity; a changed file the partition read, a changed listing,
 * or another compiler key misses and compiles cold's bytes. A compile that read outside its root
 * or names its root is not stored.
 */
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { releaseModuleUrl } from "@karst/atlas";
import { encodeLibraryPartition } from "@karst/client-compiler/library-partition";
import { diskFileStore } from "@karst/dependencies/files-node";

import { compiledLibraryPartitionV1 } from "../src/library-partition-store.js";
import {
  libraryPartitionCompilerFiles,
  libraryPartitionTestStore,
} from "./library-partition-test-store.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_RUNTIME_PACKAGE_ROOT,
} from "./project-dependencies-fixture.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
const temporary = async (prefix: string) => {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
};
const entries = (store: string) => readdirSync(store).filter((name) => name.endsWith(".json"));

/** A cold compile of the tree under `root` by a fresh module instance, with nothing stored. */
async function cold(root: string, library: Readonly<{ url: string; hash: string }>) {
  vi.resetModules();
  const fresh = await import("../src/library-partition-store.js");
  return (await fresh.compiledLibraryPartitionV1(diskFileStore(), root, library)).partition;
}

/** The start's partition for the tree under `root`, with the store in `options`. */
async function prepared(
  root: string,
  library: Readonly<{ url: string; hash: string }>,
  options: Readonly<{ directory: string; compilerKey?: string }>,
) {
  const store = libraryPartitionTestStore(options);
  let compiled = false;
  const partition = await compiledLibraryPartitionV1(diskFileStore(), root, library, undefined, {
    candidate: store.candidate,
    keep: (next) => {
      compiled = true;
      return store.keep(next);
    },
  });
  return { ...partition, compiled };
}

describe("a stored partition", () => {
  test("a fixture tree installed under another root is served the stored partition, equal to its cold compile", async () => {
    const store = await temporary("karst-partition-store-");
    const library = JSON.parse(
      readFileSync(join(TEST_RUNTIME_PACKAGE_ROOT, "frozen/client-library.json"), "utf8"),
    ) as { url: string; hash: string };
    const install = async () => {
      const root = await temporary("karst-partition-tree-");
      await installTestReleasePackages(root);
      await installTestDependencies(root);
      return root;
    };
    const first = await prepared(await install(), library, { directory: store });
    expect(first.reads?.size).toBeGreaterThan(0);
    expect(entries(store)).toHaveLength(1);
    const root = await install();
    const served = await prepared(root, library, { directory: store });
    // A hit compiles nothing and answers its own root's reads.
    expect(served.compiled).toBe(false);
    expect(entries(store)).toHaveLength(1);
    expect(served.root).toBe(root);
    expect([...served.reads!.keys()].every((read) => !read.includes(first.root))).toBe(true);
    const fresh = await cold(root, library);
    expect(served.partition.identity).toBe(fresh.identity);
    expect(encodeLibraryPartition(served.partition)).toEqual(encodeLibraryPartition(fresh));
  }, 120_000);

  /** A small release package tree; the compile resolves `karst`'s exports and the Router. */
  const encode = (text: string) => new TextEncoder().encode(text);
  const libraryHash = hashCanonicalId("b3:", encode("export {};\n"));
  const library = { hash: libraryHash, url: releaseModuleUrl(libraryHash) };
  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify({
      name: "app",
      version: "0.0.0",
      dependencies: { karst: "1.0.0" },
    }),
    "node_modules/karst/package.json": JSON.stringify({
      name: "karst",
      version: "1.0.0",
      type: "module",
      exports: { "./catalog": "./catalog.js", "./icons/*": "./icons/*.js" },
    }),
    "node_modules/karst/catalog.js": 'export { value } from "./shared.js";',
    "node_modules/karst/shared.js": 'export const value = "shared";',
    "node_modules/karst/icons/a.js": 'export const value = "a";',
    // Installed, so the compile asks no ancestor of the root for it.
    "node_modules/@solidjs/router/package.json": JSON.stringify({
      name: "@solidjs/router",
      version: "1.0.0",
      type: "module",
      exports: "./index.js",
    }),
    "node_modules/@solidjs/router/index.js": "export const Router = 1;",
  };
  const tree = async (overrides: Readonly<Record<string, string>> = {}, parent = tmpdir()) => {
    const root = await mkdtemp(join(parent, "karst-partition-small-"));
    directories.push(root);
    for (const [path, text] of Object.entries({ ...files, ...overrides })) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    return root;
  };

  test.each<{ shape: string; changed: Readonly<Record<string, string>> }>([
    {
      shape: "a file the partition read changes",
      changed: { "node_modules/karst/shared.js": 'export const value = "shareD";' },
    },
    {
      shape: "a file is added under a directory the partition lists",
      changed: { "node_modules/karst/icons/b.js": 'export const value = "b";' },
    },
  ])("$shape: the store misses and compiles cold's partition", async ({ changed }) => {
    const store = await temporary("karst-partition-store-");
    const stored = await prepared(await tree(), library, { directory: store });
    const root = await tree(changed);
    const served = await prepared(root, library, { directory: store });
    expect(served.compiled).toBe(true);
    expect(entries(store)).toHaveLength(2);
    expect(served.partition.identity).not.toBe(stored.partition.identity);
    const fresh = await cold(root, library);
    expect(served.partition.identity).toBe(fresh.identity);
    expect(encodeLibraryPartition(served.partition)).toEqual(encodeLibraryPartition(fresh));
    // The first tree still reuses its own entry.
    const again = await prepared(await tree(), library, { directory: store });
    expect(again.compiled).toBe(false);
    expect(entries(store)).toHaveLength(2);
    expect(encodeLibraryPartition(again.partition)).toEqual(
      encodeLibraryPartition(stored.partition),
    );
  });

  test("another compiler key misses and compiles cold's partition", async () => {
    const store = await temporary("karst-partition-store-");
    const options = { directory: store, compilerKey: "compiler-a" };
    const stored = await prepared(await tree(), library, options);
    const root = await tree();
    expect(encodeLibraryPartition((await prepared(root, library, options)).partition)).toEqual(
      encodeLibraryPartition(stored.partition),
    );
    expect(entries(store)).toHaveLength(1);
    const served = await prepared(root, library, {
      directory: store,
      compilerKey: "compiler-b",
    });
    expect(served.compiled).toBe(true);
    expect(entries(store)).toHaveLength(2);
    const fresh = await cold(root, library);
    expect(served.partition.identity).toBe(fresh.identity);
    expect(encodeLibraryPartition(served.partition)).toEqual(encodeLibraryPartition(fresh));
  });

  test("a bare import resolves nowhere: the compile is not stored", async () => {
    // The resolver asks every ancestor `node_modules` up to `/`, outside the root.
    const store = await temporary("karst-partition-store-");
    const changed = {
      "node_modules/karst/shared.js": 'import "nope-missing"; export const value = "shared";',
    };
    const first = await prepared(await tree(changed), library, { directory: store });
    expect(first.partition.exclusions.length).toBeGreaterThan(0);
    expect(entries(store)).toHaveLength(0);
    // Under a parent whose `node_modules` holds the missing package, a cold compile differs.
    const parent = await temporary("karst-partition-parent-");
    const missing = join(parent, "node_modules/nope-missing");
    await mkdir(missing, { recursive: true });
    await writeFile(
      join(missing, "package.json"),
      JSON.stringify({
        name: "nope-missing",
        version: "1.0.0",
        type: "module",
        exports: "./index.js",
      }),
    );
    await writeFile(join(missing, "index.js"), "export const x = 1;");
    const root = await tree(changed, parent);
    const served = await prepared(root, library, { directory: store });
    expect(served.compiled).toBe(true);
    const fresh = await cold(root, library);
    expect(served.partition.identity).toBe(fresh.identity);
    expect(encodeLibraryPartition(served.partition)).toEqual(encodeLibraryPartition(fresh));
  });

  test("a relative import names a missing file: the compile is stored and reused", async () => {
    // The miss reads only under the root, and the exclusion names the importing file relative to
    // it, so another root compiles the same partition.
    const store = await temporary("karst-partition-store-");
    const changed = {
      "node_modules/karst/shared.js": 'import "./gone.js"; export const value = "shared";',
    };
    const first = await prepared(await tree(changed), library, { directory: store });
    expect(first.partition.exclusions.length).toBeGreaterThan(0);
    expect(entries(store)).toHaveLength(1);
    const root = await tree(changed);
    const served = await prepared(root, library, { directory: store });
    expect(served.compiled).toBe(false);
    const fresh = await cold(root, library);
    expect(served.partition.identity).toBe(fresh.identity);
    expect(encodeLibraryPartition(served.partition)).toEqual(encodeLibraryPartition(fresh));
  });

  test("the compiler key hashes the partition compiler, its reuse check and this store", async () => {
    const hashed = await libraryPartitionCompilerFiles();
    for (const path of [
      "packages/client-compiler/src/compile/library-partition.ts",
      "packages/dependencies/src/resolver.ts",
      "packages/project-service/src/library-partition-store.ts",
      "packages/project-service/test/library-partition-test-store.ts",
      "pnpm-lock.yaml",
    ])
      expect(hashed).toContain(path);
    expect(hashed.some((path) => path.includes("/test/") && path.endsWith(".test.ts"))).toBe(false);
  });
});
