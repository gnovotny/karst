/**
 * Whether retrying the byte-identical accepted candidate can change a
 * shape-plan refusal's outcome.
 */
export const ShapePlanCandidateDisposition = Object.freeze({
  Transient: "transient" as const,
  Permanent: "permanent" as const,
});

export type ShapePlanCandidateDisposition =
  (typeof ShapePlanCandidateDisposition)[keyof typeof ShapePlanCandidateDisposition];

export type DispositionedShapePlanCode =
  | "KST_DATABASE_EXECUTION_FAILED"
  | "KST_EXISTING_ROWS_VIOLATE_SHAPE"
  | "KST_SHAPE_RENAMES_INVALID"
  | "KST_FIELD_TYPE_CHANGE_UNSUPPORTED"
  | "KST_DATABASE_IDENTIFIER_INVALID"
  | "KST_RETAINED_FIELD_COLLISION"
  | "KST_ENTITY_NAME_CASE_CHANGE"
  | "KST_SHAPE_ROW_RULE_INVALID"
  | "KST_RENAME_ANSWERS_INVALID";

/**
 * The single per-code policy table. Each entry answers one question: can the
 * byte-identical candidate succeed after changing only data, sidecar state, or
 * environment?
 */
const SHAPE_PLAN_CANDIDATE_DISPOSITIONS = Object.freeze({
  KST_DATABASE_EXECUTION_FAILED: ShapePlanCandidateDisposition.Transient,
  KST_EXISTING_ROWS_VIOLATE_SHAPE: ShapePlanCandidateDisposition.Transient,
  KST_SHAPE_RENAMES_INVALID: ShapePlanCandidateDisposition.Transient,
  KST_FIELD_TYPE_CHANGE_UNSUPPORTED: ShapePlanCandidateDisposition.Permanent,
  KST_DATABASE_IDENTIFIER_INVALID: ShapePlanCandidateDisposition.Permanent,
  KST_RETAINED_FIELD_COLLISION: ShapePlanCandidateDisposition.Transient,
  KST_ENTITY_NAME_CASE_CHANGE: ShapePlanCandidateDisposition.Permanent,
  KST_SHAPE_ROW_RULE_INVALID: ShapePlanCandidateDisposition.Transient,
  KST_RENAME_ANSWERS_INVALID: ShapePlanCandidateDisposition.Transient,
}) satisfies Readonly<Record<DispositionedShapePlanCode, ShapePlanCandidateDisposition>>;

/** Attach the authoritative disposition at the same site that mints the code. */
export function shapePlanErrorMetadata<Code extends DispositionedShapePlanCode>(
  code: Code,
): Readonly<{
  readonly name: "ShapePlanError";
  readonly code: Code;
  readonly candidateDisposition: ShapePlanCandidateDisposition;
}> {
  return Object.freeze({
    name: "ShapePlanError",
    code,
    candidateDisposition: SHAPE_PLAN_CANDIDATE_DISPOSITIONS[code],
  });
}

/** Read only the carried enum. Never infer it from code, message, or repair. */
export function readShapePlanCandidateDisposition(
  value: unknown,
): ShapePlanCandidateDisposition | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const disposition = (value as { readonly candidateDisposition?: unknown }).candidateDisposition;
  return disposition === ShapePlanCandidateDisposition.Transient ||
    disposition === ShapePlanCandidateDisposition.Permanent
    ? disposition
    : undefined;
}
