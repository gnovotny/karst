/**
 * The storage ledger and byte plane on SQLite, with the same statement keys as Postgres.
 *
 * Every mutation holds `BEGIN IMMEDIATE`, which excludes every other writer, so no statement locks a
 * row and the hash lock is a `select`. The delete guards are absent, so the settings that open them
 * do nothing. A timestamp is canonical ISO-8601 text, because comparing it is lexical. A count binds
 * as text and is cast: comparing an expression with an uncast parameter would compare it as text.
 */
import type { StorageStatements } from "./provider.js";

const INSTANT_FORMAT = `'%Y-%m-%dT%H:%M:%fZ'`;
const instant = (parameter: string): string => `strftime(${INSTANT_FORMAT}, ${parameter})`;
/** An injected time, or now. `ledger.ts` admits only instants `strftime` can read. */
const instantOrNow = (parameter: string): string =>
  `case when ${parameter} is null then ${instant("'now'")} else ${instant(parameter)} end`;
const count = (parameter: string): string => `cast(${parameter} as integer)`;

/** Answers the setting's new value, as `set_config` does, and sets nothing. */
const SETTING_WITHOUT_EFFECT = `select $2 as "set_config" where $1 is not null`;

const OBJECT_COLUMNS = `hash, "sizeBytes", "contentType", "uploaderPrincipal", "uploadGrantDigest", state, "createdAt", "orphanedAt"`;
const OBJECT_HAS_REF = `exists (select 1 from karst_storage_ref r where r.hash = karst_storage_object.hash)`;
const OBJECT_HAS_NO_REF = `not ${OBJECT_HAS_REF}`;
const REVIVABLE = `hash = $1 and "sizeBytes" = ${count("$2")} and state in ('pending', 'orphaned')`;

export const SQLITE_STORAGE_DDL = `
create table if not exists karst_storage_object (
  hash text primary key not null,
  "sizeBytes" integer not null,
  "contentType" text not null,
  "uploaderPrincipal" text,
  "uploadGrantDigest" text,
  state text not null,
  "createdAt" text not null,
  "orphanedAt" text,
  constraint storage_object_state_ck check (state in ('pending', 'attached', 'orphaned'))
) strict;
create table if not exists karst_storage_bytes (
  hash text primary key not null,
  bytes blob not null
) strict;
create table if not exists karst_storage_ref (
  entity text not null,
  "rowId" text not null,
  field text not null,
  hash text not null,
  primary key (entity, "rowId", field, hash)
) strict;
create table if not exists karst_storage_quota (
  id text primary key not null,
  "totalBytes" integer not null default 0,
  "objectCount" integer not null default 0,
  constraint storage_quota_singleton check (id = 'singleton'),
  constraint storage_quota_total_bytes_nonneg_ck check ("totalBytes" >= 0),
  constraint storage_quota_object_count_nonneg_ck check ("objectCount" >= 0)
) strict;
insert into karst_storage_quota (id, "totalBytes", "objectCount")
  values ('singleton', 0, 0)
  on conflict (id) do nothing;
create table if not exists karst_storage_pending (
  principal text primary key not null,
  "pendingBytes" integer not null default 0,
  constraint storage_pending_bytes_nonneg_ck check ("pendingBytes" >= 0)
) strict;
create table if not exists karst_storage_grant_jti (
  jti text primary key not null,
  "burnedAt" text not null
) strict;
`;

