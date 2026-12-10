# Storage

## Scope

Storage is the blob store of an application: how a file gets from a browser into the project
database and back out. It owns:

- the grant: its claims, the server capability `Storage` from `karst/storage` and the signing key;
- the `/storage` routes: upload with a grant, serve, and their refusals;
- the upload safety checks and the serving headers;
- the ledger (objects, bytes, references, quota, pending bytes, spent grants) and its lifecycle,
  including reference counting and the sweeper;
- the guards on blob columns and on the ledger tables.

It hands to [Data](data.md) the collections whose `blob` fields hold references, the application
write transaction that changes them, the physical schema and boot DDL that create the ledger tables,
the database lifecycle, and the key set that storage signs with; to
[Execution](execution.md) the narrowing of `Storage` for each executor; to
[Project](project.md) the local signing file's place in `.karst/`; to
[Access rules](access-rules.md) the read rule a referencing row is read under; to [Catalog](catalog.md) the
`upload-file` template; to [Authoring surface](authoring-surface.md) the
`storage` guidance topic and the `storageEnabled` posture; and to [Diagnostics](diagnostics.md) the
blob-storage registry rows.

Packages:

- `packages/app-host/src/`: `storage-lane.ts` (the routes), `storage-grant-policy.ts`,
  `local-storage.ts` (local quotas and signing material), `storage/` (grant, safety, ledger,
  providers, sweeper, DDL, diagnostics).
- `packages/db/src/shape/blob-policy.ts`: the per-table guard triggers on blob columns.
- `packages/karst/src/exports/storage.ts`: the `karst/storage` export.

## Contract

### Blob storage

