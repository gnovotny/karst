/**
 * Write-drain types shared by the serve runner and the host, and the
 * runner's trusted {@link WriteReject}. Rows are written by the application
 * write stage (`application-write-stage.ts`).
 */
import type { EntityStatement } from "@karst/nf-core";

import type { AttachedProjectChangeJournal } from "./physical-database.js";

/** The minimal SQL client shape. */
export interface PgClient {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/**
 * A stable-coded write rejection. Thrown out of the write stage
 * when a write cannot commit; the transaction has already rolled back, so no app
 * row and no record exist. The caller maps `code` onto the request record's
 * `outcome` (`{ rejected }` for a user fault, `{ aborted }` for a system fault)
 * and appends THAT record outside the (now-gone) data transaction.
 */
/**
 * Optional machine-stable reason on a {@link WriteReject}. Codes stay `KST_` names;
 * wording is unstable. Host recovery branches on `reason`, never on message
 * prose (diagnostics contract: codes stable, wording not).
 */
export type WriteRejectReason = "blob-inventory-mismatch";

/** @internal Exact details carried only by a WriteReject constructed by this module. */
export interface TrustedWriteReject {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: WriteReject["repair"];
}

const TRUSTED_WRITE_REJECTS = new WeakMap<object, TrustedWriteReject>();

export class WriteReject extends Error {
  /**
   * Present on registered storage attach refusals (e.g. KST_STORAGE_OBJECT_MISSING missing-object)
   * that carry typed repair metadata.
   */
  declare readonly repair?: {
    readonly id: string;
    readonly params?: Readonly<Record<string, string | number | boolean>>;
  };

  constructor(
    readonly code: string,
    readonly fault: "user" | "system",
    message: string,
    readonly reason?: WriteRejectReason,
    repair?: {
      readonly id: string;
      readonly params?: Readonly<Record<string, string | number | boolean>>;
    },
  ) {
    super(message);
    this.name = "WriteReject";
    if (repair !== undefined) this.repair = repair;
    TRUSTED_WRITE_REJECTS.set(
      this,
      Object.freeze({
        code,
        fault,
        message,
        ...(repair === undefined ? {} : { repair }),
      }),
    );
  }
}

/** Package-private provenance accessor; structural coded lookalikes are never trusted. */
export function readTrustedWriteReject(value: unknown): TrustedWriteReject | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return TRUSTED_WRITE_REJECTS.get(value);
}

/** Options for one `WriteDrain` call (`serve-runner.ts`) — the SET-wide transaction
 *  body. `afterWriteBeforeRecord` applies to every op in the set. */
export interface ApplyOpsOptions {
  readonly entities?: readonly EntityStatement[];
  readonly afterWriteBeforeRecord?: () => void | Promise<void>;
  /** Same-callback journal attachment for the retained shape writer. */
  readonly changeJournal?: AttachedProjectChangeJournal;
}
