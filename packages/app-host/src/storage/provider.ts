/**
 * StorageProvider — five-verb byte-plane contract. The one provider keeps bytes
 * in the database: bytes, ledger and quota commit in one transaction.
 * Providers check `sha256-<hex>` format only; the upload lane is the sole
 * hash-verification boundary. No ambient authority: the pg client is
 * constructor-injected.
 */

import type { ContentHash } from "./hash.js";
import type { LEDGER_SQL } from "./ledger.js";
import type { PG_PROVIDER_SQL } from "./provider-pg.js";

declare const storageMutationCapabilityBrand: unique symbol;

/**
 * Opaque proof that the package-owned transaction coordinator acquired the
 * advisory xact lock for a content hash on one PostgreSQL backend/transaction.
 * The proof is callback-scoped: concrete providers register each mutation,
 * re-check the database transaction epoch before touching bytes, and the
 * coordinator seals+drains registered work before revoking the token.
 */
export type StorageMutationCapability = {
  readonly [storageMutationCapabilityBrand]: true;
};

type LiveMutationCapability = {
  readonly txn: StorageTxn;
  readonly hashes: ReadonlySet<ContentHash>;
  readonly epoch: StorageTransactionEpoch;
  readonly pending: Set<Promise<unknown>>;
  sealed: boolean;
};

export type StorageTransactionEpoch = {
  readonly backendPid: string;
  readonly transactionId: string;
};

const liveMutationCapabilities = new WeakMap<object, LiveMutationCapability>();

/** @internal Called only by the ledger's lock-and-reconfirm coordinator. */
export function mintStorageMutationCapability(
  txn: StorageTxn,
  hashes: readonly ContentHash[],
  epoch: StorageTransactionEpoch,
): StorageMutationCapability {
  const capability = Object.freeze({}) as StorageMutationCapability;
  liveMutationCapabilities.set(capability, {
    txn,
    hashes: new Set(hashes),
    epoch,
    pending: new Set(),
    sealed: false,
  });
  return capability;
}

/** @internal Revokes callback-scoped mutation authority on every exit path. */
export function revokeStorageMutationCapability(capability: StorageMutationCapability): void {
  liveMutationCapabilities.delete(capability);
}

/** @internal Runtime enforcement used by concrete providers. */
function assertStorageMutationCapability(
  capability: StorageMutationCapability,
  hash: ContentHash,
  txn?: StorageTxn,
): void {
  const live = liveMutationCapabilities.get(capability);
  if (live === undefined || !live.hashes.has(hash)) {
    throw new Error("storage mutation requires a live hash-lock capability");
  }
  if (txn !== undefined && live.txn !== txn) {
    throw new Error("storage mutation capability belongs to a different transaction");
  }
  if (live.sealed) {
    throw new Error("storage mutation requires a live hash-lock capability");
  }
}

const STORAGE_TRANSACTION_EPOCH_SQL = `select pg_backend_pid()::text as "backendPid", txid_current()::text as "transactionId"`;

/** @internal Exact SQL is exported only for typed offline fakes/tests. */
export const STORAGE_MUTATION_SQL = {
  transactionEpoch: STORAGE_TRANSACTION_EPOCH_SQL,
} as const;

function epochFromRow(row: Record<string, unknown> | undefined): StorageTransactionEpoch {
  const backendPid = row?.["backendPid"];
  const transactionId = row?.["transactionId"];
  if (
    typeof backendPid !== "string" ||
    !/^\d+$/.test(backendPid) ||
    typeof transactionId !== "string" ||
    !/^\d+$/.test(transactionId)
  ) {
    throw new Error("storage advisory lock proof did not include a real PG transaction epoch");
  }
  return { backendPid, transactionId };
}

/** @internal Require the engine's lock sentinel (PG's try-lock) plus its DB-minted epoch. */
export function storageLockProofFromRow(
  row: Record<string, unknown> | undefined,
  lockHeld: true | 1 = true,
): StorageTransactionEpoch {
  if (row?.["lockHeld"] !== lockHeld) {
    throw new Error("storage advisory lock proof did not confirm a held PG lock");
  }
  return epochFromRow(row);
}

/**
 * @internal Concrete-provider mutation wrapper.
 *
 * Trust model: mutation capabilities can only be minted by the package-owned
 * coordinator. It runs one database port transaction, and gives callbacks a
 * query facade over that transaction, whose port rejects transaction-control
 * SQL. Thus the token is a real proof that its advisory xact lock remains held
 * for the whole callback. The DB-minted backend/transaction epoch re-check remains as cheap
 * belt-and-suspenders protection. A deliberately malicious fake can still lie
 * about SQL results; tests emulate PG only by implementing this trusted seam.
 */
