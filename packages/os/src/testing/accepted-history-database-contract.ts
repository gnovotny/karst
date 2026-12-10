import { join } from "node:path";

import type { AcceptedHistoryDatabase } from "../index.js";

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Exercises the subset of SQLite behavior `AcceptedHistoryDatabase` promises: `create` and a
 * `readWrite` reopen see each other's committed rows; an immutable `readOnlyImmutable` open sees
 * committed data and refuses a write; two `readWrite` connections on the same file exclude each
 * other's `BEGIN IMMEDIATE`; and the pragmas the accepted-history store issues as plain SQL
 * (`application_id`, `user_version`, `synchronous`, `journal_mode`) round-trip through the
 * connection unchanged, so an implementation cannot silently drop one; and BLOB values come back
 * as fresh arrays the caller owns (two reads of one row share neither an array nor a buffer, and
 * mutating one read leaves another untouched).
 *
 * Returns one human-readable violation per failed expectation. An implementation that satisfies
 * the contract returns an empty array. This function is vitest-free so it can run against any
 * `AcceptedHistoryDatabase` implementation from any test runner.
 */
export function acceptedHistoryDatabaseContractViolations(
  database: AcceptedHistoryDatabase,
  scratchDirectory: string,
): string[] {
  const violations: string[] = [];

  // `create`, then a `readWrite` reopen sees the row committed by `create`, and a row the
  // reopened connection writes is visible to itself.
  const basicsPath = join(scratchDirectory, "contract-basics.sqlite");
  try {
    const created = database.open(basicsPath, "create");
    try {
      created.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
      created.prepare("INSERT INTO t (id, value) VALUES (?, ?)").run(1, "a");
      const row = created.prepare("SELECT value FROM t WHERE id = ?").get(1);
      if (row?.value !== "a") {
        violations.push("create: an inserted row is not readable back on the creating connection");
      }
    } finally {
      created.close();
    }

    const reopened = database.open(basicsPath, "readWrite");
    try {
      const row = reopened.prepare("SELECT value FROM t WHERE id = ?").get(1);
      if (row?.value !== "a") {
        violations.push("readWrite: reopen does not see the row committed by create");
      }
      reopened.prepare("INSERT INTO t (id, value) VALUES (?, ?)").run(2, "b");
      const all = reopened.prepare("SELECT id FROM t ORDER BY id").all();
      if (all.length !== 2) {
        violations.push(
          "readWrite: a second insert on the reopened connection is not visible to itself",
        );
      }
    } finally {
      reopened.close();
    }
  } catch (error) {
    violations.push(`create/readWrite: unexpected error (${describeError(error)})`);
  }

  // `readOnlyImmutable` sees data committed before the open and refuses a write.
  try {
    const readonly = database.open(basicsPath, "readOnlyImmutable");
    try {
      const row = readonly.prepare("SELECT value FROM t WHERE id = ?").get(2);
      if (row?.value !== "b") {
        violations.push("readOnlyImmutable: does not see data committed before the open");
      }
      let wrote = false;
      try {
        readonly.exec("INSERT INTO t (id, value) VALUES (3, 'c')");
        wrote = true;
      } catch {
        // Expected: a write on an immutable read-only connection must be refused.
      }
      if (wrote) {
        violations.push("readOnlyImmutable: a write was not refused");
      }
    } finally {
      readonly.close();
    }
  } catch (error) {
    violations.push(`readOnlyImmutable: unexpected error (${describeError(error)})`);
  }

  // `readOnlyImmutable` is SQLite's `immutable=1`, not a plain read-only open: it takes no locks,
  // so it reads while another connection holds an exclusive lock, where a plain read-only open
  // fails with "database is locked".
  try {
    const writer = database.open(basicsPath, "readWrite");
    try {
      writer.exec("BEGIN EXCLUSIVE");
      try {
        const immutable = database.open(basicsPath, "readOnlyImmutable");
        try {
          const row = immutable.prepare("SELECT value FROM t WHERE id = ?").get(2);
          if (row?.value !== "b") {
            violations.push("readOnlyImmutable: does not read under a writer's exclusive lock");
          }
        } finally {
          immutable.close();
        }
      } finally {
        writer.exec("ROLLBACK");
      }
    } finally {
      writer.close();
    }
  } catch (error) {
    violations.push(`readOnlyImmutable: is not an immutable open (${describeError(error)})`);
  }

  // `BEGIN IMMEDIATE` on one `readWrite` connection excludes a second `readWrite` connection
  // opened on the same file.
  const lockPath = join(scratchDirectory, "contract-lock.sqlite");
  try {
    const owner = database.open(lockPath, "create");
    try {
      owner.exec("CREATE TABLE t (id INTEGER PRIMARY KEY)");
      const other = database.open(lockPath, "readWrite");
      try {
        owner.exec("BEGIN IMMEDIATE");
        let excluded = false;
        try {
          other.exec("BEGIN IMMEDIATE");
          other.exec("ROLLBACK");
        } catch {
          excluded = true;
        }
        owner.exec("ROLLBACK");
        if (!excluded) {
          violations.push(
            "BEGIN IMMEDIATE: a second read-write connection on the same file was not excluded",
          );
        }
      } finally {
        other.close();
      }
    } finally {
      owner.close();
    }
  } catch (error) {
    violations.push(`BEGIN IMMEDIATE exclusion: unexpected error (${describeError(error)})`);
  }

  // Pragma round-trip: `application_id`, `user_version`, `synchronous`, `journal_mode`.
  const pragmaPath = join(scratchDirectory, "contract-pragmas.sqlite");
  try {
    const connection = database.open(pragmaPath, "create");
    try {
      connection.exec("PRAGMA application_id=305419896");
      connection.exec("PRAGMA user_version=42");
      const application = connection.prepare("PRAGMA application_id").get();
      const version = connection.prepare("PRAGMA user_version").get();
      if (application?.application_id !== 305419896) {
        violations.push("pragma round-trip: application_id did not read back the value written");
      }
      if (version?.user_version !== 42) {
        violations.push("pragma round-trip: user_version did not read back the value written");
      }

      // The store sets `synchronous=NORMAL` (1) under WAL; Node's creation commits under `FULL`
      // (2) and a rollback journal. FULL and `journal_mode=DELETE` are SQLite's defaults for a fresh database, so
      // a dropped pragma would be indistinguishable from an honored one unless the round-trip
      // first moves the setting away from that default.
      connection.exec("PRAGMA synchronous=NORMAL");
      const normal = connection.prepare("PRAGMA synchronous").get();
      if (normal?.synchronous !== 1) {
        violations.push("pragma round-trip: PRAGMA synchronous=NORMAL did not leave synchronous=1");
      }
      connection.exec("PRAGMA synchronous=FULL");
      const synchronous = connection.prepare("PRAGMA synchronous").get();
      if (synchronous?.synchronous !== 2) {
        violations.push("pragma round-trip: PRAGMA synchronous=FULL did not leave synchronous=2");
      }

      connection.exec("PRAGMA journal_mode=WAL");
      const walBaseline = connection.prepare("PRAGMA journal_mode").get();
      if (walBaseline?.journal_mode !== "wal") {
        violations.push(
          "pragma round-trip: PRAGMA journal_mode=WAL did not leave journal_mode=wal",
        );
      }
      connection.exec("PRAGMA journal_mode=DELETE");
      const journalMode = connection.prepare("PRAGMA journal_mode").get();
      if (journalMode?.journal_mode !== "delete") {
        violations.push(
          "pragma round-trip: PRAGMA journal_mode=DELETE did not leave journal_mode=delete",
        );
      }
    } finally {
      connection.close();
    }
  } catch (error) {
    violations.push(`pragma round-trip: unexpected error (${describeError(error)})`);
  }

  violations.push(...acceptedHistoryBlobOwnershipViolations(database, scratchDirectory));

  return violations;
}