export const SQLITE_STORAGE_STATEMENTS: StorageStatements = Object.freeze({
  ledger: Object.freeze({
    selectQuotaForUpdate: `select "totalBytes", "objectCount" from karst_storage_quota where id = $1`,
    bumpQuota: `update karst_storage_quota set "totalBytes" = "totalBytes" + ${count("$2")}, "objectCount" = "objectCount" + ${count("$3")} where id = $1 and "totalBytes" + ${count("$2")} >= 0 and "objectCount" + ${count("$3")} >= 0 returning "totalBytes", "objectCount"`,
    decrementQuota: `update karst_storage_quota set "totalBytes" = "totalBytes" - ${count("$2")}, "objectCount" = "objectCount" - ${count("$3")} where id = $1 and "totalBytes" >= ${count("$2")} and "objectCount" >= ${count("$3")} returning "totalBytes", "objectCount"`,

    selectPendingForUpdate: `select principal, "pendingBytes" from karst_storage_pending where principal = $1`,
    ensurePendingRow: `insert into karst_storage_pending (principal, "pendingBytes") values ($1, 0) on conflict (principal) do nothing`,
    atomicPendingBumpIfUnderCap: `update karst_storage_pending set "pendingBytes" = "pendingBytes" + ${count("$2")} where principal = $1 and "pendingBytes" + ${count("$2")} <= ${count("$3")} returning principal, "pendingBytes"`,
    releasePending: `update karst_storage_pending set "pendingBytes" = "pendingBytes" - ${count("$2")} where principal = $1 and "pendingBytes" >= ${count("$2")} returning principal, "pendingBytes"`,

    insertObjectPending: `insert into karst_storage_object (hash, "sizeBytes", "contentType", "uploaderPrincipal", state, "createdAt", "orphanedAt", "uploadGrantDigest") values ($1, ${count("$2")}, $3, $4, 'pending', ${instantOrNow("$5")}, null, $6) on conflict (hash) do nothing returning hash`,
    reviveObjectPending: `update karst_storage_object set "contentType" = $3, "uploaderPrincipal" = $4, "uploadGrantDigest" = $6, state = 'pending', "createdAt" = ${instantOrNow("$5")}, "orphanedAt" = null where ${REVIVABLE} returning hash`,
    selectObjectByHash: `select ${OBJECT_COLUMNS} from karst_storage_object where hash = $1`,

    burnJti: `insert into karst_storage_grant_jti (jti, "burnedAt") values ($1, ${instantOrNow("$2")}) on conflict (jti) do nothing returning jti`,

    insertRef: `insert into karst_storage_ref (entity, "rowId", field, hash) select $1, $2, $3, $4 where exists (select 1 from karst_storage_object where hash = $4) on conflict do nothing returning hash`,
    deleteRef: `delete from karst_storage_ref where entity = $1 and "rowId" = $2 and field = $3 and hash = $4 returning hash`,
    countRefs: `select count(*) as n from karst_storage_ref where hash = $1`,
    selectRefsByHash: `select entity, "rowId", field, hash from karst_storage_ref where hash = $1`,
    selectRefsForRow: `select entity, "rowId", field, hash from karst_storage_ref where entity = $1 and "rowId" = $2`,
    detachRefsForRemovedField: `delete from karst_storage_ref where entity = $1 and field = $2 returning hash`,

    transitionPendingToAttached: `update karst_storage_object set state = 'attached', "orphanedAt" = null where hash = $1 and state = 'pending' and ${OBJECT_HAS_REF} returning hash`,
    transitionAttachedToOrphaned: `update karst_storage_object set state = 'orphaned', "orphanedAt" = ${instantOrNow("$2")} where hash = $1 and state = 'attached' and ${OBJECT_HAS_NO_REF} returning hash`,
    transitionOrphanedToAttached: `update karst_storage_object set state = 'attached', "orphanedAt" = null where hash = $1 and state = 'orphaned' and ${OBJECT_HAS_REF} returning hash`,

    selectPendingPastTtl: `select ${OBJECT_COLUMNS} from karst_storage_object where state = 'pending' and "createdAt" <= ${instant("$1")}`,
    selectOrphansPastGrace: `select ${OBJECT_COLUMNS} from karst_storage_object where state = 'orphaned' and "orphanedAt" is not null and "orphanedAt" <= ${instant("$1")}`,

    setLifecycleGuc: SETTING_WITHOUT_EFFECT,
    setRefDetachGuc: SETTING_WITHOUT_EFFECT,
    resetRefDetachGuc: SETTING_WITHOUT_EFFECT,
    deletePendingObjectPastTtl: `delete from karst_storage_object where hash = $1 and state = 'pending' and "createdAt" <= ${instant("$2")} returning hash`,
    deleteOrphanedObjectPastGrace: `delete from karst_storage_object where hash = $1 and state = 'orphaned' and "orphanedAt" is not null and "orphanedAt" <= ${instant("$2")} returning hash`,
    deleteBytes: `delete from karst_storage_bytes where hash = $1 and not exists (select 1 from karst_storage_object o where o.hash = karst_storage_bytes.hash)`,
    deleteRefsForHash: `delete from karst_storage_ref where hash = $1 and not exists (select 1 from karst_storage_object o where o.hash = karst_storage_ref.hash)`,

    advisoryHashLock: `select 1 as "locked" where $1 is not null`,
    // Both functions are registered by the connection (`sqlite-database.ts`). The second is NULL
    // unless this connection holds its write lock.
    advisoryHashLockProof: `select karst_write_transaction() is not null as "lockHeld", karst_backend_pid() as "backendPid", karst_write_transaction() as "transactionId" where $1 is not null`,
  }),
  reviveReadPrior: `select state as "previousState", "uploaderPrincipal" as "previousUploaderPrincipal" from karst_storage_object where ${REVIVABLE}`,
  provider: Object.freeze({
    put: `insert into karst_storage_bytes (hash, bytes) values ($1, $2) on conflict (hash) do nothing returning hash`,
    putExists: `select hash, length(bytes) as "sizeBytes" from karst_storage_bytes where hash = $1`,
    get: `select hash, bytes, length(bytes) as "sizeBytes" from karst_storage_bytes where hash = $1`,
    head: `select hash, length(bytes) as "sizeBytes" from karst_storage_bytes where hash = $1`,
    delete: `delete from karst_storage_bytes where hash = $1`,
    list: `select hash from karst_storage_bytes order by hash`,
  }),
  transactionEpoch: `select karst_backend_pid() as "backendPid", karst_write_transaction() as "transactionId"`,
  lockHeld: 1,
} satisfies StorageStatements);
