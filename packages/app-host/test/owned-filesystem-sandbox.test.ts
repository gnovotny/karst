import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { VersionArtifact } from "../src/artifact.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

// Exercise the browser's path-retaining directory behavior with native process locks.
vi.mock("@karst/os/node", async (importActual) => {
  const actual = await importActual<typeof import("@karst/os/node")>();
  const { createPathOwnedDirectory } = await import("../../os/src/path-owned-directory.js");
  const owned = createPathOwnedDirectory(actual.nodeProcessLocks, 30_000);
  return { ...actual, nodeOwnedDirectory: { ...owned, openPath: vi.fn(owned.openPath) } };
});

const { nodeOwnedDirectory, nodeProcessLocks } = await import("@karst/os/node");
const { openOwnedDirectory } = await import("../src/owned-filesystem.js");
const { FsArtifactStore } = await import("../src/artifact-store.js");
const { releaseImageIdOfArtifact } = await import("../src/artifact-image.js");
const roots: string[] = [];

afterEach(async () => {
  vi.mocked(nodeOwnedDirectory.openPath).mockClear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("opens an existing directory with one open through a path-retaining port", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-owned-sandbox-"));
  roots.push(root);
  const path = join(root, "a", "b");
  await mkdir(path, { recursive: true });
  const directory = await openOwnedDirectory(path);
  try {
    expect(nodeOwnedDirectory.directoryPath(directory)).toBe(path);
    expect(nodeOwnedDirectory.openPath).toHaveBeenCalledTimes(1);
  } finally {
    await directory.close();
  }
});

it("walks and creates the missing components when asked to create", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-owned-sandbox-"));
  roots.push(root);
  const path = join(root, "a", "b");
  const directory = await openOwnedDirectory(path, true);
  try {
    expect((await stat(path)).isDirectory()).toBe(true);
    expect(nodeOwnedDirectory.directoryPath(directory)).toBe(path);
  } finally {
    await directory.close();
  }
  await expect(openOwnedDirectory(join(root, "absent"))).rejects.toMatchObject({ code: "ENOENT" });
});

// No-replace publication waits for the lock on its destination before checking and renaming.
it("publishes an image while another writer holds one destination's publication lock", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "karst-owned-sandbox-")));
  roots.push(root);
  const artifact = imageFixture();
  const id = await releaseImageIdOfArtifact(artifact);
  const destination = join(root, artifact.tenantId, artifact.v, "images", id, "routes.json");
  const held = (await nodeProcessLocks.acquire(`karst/publish/${destination}`))!;
  const published = new FsArtifactStore(root).publish(artifact);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await held.release();
  await expect(published).resolves.toBe(id);
  expect(await readFile(destination, "utf8")).toContain(artifact.v);
});

it("keeps the refused write's cause on a KST_SERVED_IMAGE_IDENTITY_MISMATCH publication refusal", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "karst-owned-sandbox-")));
  roots.push(root);
  const artifact = imageFixture();
  const store = new FsArtifactStore(root);
  const id = await store.publish(artifact);
  await writeFile(
    join(root, artifact.tenantId, artifact.v, "images", id, "nf.bin"),
    new Uint8Array([9]),
  );
  const refused = await store.publish(artifact).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refused).toMatchObject({
    code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH",
    params: { imageId: id },
  });
  expect((refused as Error).message).toContain(
    "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: immutable destination already holds different bytes",
  );
  expect((refused as Error).cause).toMatchObject({ code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED" });
});

function imageFixture(): VersionArtifact {
  return {
    v: "blake3-sandbox",
    tenantId: "tenant-a",
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: "tasks:list",
        handler: { kind: "nf", partitionId: "nf", entryId: "node-42", id: "node-42" },
        envelope: { name: "tasks:list", effects: [] },
      },
    ],
    residue: [],
    nfProto: new Uint8Array([0, 1, 2, 3]),
  };
}