/**
 * BLOB ownership: each read of a row returns arrays over buffers of their own. Part of the
 * contract above; separate so an adapter stand-in that cannot honor the locking checks (the
 * `node:sqlite`-backed browser adapter) still runs this one.
 */
export function acceptedHistoryBlobOwnershipViolations(
  database: AcceptedHistoryDatabase,
  scratchDirectory: string,
): string[] {
  const violations: string[] = [];
  const blobPath = join(scratchDirectory, "contract-blob.sqlite");
  try {
    const connection = database.open(blobPath, "create");
    try {
      connection.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, bytes BLOB NOT NULL)");
      connection.prepare("INSERT INTO t (id, bytes) VALUES (?, ?)").run(1, Uint8Array.of(1, 2, 3));
      connection.prepare("INSERT INTO t (id, bytes) VALUES (?, ?)").run(2, Uint8Array.of(4, 5, 6));
      const select = connection.prepare("SELECT bytes FROM t ORDER BY id");
      const blobs = [
        select.get()?.bytes,
        select.get()?.bytes,
        select.all()[0]?.bytes,
        select.all()[0]?.bytes,
      ];
      if (!blobs.every((blob) => blob instanceof Uint8Array)) {
        violations.push("BLOB ownership: a BLOB column is not read back as a Uint8Array");
      } else {
        const reads = blobs as Uint8Array[];
        if (
          new Set(reads).size !== reads.length ||
          new Set(reads.map((blob) => blob.buffer)).size !== reads.length
        ) {
          violations.push("BLOB ownership: two reads of one row share an array or a buffer");
        }
        reads[0]!.fill(9);
        if (
          reads.slice(1).some((blob) => blob.join() !== "1,2,3") ||
          (select.all()[0]!.bytes as Uint8Array).join() !== "1,2,3"
        ) {
          violations.push("BLOB ownership: mutating one read changed another read");
        }
        const [first, second] = select.all().map((row) => row.bytes as Uint8Array);
        if (first!.buffer === second!.buffer) {
          violations.push("BLOB ownership: two rows of one read share a buffer");
        }
      }
    } finally {
      connection.close();
    }
  } catch (error) {
    violations.push(`BLOB ownership: unexpected error (${describeError(error)})`);
  }

  return violations;
}
