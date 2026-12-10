/**
 * storage-ledger — one-txn commit, constant-time quota, pending-cap.
 * Offline rows green; [live-pg] rows remain it.todo.
 * Fixtures: test/fixtures/ledger-states.ts
 */
import { describe, expect, it } from "vitest";
import * as publicStorage from "../../src/storage/index.js";

import {
  LIFECYCLE_GUC,
  LIFECYCLE_GUC_ALLOW,
  QUOTA_SINGLETON_ID,
  STORAGE_DDL,
} from "../../src/storage/ddl.js";
import {
  assertClientHashMatches,
  assertContentHash,
  contentHashOf,
  isContentHash,
  type ContentHash,
} from "../../src/storage/hash.js";
import {
  checkQuotaAllows,
  deleteRef,
  detachRefsForRemovedField,
  insertRef,
  isOrphanPastGrace,
  isPendingPastTtl,
  LEDGER_SQL,
  LedgerQueries,
  lifecycleDeletePlan,
  lockPendingPrincipalsSorted,
  orphanGraceCutoffIso,
  ORPHAN_GRACE_DAYS,
  PENDING_TTL_HOURS,
  pendingTtlCutoffIso,
  selectRefsForRow,
  toBigInt,
  transitionAttachedToOrphaned,
  transitionOrphanedToAttached,
  transitionPendingToAttached,
  StorageObjectMissingError,
  StorageTransactionCoordinator,
} from "../../src/storage/ledger.js";
import {
  PgByteaStorageProvider,
  PgProviderQueries,
  PG_PROVIDER_SQL,
} from "../../src/storage/provider-pg.js";
import {
  runStorageMutation,
  STORAGE_MUTATION_SQL,
  type StorageMutationCapability,
  type StorageTxn,
} from "../../src/storage/provider.js";
import { createPgDatabasePort } from "../../src/database-port.js";
import { storageDatabaseForClient } from "../fixtures/application-database-port.js";
import {
  HASH_ATTACHED,
  HASH_ORPHAN_EXPIRED,
  HASH_ORPHANED,
  HASH_PENDING,
  HASH_PENDING_EXPIRED,
  LIFECYCLE_GUARDED_TABLES,
  LIFECYCLE_GUC as FIXTURE_LIFECYCLE_GUC,
  LIFECYCLE_GUC_ALLOW as FIXTURE_LIFECYCLE_GUC_ALLOW,
  ORPHAN_GRACE_DAYS as FIXTURE_ORPHAN_GRACE_DAYS,
  PENDING_INSIDE_TTL_CREATED_AT,
  PENDING_PAST_TTL_CREATED_AT,
  PENDING_TTL_HOURS as FIXTURE_PENDING_TTL_HOURS,
  SNAPSHOT_ORPHAN_EXPIRED,
  SNAPSHOT_ORPHANED_IN_GRACE,
  SNAPSHOT_PENDING,
  SNAPSHOT_PENDING_EXPIRED,
  SWEEP_NOW,
} from "./fixtures/ledger-states.js";
import { assertContentHash as fixtureAssertContentHash } from "./fixtures/content-hash.js";

function makeMutationTxn(epoch = { backendPid: "101", transactionId: "201" }): {
  readonly txn: StorageTxn;
  setEpoch(next: { backendPid: string; transactionId: string }): void;
} {
  let current = epoch;
  return {
    txn: {
      async query(sql) {
        if (sql.includes("pg_advisory_xact_lock") || sql.includes("txid_current()")) {
          return {
            rows: [{ ...current, lockHeld: true, pg_advisory_xact_lock: "" }],
          };
        }
        return { rows: [] };
      },
    },
    setEpoch(next) {
      current = next;
    },
  };
}

const TEST_MUTATION_TXN = makeMutationTxn().txn;

function coordinatorFor(
  txn: StorageTxn,
  events: string[] = [],
  contextMode: "node-async-local" | "explicit-browser" = "node-async-local",
): StorageTransactionCoordinator {
  return new StorageTransactionCoordinator(
    storageDatabaseForClient(
      {
        query: async (sql, values) => {
          events.push(sql);
          return txn.query(sql, values);
        },
      },
      contextMode,
    ),
  );
}

const OPEN_BOUNDARY = "savepoint karst_database_rollback_boundary";
const ROLLBACK_TO_BOUNDARY = "rollback to savepoint karst_database_rollback_boundary";
const RELEASE_BOUNDARY = "release savepoint karst_database_rollback_boundary";

/** A coordinator over a pool whose `failing` control statement fails, recording each release. */
function coordinatorFailingOn(failing: string): {
  readonly coordinator: StorageTransactionCoordinator;
  readonly events: string[];
  readonly releases: unknown[];
} {
  const events: string[] = [];
  const releases: unknown[] = [];
  const coordinator = new StorageTransactionCoordinator(
    createPgDatabasePort({
      connect: async () => ({
        async query(statement) {
          const sql = typeof statement === "string" ? statement : statement.text;
          events.push(sql);
          if (sql === failing) throw new Error("control statement failed");
          const { rows } = await TEST_MUTATION_TXN.query(sql);
          return { rows, rowCount: rows.length };
        },
        release(error) {
          releases.push(error);
        },
      }),
    }),
  );
  return { coordinator, events, releases };
}

async function withHashMutationLock<T>(
  txn: StorageTxn,
  hash: ContentHash,
  fn: (capability: StorageMutationCapability, facade: StorageTxn) => Promise<T>,
): Promise<T> {
  return coordinatorFor(txn).withHashMutationLock(hash, (facade, capability) =>
    fn(capability, facade),
  );
}

async function withHashMutationLocks<T>(
  txn: StorageTxn,
  hashes: readonly ContentHash[],
  fn: (capability: StorageMutationCapability) => Promise<T>,
): Promise<T> {
  return coordinatorFor(txn).withHashMutationLocks(hashes, (_facade, capability) => fn(capability));
}

