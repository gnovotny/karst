import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { createStarterHistory, closeStarterHistory } from "../src/admitted-starter-history.js";
import { starterHistoryIdentity } from "@karst/catalog/starters";
import {
  openFileAcceptedProjectHistory,
  probeSelectedAcceptedHistoryFormat,
} from "@karst/authoring/project-session";
import { nodeBackedBrowserHistoryDatabase } from "@karst/os/testing";

const CONTENT = `sha256:${"cd".repeat(32)}`;

it("creates canonical empty fixed lineage and closes it in DELETE mode", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-empty-starter-command-"));
  const version = "ab".repeat(32);
  try {
    await closeStarterHistory(root, createStarterHistory(root, version, CONTENT));
    expect(await readdir(root)).toEqual(["history.sqlite"]);
    const bytes = await readFile(join(root, "history.sqlite"));
    expect([...bytes.subarray(18, 20)]).toEqual([1, 1]);
    const database = new DatabaseSync(join(root, "history.sqlite"), { readOnly: true });
    try {
      expect(database.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 14 });
      expect(
        database.prepare("SELECT COUNT(*) AS count FROM accepted_entries").get(),
      ).toMatchObject({ count: 0 });
      expect(
        database
          .prepare("SELECT storage_epoch, session_id, wal_epoch, current_sequence FROM store_meta")
          .all(),
      ).toEqual([
        {
          storage_epoch: "accepted-history-sqlite/1",
          session_id: starterHistoryIdentity(version, CONTENT).sessionId,
          wal_epoch: starterHistoryIdentity(version, CONTENT).walEpoch,
          current_sequence: null,
        },
      ]);
    } finally {
      database.close();
    }
    expect(await readFile(join(root, "history.sqlite"))).toEqual(bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// The browser import switches the rollback-mode seed to WAL, the header native history has.
it("opens as WAL history once the browser pool imported it", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-starter-browser-import-"));
  const version = "ab".repeat(32);
  try {
    const seedRoot = join(root, "seed");
    await closeStarterHistory(seedRoot, createStarterHistory(seedRoot, version, CONTENT));
    const seed = new Uint8Array(await readFile(join(seedRoot, "history.sqlite")));
    const historyRoot = join(root, "accepted-history");
    await mkdir(historyRoot);
    const path = join(historyRoot, "history.sqlite");
    const browser = nodeBackedBrowserHistoryDatabase();
    browser.importInitialHistory(path, seed);
    expect([...(await readFile(path)).subarray(18, 20)]).toEqual([2, 2]);
    expect(probeSelectedAcceptedHistoryFormat(historyRoot, browser.database)).toEqual({ ok: true });
    const opened = openFileAcceptedProjectHistory(historyRoot, { database: browser.database });
    expect(opened.identity).toMatchObject({
      sessionId: starterHistoryIdentity(version, CONTENT).sessionId,
      walEpoch: starterHistoryIdentity(version, CONTENT).walEpoch,
    });
    await opened.history.close();
    expect(await readdir(historyRoot)).toEqual(["history.sqlite"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses to close a seed that holds a compressed row", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-starter-compressed-"));
  try {
    const history = createStarterHistory(root, "ab".repeat(32), CONTENT);
    const database = new DatabaseSync(join(root, "history.sqlite"));
    try {
      database
        .prepare(
          `INSERT INTO canonical_objects (namespace, object_id, codec, bytes)
           VALUES ('artifact-piece', 'b3:seed', 'artifact-piece+zstd/1', x'00')`,
        )
        .run();
    } finally {
      database.close();
    }
    await expect(closeStarterHistory(root, history)).rejects.toThrow(
      "starter history holds 1 compressed rows",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("gives each image and starter content its own lineage", () => {
  const version = "ab".repeat(32);
  const lineage = starterHistoryIdentity(version, CONTENT);
  const others = [
    starterHistoryIdentity("ef".repeat(32), CONTENT),
    starterHistoryIdentity(version, `sha256:${"01".repeat(32)}`),
  ];
  for (const other of others) {
    expect(other.sessionId).not.toBe(lineage.sessionId);
    expect(other.walEpoch).not.toBe(lineage.walEpoch);
  }
  expect(() => starterHistoryIdentity(version, "cd".repeat(32))).toThrow(
    "content hash must be exact",
  );
});

it("refuses a nonempty destination without replacing its files", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-empty-starter-existing-"));
  try {
    await writeFile(join(root, "history.sqlite-journal"), "retained");
    expect(() => createStarterHistory(root, "ab".repeat(32), CONTENT)).toThrow();
    expect(await readdir(root)).toEqual(["history.sqlite-journal"]);
    expect(await readFile(join(root, "history.sqlite-journal"), "utf8")).toBe("retained");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects a malformed version before creating history", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-empty-starter-version-"));
  try {
    expect(() => createStarterHistory(root, "partial", CONTENT)).toThrow("version must be exact");
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
