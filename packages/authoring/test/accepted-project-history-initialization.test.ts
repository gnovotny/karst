import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  createFileAcceptedProjectHistory,
  openFileAcceptedProjectHistory,
} from "../src/accepted-project-history/file-composition.js";
import {
  decodeAcceptedHistorySchema,
  encodeAcceptedHistorySchema,
} from "../src/accepted-project-history/codec.js";
import { probeSelectedAcceptedHistoryFormat } from "../src/accepted-project-history/sqlite-store.js";
import type { AcceptedHistoryDatabase } from "@karst/os";

const roots: string[] = [];
function directory(): string {
  const root = mkdtempSync(join(tmpdir(), "karst-final-history-header-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("final accepted-history SQLite format selection", () => {
  async function createdRoot(): Promise<string> {
    const root = join(directory(), "history");
    const created = createFileAcceptedProjectHistory(root, {
      sessionId: "header-session",
      walEpoch: "header-epoch",
      mode: "offline",
    });
    await created.history.close();
    return root;
  }

  test("identifies the selected header without decoding or repairing the database", async () => {
    const root = await createdRoot();
    expect(probeSelectedAcceptedHistoryFormat(root)).toEqual({ ok: true });
    const databasePath = join(root, "history.sqlite");
    const corrupt = Buffer.from(readFileSync(databasePath));
    corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1;
    writeFileSync(databasePath, corrupt);
    expect(probeSelectedAcceptedHistoryFormat(root)).toEqual({ ok: true });
    expect(readFileSync(databasePath)).toEqual(corrupt);
  });

  test("names why absent or unexpected history is not selected, without changing it", () => {
    const parent = directory();
    expect(probeSelectedAcceptedHistoryFormat(join(parent, "absent"))).toEqual({
      ok: false,
      reason: "absent",
    });
    const currentPath = join(parent, "history.sqlite");
    const unexpected = Buffer.from("unexpected predecessor history");
    writeFileSync(currentPath, unexpected);
    expect(probeSelectedAcceptedHistoryFormat(parent)).toEqual({
      ok: false,
      reason: "header-invalid",
    });
    expect(readFileSync(currentPath)).toEqual(unexpected);
  });

  // Header offsets: https://www.sqlite.org/fileformat2.html#the_database_header
  // The expected value is the one a fresh history file holds; the found value differs from it.
  test.each([
    ["user-version", 60],
    ["application-id", 68],
  ] as const)(
    "reports a different %s with the found and expected values",
    async (reason, offset) => {
      const root = await createdRoot();
      const databasePath = join(root, "history.sqlite");
      const bytes = Buffer.from(readFileSync(databasePath));
      const expected = bytes.readUInt32BE(offset);
      const found = expected + 1;
      bytes.writeUInt32BE(found, offset);
      writeFileSync(databasePath, bytes);
      expect(probeSelectedAcceptedHistoryFormat(root)).toEqual({
        ok: false,
        reason,
        found,
        expected,
      });
      expect(readFileSync(databasePath)).toEqual(bytes);
    },
  );

  test("reports another journal mode's header bytes with the found and expected values", async () => {
    const root = await createdRoot();
    const databasePath = join(root, "history.sqlite");
    const bytes = Buffer.from(readFileSync(databasePath));
    // 1 is the rollback journal; history is WAL (2).
    bytes[18] = 1;
    bytes[19] = 1;
    writeFileSync(databasePath, bytes);
    expect(probeSelectedAcceptedHistoryFormat(root)).toEqual({
      ok: false,
      reason: "journal-mode",
      found: 1,
      expected: 2,
    });
  });

  test("selects the same WAL header in the browser pool and refuses a rollback-mode one", async () => {
    const root = await createdRoot();
    const databasePath = join(root, "history.sqlite");
    const header = Uint8Array.from(readFileSync(databasePath));
    const pool = {
      kind: "opfs-sahpool",
      hasFiles: () => true,
      hasFile: (path: string) => path === databasePath,
      readFileHead: (_path: string, length: number) => header.slice(0, length),
      open: () => {
        throw new Error("the probe never opens SQLite");
      },
    } as unknown as AcceptedHistoryDatabase;
    expect(probeSelectedAcceptedHistoryFormat(root, pool)).toEqual({ ok: true });
    header[18] = 1;
    header[19] = 1;
    expect(probeSelectedAcceptedHistoryFormat(root, pool)).toEqual({
      ok: false,
      reason: "journal-mode",
      found: 1,
      expected: 2,
    });
  });
});

describe("accepted-history source mode", () => {
  test("records the source mode in schema selection revision 4", async () => {
    for (const nativeFilesystem of [true, false]) {
      const root = join(directory(), "history");
      const created = createFileAcceptedProjectHistory(root, {
        sessionId: "mode-session",
        walEpoch: "mode-epoch",
        mode: "serving",
        nativeFilesystem,
      });
      expect(created.history.nativeFilesystem).toBe(nativeFilesystem);
      await created.history.close();
      const inspection = new DatabaseSync(join(root, "history.sqlite"), { readOnly: true });
      const row = inspection.prepare("SELECT accepted_schema_bytes FROM store_meta").get() as {
        accepted_schema_bytes: Uint8Array;
      };
      inspection.close();
      expect(decodeAcceptedHistorySchema(row.accepted_schema_bytes)).toEqual({
        revision: 6,
        history: "source-complete-incremental-basis+authored-sites/6",
        mode: "serving",
        nativeFilesystem,
      });
      const reopened = openFileAcceptedProjectHistory(root);
      expect(reopened.history.nativeFilesystem).toBe(nativeFilesystem);
      await reopened.history.close();
    }
  });

  test("refuses a widened source-mode tag", () => {
    const bytes = encodeAcceptedHistorySchema({
      revision: 6,
      history: "source-complete-incremental-basis+authored-sites/6",
      mode: "offline",
      nativeFilesystem: false,
    });
    const widened = Uint8Array.from(bytes);
    widened[widened.length - 1] = 2;
    expect(() => decodeAcceptedHistorySchema(widened)).toThrow();
  });
});
