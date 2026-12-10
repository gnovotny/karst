import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BrowserStorageQuotaError, reportBrowserSqliteVfsError } from "../src/browser-sqlite.js";
import { nodeBackedBrowserHistoryDatabase } from "../src/testing/index.js";

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function opened() {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const root = mkdtempSync(join(tmpdir(), "karst-browser-sqlite-quota-"));
  roots.push(root);
  const path = join(root, "history.sqlite");
  const fake = nodeBackedBrowserHistoryDatabase();
  const connection = fake.database.open(path, "create");
  connection.exec("PRAGMA journal_mode=DELETE");
  connection.exec("CREATE TABLE t (value TEXT NOT NULL)");
  return { fake, connection, path };
}

const rows = (connection: ReturnType<typeof opened>["connection"]) =>
  connection
    .prepare("SELECT value FROM t ORDER BY value")
    .all()
    .map((row) => row.value);

describe("browser accepted-history quota refusal", () => {
  it("refuses a statement the browser rejects for quota with KST_BROWSER_STORAGE_QUOTA_EXCEEDED and keeps nothing", () => {
    const { fake, connection } = opened();
    connection.exec("BEGIN IMMEDIATE");
    fake.failNext((sql) => sql.startsWith("INSERT"));
    let refusal: unknown;
    try {
      connection.prepare("INSERT INTO t (value) VALUES (?)").run("refused");
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(BrowserStorageQuotaError);
    expect(refusal).toMatchObject({
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      repair: { id: "free-browser-storage", params: { component: "accepted-history" } },
      cause: { resultCode: 10 },
    });
    connection.exec("ROLLBACK");
    expect(rows(connection)).toEqual([]);
    // The refusal is not sticky: the next write is attributed to its own outcome.
    connection.prepare("INSERT INTO t (value) VALUES (?)").run("later");
    expect(rows(connection)).toEqual(["later"]);
    connection.close();
  });

  it("refuses a COMMIT the browser rejects for quota and leaves the transaction uncommitted", () => {
    const { fake, connection, path } = opened();
    connection.exec("BEGIN IMMEDIATE");
    connection.prepare("INSERT INTO t (value) VALUES (?)").run("pending");
    fake.failNext((sql) => sql === "COMMIT");
    expect(() => connection.exec("COMMIT")).toThrow(BrowserStorageQuotaError);
    connection.close();
    const reopened = fake.database.open(path, "readWrite");
    expect(rows(reopened)).toEqual([]);
    // The failed COMMIT did not leave the pool's transaction owner behind.
    reopened.exec("BEGIN IMMEDIATE");
    reopened.exec("ROLLBACK");
    reopened.close();
  });

  it("keeps a non-quota storage failure as the raw SQLite error", () => {
    const { fake, connection } = opened();
    fake.failNext((sql) => sql.startsWith("INSERT"), "NotReadableError");
    let refusal: unknown;
    try {
      connection.prepare("INSERT INTO t (value) VALUES (?)").run("refused");
    } catch (error) {
      refusal = error;
    }
    expect(refusal).not.toBeInstanceOf(BrowserStorageQuotaError);
    expect(refusal).toMatchObject({ name: "SQLite3Error", resultCode: 10 });
    connection.close();
  });

  it("keeps the quota refusal when a later storage report in the same call is not quota", () => {
    const { fake, connection } = opened();
    fake.failNext((sql) => sql.startsWith("INSERT"), ["QuotaExceededError", "NotReadableError"]);
    expect(() => connection.prepare("INSERT INTO t (value) VALUES (?)").run("refused")).toThrow(
      BrowserStorageQuotaError,
    );
    expect(rows(connection)).toEqual([]);
    connection.close();
  });

  it("does not attribute a quota report from before the call or from another pool", () => {
    const { fake, connection } = opened();
    reportBrowserSqliteVfsError(fake.vfsName, new DOMException("earlier", "QuotaExceededError"));
    connection.prepare("INSERT INTO t (value) VALUES (?)").run("kept");
    reportBrowserSqliteVfsError("another-pool", new DOMException("other", "QuotaExceededError"));
    expect(() => connection.exec("INSERT INTO missing_table VALUES (1)")).toThrow(/missing_table/u);
    expect(() => connection.exec("INSERT INTO missing_table VALUES (1)")).not.toThrow(
      BrowserStorageQuotaError,
    );
    expect(rows(connection)).toEqual(["kept"]);
    connection.close();
  });
});
