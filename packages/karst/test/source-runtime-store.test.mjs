import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "vitest";

import {
  holdSourceRuntime,
  serviceSourceRuntimeKey,
  sourceRuntimeKey,
  sweepSourceRuntimes,
} from "../scripts/source-runtime-store.mjs";

/** A store with one directory per named runtime, and the id of a process that has exited. */
async function fixture(...runtimes) {
  const store = await mkdtemp(join(tmpdir(), "karst-source-runtime-store-"));
  for (const name of runtimes) {
    await mkdir(join(store, name, "package"), { recursive: true });
    await writeFile(join(store, name, "package/file.js"), "export {};\n");
  }
  const exited = spawnSync(process.execPath, ["--eval", ""]).pid;
  const recordExited = async (record) => {
    await mkdir(join(store, ".users"), { recursive: true });
    await writeFile(join(store, ".users", String(exited)), JSON.stringify(record));
  };
  return { store, recordExited };
}

test("a runtime's name follows the source bytes, the commit and the npm version", () => {
  const key = sourceRuntimeKey("sha256:a", "c1", "11.0.0");
  assert.match(key, /^[0-9a-f]{16}$/u);
  assert.equal(sourceRuntimeKey("sha256:a", "c1", "11.0.0"), key);
  for (const other of [
    ["sha256:b", "c1", "11.0.0"],
    ["sha256:a", "c2", "11.0.0"],
    ["sha256:a", "c1", "12.0.0"],
  ]) {
    assert.notEqual(sourceRuntimeKey(...other), key);
  }
});

test("the source bytes a runtime follows exclude test sources but keep configuration", async () => {
  const { isSourceInput } = await import("../scripts/prepare-source-runtime.mjs");
  for (const path of [
    "packages/cli/src/create.ts",
    "packages/solid-kernel/signals/src/core.ts",
    "packages/catalog/starters/blank/src/App.tsx",
    "packages/cli/test/package.json",
    "packages/catalog/tsconfig.test.json",
    "packages/cli/testing/helper.ts",
    "packages/cli/src/contest.ts",
  ])
    assert.equal(isSourceInput(path), true, path);
  for (const path of [
    "packages/cli/test/dependency-reload.test.ts",
    "packages/cli/test/fixtures/project/src/app.tsx",
    "packages/browser-runtime/harness/test/journey.ts",
    "packages/solid-kernel/signals/tests/visibility-oracle.harness.ts",
    "packages/os/src/path.test.ts",
    "packages/os/src/path.spec.ts",
  ])
    assert.equal(isSourceInput(path), false, path);
});

test("a runtime takes each package from the install's links, not an orphaned store entry", async () => {
  const { installedPackageRoot } = await import("../scripts/prepare-source-runtime.mjs");
  const checkout = await mkdtemp(join(tmpdir(), "karst-source-runtime-install-"));
  try {
    const store = join(checkout, "node_modules/.pnpm");
    /** A store entry holding `name@version`, linked from `links` (checkout-relative directories). */
    const entry = async (directory, name, version, links = []) => {
      const root = join(store, directory, "node_modules", name);
      await mkdir(root, { recursive: true });
      await writeFile(join(root, "package.json"), JSON.stringify({ name, version }));
      for (const link of links) {
        await mkdir(dirname(join(checkout, link, name)), { recursive: true });
        await symlink(root, join(checkout, link, name), "dir");
      }
      return root;
    };
    // Orphaned peer variants an earlier install left; each sorts before the live variant.
    await entry("@solidjs+router@2.0.0_aaaa", "@solidjs/router", "2.0.0");
    const router = await entry("@solidjs+router@2.0.0_zzzz", "@solidjs/router", "2.0.0", [
      "packages/karst/node_modules",
      "node_modules/.pnpm/node_modules",
    ]);
    await entry("clsx@2.1.1_aaaa", "clsx", "2.1.1");
    const clsx = await entry("clsx@2.1.1_zzzz", "clsx", "2.1.1", [
      "node_modules/.pnpm/node_modules",
    ]);
    await entry("pg@8.0.0", "pg", "8.0.0", ["packages/karst/node_modules"]);
    await entry("pg@8.1.0", "pg", "8.1.0", ["node_modules/.pnpm/node_modules"]);

    assert.equal(await installedPackageRoot("@solidjs/router", "2.0.0", checkout), router);
    assert.equal(await installedPackageRoot("clsx", "2.1.1", checkout), clsx);
    // The package the install links is the one taken; another version in the store is not.
    await assert.rejects(installedPackageRoot("pg", "8.1.0", checkout), /installs pg@8\.0\.0/u);
    await assert.rejects(installedPackageRoot("ws", "8.0.0", checkout), /does not install ws/u);
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
});

test("a sweep removes only the runtimes no live process uses", async () => {
  const { store, recordExited } = await fixture(
    "held",
    "abandoned",
    "current",
    ".removing-earlier",
  );
  try {
    await holdSourceRuntime(store, "held");
    await recordExited({ runtime: "abandoned" });
    await sweepSourceRuntimes(store, "current");
    assert.deepEqual((await readdir(store)).sort(), [".users", "current", "held"]);
    assert.deepEqual(await readdir(join(store, ".users")), [String(process.pid)]);

    // This process moves to another runtime; the one it left is then unused.
    await holdSourceRuntime(store, "current");
    await sweepSourceRuntimes(store, "current");
    assert.deepEqual((await readdir(store)).sort(), [".users", "current"]);
  } finally {
    await rm(store, { recursive: true, force: true });
  }
});

test("a project's service names the runtime of the live process hosting it", async () => {
  const { store, recordExited } = await fixture("first", "second");
  try {
    assert.equal(await serviceSourceRuntimeKey(store, "/projects/one"), undefined);
    await recordExited({ runtime: "first", service: "/projects/one" });
    assert.equal(await serviceSourceRuntimeKey(store, "/projects/one"), undefined);

    await holdSourceRuntime(store, "second");
    assert.equal(await serviceSourceRuntimeKey(store, "/projects/one"), undefined);
    await holdSourceRuntime(store, "second", "/projects/one");
    assert.equal(await serviceSourceRuntimeKey(store, "/projects/one"), "second");
    assert.equal(await serviceSourceRuntimeKey(store, "/projects/two"), undefined);
  } finally {
    await rm(store, { recursive: true, force: true });
  }
});
