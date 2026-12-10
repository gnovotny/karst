/**
 * Write set: mutating ops a mutator body enqueues, executed later in ONE
 * Postgres transaction by the [write] stage (the write executor). Fail-fast
 * `validate` at enqueue (the shape-validation codes); rejected enqueue leaves the set unchanged.
 * Stored values are the normalized validator output.
 */
import { validate, writeValueRepair } from "@karst/db/shape";
import type { ShapeDiagnosticCode, WriteOp } from "@karst/db/shape";
import type { EntityStatement } from "@karst/nf-core";

/** One enqueued mutating op. `targetId` is the minted id for an `insert` (optimism
 *  identity, `mintRowId`) and the target row id for `update`/`delete`. */
export interface WriteOpSpec {
  readonly entity: string;
  readonly op: WriteOp;
  readonly values: Record<string, unknown>;
  readonly targetId?: string;
  /**
   * An `update`'s or `delete`'s logical `where`, rendered by the host into the statement that
   * writes the row.
   */
  readonly guard?: Readonly<Record<string, unknown>>;
  /** An `update`'s `$inc` per number field, apart from `values`: the host computes the result. */
  readonly increments?: Readonly<Record<string, number>>;
  /** The columns the statement returns beside the id; every column when absent. */
  readonly returning?: readonly string[];
}

/**
 * A shape-validation reject raised at enqueue. Error (stack kept for coded diagnostics) AND
 * diagnostic-shaped ({code, fault, message, field}) — the same object the
 * diagnostics contract carries back to the client. `code` is always a shape code
 * from `@karst/db/shape`.
 */
class ShapeRejectError extends Error {
  readonly code: ShapeDiagnosticCode;
  readonly fault: "user" | "system";
  readonly field?: string;
  readonly repair?: ReturnType<typeof writeValueRepair>;

  constructor(
    code: ShapeDiagnosticCode,
    fault: "user" | "system",
    message: string,
    field?: string,
    repair?: ReturnType<typeof writeValueRepair>,
  ) {
    super(message);
    this.name = "ShapeRejectError";
    this.code = code;
    this.fault = fault;
    if (field !== undefined) this.field = field;
    if (repair !== undefined) this.repair = repair;
  }
}

export class WriteSet {
  readonly #entities: ReadonlyMap<string, EntityStatement>;
  readonly #ops: WriteOpSpec[] = [];

  /**
   * @param entities the artifact's entity map, keyed by canonical entity name
   *   (`EntityStatement.name`) — the same key `WriteOpSpec.entity` carries.
   */
  constructor(entities: ReadonlyMap<string, EntityStatement>) {
    this.#entities = entities;
  }

  /** The enqueued ops, in body-execution order. Read-only view. */
  get ops(): readonly WriteOpSpec[] {
    return this.#ops;
  }

  /**
   * Validate `op` against the live entity declaration and, only if it passes,
   * enqueue it with the NORMALIZED row. An invalid write throws a
   * {@link ShapeRejectError} (a shape-validation code) and leaves the set unchanged.
   */
  add(op: WriteOpSpec): void {
    const entity = this.#entities.get(op.entity);
    if (entity === undefined) {
      // INVARIANT, not a diagnostic: unreachable through the ctx surface
      // (server-ctx only enqueues declared entities). A caller that hand-builds a
      // spec for an unknown entity is a host-side misconfiguration — a plain
      // uncoded Error, never a shape-validation code (diagnostics.md owns that code space;
      // KST_UNKNOWN_FIELD means "unknown field", fault user — review-gated fix).
      throw new Error(
        `WriteSet invariant violated: no entity declaration for "${op.entity}" — the ctx surface only enqueues declared entities`,
      );
    }
    const result = validate(entity, op.op, op.values);
    if (!result.ok) {
      const first = result.diagnostics[0]!;
      throw new ShapeRejectError(
        first.code,
        first.fault,
        result.diagnostics.map((d) => d.message).join("; "),
        first.field,
        writeValueRepair(entity.name, first),
      );
    }
    this.#ops.push({ ...op, values: result.row });
  }
}
