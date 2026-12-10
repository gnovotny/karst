// Pure boot DDL shared by the host and the browser PGlite frame server.
export const INVOCATION_JOURNAL_DDL = `
-- ── invocation_journal — one row per host-minted InvocationId ────────────────
create table if not exists karst.invocation_journal (
  "invocationId"          text primary key,
  "callableId"            text not null,
  "version"               text not null,
  "encodedBinding"        text not null,
  "encodedArgs"           text not null,
  correlation_digest      text,
  correlation_owner       text,
  correlation_user        text,
  correlation_request     text,
  "phase"                 text not null,
  "maxFence"              integer not null default 0,
  "committedFence"        integer,
  "encodedResult"         text,
  "terminalKind"          text,
  "terminalEncodedResult" text,
  "terminalFence"         integer,
  "terminalFault"         jsonb,
  "requester"             text not null check ("requester" in ('agent', 'person')),
  "createdAt"             timestamptz not null default now()
);

-- I1: the closed phase vocabulary (text + CHECK; never a PG enum)
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_journal_phase_ck'
       and conrelid = 'karst.invocation_journal'::regclass
  ) then
    alter table karst.invocation_journal add constraint invocation_journal_phase_ck
      check ("phase" in ('accepted', 'attempting', 'committed', 'settled'));
  end if;
end
$karst$;

-- I2: fences are non-negative counts
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_journal_max_fence_ck'
       and conrelid = 'karst.invocation_journal'::regclass
  ) then
    alter table karst.invocation_journal add constraint invocation_journal_max_fence_ck
      check ("maxFence" >= 0);
  end if;
end
$karst$;

-- I3: a commit names a fence that was actually allocated
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_journal_committed_fence_ck'
       and conrelid = 'karst.invocation_journal'::regclass
  ) then
    alter table karst.invocation_journal add constraint invocation_journal_committed_fence_ck
      check ("committedFence" is null or ("committedFence" >= 1 and "committedFence" <= "maxFence"));
  end if;
end
$karst$;

-- I4: committed BYTES may go missing (the mandatory corruption seam nulls them);
-- committed bytes without a commit may not. Direction matters: this is exactly
-- why "encodedResult" is NULLABLE.
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_journal_result_requires_commit_ck'
       and conrelid = 'karst.invocation_journal'::regclass
  ) then
    alter table karst.invocation_journal add constraint invocation_journal_result_requires_commit_ck
      check ("encodedResult" is null or "committedFence" is not null);
  end if;
end
$karst$;

-- I5: the terminal is one of six shapes (absent / succeeded / failed / rejected /
-- kept-writes / outcome-unknown). Rebuilt when the predicate grows: a same-name CHECK that already exists is
-- kept silently (HRD-095). Drop+add is the only way to admit rejected.
do $karst$
begin
  alter table karst.invocation_journal
    drop constraint if exists invocation_journal_terminal_shape_ck;
  alter table karst.invocation_journal add constraint invocation_journal_terminal_shape_ck
    check (
      ("terminalKind" is null
         and "terminalEncodedResult" is null
         and "terminalFence" is null
         and "terminalFault" is null)
      or ("terminalKind" = 'succeeded'
         and "terminalEncodedResult" is not null
         and "terminalFence" is null
         and "terminalFault" is null)
      or ("terminalKind" = 'failed'
         and "terminalEncodedResult" is null
         and "terminalFence" is not null
         and "terminalFault" is not null)
      or ("terminalKind" in ('rejected', 'kept-writes', 'outcome-unknown')
         and "terminalEncodedResult" is null
         and "terminalFence" is not null
         and "terminalFault" is not null)
    );
end
$karst$;

-- I6: terminal present IFF settled (packages/server-operation/src/execution.ts:469-470)
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_journal_settled_ck'
       and conrelid = 'karst.invocation_journal'::regclass
  ) then
    alter table karst.invocation_journal add constraint invocation_journal_settled_ck
      check (("phase" = 'settled') = ("terminalKind" is not null));
  end if;
end
$karst$;

-- I7: a committed invocation can only publish its success
-- (packages/server-operation/src/execution.ts:440)
do $karst$
begin
  alter table karst.invocation_journal
    drop constraint if exists invocation_journal_failed_not_committed_ck;
  alter table karst.invocation_journal add constraint invocation_journal_failed_not_committed_ck
    check (
      "terminalKind" is null
      or "terminalKind" = 'succeeded'
      or "committedFence" is null
    );
end
$karst$;

-- I8: a failed terminal names the CURRENT fence, never a stale one
-- (packages/server-operation/src/execution.ts:439)
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_journal_terminal_fence_ck'
       and conrelid = 'karst.invocation_journal'::regclass
  ) then
    alter table karst.invocation_journal add constraint invocation_journal_terminal_fence_ck
      check ("terminalFence" is null or "terminalFence" = "maxFence");
  end if;
end
$karst$;

-- ── invocation_attempts — the dense, 1-based fence ledger ────────────────────
create table if not exists karst.invocation_attempts (
  "invocationId" text not null references karst.invocation_journal ("invocationId"),
  "fence"        integer not null,
  "status"       text not null,
  "createdAt"    timestamptz not null default now(),
  primary key ("invocationId", "fence")
);

-- I9: the closed attempt-status vocabulary
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_attempts_status_ck'
       and conrelid = 'karst.invocation_attempts'::regclass
  ) then
    alter table karst.invocation_attempts add constraint invocation_attempts_status_ck
      check ("status" in ('open', 'rolled-back', 'committed'));
  end if;
end
$karst$;

-- I10: fences are 1-based
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_attempts_fence_ck'
       and conrelid = 'karst.invocation_attempts'::regclass
  ) then
    alter table karst.invocation_attempts add constraint invocation_attempts_fence_ck
      check ("fence" >= 1);
  end if;
end
$karst$;

-- I11: AT MOST ONE OPEN ATTEMPT per invocation — the structural backing for
-- 'attempt-already-open' (packages/server-operation/src/memory-journal.ts:381-382).
-- The guard in openAttempt is checked under the row lock as well; the index is
-- what makes the invariant true for a writer that did not take that path.
create unique index if not exists invocation_attempts_one_open
  on karst.invocation_attempts ("invocationId")
  where "status" = 'open';

-- I12: AT MOST ONE COMMITTED ATTEMPT per invocation
-- (packages/server-operation/src/execution.ts:400-410 rejects any other count).
create unique index if not exists invocation_attempts_one_committed
  on karst.invocation_attempts ("invocationId")
  where "status" = 'committed';

create unique index if not exists invocation_journal_correlation_digest_unique
  on karst.invocation_journal (correlation_digest)
  where correlation_digest is not null;
do $karst$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invocation_journal_correlation_complete_ck'
       and conrelid = 'karst.invocation_journal'::regclass
  ) then
    alter table karst.invocation_journal add constraint invocation_journal_correlation_complete_ck
      check ((correlation_digest is null and correlation_owner is null and correlation_request is null)
          or (correlation_digest is not null and correlation_owner is not null and correlation_request is not null));
  end if;
end
$karst$;
`;