describe("package-owned storage transaction coordinator", () => {
  it.each([
    "BEGIN",
    "commit",
    " ROLLBACK",
    "\n-- comment\nSAVEPOINT mine",
    "/* comment */ RELEASE SAVEPOINT mine",
    "rollback to savepoint mine",
    "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
    "START TRANSACTION",
    "ABORT",
    "END",
    "select 1; /* hidden */ commit",
    // Control after a balanced dollar quote, and obfuscation the lexer cannot parse.
    "select $$ it's $$ ; commit",
    "select $tag$ a'b $tag$ ; rollback",
    "select E'\\'' ; commit",
    "PREPARE TRANSACTION 'gid'",
  ])("the port refuses transaction-control SQL through the facade: %s", async (sql) => {
    const events: string[] = [];
    const coordinator = coordinatorFor(TEST_MUTATION_TXN, events);
    await expect(coordinator.run((txn) => txn.query(sql))).rejects.toMatchObject({
      kind: "transaction-control",
    });
    expect(events).toEqual(["begin", "rollback"]);
  });

  it("a balanced dollar-quoted string passes the port's lexer", async () => {
    const events: string[] = [];
    const coordinator = coordinatorFor(TEST_MUTATION_TXN, events);
    await coordinator.run((txn) => txn.query("select $$ it's $$"));
    expect(events).toEqual(["begin", "select $$ it's $$", "commit"]);
  });

  it("the port refuses a non-string query config object", async () => {
    const coordinator = coordinatorFor(TEST_MUTATION_TXN);
    await expect(
      coordinator.run((txn) => txn.query({ text: "commit" } as never)),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
  });

  it("run and a mutation use one checked-out connection, holding the epoch proof on it", async () => {
    let connections = 0;
    const seen: string[] = [];
    const coordinator = new StorageTransactionCoordinator(
      createPgDatabasePort({
        connect: async () => {
          connections += 1;
          return {
            async query(statement) {
              const sql = typeof statement === "string" ? statement : statement.text;
              seen.push(sql);
              const { rows } = await TEST_MUTATION_TXN.query(sql);
              return { rows, rowCount: rows.length };
            },
            release() {},
          };
        },
      }),
    );
    const provider = new PgByteaStorageProvider({ client: TEST_MUTATION_TXN });
    const hash = contentHashOf(new Uint8Array([1]));
    await coordinator.withHashMutationLock(hash, (txn, capability) =>
      provider.delete(hash, capability, txn),
    );
    expect(connections).toBe(1);
    expect(seen).toEqual([
      "begin",
      LEDGER_SQL.advisoryHashLockProof,
      STORAGE_MUTATION_SQL.transactionEpoch,
      PG_PROVIDER_SQL.delete,
      "commit",
    ]);
  });

  it.each(["run", "lock"] as const)(
    "an un-awaited statement in %s rolls back with unawaited-operation",
    async (entry) => {
      const events: string[] = [];
      const coordinator = coordinatorFor(TEST_MUTATION_TXN, events);
      const body = async (txn: StorageTxn): Promise<void> => {
        void txn.query("select 1");
      };
      await expect(
        entry === "run"
          ? coordinator.run(body)
          : coordinator.withHashMutationLock(HASH_ATTACHED, body),
      ).rejects.toMatchObject({ kind: "unawaited-operation" });
      expect(events).toContain("select 1");
      expect(events.at(-1)).toBe("rollback");
      expect(events).not.toContain("commit");
    },
  );

  it.each(["node-async-local", "explicit-browser"] as const)(
    "an un-awaited statement in mutate undoes the boundary and keeps the burn under %s",
    async (contextMode) => {
      const events: string[] = [];
      const coordinator = coordinatorFor(TEST_MUTATION_TXN, events, contextMode);
      await expect(
        coordinator.withHashMutationSavepoint(HASH_ATTACHED, {
          beforeSavepoint: async (txn) => {
            await txn.query("insert burn");
          },
          mutate: async (txn) => {
            void txn.query("insert escaped");
          },
        }),
      ).rejects.toMatchObject({ kind: "unawaited-operation" });
      expect(events.slice(1)).toEqual([
        LEDGER_SQL.advisoryHashLockProof,
        "insert burn",
        OPEN_BOUNDARY,
        "insert escaped",
        ROLLBACK_TO_BOUNDARY,
        RELEASE_BOUNDARY,
        "commit",
      ]);
    },
  );

  it.each(["node-async-local", "explicit-browser"] as const)(
    "mutate's statements and its provider call run inside the rollback boundary under %s",
    async (contextMode) => {
      const events: string[] = [];
      const coordinator = coordinatorFor(TEST_MUTATION_TXN, events, contextMode);
      const provider = new PgByteaStorageProvider({ client: TEST_MUTATION_TXN });
      await coordinator.withHashMutationSavepoint(HASH_ATTACHED, {
        beforeSavepoint: async (txn) => {
          await txn.query("insert burn");
        },
        mutate: async (txn, capability) => {
          await provider.delete(HASH_ATTACHED, capability, txn);
          await txn.query("insert ledger");
        },
      });
      expect(events).toEqual([
        "begin",
        LEDGER_SQL.advisoryHashLockProof,
        "insert burn",
        OPEN_BOUNDARY,
        STORAGE_MUTATION_SQL.transactionEpoch,
        PG_PROVIDER_SQL.delete,
        "insert ledger",
        RELEASE_BOUNDARY,
        "commit",
      ]);
    },
  );

  it("a statement from outside mutate's async scope refuses with rollback-boundary-scope", async () => {
    const coordinator = coordinatorFor(TEST_MUTATION_TXN);
    let detached!: () => Promise<unknown>;
    const ready = new Promise<void>((resolve) => {
      detached = () => {
        resolve();
        return Promise.resolve();
      };
    });
    let outside: Promise<unknown> | undefined;
    let started!: () => void;
    const startedOutside = new Promise<void>((resolve) => {
      started = resolve;
    });
    await expect(
      coordinator.withHashMutationSavepoint(HASH_ATTACHED, {
        beforeSavepoint: async (txn) => {
          // This continuation is scheduled before the boundary opens.
          void ready.then(() => {
            outside = txn.query("select detached");
            outside.catch(() => undefined);
            started();
          });
        },
        mutate: async () => {
          await detached();
          await startedOutside;
          await outside;
        },
      }),
    ).rejects.toMatchObject({ kind: "rollback-boundary-scope" });
  });

  it("facade forwards ordinary parameterized SQL (no false-positive)", async () => {
    const coordinator = coordinatorFor(TEST_MUTATION_TXN);
    await expect(
      coordinator.run((txn) => txn.query("insert into t (a, b) values ($1, 'it''s ok')", ["x"])),
    ).resolves.toBeDefined();
  });

  it("seals and drains fire-and-forget mutations before COMMIT", async () => {
    const events: string[] = [];
    const coordinator = coordinatorFor(TEST_MUTATION_TXN, events);
    const hash = contentHashOf(new Uint8Array([31, 32, 33]));

    await coordinator.withHashMutationLock(hash, async (txn, capability) => {
      void runStorageMutation(capability, hash, txn, async () => undefined).then(() => {
        events.push("MUTATION_SETTLED");
      });
    });

    expect(events.indexOf("MUTATION_SETTLED")).toBeGreaterThan(-1);
    expect(events.indexOf("commit")).toBeGreaterThan(events.indexOf("MUTATION_SETTLED"));
  });

  it("surfaces a fire-and-forget bad-hash preflight rejection through drain", async () => {
    const coordinator = coordinatorFor(TEST_MUTATION_TXN);
    const provider = new PgByteaStorageProvider({ client: TEST_MUTATION_TXN });
    await expect(
      coordinator.withHashMutationLock(HASH_ATTACHED, async (txn, capability) => {
        void provider.put("bad-hash" as ContentHash, new Uint8Array([1]), capability, txn);
      }),
    ).rejects.toThrow(/hash-lock capability|content hash/);
  });

  it("surfaces a fire-and-forget missing-txn preflight rejection through drain", async () => {
    const coordinator = coordinatorFor(TEST_MUTATION_TXN);
    const provider = new PgByteaStorageProvider({ client: TEST_MUTATION_TXN });
    await expect(
      coordinator.withHashMutationLock(HASH_ATTACHED, async (_txn, capability) => {
        void provider.put(HASH_ATTACHED, new Uint8Array([1]), capability);
      }),
    ).rejects.toThrow(/lock-owning transaction/);
  });

  it("rolls back the risky region, then commits pre-savepoint work", async () => {
    const events: string[] = [];
    const coordinator = coordinatorFor(TEST_MUTATION_TXN, events);
    await expect(
      coordinator.withHashMutationSavepoint(HASH_ATTACHED, {
        beforeSavepoint: async () => {
          events.push("JTI_BURNED");
        },
        mutate: async () => {
          events.push("RISKY_MUTATION");
          throw new Error("statement failed");
        },
      }),
    ).rejects.toThrow("statement failed");
    expect(events.indexOf(ROLLBACK_TO_BOUNDARY)).toBeLessThan(events.indexOf("commit"));
    expect(events).toContain("commit");
    expect(events).not.toContain("rollback");
  });

  it("destroys the connection after a lost commit", async () => {
    const { coordinator, releases } = coordinatorFailingOn("commit");
    await expect(coordinator.run(async () => "value")).rejects.toMatchObject({
      failure: { operation: "commit" },
    });
    expect(releases[0]).toBeInstanceOf(Error);
  });

  it("a beforeSavepoint throw rolls the whole transaction back", async () => {
    const events: string[] = [];
    const coordinator = coordinatorFor(TEST_MUTATION_TXN, events);
    const replay = new Error("replayed");
    await expect(
      coordinator.withHashMutationSavepoint(HASH_ATTACHED, {
        beforeSavepoint: async () => {
          throw replay;
        },
        mutate: async () => undefined,
      }),
    ).rejects.toBe(replay);
    expect(events).not.toContain(OPEN_BOUNDARY);
    expect(events.at(-1)).toBe("rollback");
    expect(events).not.toContain("commit");
  });

  it.each([
    {
      failing: OPEN_BOUNDARY,
      operation: "rollback-boundary-open",
      mutateThrows: false,
      destroy: false,
    },
    {
      failing: ROLLBACK_TO_BOUNDARY,
      operation: "rollback-boundary-rollback",
      mutateThrows: true,
      destroy: true,
    },
    {
      failing: RELEASE_BOUNDARY,
      operation: "rollback-boundary-release",
      mutateThrows: false,
      destroy: true,
    },
  ])(
    "a failed $failing is terminal, so the transaction does not commit",
    async ({ failing, operation, mutateThrows, destroy }) => {
      const { coordinator, events, releases } = coordinatorFailingOn(failing);
      await expect(
        coordinator.withHashMutationSavepoint(HASH_ATTACHED, {
          beforeSavepoint: async () => undefined,
          mutate: async () => {
            if (mutateThrows) throw new Error("mutation failed");
          },
        }),
      ).rejects.toMatchObject({ failure: { kind: "vehicle-fault", operation } });
      expect(events).not.toContain("commit");
      expect(events.at(-1)).toBe("rollback");
      expect(releases).toEqual([destroy ? true : undefined]);
    },
  );
});

// ── Independent expected-SQL literals — never import production constants ─
// Security/quota-load-bearing queries only. A wrong change to LEDGER_SQL must fail.

const EXPECT_ATOMIC_PENDING_BUMP = `update karst.storage_pending set "pendingBytes" = "pendingBytes" + $2 where principal = $1 and "pendingBytes" + $2 <= $3 returning principal, "pendingBytes"`;
const EXPECT_RELEASE_PENDING = `update karst.storage_pending set "pendingBytes" = "pendingBytes" - $2 where principal = $1 and "pendingBytes" >= $2 returning principal, "pendingBytes"`;
const EXPECT_DECREMENT_QUOTA = `update karst.storage_quota set "totalBytes" = "totalBytes" - $2, "objectCount" = "objectCount" - $3 where id = $1 and "totalBytes" >= $2 and "objectCount" >= $3 returning "totalBytes", "objectCount"`;
const EXPECT_SELECT_PENDING_PAST_TTL = `select hash, "sizeBytes", "contentType", "uploaderPrincipal", "uploadGrantDigest", state, "createdAt", "orphanedAt" from karst.storage_object where state = 'pending' and "createdAt" <= $1`;
const EXPECT_SELECT_ORPHANS_PAST_GRACE = `select hash, "sizeBytes", "contentType", "uploaderPrincipal", "uploadGrantDigest", state, "createdAt", "orphanedAt" from karst.storage_object where state = 'orphaned' and "orphanedAt" is not null and "orphanedAt" <= $1`;
const EXPECT_DELETE_ORPHAN_PAST_GRACE = `delete from karst.storage_object where hash = $1 and state = 'orphaned' and "orphanedAt" is not null and "orphanedAt" <= $2 returning hash`;
const EXPECT_DELETE_PENDING_PAST_TTL = `delete from karst.storage_object where hash = $1 and state = 'pending' and "createdAt" <= $2 returning hash`;

// ── content addressing ──────────────────────────────────────────────────────

describe("storage-ledger", () => {
  describe("content addressing", () => {
    it("object key is exactly sha256-<64 lowercase hex>", () => {
      const bytes = new TextEncoder().encode("hello karst storage");
      const hash = contentHashOf(bytes);
      expect(hash).toMatch(/^sha256-[0-9a-f]{64}$/);
      expect(isContentHash(hash)).toBe(true);
      expect(assertContentHash(hash)).toBe(hash);
      // fixture helper agrees
      expect(fixtureAssertContentHash(hash)).toBe(hash);
      // known vector: sha256("abc")
      const abc = contentHashOf(new TextEncoder().encode("abc"));
      expect(abc).toBe("sha256-ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    });

    it("rejects a non-sha256- prefixed key", () => {
      expect(() =>
        assertContentHash("md5-1111111111111111111111111111111111111111111111111111111111111111"),
      ).toThrow(/invalid content hash/);
      expect(
        isContentHash("sha1-1111111111111111111111111111111111111111111111111111111111111111"),
      ).toBe(false);
    });

    it("rejects a key with uppercase hex", () => {
      expect(() =>
        assertContentHash(
          "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        ),
      ).toThrow(/invalid content hash/);
    });

    it("rejects a key with wrong hex length", () => {
      expect(() => assertContentHash("sha256-abcd")).toThrow(/invalid content hash/);
      expect(() =>
        assertContentHash("sha256-111111111111111111111111111111111111111111111111111111111111111"),
      ).toThrow(/invalid content hash/); // 63 hex
      expect(() =>
        assertContentHash(
          "sha256-11111111111111111111111111111111111111111111111111111111111111111",
        ),
      ).toThrow(/invalid content hash/); // 65 hex
    });

    it("refuses upload when client-supplied sha256 mismatches streamed bytes", () => {
      const bytes = new TextEncoder().encode("streamed-body");
      const actual = contentHashOf(bytes);
      const wrong = HASH_PENDING; // valid form, wrong digest

      expect(() => assertClientHashMatches(wrong, actual)).toThrow(
        /content hash mismatch \(«A1»\)/,
      );
      // missing client hash is allowed (not supplied)
      expect(() => assertClientHashMatches(undefined, actual)).not.toThrow();
      expect(() => assertClientHashMatches(null, actual)).not.toThrow();
      // Explicit empty string is malformed (distinct from not supplied)
      expect(() => assertClientHashMatches("", actual)).toThrow(
        /content hash malformed \(«A1»\).*empty/,
      );
      // matching client hash ok
      expect(() => assertClientHashMatches(actual, actual)).not.toThrow();
    });
  });

  // ── provider contract ─────────────────────────────────────────────────────

  describe("provider contract (five verbs)", () => {
    it("[pg] put/delete SQL via typed query builders (exact text + params)", () => {
      const hash = HASH_ATTACHED;
      const bytes = new Uint8Array([1, 2, 3]);
      const put = PgProviderQueries.put(hash, bytes);
      expect(put.sql).toBe(PG_PROVIDER_SQL.put);
      expect(put.values[0]).toBe(hash);
      expect(put.values[1]).toEqual(bytes);

      // An uploaded body may be a Buffer, which the database port refuses.
      const body = Buffer.from([7, 8, 9, 10]).subarray(1, 3);
      const view = PgProviderQueries.put(hash, body).values[1] as Uint8Array;
      expect(Object.getPrototypeOf(view)).toBe(Uint8Array.prototype);
      expect([...view]).toEqual([8, 9]);

      const del = PgProviderQueries.delete(hash);
      // Independent literal — not PG_PROVIDER_SQL.delete (for byte-plane delete)
      expect(del.sql).toBe(`delete from karst.storage_bytes where hash = $1`);
      expect(del.values).toEqual([hash]);
    });

    it("[pg] delete(hash, txn) routes query to the supplied txn, not the stored client", async () => {
      const clientCalls: string[] = [];
      const txnCalls: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
      const client: StorageTxn = {
        async query(text) {
          clientCalls.push(text);
          return { rows: [] };
        },
      };
      const txn: StorageTxn = {
        async query(text, values) {
          txnCalls.push({ sql: text, values });
          if (text === LEDGER_SQL.advisoryHashLockProof || text.includes("txid_current()")) {
            return { rows: [{ backendPid: "701", transactionId: "801", lockHeld: true }] };
          }
          return { rows: [] };
        },
      };
      const provider = new PgByteaStorageProvider({ client });
      await withHashMutationLock(txn, HASH_ATTACHED, (capability, facade) =>
        provider.delete(HASH_ATTACHED, capability, facade),
      );
      const deleteCall = txnCalls.find((call) => call.sql === PG_PROVIDER_SQL.delete);
      expect(deleteCall?.sql).toBe(`delete from karst.storage_bytes where hash = $1`);
      expect(deleteCall?.values).toEqual([HASH_ATTACHED]);
      expect(clientCalls).toEqual([]);
    });

    it("[pg] put(hash, bytes, txn) routes query to the supplied txn, not the stored client", async () => {
      const clientCalls: string[] = [];
      const txnCalls: string[] = [];
      const client: StorageTxn = {
        async query(text) {
          clientCalls.push(text);
          return { rows: [{ hash: HASH_ATTACHED }] };
        },
      };
      const txn: StorageTxn = {
        async query(text) {
          txnCalls.push(text);
          if (text === LEDGER_SQL.advisoryHashLockProof || text.includes("txid_current()")) {
            return { rows: [{ backendPid: "702", transactionId: "802", lockHeld: true }] };
          }
          // simulate insert returning the new row
          return { rows: [{ hash: HASH_ATTACHED }] };
        },
      };
      const provider = new PgByteaStorageProvider({ client });
      const bytes = new Uint8Array([9, 9, 9]);
      await withHashMutationLock(txn, HASH_ATTACHED, (capability, facade) =>
        provider.put(HASH_ATTACHED, bytes, capability, facade),
      );
      expect(txnCalls).toContain(PG_PROVIDER_SQL.put);
      expect(clientCalls).toEqual([]);
    });

    it("[pg] dedup reports the stored bytea size, never the incoming size", async () => {
      const txn: StorageTxn = {
        async query(sql) {
          if (sql === LEDGER_SQL.advisoryHashLockProof || sql.includes("txid_current()")) {
            return { rows: [{ backendPid: "703", transactionId: "803", lockHeld: true }] };
          }
          if (sql === PG_PROVIDER_SQL.put) return { rows: [] };
          if (sql === PG_PROVIDER_SQL.putExists) {
            return { rows: [{ hash: HASH_ATTACHED, sizeBytes: "3" }] };
          }
          return { rows: [] };
        },
      };
      const provider = new PgByteaStorageProvider({ client: txn });
      const result = await withHashMutationLock(txn, HASH_ATTACHED, (capability, facade) =>
        provider.put(HASH_ATTACHED, new Uint8Array(9), capability, facade),
      );
      expect(result).toEqual({
        hash: HASH_ATTACHED,
        sizeBytes: 3n,
        deduplicated: true,
      });
    });

    it("public surface cannot mint raw mutation authority", async () => {
      expect("mintStorageMutationCapability" in publicStorage).toBe(false);
      expect("revokeStorageMutationCapability" in publicStorage).toBe(false);
      expect("runStorageMutation" in publicStorage).toBe(false);
      expect("sealAndDrainStorageMutationCapability" in publicStorage).toBe(false);
      const provider = new PgByteaStorageProvider({ client: TEST_MUTATION_TXN });
      const bytes = new Uint8Array([1]);
      const hash = contentHashOf(bytes);
      await expect(provider.put(hash, bytes, {} as never, TEST_MUTATION_TXN)).rejects.toThrow(
        /hash-lock capability/,
      );
    });

    it("capability mint refuses a structural transaction that cannot prove a real PG lock", async () => {
      const noOpTxn: StorageTxn = {
        async query() {
          return { rows: [] };
        },
      };
      await expect(
        withHashMutationLock(noOpTxn, HASH_ATTACHED, async () => undefined),
      ).rejects.toThrow(/advisory lock proof/);
    });

    it("capability is revoked on normal and exceptional callback exit", async () => {
      const provider = new PgByteaStorageProvider({ client: TEST_MUTATION_TXN });
      const bytes = new Uint8Array([1, 2, 3]);
      const hash = contentHashOf(bytes);
      let normal!: StorageMutationCapability;
      await withHashMutationLock(TEST_MUTATION_TXN, hash, async (capability) => {
        normal = capability;
      });
      await expect(provider.put(hash, bytes, normal)).rejects.toThrow(/hash-lock capability/);

      let exceptional!: StorageMutationCapability;
      await expect(
        withHashMutationLock(TEST_MUTATION_TXN, hash, async (capability) => {
          exceptional = capability;
          throw new Error("callback failed");
        }),
      ).rejects.toThrow("callback failed");
      await expect(provider.put(hash, bytes, exceptional)).rejects.toThrow(/hash-lock capability/);
    });

    it("capability rejects the wrong hash and wrong transaction", async () => {
      const bytes = new Uint8Array([1, 2, 3]);
      const hash = contentHashOf(bytes);
      const other = contentHashOf(new Uint8Array([9]));
      const pg = new PgByteaStorageProvider({ client: TEST_MUTATION_TXN });
      await expect(
        withHashMutationLock(TEST_MUTATION_TXN, hash, async (capability, facade) => {
          void pg.put(other, bytes, capability, facade);
        }),
      ).rejects.toThrow(/hash-lock capability/);
      await expect(
        withHashMutationLock(TEST_MUTATION_TXN, hash, async (capability) => {
          void pg.put(hash, bytes, capability, makeMutationTxn().txn);
        }),
      ).rejects.toThrow(/different transaction/);
    });

    it("capability cannot cross COMMIT;BEGIN on the same connection object", async () => {
      const bytes = new Uint8Array([4, 5, 6]);
      const hash = contentHashOf(bytes);
      const epochTxn = makeMutationTxn();
      const provider = new PgByteaStorageProvider({ client: epochTxn.txn });
      await expect(
        withHashMutationLock(epochTxn.txn, hash, async (capability, facade) => {
          epochTxn.setEpoch({ backendPid: "101", transactionId: "202" });
          await expect(provider.put(hash, bytes, capability, facade)).rejects.toThrow(
            /transaction epoch/,
          );
        }),
      ).rejects.toThrow(/transaction epoch/);
    });

    it("coordinator drains a fire-and-forget provider mutation before revocation", async () => {
      const hash = contentHashOf(new Uint8Array([7, 8, 9]));
      let completed = false;
      let escaped!: Promise<unknown>;
      await withHashMutationLock(TEST_MUTATION_TXN, hash, async (capability, facade) => {
        escaped = runStorageMutation(capability, hash, facade, async () => undefined).then(() => {
          completed = true;
        });
        // Deliberately do not await `escaped`.
      });
      expect(completed).toBe(true);
      await expect(escaped).resolves.toBeUndefined();
    });

    it("coordinator propagates a settled fire-and-forget mutation failure", async () => {
      const bytes = new Uint8Array([10, 11, 12]);
      const hash = contentHashOf(bytes);
      const epochTxn = makeMutationTxn();
      const provider = new PgByteaStorageProvider({ client: epochTxn.txn });
      await expect(
        withHashMutationLock(epochTxn.txn, hash, async (capability, facade) => {
          epochTxn.setEpoch({ backendPid: "101", transactionId: "999" });
          void provider.put(hash, bytes, capability, facade);
          // Let the rejected mutation settle before callback exit. The
          // coordinator must retain it until the seal/drain phase.
          await Promise.resolve();
          await Promise.resolve();
        }),
      ).rejects.toThrow(/transaction epoch/);
    });

    it("multi-hash coordinator acquires unique hashes in deterministic order", async () => {
      const seen: string[] = [];
      const txn: StorageTxn = {
        async query(sql, values) {
          if (sql === LEDGER_SQL.advisoryHashLockProof) {
            seen.push(String(values?.[0]));
            return { rows: [{ backendPid: "704", transactionId: "804", lockHeld: true }] };
          }
          return { rows: [] };
        },
      };
      await withHashMutationLocks(
        txn,
        [HASH_PENDING, HASH_ATTACHED, HASH_PENDING],
        async () => undefined,
      );
      expect(seen).toEqual([HASH_ATTACHED, HASH_PENDING].sort());
    });

    it("pending principal locks are acquired in canonical order", async () => {
      const seen: string[] = [];
      const txn: StorageTxn = {
        async query(sql, values) {
          if (sql === LEDGER_SQL.selectPendingForUpdate) {
            seen.push(String(values?.[0]));
            return {
              rows: [{ principal: values?.[0], pendingBytes: "0" }],
            };
          }
          return { rows: [] };
        },
      };
      await lockPendingPrincipalsSorted(txn, ["principal:z", "principal:a"]);
      expect(seen).toEqual(["principal:a", "principal:z"]);
    });
  });

  // ── one-txn commit (PG class) — live or construction-only ─────────────────

  describe("one-txn commit (PG class)", () => {
    it("[pg] offline: DDL + ledger SQL compose the one-txn surface", () => {
      // Tables present
      for (const table of [
        "karst.storage_object",
        "karst.storage_bytes",
        "karst.storage_ref",
        "karst.storage_quota",
        "karst.storage_pending",
        "karst.storage_grant_jti",
      ]) {
        expect(STORAGE_DDL).toContain(table);
      }
      // Never publish to zero_app_pub
      expect(STORAGE_DDL.toLowerCase()).not.toContain("zero_app_pub");
      expect(STORAGE_DDL.toLowerCase()).not.toMatch(/create publication|alter publication/);

      // Object insert lands pending — typed builder params
      const ins = LedgerQueries.insertObjectPending({
        hash: HASH_PENDING,
        sizeBytes: 1024n,
        contentType: "application/octet-stream",
        uploaderPrincipal: "user:alice",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      expect(ins.sql).toBe(LEDGER_SQL.insertObjectPending);
      expect(ins.sql).toMatch(/'pending'/);
      expect(ins.sql).toMatch(/coalesce\(\$5::timestamptz, now\(\)\)/);
      expect(ins.values).toEqual([
        HASH_PENDING,
        "1024",
        "application/octet-stream",
        "user:alice",
        "2026-01-01T00:00:00.000Z",
        null,
      ]);

      // Quota + pending + jti in the same composable set
      expect(LedgerQueries.bumpQuota(100n, 1n).sql).toBe(LEDGER_SQL.bumpQuota);
      expect(LedgerQueries.ensurePendingRow("user:alice").sql).toBe(LEDGER_SQL.ensurePendingRow);
      expect(LedgerQueries.burnJti("jti-1", null).values).toEqual(["jti-1", null]);

      // delete-guard triggers
      expect(STORAGE_DDL).toContain(LIFECYCLE_GUC);
      expect(STORAGE_DDL).toContain("storage_refuse_delete");
      for (const table of LIFECYCLE_GUARDED_TABLES) {
        const bare = table.replace("karst.", "");
        expect(STORAGE_DDL).toContain(bare);
      }
      expect(LIFECYCLE_GUC).toBe(FIXTURE_LIFECYCLE_GUC);
      expect(LIFECYCLE_GUC_ALLOW).toBe(FIXTURE_LIFECYCLE_GUC_ALLOW);

      // CHECK constraints
      expect(STORAGE_DDL).toContain("storage_object_state_ck");
      expect(STORAGE_DDL).toMatch(/state in \('pending', 'attached', 'orphaned'\)/);
      expect(STORAGE_DDL).toContain("storage_quota_total_bytes_nonneg_ck");
      expect(STORAGE_DDL).toContain("storage_quota_object_count_nonneg_ck");
      expect(STORAGE_DDL).toContain("storage_pending_bytes_nonneg_ck");
    });
  });

  // ── constant-time quota ───────────────────────────────────────────────────

  describe("constant-time quota", () => {
    it("quota check reads the singleton storage_quota counter row (not O(objects) scan)", () => {
      const q = LedgerQueries.selectQuotaForUpdate();
      expect(q.sql).toBe(LEDGER_SQL.selectQuotaForUpdate);
      expect(q.values).toEqual([QUOTA_SINGLETON_ID]);
      expect(q.sql.toLowerCase()).not.toContain("storage_object");
      expect(QUOTA_SINGLETON_ID).toBe("singleton");
      expect(STORAGE_DDL).toContain(QUOTA_SINGLETON_ID);
      expect(STORAGE_DDL).toMatch(
        /insert into karst\.storage_quota[\s\S]*on conflict \(id\) do nothing/i,
      );
    });

    it("upload that would exceed totalBytes cap refuses with stable-coded diagnostic", () => {
      const current = { totalBytes: 3000n, objectCount: 1n };
      expect(checkQuotaAllows(current, 2000n, 1n, { maxBytes: 4096n, maxObjects: 100n })).toBe(
        "totalBytes",
      );
      expect(checkQuotaAllows(current, 100n, 1n, { maxBytes: 4096n, maxObjects: 100n })).toBe("ok");
    });

    it("upload that would exceed objectCount cap refuses with stable-coded diagnostic", () => {
      const current = { totalBytes: 100n, objectCount: 10n };
      expect(
        checkQuotaAllows(current, 50n, 1n, {
          maxBytes: 1_000_000n,
          maxObjects: 10n,
        }),
      ).toBe("objectCount");
    });

    it("successful upload increments totalBytes and objectCount via typed bump builder", () => {
      const q = LedgerQueries.bumpQuota(1024n, 1n);
      expect(q.sql).toBe(LEDGER_SQL.bumpQuota);
      expect(q.values).toEqual([QUOTA_SINGLETON_ID, "1024", "1"]);
      // Conditional non-neg guard
      expect(q.sql).toMatch(/"totalBytes" \+ \$2 >= 0/);
      expect(q.sql).toMatch(/"objectCount" \+ \$3 >= 0/);
      // Live one-txn atomicity with put remains [live-pg]
    });

    it("toBigInt rejects unsafe numbers", () => {
      expect(toBigInt("9007199254740993")).toBe(9007199254740993n);
      expect(toBigInt(42)).toBe(42n);
      expect(toBigInt(42n)).toBe(42n);
      // Number.MAX_SAFE_INTEGER + 1 cannot be represented exactly as number
      expect(() => toBigInt(Number.MAX_SAFE_INTEGER + 1)).toThrow(/unsafe number/);
      expect(() => toBigInt(1.5)).toThrow(/unsafe number/);
    });
  });

  // ── per-principal pending cap ────────────────────────────────────────

  describe("per-principal pending cap", () => {
    it("pending upload counts against storage_pending via atomic capped builder", () => {
      const ensure = LedgerQueries.ensurePendingRow("user:alice");
      expect(ensure.values).toEqual(["user:alice"]);
      expect(ensure.sql).toMatch(/on conflict \(principal\) do nothing/);

      const bump = LedgerQueries.atomicPendingBumpIfUnderCap("user:alice", 1024n, 4096n);
      // Independent expected SQL — not LEDGER_SQL.atomicPendingBumpIfUnderCap
      expect(bump.sql).toBe(EXPECT_ATOMIC_PENDING_BUMP);
      expect(bump.values).toEqual(["user:alice", "1024", "4096"]);

      // fixture: alice holds 1024 pending
      expect(SNAPSHOT_PENDING.pending).toEqual([{ principal: "user:alice", pendingBytes: 1024n }]);
      expect(typeof SNAPSHOT_PENDING.pending[0]!.pendingBytes).toBe("bigint");
    });

    it("attach (pending→attached) releases pendingBytes for that principal without changing totalBytes", () => {
      const rel = LedgerQueries.releasePending("user:alice", 1024n);
      // Independent expected SQL
      expect(rel.sql).toBe(EXPECT_RELEASE_PENDING);
      expect(rel.values).toEqual(["user:alice", "1024"]);
      expect(LedgerQueries.transitionPendingToAttached(HASH_PENDING).sql).toMatch(
        /state = 'attached'.*state = 'pending'/s,
      );
      expect(rel.sql.toLowerCase()).not.toContain("storage_quota");
    });
  });

  // ── refcount transitions (ledger side) ────────────────────────────────────

  describe("refcount transitions (ledger side)", () => {
    it("selectRefsForRow maps the authoritative row refs", async () => {
      const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
      const txn: StorageTxn = {
        async query(sql, values) {
          calls.push({ sql, values });
          return {
            rows: [
              {
                entity: "Post",
                rowId: "row-1",
                field: "cover",
                hash: HASH_ATTACHED,
              },
            ],
          };
        },
      };

      await expect(selectRefsForRow(txn, "Post", "row-1")).resolves.toEqual([
        {
          entity: "Post",
          rowId: "row-1",
          field: "cover",
          hash: HASH_ATTACHED,
        },
      ]);
      expect(calls).toEqual([
        {
          sql: LEDGER_SQL.selectRefsForRow,
          values: ["Post", "row-1"],
        },
      ]);
    });

    it("detachRefsForRemovedField returns distinct hashes and resets detach authority", async () => {
      const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
      const txn: StorageTxn = {
        async query(sql, values) {
          calls.push({ sql, values });
          return {
            rows:
              sql === LEDGER_SQL.detachRefsForRemovedField
                ? [{ hash: HASH_ATTACHED }, { hash: HASH_ATTACHED }, { hash: HASH_ORPHANED }]
                : [],
          };
        },
      };

      await expect(detachRefsForRemovedField(txn, "Post", "cover")).resolves.toEqual([
        HASH_ATTACHED,
        HASH_ORPHANED,
      ]);
      expect(calls).toEqual([
        {
          sql: LEDGER_SQL.setRefDetachGuc,
          values: ["karst.storage_ref_detach", "1"],
        },
        {
          sql: LEDGER_SQL.detachRefsForRemovedField,
          values: ["Post", "cover"],
        },
        {
          sql: LEDGER_SQL.resetRefDetachGuc,
          values: ["karst.storage_ref_detach", "0"],
        },
      ]);
    });

    it("detachRefsForRemovedField resets detach authority when DELETE throws", async () => {
      const calls: string[] = [];
      const txn: StorageTxn = {
        async query(sql) {
          calls.push(sql);
          if (sql === LEDGER_SQL.detachRefsForRemovedField) {
            throw new Error("detach failed");
          }
          return { rows: [] };
        },
      };

      await expect(detachRefsForRemovedField(txn, "Post", "cover")).rejects.toThrow(
        "detach failed",
      );
      expect(calls).toEqual([
        LEDGER_SQL.setRefDetachGuc,
        LEDGER_SQL.detachRefsForRemovedField,
        LEDGER_SQL.resetRefDetachGuc,
      ]);
    });

    it("first attach transitions state pending→attached and inserts storage_ref", () => {
      const t = LedgerQueries.transitionPendingToAttached(HASH_PENDING);
      expect(t.sql).toBe(LEDGER_SQL.transitionPendingToAttached);
      expect(t.values).toEqual([HASH_PENDING]);
      expect(t.sql).toMatch(/exists \(select 1 from karst\.storage_ref/);
      const r = LedgerQueries.insertRef({
        entity: "doc",
        rowId: "1",
        field: "file",
        hash: HASH_PENDING,
      });
      expect(r.sql).toBe(LEDGER_SQL.insertRef);
      expect(r.values).toEqual(["doc", "1", "file", HASH_PENDING]);
      expect(r.sql).toMatch(
        /where exists \(select 1 from karst\.storage_object where hash = \$4\)/,
      );
    });

    it("insertRef reports a typed missing-object sentinel", async () => {
      const txn: StorageTxn = {
        async query(sql) {
          if (sql === LEDGER_SQL.selectObjectByHash || sql === LEDGER_SQL.insertRef) {
            return { rows: [] };
          }
          return { rows: [] };
        },
      };
      const ref = {
        entity: "doc",
        rowId: "missing",
        field: "file",
        hash: HASH_PENDING,
      };

      await expect(insertRef(txn, ref)).rejects.toBeInstanceOf(StorageObjectMissingError);
    });

    it("last ref drop transitions attached→orphaned and sets orphanedAt", () => {
      const t = LedgerQueries.transitionAttachedToOrphaned(
        HASH_ATTACHED,
        "2026-01-02T00:00:00.000Z",
      );
      expect(t.sql).toBe(LEDGER_SQL.transitionAttachedToOrphaned);
      expect(t.values).toEqual([HASH_ATTACHED, "2026-01-02T00:00:00.000Z"]);
      expect(t.sql).toMatch(/coalesce\(\$2::timestamptz, now\(\)\)/);
      expect(t.sql).toMatch(/not exists \(select 1 from karst\.storage_ref/);
      const d = LedgerQueries.deleteRef({
        entity: "doc",
        rowId: "1",
        field: "file",
        hash: HASH_ATTACHED,
      });
      expect(d.sql).toBe(LEDGER_SQL.deleteRef);
      expect(d.sql).toContain("returning hash");
      expect(LedgerQueries.setRefDetachGuc().values).toEqual(["karst.storage_ref_detach", "1"]);
      expect(LedgerQueries.resetRefDetachGuc().values).toEqual(["karst.storage_ref_detach", "0"]);
    });

    it("deleteRef resets narrow detach authority immediately after the delete", async () => {
      const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
      const txn: StorageTxn = {
        async query(sql, values) {
          calls.push({ sql, values });
          return { rows: sql === LEDGER_SQL.deleteRef ? [{ hash: HASH_ATTACHED }] : [] };
        },
      };
      await expect(
        deleteRef(txn, {
          entity: "doc",
          rowId: "1",
          field: "file",
          hash: HASH_ATTACHED,
        }),
      ).resolves.toEqual({ deleted: true });
      expect(calls.map((call) => call.sql)).toEqual([
        LEDGER_SQL.advisoryHashLock,
        LEDGER_SQL.setRefDetachGuc,
        LEDGER_SQL.deleteRef,
        LEDGER_SQL.resetRefDetachGuc,
      ]);
    });

    it("transition helpers acquire the hash lock before guarded state SQL", async () => {
      const calls: string[] = [];
      const txn: StorageTxn = {
        async query(sql) {
          calls.push(sql);
          return { rows: [{ hash: HASH_ATTACHED }] };
        },
      };

      await transitionPendingToAttached(txn, HASH_PENDING);
      await transitionAttachedToOrphaned(txn, HASH_ATTACHED, "2026-01-02T00:00:00.000Z");
      await transitionOrphanedToAttached(txn, HASH_ORPHANED);

      expect(calls).toEqual([
        LEDGER_SQL.advisoryHashLock,
        LEDGER_SQL.transitionPendingToAttached,
        LEDGER_SQL.advisoryHashLock,
        LEDGER_SQL.transitionAttachedToOrphaned,
        LEDGER_SQL.advisoryHashLock,
        LEDGER_SQL.transitionOrphanedToAttached,
      ]);
      expect(LEDGER_SQL.transitionOrphanedToAttached).toMatch(
        /exists \(select 1 from karst\.storage_ref/,
      );
    });
  });

  // ── sweeper eligibility (offline pure, uses SWEEP_NOW fixtures) ───────────

  describe("sweeper eligibility (offline pure)", () => {
    it("pending inside TTL is not eligible; past TTL is", () => {
      expect(PENDING_TTL_HOURS).toBe(FIXTURE_PENDING_TTL_HOURS);
      expect(isPendingPastTtl(PENDING_INSIDE_TTL_CREATED_AT, SWEEP_NOW)).toBe(false);
      expect(isPendingPastTtl(PENDING_PAST_TTL_CREATED_AT, SWEEP_NOW)).toBe(true);
      expect(isPendingPastTtl(SNAPSHOT_PENDING_EXPIRED.objects[0]!.createdAt, SWEEP_NOW)).toBe(
        true,
      );
      expect(HASH_PENDING_EXPIRED).toBe(SNAPSHOT_PENDING_EXPIRED.objects[0]!.hash);
    });

    it("orphan inside grace is not eligible; past grace is", () => {
      expect(ORPHAN_GRACE_DAYS).toBe(FIXTURE_ORPHAN_GRACE_DAYS);
      expect(isOrphanPastGrace(SNAPSHOT_ORPHANED_IN_GRACE.objects[0]!.orphanedAt, SWEEP_NOW)).toBe(
        false,
      );
      expect(isOrphanPastGrace(SNAPSHOT_ORPHAN_EXPIRED.objects[0]!.orphanedAt, SWEEP_NOW)).toBe(
        true,
      );
      expect(HASH_ORPHANED).toBe(SNAPSHOT_ORPHANED_IN_GRACE.objects[0]!.hash);
      expect(HASH_ORPHAN_EXPIRED).toBe(SNAPSHOT_ORPHAN_EXPIRED.objects[0]!.hash);
    });

    it("equality boundary: elapsed === TTL is eligible offline and in SQL shape", () => {
      const now = "2026-06-01T12:00:00.000Z";
      const exactlyTtlAgo = new Date(Date.parse(now) - PENDING_TTL_HOURS * 3600_000).toISOString();
      expect(isPendingPastTtl(exactlyTtlAgo, now)).toBe(true);

      const cutoff = pendingTtlCutoffIso(now);
      expect(cutoff).toBe(exactlyTtlAgo);
      // SQL uses inclusive <= so createdAt == cutoff is selected
      const q = LedgerQueries.selectPendingPastTtl(cutoff);
      // Independent expected SQL
      expect(q.sql).toBe(EXPECT_SELECT_PENDING_PAST_TTL);
      expect(q.values).toEqual([cutoff]);

      const orphanExact = new Date(Date.parse(now) - ORPHAN_GRACE_DAYS * 86_400_000).toISOString();
      expect(isOrphanPastGrace(orphanExact, now)).toBe(true);
      const oq = LedgerQueries.selectOrphansPastGrace(orphanGraceCutoffIso(now));
      expect(oq.sql).toBe(EXPECT_SELECT_ORPHANS_PAST_GRACE);
      expect(oq.values).toEqual([orphanGraceCutoffIso(now)]);
    });

    it("lifecycle delete plan sets GUC, deletes, and decrements quota (orphan path)", () => {
      const sizeBytes = 2048n;
      const plan = lifecycleDeletePlan(
        HASH_ORPHAN_EXPIRED,
        sizeBytes,
        { state: "orphaned", cutoffIso: orphanGraceCutoffIso(SWEEP_NOW) },
        1n,
      );
      expect(plan[0]!.sql).toBe(LEDGER_SQL.setLifecycleGuc);
      expect(plan[0]!.values).toEqual([LIFECYCLE_GUC, LIFECYCLE_GUC_ALLOW]);
      const guardedDelete = plan.find((s) => s.sql === EXPECT_DELETE_ORPHAN_PAST_GRACE);
      expect(guardedDelete?.values).toEqual([HASH_ORPHAN_EXPIRED, orphanGraceCutoffIso(SWEEP_NOW)]);
      expect(plan.some((s) => s.sql === LEDGER_SQL.deleteBytes)).toBe(true);
      expect(plan.some((s) => s.sql === LEDGER_SQL.deleteRefsForHash)).toBe(true);
      // Independent expected SQL for quota decrement
      const quotaStep = plan.find((s) => s.sql === EXPECT_DECREMENT_QUOTA);
      expect(quotaStep).toBeDefined();
      expect(quotaStep!.values).toEqual([QUOTA_SINGLETON_ID, "2048", "1"]);
      // Orphan path does not release pending
      expect(plan.some((s) => s.sql === EXPECT_RELEASE_PENDING)).toBe(false);
      expect(plan.length).toBe(5);
    });

    it("pending-TTL delete plan releases storage_pending.pendingBytes", () => {
      const sizeBytes = 1024n;
      const uploader = "user:alice";
      const plan = lifecycleDeletePlan(
        HASH_PENDING_EXPIRED,
        sizeBytes,
        {
          state: "pending",
          uploaderPrincipal: uploader,
          cutoffIso: pendingTtlCutoffIso(SWEEP_NOW),
        },
        1n,
      );
      expect(plan[0]!.sql).toBe(LEDGER_SQL.setLifecycleGuc);
      const pendingRelease = plan.find((s) => s.sql === EXPECT_RELEASE_PENDING);
      expect(pendingRelease).toBeDefined();
      expect(pendingRelease!.values).toEqual([uploader, "1024"]);
      expect(plan.find((s) => s.sql === EXPECT_DELETE_PENDING_PAST_TTL)?.values).toEqual([
        HASH_PENDING_EXPIRED,
        pendingTtlCutoffIso(SWEEP_NOW),
      ]);
      const quotaStep = plan.find((s) => s.sql === EXPECT_DECREMENT_QUOTA);
      expect(quotaStep).toBeDefined();
      expect(quotaStep!.values).toEqual([QUOTA_SINGLETON_ID, "1024", "1"]);
      // 5 core steps + pending release
      expect(plan.length).toBe(6);
    });
  });
});
