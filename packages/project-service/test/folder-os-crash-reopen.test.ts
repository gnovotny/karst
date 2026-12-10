/**
 * A folder-sourced project after an OS crash. Accepted history runs `synchronous=NORMAL`, so a
 * crash keeps only the WAL frames synced before it (`syncWal`, or a clean close); the folder's
 * files and the fsynced source acknowledgement stay. The case records history's durable image at
 * each sync and, at an injected crash, reopens on that image with the folder and
 * `.karst/state/source` as the crash left them.
 */
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";

import { SqliteAcceptedHistoryStore } from "../../authoring/src/accepted-project-history/sqlite-store.js";
import { FsProjectContentAcknowledgementStore } from "../../authoring/src/source-acknowledgement-store.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  stop,
  submitSource,
  type Lane,
} from "./helpers/program-lifecycle.js";

const APP = (label: string) => `export default function App() { return <main>${label}</main>; }\n`;
const FILES = ["history.sqlite", "history.sqlite-wal"];

afterAll(async () => {
  vi.restoreAllMocks();
  await cleanupLifecycle();
});

async function synchronizedAt(lane: Lane, seq: number) {
  await expect
    .poll(async () => (await lane.runtime.status()).sourceSynchronization, {
      timeout: 60_000,
      interval: 100,
    })
    .toMatchObject({ kind: "synchronized", acceptedHead: { seq } });
}

async function acceptedApp(lane: Lane): Promise<string> {
  const loaded = await lane.history.loadAcceptedRevision(lane.history.accepted()!);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const file = loaded.material.source.files.find(({ path }) => path === "src/app.tsx")!;
  return new TextDecoder().decode(file.bytes);
}

it("reopens on what an OS crash kept: the acknowledged head, and a newer folder as a new revision", async () => {
  const selected = await lifecycleFixture({ "src/app.tsx": APP("Opening") });
  const historyDir = join(selected.project.karstDirectory, "state", "accepted-history");
  const image = join(selected.project.root, "durable-history");
  const appPath = join(selected.project.root, "src/app.tsx");
  mkdirSync(image);
  const recordImage = () => {
    for (const name of FILES) {
      rmSync(join(image, name), { force: true });
      if (existsSync(join(historyDir, name)))
        copyFileSync(join(historyDir, name), join(image, name));
    }
  };
  // The crash point: just after the next acknowledgement is written, or in place of the next
  // history sync. Nothing becomes durable after it.
  let crash: "none" | "after-acknowledgement" | "at-history-sync" = "none";
  let crashed = false;
  const syncWal = SqliteAcceptedHistoryStore.prototype.syncWal;
  vi.spyOn(SqliteAcceptedHistoryStore.prototype, "syncWal").mockImplementation(async function (
    this: SqliteAcceptedHistoryStore,
  ) {
    if (crash === "at-history-sync") crashed = true;
    if (crashed) throw new Error("injected OS crash");
    recordImage();
    return syncWal.call(this);
  });
  const advance = FsProjectContentAcknowledgementStore.prototype.advance;
  vi.spyOn(FsProjectContentAcknowledgementStore.prototype, "advance").mockImplementation(
    async function (this: FsProjectContentAcknowledgementStore, ...args) {
      if (crashed) throw new Error("injected OS crash");
      const advanced = await advance.apply(this, args);
      if (crash === "after-acknowledgement" && advanced.kind === "advanced") crashed = true;
      return advanced;
    },
  );
  const crashAndReopen = async () => {
    await stop();
    for (const name of [...FILES, "history.sqlite-shm"])
      rmSync(join(historyDir, name), { force: true });
    for (const name of FILES)
      if (existsSync(join(image, name))) copyFileSync(join(image, name), join(historyDir, name));
    crash = "none";
    crashed = false;
    return startRuntime(selected);
  };

  let lane = await startRuntime(selected);
  await synchronizedAt(lane, 0);
  // A clean close checkpoints the whole WAL into the synced database file.
  await stop();
  recordImage();
  lane = await startRuntime(selected);
  await synchronizedAt(lane, 0);

  // An agent edit is accepted, installed into the folder and acknowledged; then the crash. The
  // acknowledgement names revision 1, so history holds it.
  crash = "after-acknowledgement";
  await submitSource(lane, "b", { "src/app.tsx": APP("B") });
  await expect.poll(() => crashed, { timeout: 60_000 }).toBe(true);
  expect(await readFile(appPath, "utf8")).toBe(APP("B"));
  lane = await crashAndReopen();
  await synchronizedAt(lane, 1);
  expect(await acceptedApp(lane)).toBe(APP("B"));
  expect((await lane.runtime.status()).diagnostics).toEqual([]);

  // A folder save is accepted; the crash comes before its acknowledgement, so history loses
  // revision 2 and the folder holds it unadmitted. The folder is the source: its content is
  // admitted again as a new revision 2, unchanged.
  crash = "at-history-sync";
  await writeFile(appPath, APP("C"));
  await expect.poll(() => crashed, { timeout: 60_000 }).toBe(true);
  expect(lane.history.accepted()!.head.seq).toBe(2);
  lane = await crashAndReopen();
  expect(lane.history.accepted()!.head.seq).toBe(1);
  await synchronizedAt(lane, 2);
  expect(await acceptedApp(lane)).toBe(APP("C"));
  expect(await readFile(appPath, "utf8")).toBe(APP("C"));

  // Authoring goes on: the next agent edit reaches the folder, and the next save is admitted.
  await submitSource(lane, "d", { "src/app.tsx": APP("D") });
  await synchronizedAt(lane, 3);
  expect(await readFile(appPath, "utf8")).toBe(APP("D"));
  await writeFile(appPath, APP("E"));
  await synchronizedAt(lane, 4);
  expect(await acceptedApp(lane)).toBe(APP("E"));
  expect((await lane.runtime.status()).diagnostics).toEqual([]);
  await stop();
}, 300_000);
