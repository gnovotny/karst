/**
 * `karst.storage_*` — blob ledger tables.
 * Platform-internal only: never added to `zero_app_pub`. Applied on every boot
 * to a database Karst created itself: `create … if not exists` builds the
 * full tables; delete-guard functions and triggers are re-created each time.
 * BEFORE DELETE requires lifecycle (or narrower detach) GUC.
 */

/** GUC the lifecycle path sets inside its delete txn. */
export const LIFECYCLE_GUC = "karst.storage_lifecycle";
/** Value that permits guarded deletes. */
export const LIFECYCLE_GUC_ALLOW = "1";
/** Narrow ordinary-ref-detach authority; never authorizes object/byte deletion. */
export const REF_DETACH_GUC = "karst.storage_ref_detach";
export const REF_DETACH_GUC_ALLOW = "1";

/** Fixed primary key of the singleton quota counter row. */
export const QUOTA_SINGLETON_ID = "singleton";

/**
 * Full boot DDL (schema-guarded creates + delete-guard triggers).
 * Idempotent: safe to re-apply on every host start.
 */
export const STORAGE_DDL = `
create schema if not exists karst;

-- ── storage_object — content-addressed ledger row ───────────────────────────
create table if not exists karst.storage_object (
  hash text primary key,
  "sizeBytes" bigint not null,
  "contentType" text not null,
  "uploaderPrincipal" text,
  "uploadGrantDigest" text,
  state text not null,
  "createdAt" timestamptz not null default now(),
  "orphanedAt" timestamptz,
  -- I5: constrain state to the typed domain
  constraint storage_object_state_ck check (state in ('pending', 'attached', 'orphaned'))
);

-- ── storage_bytes — PG-provider byte plane (provider-neutral ledger) ────────
create table if not exists karst.storage_bytes (
  hash text primary key,
  bytes bytea not null
);

-- ── storage_ref — refcount rows (entity, rowId, field) → hash ───────────────
create table if not exists karst.storage_ref (
  entity text not null,
  "rowId" text not null,
  field text not null,
  hash text not null,
  primary key (entity, "rowId", field, hash)
);

-- ── storage_quota — singleton counter (constant-time quota check) ───────────
-- I6: counters cannot go negative (cap-bypass prevention)
create table if not exists karst.storage_quota (
  id text primary key,
  "totalBytes" bigint not null default 0,
  "objectCount" bigint not null default 0,
  constraint storage_quota_singleton check (id = '${QUOTA_SINGLETON_ID}'),
  constraint storage_quota_total_bytes_nonneg_ck check ("totalBytes" >= 0),
  constraint storage_quota_object_count_nonneg_ck check ("objectCount" >= 0)
);
insert into karst.storage_quota (id, "totalBytes", "objectCount")
  values ('${QUOTA_SINGLETON_ID}', 0, 0)
  on conflict (id) do nothing;

-- Empty accounting key denotes the tenant bucket for principal-free uploads, never a user.
-- ── storage_pending — «A7» per-principal or tenant pending-byte counter ───────────────
create table if not exists karst.storage_pending (
  principal text primary key,
  "pendingBytes" bigint not null default 0,
  constraint storage_pending_bytes_nonneg_ck check ("pendingBytes" >= 0)
);

-- ── storage_grant_jti — one-time grant burn table ───────────────────────────
create table if not exists karst.storage_grant_jti (
  jti text primary key,
  "burnedAt" timestamptz not null default now()
);

-- ── «A5» lifecycle-only delete guard ────────────────────────────────────────
-- BEFORE DELETE refuses unless the session GUC is set by the lifecycle path.
create or replace function karst.storage_refuse_delete()
returns trigger
language plpgsql
as $fn$
begin
  if current_setting('${LIFECYCLE_GUC}', true) is distinct from '${LIFECYCLE_GUC_ALLOW}' then
    raise exception
      'storage delete refused: set %=% (lifecycle path only)',
      '${LIFECYCLE_GUC}',
      '${LIFECYCLE_GUC_ALLOW}'
      using errcode = '42501';
  end if;
  return old;
end;
$fn$;

-- Ordinary Task-7 detach is deliberately narrower than lifecycle deletion:
-- only storage_ref accepts the detach marker; object/byte triggers still
-- require karst.storage_lifecycle=1.
create or replace function karst.storage_refuse_ref_delete()
returns trigger
language plpgsql
as $fn$
begin
  if current_setting('${LIFECYCLE_GUC}', true) is distinct from '${LIFECYCLE_GUC_ALLOW}'
     and current_setting('${REF_DETACH_GUC}', true) is distinct from '${REF_DETACH_GUC_ALLOW}' then
    raise exception
      'storage ref delete refused: use lifecycle or detach coordinator'
      using errcode = '42501';
  end if;
  return old;
end;
$fn$;

drop trigger if exists storage_object_refuse_delete on karst.storage_object;
create trigger storage_object_refuse_delete
  before delete on karst.storage_object
  for each row execute function karst.storage_refuse_delete();

drop trigger if exists storage_bytes_refuse_delete on karst.storage_bytes;
create trigger storage_bytes_refuse_delete
  before delete on karst.storage_bytes
  for each row execute function karst.storage_refuse_delete();

drop trigger if exists storage_ref_refuse_delete on karst.storage_ref;
create trigger storage_ref_refuse_delete
  before delete on karst.storage_ref
  for each row execute function karst.storage_refuse_ref_delete();
`;
