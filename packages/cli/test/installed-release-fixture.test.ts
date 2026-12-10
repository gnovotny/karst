import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";

import { localReleaseDirectory } from "../src/create.js";
import { prepareInstalledRelease } from "./helpers/installed-release.js";

const { build } = vi.hoisted(() => ({ build: vi.fn() }));
vi.mock("../../karst/scripts/setup-local-release.mjs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildLocalRelease: build,
}));

const execFile = promisify(execFileCallback);
const commit = "a".repeat(40);
const version = `0.0.0-dev.g${commit}`;
const roots: string[] = [];

afterEach(async () => {
  build.mockReset();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "karst-release-fixture-"));
  roots.push(home);
  return home;
}

async function publish(home: string, metadataCommit = commit): Promise<void> {
  const staging = join(home, "staging");
  await mkdir(join(staging, "package"), { recursive: true });
  await writeFile(
    join(staging, "package/package.json"),
    JSON.stringify({ name: "karst", version }),
  );
  await writeFile(
    join(staging, "package/release-metadata.json"),
    JSON.stringify({
      version,
      commit: metadataCommit,
      lifecycleScripts: { bootstrap: [] },
    }),
  );
  const directory = localReleaseDirectory(version, home);
  await mkdir(directory, { recursive: true });
  const archive = join(directory, "karst.tgz");
  await execFile("tar", ["-czf", archive, "-C", staging, "package"]);
  await writeFile(
    join(directory, "release.json"),
    JSON.stringify({
      schema: "karst.local-release.v1",
      version,
      integrity: `sha512-${createHash("sha512")
        .update(await readFile(archive))
        .digest("base64")}`,
    }),
  );
}

it("builds once for concurrent cold callers and reuses the exact archive thereafter", async () => {
  const home = await temporaryHome();
  build.mockImplementation(async (input: { commit: string; home: string }) => {
    expect(input).toEqual({ commit, home });
    await publish(home);
  });
  const [first, second] = await Promise.all([
    prepareInstalledRelease(commit, home),
    prepareInstalledRelease(commit, home),
  ]);
  expect(second).toEqual(first);
  expect(first).toMatchObject({
    version,
    path: join(localReleaseDirectory(version, home), "karst.tgz"),
  });
  expect(await prepareInstalledRelease(commit, home)).toEqual(first);
  expect(build).toHaveBeenCalledTimes(1);
});

it("refuses corrupted cache bytes instead of rebuilding or falling back", async () => {
  const home = await temporaryHome();
  await publish(home);
  await writeFile(join(localReleaseDirectory(version, home), "karst.tgz"), "corrupted");
  await expect(prepareInstalledRelease(commit, home)).rejects.toThrow(/integrity/u);
  expect(build).not.toHaveBeenCalled();
});

it("refuses an archive whose embedded commit differs from its cache key", async () => {
  const home = await temporaryHome();
  await publish(home, "b".repeat(40));
  await expect(prepareInstalledRelease(commit, home)).rejects.toThrow(/selected commit/u);
  expect(build).not.toHaveBeenCalled();
});
