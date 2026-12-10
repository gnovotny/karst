import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { nodeAcceptedHistoryDatabase } from "../src/node/sqlite.js";

// Exercise mapped reads against an ordinary SQLite writer, including changes still in WAL.
describe("Node accepted-history SQLite reads", () => {
  it("retains snapshot isolation, rollback, copied blobs and immutable reopen", () => {
    const root = mkdtempSync(join(tmpdir(), "karst-mapped-history-"));
    const path = join(root, "history.sqlite");
    const writer = new DatabaseSync(path);
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA mmap_size=0");
    writer.exec("CREATE TABLE objects (id INTEGER PRIMARY KEY, bytes BLOB NOT NULL)");
    writer.prepare("INSERT INTO objects VALUES (1, ?)").run(Uint8Array.of(1, 2, 3));
    writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const reader = nodeAcceptedHistoryDatabase.open(path, "readOnly");
    try {
      const read = () => reader.prepare("SELECT bytes FROM objects WHERE id = 1").get()!.bytes;
      const bytes = read();
      expect(bytes).toEqual(Uint8Array.of(1, 2, 3));
      if (!(bytes instanceof Uint8Array)) throw new TypeError("expected copied blob");
      bytes[0] = 99;
      expect(read()).toEqual(Uint8Array.of(1, 2, 3));
      expect(() => reader.exec("DELETE FROM objects")).toThrow();

      reader.exec("BEGIN");
      expect(read()).toEqual(Uint8Array.of(1, 2, 3));
      writer.exec("BEGIN IMMEDIATE");
      writer.prepare("UPDATE objects SET bytes = ? WHERE id = 1").run(Uint8Array.of(4, 5));
      writer.exec("COMMIT");
      expect(read()).toEqual(Uint8Array.of(1, 2, 3));
      reader.exec("COMMIT");
      expect(read()).toEqual(Uint8Array.of(4, 5));

      writer.exec("BEGIN IMMEDIATE");
      writer.prepare("UPDATE objects SET bytes = ? WHERE id = 1").run(Uint8Array.of(6));
      expect(read()).toEqual(Uint8Array.of(4, 5));
      writer.exec("ROLLBACK");
      expect(read()).toEqual(Uint8Array.of(4, 5));
      writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      expect(read()).toEqual(Uint8Array.of(4, 5));
    } finally {
      reader.close();
      writer.close();
    }
    try {
      const reopened = nodeAcceptedHistoryDatabase.open(path, "readOnlyImmutable");
      try {
        expect(reopened.prepare("SELECT bytes FROM objects WHERE id = 1").get()!.bytes).toEqual(
          Uint8Array.of(4, 5),
        );
        expect(() => reopened.exec("DELETE FROM objects")).toThrow();
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
