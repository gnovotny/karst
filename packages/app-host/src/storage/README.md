# App-host storage

Internal blob storage module ([storage.md, Blob storage](../../../../docs/specs/storage.md#blob-storage)). Local projects enable storage by default;
the standalone environment-configured host requires `STORAGE_ENABLED=1` and quotas.
Content-address key format: `sha256-<hex>` (64 lowercase hex).

## Byte plane

The one provider keeps bytes in the database, as `bytea` in `karst.storage_bytes` on Postgres and
BLOB in `karst_storage_bytes` on SQLite: bytes, ledger and quota commit in one transaction.