/**
 * The same tables on SQLite, in a file with no schema: the `karst_` prefix is reserved instead.
 * Every constraint is declared with its table, because SQLite has no `add constraint`, and no column
 * is converged, because no older table exists. `terminalFault` holds JSON text.
 */
export const SQLITE_INVOCATION_JOURNAL_DDL = `
create table if not exists karst_invocation_journal (
  "invocationId"          text primary key not null,
  "callableId"            text not null,
  "version"               text not null,
  "encodedBinding"        text not null,
  "encodedArgs"           text not null,
  correlation_digest      text,
  correlation_owner       text,
  correlation_user        text,
  correlation_request     text,
  "phase"                 text not null,
  "maxFence"              integer not null default 0,
  "committedFence"        integer,
  "encodedResult"         text,
  "terminalKind"          text,
  "terminalEncodedResult" text,
  "terminalFence"         integer,
  "terminalFault"         text,
  "requester"             text not null,
  "createdAt"             text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint invocation_journal_requester_ck check ("requester" in ('agent', 'person')),
  constraint invocation_journal_phase_ck
    check ("phase" in ('accepted', 'attempting', 'committed', 'settled')),
  constraint invocation_journal_max_fence_ck check ("maxFence" >= 0),
  constraint invocation_journal_committed_fence_ck
    check ("committedFence" is null or ("committedFence" >= 1 and "committedFence" <= "maxFence")),
  constraint invocation_journal_result_requires_commit_ck
    check ("encodedResult" is null or "committedFence" is not null),
  constraint invocation_journal_terminal_shape_ck check (
    ("terminalKind" is null
       and "terminalEncodedResult" is null
       and "terminalFence" is null
       and "terminalFault" is null)
    or ("terminalKind" = 'succeeded'
       and "terminalEncodedResult" is not null
       and "terminalFence" is null
       and "terminalFault" is null)
    or ("terminalKind" = 'failed'
       and "terminalEncodedResult" is null
       and "terminalFence" is not null
       and "terminalFault" is not null)
    or ("terminalKind" in ('rejected', 'kept-writes', 'outcome-unknown')
       and "terminalEncodedResult" is null
       and "terminalFence" is not null
       and "terminalFault" is not null)
  ),
  constraint invocation_journal_settled_ck
    check (("phase" = 'settled') = ("terminalKind" is not null)),
  constraint invocation_journal_failed_not_committed_ck check (
    "terminalKind" is null
    or "terminalKind" = 'succeeded'
    or "committedFence" is null
  ),
  constraint invocation_journal_terminal_fence_ck
    check ("terminalFence" is null or "terminalFence" = "maxFence"),
  constraint invocation_journal_correlation_complete_ck check (
    (correlation_digest is null and correlation_owner is null and correlation_request is null)
    or (correlation_digest is not null and correlation_owner is not null
        and correlation_request is not null)
  )
) strict;
create table if not exists karst_invocation_attempts (
  "invocationId" text not null references karst_invocation_journal ("invocationId"),
  "fence"        integer not null,
  "status"       text not null,
  "createdAt"    text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key ("invocationId", "fence"),
  constraint invocation_attempts_status_ck
    check ("status" in ('open', 'rolled-back', 'committed')),
  constraint invocation_attempts_fence_ck check ("fence" >= 1)
) strict;
create unique index if not exists karst_invocation_attempts_one_open
  on karst_invocation_attempts ("invocationId")
  where "status" = 'open';
create unique index if not exists karst_invocation_attempts_one_committed
  on karst_invocation_attempts ("invocationId")
  where "status" = 'committed';
create unique index if not exists karst_invocation_journal_correlation_digest_unique
  on karst_invocation_journal (correlation_digest)
  where correlation_digest is not null;
`;
