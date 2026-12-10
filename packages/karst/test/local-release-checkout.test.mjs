import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";

import { prepareSelectedCommitCheckout } from "../scripts/setup-local-release.mjs";

const run = promisify(execFile);

test("assembles from the selected commit while the source checkout is dirty", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-release-checkout-test-"));
  const repository = join(root, "repository");
  const checkout = join(root, "checkout");
  try {
    await mkdir(repository);
    await run("git", ["init", "--quiet"], { cwd: repository });
    await run("git", ["config", "user.email", "test@karst.invalid"], { cwd: repository });
    await run("git", ["config", "user.name", "Karst Test"], { cwd: repository });
    await writeFile(join(repository, "tracked.txt"), "committed\n");
    await run("git", ["add", "tracked.txt"], { cwd: repository });
    await run("git", ["commit", "--quiet", "-m", "fixture"], { cwd: repository });
    const commit = (await run("git", ["rev-parse", "HEAD"], { cwd: repository })).stdout.trim();

    await writeFile(join(repository, "tracked.txt"), "dirty\n");
    await writeFile(join(repository, "untracked.txt"), "untracked\n");

    let installedAt;
    assert.equal(
      await prepareSelectedCommitCheckout({
        repository,
        checkout,
        commit,
        install: async (path) => {
          installedAt = path;
        },
      }),
      commit,
    );
    assert.equal(installedAt, checkout);
    assert.equal(await readFile(join(checkout, "tracked.txt"), "utf8"), "committed\n");
    await assert.rejects(readFile(join(checkout, "untracked.txt")), { code: "ENOENT" });
    assert.equal((await run("git", ["status", "--porcelain=v1"], { cwd: checkout })).stdout, "");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
