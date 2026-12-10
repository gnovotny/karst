import type { EntityStatement } from "@karst/nf-core";

/** The one PostgreSQL storage type emitted for a declaration-level blob field. */
export const BLOB_PG_TYPE = "jsonb";

/** The declaration's blob fields, sorted: the guard and writer permit inventory. */
export function declaredBlobFields(entity: EntityStatement): readonly string[] {
  return Object.freeze(
    Object.keys(entity.fields)
      .filter((field) => entity.fields[field]?.type.kind === "blob")
      .sort(),
  );
}

const quote = (id: string): string => `"${id.replace(/"/g, '""')}"`;
const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** Stable FNV-1a suffix; identifiers stay short and distinct across long table names. */
const guardSuffix = (entity: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < entity.length; i++) {
    hash ^= entity.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};

/** Per-entity ordinary-DML guard function name (`__karst_blob_guard_<fnv1a>`). */
export function blobGuardFunctionName(entity: string): string {
  return `__karst_blob_guard_${guardSuffix(entity)}`;
}

/** Fixed trigger names installed by {@link emitBlobGuardDdl} on an app table. */
export const BLOB_GUARD_TRIGGER_NAMES = Object.freeze([
  "karst_blob_insert_delete_guard",
  "karst_blob_insert_change_guard",
  "karst_blob_update_path_guard",
  "karst_blob_update_change_guard",
  "karst_blob_truncate_guard",
] as const);

/** Structured P0001 constraint identity for stale blob-permit inventory. */
export const BLOB_GUARD_INVENTORY_MISMATCH_CONSTRAINT = "karst_blob_permit_inventory_mismatch";

const triggerDrops = (table: string): string =>
  BLOB_GUARD_TRIGGER_NAMES.map(
    (name) => `drop trigger if exists ${quote(name)} on public.${quote(table)};`,
  ).join("\n");

/**
 * Emit the per-table ordinary-DML guard over the declared blob columns.
 *
 * **Package-internal.** Production install authority belongs to the host's
 * named physical database facet (`convergeBlobGuards`, under the entity lock).
 * A retained blob column is outside the guard: no writer touches it, and its
 * storage refs stay attached until column cleanup releases them. Consumers MUST
 * NOT re-export this as a public install path.
 *
 * Threat model, exactly: on guarded tables this stops accidental ordinary,
 * non-privileged DML, like the existing karst.storage_* triggers. It is NOT
 * privilege-secure: `session_replication_role = replica` disables user triggers;
 * any role that can call `set_config` and issue DML can forge the permit GUC;
 * row triggers do not cover DROP COLUMN or trigger-disabling; and a missing
 * guard install is as total a bypass as dropping the trigger. An installed
 * guard whose field inventory is narrower than the table's declared blob
 * columns is the same partial bypass while still looking "guarded" to a
 * trigger-existence check.
 * TRUNCATE is separately refused below. Hostile SQL needs privilege separation
 * (for example a SECURITY DEFINER writer), which is explicitly out of V1 scope.
 * Controlled shape DDL remains the authority for DROP COLUMN; there is
 * deliberately no global sql_drop event trigger.
 */
