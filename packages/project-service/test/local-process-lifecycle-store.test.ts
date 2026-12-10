import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { nodeAtomicFileSystem } from "../src/atomic-store.js";
import { FsProjectLifecycleStore } from "../src/local-process-lifecycle.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root() {
  const path = await mkdtemp(join(tmpdir(), "karst-lifecycle-store-"));
  roots.push(path);
  return path;
}

it("serves the lifecycle record this process last wrote without reading the ledger again", async () => {
  const home = await root();
  const path = join(home, "lifecycle.json");
  const lease = {
    root: home,
    socketPath: join(home, "control.sock"),
    dev: 1,
    ino: 1,
    ownershipToken: "a".repeat(8),
  };
  const store = new FsProjectLifecycleStore(path);
  await store.write(
    { format: 2, projectRoot: home, generation: 1, phase: { kind: "stopped" }, lease },
    null,
  );
  const read = vi.spyOn(nodeAtomicFileSystem, "readFile");
  // Another store on the same ledger shares the record; neither reads the file.
  expect(await new FsProjectLifecycleStore(path).read()).toMatchObject({ generation: 1 });
  expect(await store.read()).toMatchObject({ generation: 1 });
  expect(read).not.toHaveBeenCalled();

  // A compare-and-swap still reads the file; a mismatch drops the record, so the next read
  // observes the ledger.
  const elsewhere = join(home, "elsewhere.json");
  await new FsProjectLifecycleStore(elsewhere).write(
    { format: 2, projectRoot: home, generation: 5, phase: { kind: "stopped" }, lease },
    null,
  );
  await chmod(path, 0o600);
  await writeFile(path, await readFile(elsewhere));
  await expect(
    store.write(
      { format: 2, projectRoot: home, generation: 2, phase: { kind: "stopped" }, lease },
      1,
    ),
  ).resolves.toBe("generation-mismatch");
  expect(await store.read()).toMatchObject({ generation: 5 });
});
