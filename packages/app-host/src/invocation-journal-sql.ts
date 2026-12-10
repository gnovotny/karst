/**
 * Every statement the invocation journal runs, one set per engine. The sets differ only in the table
 * names and the variants below, and the port's provider selects one.
 */
export interface JournalStatements {
  readonly lockForOpen: string;
  readonly selectOpenAttempt: string;
  readonly bumpFence: string;
  readonly insertOpenAttempt: string;
  readonly markAttemptRolledBack: string;
  readonly lockForTransact: string;
  readonly selectAttemptStatus: string;
  readonly markAttemptCommitted: string;
  readonly recordCommittedResult: string;
  readonly lockForRollback: string;
  readonly selectCorrelation: string;
  readonly selectRecord: string;
  readonly lockForSettle: string;
  readonly publishSucceeded: string;
  readonly publishFailed: string;
  readonly claimCorrelation: string;
  readonly insertAccepted: string;
  readonly selectAccepted: string;
  /** A JSON column of a read row (`attempts`, `terminalFault`) as a value. */
  decodeJson(value: unknown): unknown;
}

interface JournalVariants {
  readonly journal: string;
  readonly attempts: string;
  /** What closes a select that locks its row, with the whitespace before it. */
  readonly rowLock: string;
  readonly attemptsColumn: string;
  readonly faultParameter: string;
  readonly decodeJson: (value: unknown) => unknown;
}

function journalStatements(variants: JournalVariants): JournalStatements {
  const { journal, attempts, rowLock, attemptsColumn, faultParameter, decodeJson } = variants;
  return Object.freeze({
    lockForOpen: `select "phase", "committedFence", "terminalKind"
       from ${journal}
      where "invocationId" = $1${rowLock}`,
    selectOpenAttempt: `select 1 from ${attempts}
      where "invocationId" = $1 and "status" = 'open' limit 1`,
    bumpFence: `update ${journal}
        set "maxFence" = "maxFence" + 1, "phase" = 'attempting'
      where "invocationId" = $1
        and "phase" in ('accepted', 'attempting')
        and "committedFence" is null
      returning "maxFence"`,
    insertOpenAttempt: `insert into ${attempts} ("invocationId", "fence", "status")
       values ($1, $2, 'open')`,
    markAttemptRolledBack: `update ${attempts}
        set "status" = 'rolled-back'
      where "invocationId" = $1 and "fence" = $2 and "status" = 'open'
      returning "fence"`,
    lockForTransact: `select "phase", "committedFence", "maxFence"
       from ${journal}
      where "invocationId" = $1${rowLock}`,
    selectAttemptStatus: `select "status" from ${attempts}
      where "invocationId" = $1 and "fence" = $2`,
    markAttemptCommitted: `update ${attempts}
        set "status" = 'committed'
      where "invocationId" = $1 and "fence" = $2 and "status" = 'open'
      returning "fence"`,
    recordCommittedResult: `update ${journal}
        set "committedFence" = $2, "encodedResult" = $3, "phase" = 'committed'
      where "invocationId" = $1
        and "committedFence" is null
        and "phase" = 'attempting'
      returning "invocationId"`,
    lockForRollback: `select "terminalKind" from ${journal}
      where "invocationId" = $1${rowLock}`,
    selectCorrelation: `select "invocationId", "callableId", "version", "encodedBinding", "encodedArgs",
  correlation_owner, correlation_user, correlation_request, "phase", "committedFence", "terminalKind"
  from ${journal} where correlation_digest = $1`,
    selectRecord: `
select j."callableId", j."version", j."encodedBinding", j."encodedArgs", j."phase",
       j."maxFence", j."committedFence", j."encodedResult",
       j."terminalKind", j."terminalEncodedResult", j."terminalFence", j."terminalFault",
       ${attemptsColumn} as attempts
  from ${journal} j
 where j."invocationId" = $1`,
    lockForSettle: `select "phase", "committedFence", "encodedResult", "maxFence", "terminalKind"
       from ${journal}
      where "invocationId" = $1${rowLock}`,
    publishSucceeded: `update ${journal}
          set "phase" = 'settled',
              "terminalKind" = 'succeeded',
              "terminalEncodedResult" = $2
        where "invocationId" = $1
          and "phase" <> 'settled'
          and "terminalKind" is null
        returning "invocationId"`,
    publishFailed: `update ${journal}
        set "phase" = 'settled',
            "terminalKind" = $4,
            "terminalFence" = $2,
            "terminalFault" = ${faultParameter}
      where "invocationId" = $1
        and "phase" <> 'settled'
        and "terminalKind" is null
        and "committedFence" is null
      returning "invocationId"`,
    claimCorrelation: `insert into ${journal}
             ("invocationId", "callableId", "version", "encodedBinding", "encodedArgs",
              "phase", "maxFence", correlation_digest, correlation_owner, correlation_user,
              correlation_request, "requester")
           values ($1, $2, $3, $4, $5, 'accepted', 0, $6, $7, $8, $9, $10)
           on conflict do nothing returning "invocationId"`,
    insertAccepted: `insert into ${journal}
             ("invocationId", "callableId", "version", "encodedBinding",
              "encodedArgs", "phase", "maxFence", "requester")
           values ($1, $2, $3, $4, $5, 'accepted', 0, $6)
           on conflict ("invocationId") do nothing
           returning "invocationId"`,
    selectAccepted: `select "callableId", "version", "encodedBinding", "encodedArgs"
             from ${journal}
            where "invocationId" = $1`,
    decodeJson,
  });
}

/** Both Postgres drivers decode `json` and `jsonb` columns themselves. */
export const PG_JOURNAL_SQL = journalStatements({
  journal: "karst.invocation_journal",
  attempts: "karst.invocation_attempts",
  rowLock: `
        for update`,
  attemptsColumn: `coalesce(
         (select json_agg(json_build_object('fence', a."fence", 'status', a."status")
                          order by a."fence")
            from karst.invocation_attempts a
           where a."invocationId" = j."invocationId"),
         '[]'::json
       )`,
  faultParameter: "$3::jsonb",
  decodeJson: (value) => value,
});

/**
 * Every writer holds `BEGIN IMMEDIATE`, which excludes every other writer, so no select locks a row.
 * JSON columns are text, and an aggregate over no rows is already `[]`.
 */
export const SQLITE_JOURNAL_SQL = journalStatements({
  journal: "karst_invocation_journal",
  attempts: "karst_invocation_attempts",
  rowLock: "",
  attemptsColumn: `(select json_group_array(json_object('fence', a."fence", 'status', a."status")
                          order by a."fence")
            from karst_invocation_attempts a
           where a."invocationId" = j."invocationId")`,
  faultParameter: "$3",
  decodeJson: (value) => (typeof value === "string" ? JSON.parse(value) : value),
});
