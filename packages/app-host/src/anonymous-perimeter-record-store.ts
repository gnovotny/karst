import type {
  AnonymousPerimeterRecord,
  AnonymousPerimeterRecordSink,
} from "./local-anonymous-perimeter.js";

/**
 * Durable append-only storage for the anonymous perimeter's own record grammar.
 *
 * This table deliberately does not reuse `karst.request_records`: an
 * anonymous refusal may precede a served-request frame and therefore have no
 * truthful version, meters, outcome, or args hash.
 */
const ANONYMOUS_PERIMETER_DDL = `
create table if not exists karst.anonymous_perimeter_records (
  "sequence" bigserial primary key,
  "requestId" text not null,
  "tenantId" text not null,
  "route" text not null,
  "v" text,
  "cause" jsonb,
  "context" jsonb,
  constraint "anonymous_perimeter_records_one_payload"
    check (num_nonnulls("cause", "context") = 1),
  constraint "anonymous_perimeter_context_has_version"
    check ("context" is null or "v" is not null)
);

create index if not exists "anonymous_perimeter_records_tenant_request"
  on karst.anonymous_perimeter_records ("tenantId", "requestId");
`;

export interface AnonymousPerimeterRecordPool {
  query(text: string, values?: readonly unknown[]): Promise<unknown>;
}

// PostgreSQL's canonical pg_get_constraintdef output, measured by creating the
// DDL above and reading it back. Comparing the round-tripped definitions makes
// a correctly named but vacuous CHECK fail closed without depending on source
// formatting that PostgreSQL normalizes away.
const REQUIRED_CHECK_CONSTRAINTS = Object.freeze({
  anonymous_perimeter_records_one_payload: "CHECK ((num_nonnulls(cause, context) = 1))",
  anonymous_perimeter_context_has_version: "CHECK (((context IS NULL) OR (v IS NOT NULL)))",
} as const);

const VERIFY_ANONYMOUS_PERIMETER_CONSTRAINTS = `
select conname as "constraintName",
       pg_get_constraintdef(oid) as "constraintDefinition"
  from pg_constraint
 where conrelid = 'karst.anonymous_perimeter_records'::regclass
   and contype = 'c'
   and conname = any($1::text[])
`;

const INSERT_ANONYMOUS_PERIMETER_RECORD = `
insert into karst.anonymous_perimeter_records
  ("requestId", "tenantId", "route", "v", "cause", "context")
values ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
`;

/** PostgreSQL adapter that preserves the anonymous record grammar exactly. */
export class PgAnonymousPerimeterRecordStore {
  readonly #pool: AnonymousPerimeterRecordPool;

  constructor(pool: AnonymousPerimeterRecordPool) {
    this.#pool = pool;
  }

  async append(record: AnonymousPerimeterRecord): Promise<void> {
    await this.#pool.query(INSERT_ANONYMOUS_PERIMETER_RECORD, [
      record.requestId,
      record.tenantId,
      record.route,
      record.v ?? null,
      "cause" in record ? JSON.stringify(record.cause) : null,
      "context" in record ? JSON.stringify(record.context) : null,
    ]);
  }

  sink(): AnonymousPerimeterRecordSink {
    return (record) => this.append(record);
  }
}

/** Apply the enabled posture's idempotent boot DDL. */
export async function applyAnonymousPerimeterDdl(
  pool: AnonymousPerimeterRecordPool,
): Promise<void> {
  try {
    await pool.query(ANONYMOUS_PERIMETER_DDL);
    const result = await pool.query(VERIFY_ANONYMOUS_PERIMETER_CONSTRAINTS, [
      Object.keys(REQUIRED_CHECK_CONSTRAINTS),
    ]);
    const rows =
      typeof result === "object" &&
      result !== null &&
      "rows" in result &&
      Array.isArray(result.rows)
        ? result.rows
        : [];
    const installed = new Map(
      rows.flatMap((row) =>
        typeof row === "object" &&
        row !== null &&
        "constraintName" in row &&
        typeof row.constraintName === "string" &&
        "constraintDefinition" in row &&
        typeof row.constraintDefinition === "string"
          ? [[row.constraintName, row.constraintDefinition] as const]
          : [],
      ),
    );
    if (
      Object.entries(REQUIRED_CHECK_CONSTRAINTS).some(
        ([constraint, expectedDefinition]) => installed.get(constraint) !== expectedDefinition,
      )
    ) {
      throw new Error("anonymous perimeter record constraints are absent or invalid");
    }
  } catch {
    throw Object.assign(new Error("anonymous perimeter refusal record sink failed"), {
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
      fault: "system" as const,
      repair: {
        id: "report-system-fault" as const,
        params: {
          phase: "route-separation" as const,
          reason: "record-sink-failed" as const,
        },
      },
    });
  }
}
