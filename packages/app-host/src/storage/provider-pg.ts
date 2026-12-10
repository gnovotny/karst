/**
 * The storage byte plane: bytes in the database, `bytea` in `karst.storage_bytes` on Postgres and
 * BLOB in `karst_storage_bytes` on SQLite, by the statements of the client each call uses. `put`
 * inserts within the caller's txn. Format-only; hash integrity is the upload lane. The
 * client is constructor-injected.
 */

import { assertContentHash, type ContentHash } from "./hash.js";
import type {
  GetResult,
  HeadResult,
  PutResult,
  StorageProvider,
  StorageMutationCapability,
  StorageTxn,
} from "./provider.js";
import { runStorageMutation } from "./provider.js";
import { SQLITE_STORAGE_STATEMENTS } from "./sqlite.js";

/** Structural read client, or the coordinator's transaction facade. */
export type PgQueryClient = StorageTxn;

/**
 * SQL shapes used by the PG provider — exported for offline construction tests.
 * Do not execute against an untyped fake; genuine bytea/int8 behaviour is live-PG.
 */
export const PG_PROVIDER_SQL = {
  put: `insert into karst.storage_bytes (hash, bytes) values ($1, $2) on conflict (hash) do nothing returning hash`,
  putExists: `select hash, octet_length(bytes) as "sizeBytes" from karst.storage_bytes where hash = $1`,
  get: `select hash, bytes, octet_length(bytes) as "sizeBytes" from karst.storage_bytes where hash = $1`,
  head: `select hash, octet_length(bytes) as "sizeBytes" from karst.storage_bytes where hash = $1`,
  delete: `delete from karst.storage_bytes where hash = $1`,
  list: `select hash from karst.storage_bytes order by hash`,
} as const;

/**
 * Typed pure query builders — exact SQL text + params for offline asserts.
 * Prefer these over regex-on-SQL-catalogue proxies.
 */
function providerQueriesFor(statements: Readonly<Record<keyof typeof PG_PROVIDER_SQL, string>>) {
  return {
    put(hash: ContentHash, bytes: Uint8Array): { sql: string; values: readonly unknown[] } {
      const h = assertContentHash(hash);
      // The database port admits an exact Uint8Array, and an uploaded body may be a Buffer.
      const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { sql: statements.put, values: [h, view] };
    },
    putExists(hash: ContentHash): { sql: string; values: readonly unknown[] } {
      return { sql: statements.putExists, values: [assertContentHash(hash)] };
    },
    get(hash: ContentHash): { sql: string; values: readonly unknown[] } {
      return { sql: statements.get, values: [assertContentHash(hash)] };
    },
    head(hash: ContentHash): { sql: string; values: readonly unknown[] } {
      return { sql: statements.head, values: [assertContentHash(hash)] };
    },
    delete(hash: ContentHash): { sql: string; values: readonly unknown[] } {
      return { sql: statements.delete, values: [assertContentHash(hash)] };
    },
    list(): { sql: string; values: readonly unknown[] } {
      return { sql: statements.list, values: [] };
    },
  } as const;
}

export const PgProviderQueries = providerQueriesFor(PG_PROVIDER_SQL);
const SQLITE_PROVIDER_QUERIES = providerQueriesFor(SQLITE_STORAGE_STATEMENTS.provider);

const queriesOf = (client: StorageTxn): typeof PgProviderQueries =>
  client.statements === undefined ? PgProviderQueries : SQLITE_PROVIDER_QUERIES;

export type PgByteaStorageProviderOptions = {
  /**
   * Injected query client used by reads when no per-call `txn` is passed.
   * Mutations always require the coordinator's lock-owning transaction.
   */
  readonly client: PgQueryClient;
};

export class PgByteaStorageProvider implements StorageProvider {
  readonly #client: PgQueryClient;

  constructor(opts: PgByteaStorageProviderOptions) {
    this.#client = opts.client;
  }

