import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type {
  AcceptedHistoryConnection,
  AcceptedHistoryDatabase,
  AcceptedHistoryOpenMode,
  SqliteRow,
} from "../src/index.js";
import { nodeAcceptedHistoryDatabase } from "../src/node/index.js";
import {
  acceptedHistoryBlobOwnershipViolations,
  acceptedHistoryDatabaseContractViolations,
  nodeBackedBrowserHistoryDatabase,
} from "../src/testing/index.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratchDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "karst-accepted-history-database-contract-"));
  roots.push(root);
  return root;
}

describe("accepted history database contract", () => {
  it("the Node implementation yields no violations", () => {
    const violations = acceptedHistoryDatabaseContractViolations(
      nodeAcceptedHistoryDatabase,
      scratchDirectory(),
    );
    expect(violations).toEqual([]);
  });

  // The stand-in is backed by `node:sqlite` files and cannot honor the immutable-open and locking
  // checks, so it runs the BLOB ownership part of the contract.
  it("the browser implementation yields no BLOB ownership violations", () => {
    const violations = acceptedHistoryBlobOwnershipViolations(
      nodeBackedBrowserHistoryDatabase().database,
      scratchDirectory(),
    );
    expect(violations).toEqual([]);
  });

  it("a fake whose reads share one BLOB array yields a BLOB ownership violation", () => {
    const sharing: AcceptedHistoryDatabase = {
      open(path: string, mode: AcceptedHistoryOpenMode): AcceptedHistoryConnection {
        const connection = nodeAcceptedHistoryDatabase.open(path, mode);
        const kept = new Map<string, SqliteRow | undefined>();
        return {
          exec: (sql: string) => connection.exec(sql),
          prepare: (sql: string) => {
            const statement = connection.prepare(sql);
            return {
              run: (...parameters) => statement.run(...parameters),
              // A driver that reuses one row (and its buffer) across reads of the same statement.
              get: (...parameters) => {
                if (!/bytes/u.test(sql)) return statement.get(...parameters);
                if (!kept.has(sql)) kept.set(sql, statement.get(...parameters));
                return kept.get(sql);
              },
              all: (...parameters) => statement.all(...parameters),
            };
          },
          close: () => connection.close(),
        };
      },
    };
    const violations = acceptedHistoryBlobOwnershipViolations(sharing, scratchDirectory());
    expect(violations.some((violation) => violation.includes("BLOB ownership: two reads"))).toBe(
      true,
    );
  });

  it.each(["NORMAL", "FULL"])(
    "a fake that silently drops PRAGMA synchronous=%s yields a violation naming synchronous",
    (level) => {
      const droppingSynchronous: AcceptedHistoryDatabase = {
        open(path: string, mode: AcceptedHistoryOpenMode): AcceptedHistoryConnection {
          const connection = nodeAcceptedHistoryDatabase.open(path, mode);
          return {
            exec: (sql: string) => {
              // Silently drop a durability pragma the accepted-history store sets.
              if (sql === `PRAGMA synchronous=${level}`) return;
              connection.exec(sql);
            },
            prepare: (sql: string) => connection.prepare(sql),
            close: () => connection.close(),
          };
        },
      };

      const violations = acceptedHistoryDatabaseContractViolations(
        droppingSynchronous,
        scratchDirectory(),
      );
      expect(violations.some((violation) => violation.includes("synchronous"))).toBe(true);
    },
  );

  function wrapping(transform: (sql: string) => string | undefined): AcceptedHistoryDatabase {
    return {
      open(path: string, mode: AcceptedHistoryOpenMode): AcceptedHistoryConnection {
        const connection = nodeAcceptedHistoryDatabase.open(path, mode);
        return {
          exec: (sql: string) => {
            const kept = transform(sql);
            if (kept !== undefined) connection.exec(kept);
          },
          prepare: (sql: string) => connection.prepare(sql),
          close: () => connection.close(),
        };
      },
    };
  }

  it("a fake that silently drops PRAGMA journal_mode=DELETE yields a violation naming journal_mode", () => {
    const violations = acceptedHistoryDatabaseContractViolations(
      wrapping((sql) => (/journal_mode\s*=\s*delete/iu.test(sql) ? undefined : sql)),
      scratchDirectory(),
    );
    expect(violations.some((violation) => violation.includes("journal_mode"))).toBe(true);
  });

  it("a fake that opens readOnlyImmutable as a plain read-only open yields a violation", () => {
    const plainReadOnly: AcceptedHistoryDatabase = {
      open(path: string, mode: AcceptedHistoryOpenMode): AcceptedHistoryConnection {
        if (mode !== "readOnlyImmutable") return nodeAcceptedHistoryDatabase.open(path, mode);
        const database = new DatabaseSync(path, { readOnly: true });
        return {
          exec: (sql: string) => {
            database.exec(sql);
          },
          prepare: (sql: string) => {
            const statement = database.prepare(sql);
            return {
              run: (...parameters) => statement.run(...parameters),
              get: (...parameters) => statement.get(...parameters) as SqliteRow | undefined,
              all: (...parameters) => statement.all(...parameters) as SqliteRow[],
            };
          },
          close: () => database.close(),
        };
      },
    };
    const violations = acceptedHistoryDatabaseContractViolations(plainReadOnly, scratchDirectory());
    expect(violations.some((violation) => violation.includes("immutable"))).toBe(true);
  });
});