export function runStorageMutation<T>(
  capability: StorageMutationCapability,
  hash: ContentHash,
  txn: StorageTxn | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  const live = liveMutationCapabilities.get(capability);
  const promise = (async () => {
    assertStorageMutationCapability(capability, hash, txn);
    const currentLive = liveMutationCapabilities.get(capability)!;
    const { rows } = await currentLive.txn.query(
      currentLive.txn.statements?.transactionEpoch ?? STORAGE_TRANSACTION_EPOCH_SQL,
    );
    const current = epochFromRow(rows[0]);
    if (
      current.backendPid !== currentLive.epoch.backendPid ||
      current.transactionId !== currentLive.epoch.transactionId
    ) {
      throw new Error("storage mutation capability belongs to a stale transaction epoch");
    }
    return operation();
  })();
  // Register the exact returned promise synchronously, before any preflight or
  // I/O settles. This includes bad-hash and missing-txn rejections for a live
  // capability, so fire-and-forget misuse is surfaced by seal/drain.
  if (live !== undefined && !live.sealed) live.pending.add(promise);
  // Retain settled operations until seal/drain so an un-awaited fast rejection
  // cannot disappear. Attach a handler now to avoid an unhandled-rejection gap;
  // drain still observes the original promise and propagates its reason.
  void promise.catch(() => undefined);
  return promise;
}

/** @internal Seal callback authority and await every handed-out mutation. */
export async function sealAndDrainStorageMutationCapability(
  capability: StorageMutationCapability,
): Promise<void> {
  const live = liveMutationCapabilities.get(capability);
  if (live === undefined) return;
  live.sealed = true;
  const settled = await Promise.allSettled([...live.pending]);
  const failed = settled.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failed !== undefined) throw failed.reason;
}

/** The storage statements of an engine other than Postgres, whose are the module constants. */
export interface StorageStatements {
  readonly ledger: Readonly<Record<keyof typeof LEDGER_SQL, string>>;
  /**
   * Reads the row `ledger.reviveObjectPending` would revive, as `previousState` and
   * `previousUploaderPrincipal`. The revive itself can only return the new row.
   */
  readonly reviveReadPrior: string;
  readonly provider: Readonly<Record<keyof typeof PG_PROVIDER_SQL, string>>;
  readonly transactionEpoch: string;
  /** The `lockHeld` value of `ledger.advisoryHashLockProof`, which has no boolean type here. */
  readonly lockHeld: 1;
}

/**
 * Callback-visible query surface. The package coordinator supplies a facade of
 * this shape over one database port transaction, and the port refuses every
 * transaction-control statement.
 */
export interface StorageTxn {
  /** The texts this client's engine runs. Absent on Postgres. */
  readonly statements?: StorageStatements;
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/** Result of a successful put (including idempotent dedup). */
export type PutResult = {
  readonly hash: ContentHash;
  readonly sizeBytes: bigint;
  /**
   * True when the bytes were already present under this hash (idempotent
   * duplicate upload). Callers must not double-count quota on dedup.
   */
  readonly deduplicated: boolean;
};

/** `head` — size without body. contentType lives on the ledger, not the byte plane. */
export type HeadResult = {
  readonly hash: ContentHash;
  readonly sizeBytes: bigint;
};

/** `get` — bytes + size. */
export type GetResult = {
  readonly hash: ContentHash;
  readonly sizeBytes: bigint;
  readonly bytes: Uint8Array;
};

/**
 * Five-verb byte-plane contract.
 *
 * `put` accepts whole buffers (the upload lane streams into a buffer/hasher before put).
 * Every byte mutation requires a callback-scoped capability minted only after
 * the ledger coordinator acquires the hash advisory transaction lock, and
 * passes `txn` so the write joins the ledger transaction.
 *
 * Format-only: `hash` must match `sha256-<64 lowercase hex>`; byte integrity
 * is the upload lane's job (see module header).
 */
export interface StorageProvider {
  /**
   * Store bytes under `hash`. Idempotent: second put of the same hash is a free
   * dedup (`deduplicated: true`). `txn` is required: the one-txn upload path.
   * Format check only — does not verify bytes hash to `hash`.
   */
  put(
    hash: ContentHash,
    bytes: Uint8Array,
    capability: StorageMutationCapability,
    txn?: StorageTxn,
  ): Promise<PutResult>;

  /** Read bytes; `null` when absent. */
  get(hash: ContentHash, txn?: StorageTxn): Promise<GetResult | null>;

  /** Size without body; `null` when absent. */
  head(hash: ContentHash, txn?: StorageTxn): Promise<HeadResult | null>;

  /**
   * Idempotent delete — absent hash is a no-op success. Requires the same
   * lock-scoped mutation capability as put; raw provider instances have no
   * ambient destructive authority.
   * `txn` is required so the delete-guard lifecycle can set the GUC and delete bytes on
   * the same transaction.
   */
  delete(hash: ContentHash, capability: StorageMutationCapability, txn?: StorageTxn): Promise<void>;

  /** Enumerate content-address keys present in the store. */
  list(txn?: StorageTxn): Promise<readonly ContentHash[]>;
}