export function emitBlobGuardDdl(entity: string, physicalBlobFields: readonly string[]): string {
  const table = entity.toLowerCase();
  const fn = blobGuardFunctionName(entity);
  const fields = [...new Set(physicalBlobFields)].sort();
  if (fields.length === 0) {
    return `${triggerDrops(table)}\ndrop function if exists public.${quote(fn)}();`;
  }

  const newNonNull = fields.map((field) => `NEW.${quote(field)} is not null`).join(" or ");
  const oldNonNull = fields.map((field) => `OLD.${quote(field)} is not null`).join(" or ");
  const changed = fields
    .map((field) => `OLD.${quote(field)} is distinct from NEW.${quote(field)}`)
    .join(" or ");
  const identityChanged = `OLD.${quote("id")} is distinct from NEW.${quote("id")}`;
  const updateColumns = ["id", ...fields].map(quote).join(", ");
  const expectedFields = JSON.stringify(fields);
  const nullRefs = JSON.stringify(Object.fromEntries(fields.map((field) => [field, null])));
  const refsFor = (row: "OLD" | "NEW"): string =>
    `jsonb_object(array[${fields.map(literal).join(", ")}]::text[], array[${fields
      .map((field) => `${row}.${quote(field)}->>'ref'`)
      .join(", ")}]::text[])`;

  return `create or replace function public.${quote(fn)}() returns trigger
language plpgsql as $karst_blob_guard$
declare
  permit jsonb;
  row_id text;
  old_blob_refs jsonb;
  new_blob_refs jsonb;
  needs_permit boolean := false;
  permit_names_row boolean := false;
begin
  if TG_OP = 'TRUNCATE' then
    raise exception using
      errcode = 'P0001',
      message = 'KST_BLOB_COLUMN_WRITE_REFUSED: TRUNCATE of blob-bearing table ${entity} is refused in V1';
  elsif TG_OP = 'INSERT' then
    needs_permit := ${newNonNull};
    row_id := NEW."id"::text;
    old_blob_refs := ${literal(nullRefs)}::jsonb;
    new_blob_refs := ${refsFor("NEW")};
  elsif TG_OP = 'DELETE' then
    needs_permit := ${oldNonNull};
    row_id := OLD."id"::text;
    old_blob_refs := ${refsFor("OLD")};
    new_blob_refs := ${literal(nullRefs)}::jsonb;
  elsif TG_OP = 'UPDATE' then
    needs_permit := case when TG_WHEN = 'BEFORE' then true else (${identityChanged} or ${changed}) end;
    row_id := NEW."id"::text;
    old_blob_refs := ${refsFor("OLD")};
    new_blob_refs := ${refsFor("NEW")};
  end if;

  begin
    permit := nullif(current_setting('karst.storage_blob_write', true), '')::jsonb;
  exception when others then
    permit := null;
  end;
  permit_names_row := permit is not null
    and permit->>'entity' is not distinct from ${literal(entity)}
    and permit->>'rowId' is not distinct from row_id;

  -- BEFORE guards reject unpermitted blob-touching DML. AFTER guards must also
  -- validate an outstanding permit for this row even when another BEFORE
  -- trigger cleared/reset the planned value and made the final tuple look
  -- unchanged; otherwise the app row and storage_ref ledger can diverge.
  if needs_permit or (TG_WHEN = 'AFTER' and permit_names_row) then
    if permit is not null
      and permit->'physicalBlobFields' is distinct from ${literal(expectedFields)}::jsonb
    then
      raise exception using
        errcode = 'P0001',
        constraint = '${BLOB_GUARD_INVENTORY_MISMATCH_CONSTRAINT}',
        message = 'KST_DATABASE_EXECUTION_FAILED: blob writer permit inventory disagrees with the installed physical inventory';
    elsif permit is null
      or permit->>'entity' is distinct from ${literal(entity)}
      or permit->>'rowId' is distinct from row_id
      or permit->'expectedOldBlobRefs' is distinct from old_blob_refs
      or permit->'expectedNewBlobRefs' is distinct from new_blob_refs
    then
      raise exception using
        errcode = 'P0001',
        message = 'KST_BLOB_COLUMN_WRITE_REFUSED: blob app-column DML requires operation-scoped storage-refcount authority';
    end if;
  end if;

  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end
$karst_blob_guard$;
${triggerDrops(table)}
create trigger ${quote("karst_blob_insert_delete_guard")}
before insert or delete on public.${quote(table)}
for each row execute function public.${quote(fn)}();
create trigger ${quote("karst_blob_insert_change_guard")}
after insert on public.${quote(table)}
for each row execute function public.${quote(fn)}();
create trigger ${quote("karst_blob_update_path_guard")}
before update of ${updateColumns} on public.${quote(table)}
for each row execute function public.${quote(fn)}();
create trigger ${quote("karst_blob_update_change_guard")}
after update on public.${quote(table)}
for each row execute function public.${quote(fn)}();
create trigger ${quote("karst_blob_truncate_guard")}
before truncate on public.${quote(table)}
for each statement execute function public.${quote(fn)}();`;
}

export type BlobRefValues = Readonly<Record<string, string | null>>;