  /**
   * Insert into `karst.storage_bytes` on the required **passed txn**
   * (one-txn join). Idempotent: conflict on hash → deduplicated, no error.
   */
  put(
    hash: ContentHash,
    bytes: Uint8Array,
    capability: StorageMutationCapability,
    txn?: StorageTxn,
  ): Promise<PutResult> {
    return runStorageMutation(capability, hash, txn, async () => {
      const h = assertContentHash(hash);
      if (txn === undefined) {
        throw new Error("PG storage mutation requires the lock-owning transaction");
      }
      const q = txn;
      const queries = queriesOf(q);
      const { sql, values } = queries.put(h, bytes);
      const inserted = await q.query(sql, values);
      if (inserted.rows.length > 0) {
        return { hash: h, sizeBytes: BigInt(bytes.byteLength), deduplicated: false };
      }
      // Already present — confirm and report dedup (no double-store).
      let existing = await q.query(...tuple(queries.putExists(h)));
      if (existing.rows.length === 0) {
        // Race: conflict without a visible row is unexpected; re-insert once.
        const retried = await q.query(sql, values);
        if (retried.rows.length > 0) {
          return { hash: h, sizeBytes: BigInt(bytes.byteLength), deduplicated: false };
        }
        existing = await q.query(...tuple(queries.putExists(h)));
      }
      const row = existing.rows[0];
      if (row === undefined) {
        throw new Error("storage byte conflict did not expose a stored row");
      }
      return { hash: h, sizeBytes: toBigInt(row["sizeBytes"]), deduplicated: true };
    });
  }

  async get(hash: ContentHash, txn?: StorageTxn): Promise<GetResult | null> {
    const h = assertContentHash(hash);
    const q = txn ?? this.#client;
    const { rows } = await q.query(...tuple(queriesOf(q).get(h)));
    const row = rows[0];
    if (!row) return null;
    const raw = row["bytes"];
    const bytes =
      raw instanceof Uint8Array ? raw : Buffer.isBuffer(raw) ? new Uint8Array(raw) : null;
    if (bytes == null) return null;
    return {
      hash: h,
      sizeBytes: toBigInt(row["sizeBytes"] ?? String(bytes.byteLength)),
      bytes,
    };
  }

  async head(hash: ContentHash, txn?: StorageTxn): Promise<HeadResult | null> {
    const h = assertContentHash(hash);
    const q = txn ?? this.#client;
    const { rows } = await q.query(...tuple(queriesOf(q).head(h)));
    const row = rows[0];
    if (!row) return null;
    return { hash: h, sizeBytes: toBigInt(row["sizeBytes"]) };
  }

  /**
   * Idempotent — second delete is a no-op success.
   * Required `txn`: lifecycle path sets the delete-guard GUC and deletes bytes on
   * the same lock-owning transaction.
   */
  delete(
    hash: ContentHash,
    capability: StorageMutationCapability,
    txn?: StorageTxn,
  ): Promise<void> {
    return runStorageMutation(capability, hash, txn, async () => {
      const h = assertContentHash(hash);
      if (txn === undefined) {
        throw new Error("PG storage mutation requires the lock-owning transaction");
      }
      await txn.query(...tuple(queriesOf(txn).delete(h)));
    });
  }

  async list(txn?: StorageTxn): Promise<readonly ContentHash[]> {
    const q = txn ?? this.#client;
    const { rows } = await q.query(...tuple(queriesOf(q).list()));
    return rows.map((r) => assertContentHash(String(r["hash"])));
  }
}

function tuple(q: { sql: string; values: readonly unknown[] }): [string, readonly unknown[]] {
  return [q.sql, q.values];
}

/**
 * Preserve PG int8 as bigint end-to-end. Accepts bigint, numeric string, or
 * safe integer number; rejects already-rounded unsafe numbers.
 */
function toBigInt(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "string") return BigInt(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) {
      throw new Error(`int8 value must be bigint/string/safe-integer; got unsafe number ${v}`);
    }
    return BigInt(v);
  }
  throw new Error(`expected int8-compatible value, got ${typeof v}`);
}
