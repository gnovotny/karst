import type { EntityStatement } from "@karst/nf-core";

import { mintRowId } from "./mint.js";
import { validate, type ShapeDiagnostic } from "./validate.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InsertPreparationContext {
  readonly entity: EntityStatement;
}

export type InsertPreparationResult =
  | {
      readonly ok: true;
      readonly row: Readonly<Record<string, unknown>>;
      readonly allocationOrdinal?: number;
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly ShapeDiagnostic[];
    };

function diagnostic(
  code: ShapeDiagnostic["code"],
  fault: ShapeDiagnostic["fault"],
  message: string,
  field?: string,
): ShapeDiagnostic {
  return Object.freeze({ code, fault, message, ...(field === undefined ? {} : { field }) });
}

/**
 * Prepare one native Drizzle insert before `.values(...)` generates SQL.
 *
 * The host and worker call this pure function independently. An omitted id
 * consumes the caller-supplied allocation ordinal; an explicit id consumes no
 * ordinal.
 */
export function prepareInsertRow(input: {
  readonly context: InsertPreparationContext;
  readonly mutationId: string;
  readonly raw: Readonly<Record<string, unknown>>;
  readonly allocationOrdinal?: number;
}): InsertPreparationResult {
  const { context, mutationId, raw, allocationOrdinal } = input;
  if (typeof mutationId !== "string" || mutationId.length === 0) {
    return Object.freeze({
      ok: false,
      diagnostics: Object.freeze([
        diagnostic(
          "KST_DATABASE_EXECUTION_FAILED",
          "system",
          "shape insert preparation context is invalid",
        ),
      ]),
    });
  }

  const hasExplicitId = Object.prototype.hasOwnProperty.call(raw, "id");
  const id = hasExplicitId ? raw.id : undefined;
  if (hasExplicitId && (typeof id !== "string" || !UUID_RE.test(id))) {
    return Object.freeze({
      ok: false,
      diagnostics: Object.freeze([
        diagnostic("KST_FIELD_TYPE_MISMATCH", "user", 'field "id" expects a uuid', "id"),
      ]),
    });
  }
  if (
    hasExplicitId
      ? allocationOrdinal !== undefined
      : !Number.isSafeInteger(allocationOrdinal) || allocationOrdinal! < 0
  ) {
    return Object.freeze({
      ok: false,
      diagnostics: Object.freeze([
        diagnostic(
          "KST_DATABASE_EXECUTION_FAILED",
          "system",
          "shape insert allocation ordinal is invalid",
        ),
      ]),
    });
  }

  const declared = Object.freeze(
    Object.fromEntries(Object.entries(raw).filter(([name]) => name !== "id")),
  );
  const validated = validate(context.entity, "insert", declared);
  if (!validated.ok) return validated;

  const preparedId = hasExplicitId ? (id as string) : mintRowId(mutationId, allocationOrdinal!);
  return Object.freeze({
    ok: true,
    row: Object.freeze({ ...validated.row, id: preparedId }),
    ...(hasExplicitId ? {} : { allocationOrdinal }),
  });
}