| Route | Behaviour |
|---|---|
| `POST /storage` | Upload with a grant (`x-karst-grant` or `Authorization: Grant <token>`), declared `content-type` (absent: `application/octet-stream`), optional `x-karst-content-sha256` and percent-encoded `x-karst-filename` (used only for accept matching, never stored). 200 `{ok: true, value: {ref, contentType, sizeBytes, deduplicated}}`, `contentType` being the sniffed type. |
| `GET`/`HEAD /storage/sha256-<64 hex>` | Serve. `ETag: "<hash>"`, `Accept-Ranges: bytes`, `x-karst-storage-content-type`. `If-None-Match` is checked first: `*` or a matching tag, weak included, is 304. A satisfiable `bytes=` range is 206, the whole body included; an unsatisfiable one 416 with `bytes */<size>`; a malformed or multi-range header is ignored (200). There is no `If-Range` or `If-Modified-Since`. Another method is 405 `method-not-allowed` (KST_STORAGE_REQUEST_INVALID). |
| other `/storage/*` | Reserved: POST 404 `bad-request` (KST_STORAGE_REQUEST_INVALID), otherwise 404 `not-found`. Until its host has a project database, bound at launch or attached when first needed ([Data](data.md#database-lifecycle)), a POST is 409 `no-project-database`. |

A refusal body is `{ok: false, reason, code, fault, message, repair}`. On a host with an anonymous
perimeter, an upload's 401 or 403 to a caller with no identity is instead 403 `{ok: false, code:
"KST_ANONYMOUS_REQUEST_REFUSED", fault, message}`, with no `reason` or `repair`.

| Refusal | Status |
|---|---|
| Grant missing (KST_STORAGE_ACCESS_DENIED `missing-grant`), invalid, expired, replayed or of an unknown key (KST_UPLOAD_GRANT_INVALID); grant key lookup or clock fault (KST_STORAGE_PROVIDER_INCONSISTENT) | 401 |
| Grant of another tenant (KST_UPLOAD_GRANT_INVALID) | 403 |
| Over the per-file size or quota (KST_STORAGE_QUOTA_EXCEEDED), over the pending cap (KST_UPLOAD_PENDING_LIMIT_EXCEEDED) | 413 |
| Type outside the grant or unknown (KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED), dangerous upload (KST_UPLOAD_DANGEROUS_CONTENT) | 415 |
| Client SHA-256 mismatch (KST_UPLOAD_HASH_MISMATCH) | 400 |
| No project database (KST_STORAGE_REQUEST_INVALID `no-project-database`) | 409 |
| Serve of an unknown object or another tenant's (KST_STORAGE_ACCESS_DENIED `not-found`) | 404 |
| Serve denied to a same-tenant requester (KST_STORAGE_ACCESS_DENIED `forbidden`) | 403 |
| Provider inconsistency (KST_STORAGE_PROVIDER_INCONSISTENT), any other failure (KST_STORAGE_REQUEST_FAILED) | 500 |

The server capability is `Storage` from `karst/storage`: `grantUpload({ accept, maxBytes? })`
returns a grant token; `metadata(blob)` returns size, sniffed content type and state
(`pending` · `attached` · `orphaned`), and refuses KST_STORAGE_ACCESS_DENIED for an unknown object. The
blob value is `{ref: "sha256-<64 hex>", name?}`. A grant is an EdDSA JWS with `tenant`,
`allowedTypes`, `maxBytes`, `jti`, `iat`, `exp`.

Object states: `pending` → `attached` (at least one reference) → `orphaned` (no reference) →
deleted. Re-uploading a pending object renews its lease (`createdAt`) and moves its uploader,
grant digest and pending bytes to the new uploader; re-uploading an orphaned object revives it to
`pending` for the new uploader; re-uploading an attached object changes nothing
(`deduplicated: true`); a new reference re-attaches an orphan. The quota counts an object once, at
its first insert, until the sweeper deletes it.

Local quotas (`LOCAL_STORAGE_QUOTA`): 100 MB, 100,000 objects, 10 MB per file, pending TTL 24 h,
orphan grace 7 days, pending fraction 0.5, grant TTL 5 min; the pending cap (50 MB) admits five unattached uploads at the
file cap. Local signing material is
`.karst/storage/signing.json` (0600, directory 0700): `{revision: 1, secret (64 hex), key}`
with one non-expiring EdDSA key that never rotates; invalid content refuses KST_STORAGE_PROVIDER_INCONSISTENT at start.

The standalone host enables storage with `STORAGE_ENABLED=1` and requires `STORAGE_MAX_BYTES`,
`STORAGE_MAX_OBJECTS`, `STORAGE_MAX_FILE_BYTES`, `STORAGE_PENDING_TTL_MS`, `STORAGE_ORPHAN_GRACE_MS`
and `STORAGE_PENDING_FRACTION` (in (0, 1]); `STORAGE_GRANT_TTL_MS` defaults to 15 minutes. Its
signing key lives in `karst.jwks` and needs `AUTH_SECRET`: one EdDSA row per database, minted at boot
when none is live, and never rotated. A leaked key is replaced by deleting its row. New grants are signed
only with unexpired keys. `PREVIEW_ENABLED=1` together with
`ANONYMOUS_PERIMETER_ENABLED=1` refuses at boot.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_STORAGE_QUOTA_EXCEEDED, KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED, KST_UPLOAD_DANGEROUS_CONTENT, KST_UPLOAD_GRANT_INVALID, KST_UPLOAD_HASH_MISMATCH, KST_UPLOAD_PENDING_LIMIT_EXCEEDED, KST_STORAGE_ACCESS_DENIED, KST_STORAGE_PROVIDER_INCONSISTENT, KST_STORAGE_SWEEPER_FAILED, KST_STORAGE_REQUEST_INVALID, KST_STORAGE_OBJECT_MISSING, KST_STORAGE_METADATA_PROTOCOL_FAILED, KST_STORAGE_UPLOAD_PROTOCOL_FAILED, KST_STORAGE_REQUEST_FAILED | Storage: quota or per-file size, type (also an unknown or empty body), dangerous upload, grant (also another tenant or principal), hash mismatch, pending cap, serve refusal or missing grant, ledger, provider or grant-key fault, sweeper fault or pending underflow at attach, malformed request (`no-project-database`, grant reasons `bad-policy`, `accept`, `max-bytes`, `query`), object missing at attach (KST_STORAGE_OBJECT_MISSING), client metadata and upload protocol faults (KST_STORAGE_METADATA_PROTOCOL_FAILED, KST_STORAGE_UPLOAD_PROTOCOL_FAILED), unexpected route failure answered HTTP 500 (KST_STORAGE_REQUEST_FAILED). |
| KST_BLOB_COLUMN_WRITE_REFUSED | Blob column write without refcount authority, or truncate of a blob table. |

## Rules

- Grants come only from `Storage.grantUpload` in server code; there is no grant route. A client
  obtains one by calling a server function that imports `Storage` and calls `grantUpload`, then
  sends the bytes to `POST /storage`. `accept` is a comma-separated string or an array. `maxBytes` defaults to the
  host's per-file limit and must lie in `1..maxFileBytes`; an empty `accept` refuses. A computed
  policy only chooses within the host's bounds (per-file limit, sniffed type set, quota, pending
  cap). The token carries no principal and is the authority for one upload, whoever the request's
  user is. Grant refusals carry `correct-storage-request` with
  their reason through server-function responses and program invocations, and a `metadata` refusal
  carries its repair the same way (`check-storage-authorization` `not-found`,
  `correct-storage-request` `bad-request`). Verification uses the
  algorithm stored on the key row, found by `kid` among all key rows; it
  ignores the expiry grace, so a rotated-out key verifies grants until it is pruned.
- `Storage` binds in a server function a client calls (`invokeInterpreted`,
  `server-operation-runtime.ts`) and in a bearer-authenticated compiled route, narrowed to the
  route's import roster and effect envelope. The effects analysis derives the envelope from the
  reach: `Storage.grantUpload(...)` gives `calls storage.grantUpload`, `Storage.metadata(...)` gives
  `reads storage`, and a reach it cannot name (`(Storage as any)[k]`, `const s = Storage;
  s.grantUpload(...)`) gives `reads` and `writes storage.*` at `envelope` tier, which covers both
  operations. A program's server function binds both operations with no roster or envelope. An HTTP
  handler, a bearer route of an interpreted function and a program's read-only query source bind
  none, and a call there refuses KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS.
- `metadata` reads inside what the invocation holds, because on a one-session engine a read outside
  it would wait behind the invocation forever: the action's attempt, the query's snapshot, a route's
  or program's application transaction once its first database call began it, and in an immediate
  function the open `transaction` or operation. A route or program before its first database call,
  and an immediate function with nothing open, read in their own transaction. A function that uses
  no database reads through the host's storage client.
- A Router query's `grantUpload` refuses KST_STORAGE_REQUEST_INVALID `query`, since a query's value is cached and a
  grant is for one upload.
- A mint signs and writes no ledger row. Its token lands in the invocation's request record
  (`pins.grants`) and, as the function's result, in the invocation journal. A retransmitted or
  recovered invocation reads its committed result without running again, so it returns the same
  token, spent or not. An attempt that rolled back mints a new token with a new `jti` when it runs
  again; the rolled-back attempt's token reached nobody and lapses at `exp`. In a server function a
  client calls, a refused `metadata` or `grantUpload` that the function catches stays its own: the
  function and its later calls go on. A bearer route or a program's function fails on it even when
  caught, because that lane awaits every capability call it recorded.
- An upload runs in order: a grant is present (`missing-grant`); the grant verifies; the optional client SHA-256 matches; the checks below pass. Then
  one transaction under a per-hash advisory lock burns the `jti` and, in a savepoint, puts the
  bytes, inserts or revives the object, and checks and bumps the quota and the pending-bytes cap
  (`maxBytes × pendingFraction`, per tenant). A refusal before the
  transaction leaves the `jti` unburned, so the grant stays usable until `exp`; a failure inside the
  savepoint keeps the burn, so a replayed `jti` is refused.
- Uploads are checked in order: size against `min(grant maxBytes, maxFileBytes)` (by
  `Content-Length`, then while streaming), declared type against the grant, magic-byte sniff,
  dangerous type, sniffed type against the grant. The ledger stores the sniffed type. Admitted types
  are PNG, JPEG, GIF, WebP, SVG, PDF, docx, xlsx, pptx (a single-disk ZIP with `[Content_Types].xml`
  and one main part), CSV and UTF-8 plain text. Executables (leading magic), other ZIPs, HTML and
  SVG polyglots refuse KST_UPLOAD_DANGEROUS_CONTENT. Accepted limits of these checks: an extension `accept` entry
  (`.png`) matches the filename alone, so any admitted sniffed type passes it; only SVG is scanned
  for executable magic at any offset; HTML is recognized only by a leading `<!doctype html`, `<html`
  or `<!--` (after a BOM, whitespace and one XML prolog), so other markup in valid UTF-8 admits as
  `text/plain` or `text/csv`. The serving headers below contain the result.
- Every storage response carries `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`,
  `X-Robots-Tag: none`. SVG serves inline with `sandbox; default-src 'none'; style-src
  'unsafe-inline'`. Types outside the inline allowlist serve as `application/octet-stream`
  attachments. Every response sends `Cache-Control: private,no-store`.
- Reads: another tenant gets 404; a pending object serves only to the holder of its grant, matched
  by digest; an attached or orphaned object serves when the membrane allows a referencing row. A
  conditional request and `HEAD` take the same decision before any serve.
- The membrane is first-pass-wins across `storage_ref` rows: a reference allows the read when its row
  is a declared entity's in the image and passes its collection's read rule for the request's caller,
  in one statement ([Access rules: Host reads](access-rules.md#host-reads)). A collection with no
  `access` needs only the row, and with auth disabled no rule is read. A failed read denies that
  reference and the scan continues. Nothing is cached, so the read that follows a row's removal or
  a rule's edit sees it.
- `metadata` answers with auth disabled, inside `asSystem`, for an object with no reference (a fresh upload
  has none), and when the membrane allows a reference; otherwise it refuses KST_STORAGE_ACCESS_DENIED, the same as an
  unknown object. Its reads join the request's application transaction when there is one, so a
  reference that transaction wrote counts. `asSystem` is decided per call: the Worker sets `system` on
  the capability message when `collectionAccessContext` is `"off"`, and an authored second argument
  never reaches the host's `metadata`. A refused `metadata` behaves as an unknown object's does: a
  server function a client calls can catch it and go on, and a bearer route or a program's function
  fails on it even when caught.
- Reference counts change in the application write's transaction: removed refs delete
  `storage_ref` rows and orphan an object at zero; added refs insert rows (KST_STORAGE_OBJECT_MISSING when the object
  is missing) and attach it, releasing its uploader's pending bytes (an underflow is KST_STORAGE_SWEEPER_FAILED). A
  removed ref that is absent, an added ref that already exists, or an object that vanishes or does
  not transition is KST_STORAGE_PROVIDER_INCONSISTENT.
- Blob columns carry per-table guard triggers (`blob-policy.ts`: BEFORE INSERT OR DELETE, AFTER
  INSERT, BEFORE UPDATE OF `id` and the blob columns, AFTER UPDATE, BEFORE TRUNCATE) that require
  an exact write permit: the transaction setting `karst.storage_blob_write` holding JSON
  `{entity, rowId, physicalBlobFields (sorted), expectedOldBlobRefs, expectedNewBlobRefs}`, reset
  after the write. A missing or mismatched permit, or a truncate, is KST_BLOB_COLUMN_WRITE_REFUSED; a permit whose field
  inventory differs from the installed guard is KST_DATABASE_EXECUTION_FAILED.
- Deletion is lifecycle-only (on SQLite, only because nothing else writes these tables):
  `BEFORE DELETE` triggers on `storage_object` and `storage_bytes`
  refuse with SQLSTATE `42501` unless `karst.storage_lifecycle` is `1`; `storage_ref` also
  accepts `karst.storage_ref_detach = 1`, which ordinary detach sets and resets around each
  delete. `storage_quota`, `storage_pending` and `storage_grant_jti` have no guard, and no storage
  table has a TRUNCATE guard. `storage_grant_jti` rows are never deleted. The sweeper deletes pending objects past their TTL and orphans past
  their grace in one transaction each (ledger, refs, bytes, quota). Every host with storage enabled
  and a project database runs it every `STORAGE_SWEEP_INTERVAL_MS` (default 60 s; 0 disables), the
  local one with the 24 h TTL and 7-day grace; a host without a project database at launch has none,
  after an attach too. There
  is no HTTP delete.
- Bytes live in `karst.storage_bytes` (bytea; `karst_storage_bytes`, BLOB, on SQLite) and commit
  with the ledger and quotas, in the project database for every database kind.
- `StorageTransactionCoordinator` (`storage/ledger.ts`) runs each upload and sweep through a
  host-owned `DatabasePort`, whose `maxParameterBytes` is infinite: Postgres gives it the storage
  pool, and PGlite `hostPort`. The port owns the transaction: the savepoint is its rollback boundary,
  a statement a callback leaves un-awaited finishes and then rolls back with `unawaited-operation`,
  and it refuses transaction-control SQL. A failed boundary control statement is terminal, so the
  burn does not commit. Reads outside a transaction use a pool on Postgres and one `readStatement`
  per statement on PGlite and SQLite. A `StorageTxn` carries its engine's statements; absent reads
  as Postgres.

## Limits

- Uploads without a grant, share links and per-user quotas do not exist. A server function that
  grants without checking `currentUser()` grants to every caller; only the tenant quota and pending
  cap bound those uploads. The only blob provider is PostgreSQL bytea; exported apps refuse blob
  values (KST_STANDALONE_BLOB_WRITE).
- A holder of a pending object's hash reads its size and type through `metadata` with no grant.
- An attach takes any hash whose object exists, so a writer holding a hash passes the membrane through
  a row they can read (HRD-425).
- An unknown object is 404 and a hidden one 403, and an upload reports `deduplicated`, so a holder of a
  hash or the bytes learns whether the object exists.

## Decisions

- An upload authorizes without a principal, with auth enabled or disabled: the signed grant is the authority
  for one upload, and a read is no stricter than the rows that hold the file. Rejected: requiring a
  user for storage, which would refuse every attached file on a row with no rules, and a substitute
  local user.
- `metadata` refuses only when references exist and none is readable, because a fresh upload has none
  and its uploader needs the answer before attaching. Rejected: the membrane alone, which answers false
  with no references.
- The host's `asSystem` input is a flag on the capability message, because the extent lives in the
  Worker and ends with its callback. Rejected: a per-request value, which could not end with it, and an
  authored argument, which any code could pass.
- Server code names the upload policy in `grantUpload({ accept, maxBytes? })` and the host enforces
  every bound at one chokepoint, so any server function but a query, including a program's, can mint
  a grant. Rejected: a literal policy looked up from committed component source.
- A Router query refuses `grantUpload`. Its value is cached and refetched, so a minted token would
  be spent or expired when a later reader used it. Rejected: admitting it and leaving the later
  upload to refuse KST_UPLOAD_GRANT_INVALID.
