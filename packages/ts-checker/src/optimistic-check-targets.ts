/**
 * Closed data describing optimistic-mapping type obligations checked by the
 * retained checker pass. Callers describe checks; they never supply TypeScript
 * text and never claim that a check passed. The witness renderer owns every
 * generated TypeScript fragment.
 *
 * Offsets are UTF-16 code-unit offsets into the exact source bytes of the
 * owning document, matching TypeScript node positions.
 */

export interface OptimisticSourceSpanV1 {
  readonly start: number;
  readonly end: number;
}

/**
 * One authored value expression visible at the target site. A bare
 * identifier is queried as `typeof name`; any other expression is captured
 * verbatim into a private compiler-only local and queried there.
 */
export interface OptimisticValueReferenceV1 {
  readonly span: OptimisticSourceSpanV1;
}

export type OptimisticLiteralV1 = string | number | boolean | null;

/** Closed prediction term grammar; mirrors the runtime mapping terms. */
export type OptimisticTermV1 =
  | Readonly<{ kind: "literal"; value: OptimisticLiteralV1 }>
  | Readonly<{ kind: "argument"; index: number; path: readonly string[] }>
  | Readonly<{ kind: "array"; items: readonly OptimisticTermV1[] }>
  | Readonly<{ kind: "record"; fields: Readonly<Record<string, OptimisticTermV1>> }>;

export type OptimisticPredictionV1 =
  | Readonly<{
      op: "set";
      key: OptimisticTermV1;
      fields: Readonly<Record<string, OptimisticTermV1>>;
    }>
  | Readonly<{ op: "add"; by: OptimisticTermV1; key?: OptimisticTermV1; field?: string }>
  | Readonly<{ op: "remove"; key: OptimisticTermV1 }>
  | Readonly<{
      op: "insert";
      row: Readonly<Record<string, OptimisticTermV1>>;
      resultKey: Readonly<{ path: readonly string[]; optional: boolean }>;
    }>;

/** Structural view proposal: a keyed view proposes a list, the unkeyed overload a number. */
export type OptimisticViewShapeV1 =
  | Readonly<{ kind: "number" }>
  | Readonly<{ kind: "list"; key: string }>;

/** Closed transport grammar for an explicitly declared server-module export contract. */
export type OptimisticTransportTypeV1 =
  | Readonly<{ kind: "null" | "boolean" | "number" | "string" }>
  | Readonly<{ kind: "literal"; value: OptimisticLiteralV1 }>
  | Readonly<{ kind: "array"; element: OptimisticTransportTypeV1 }>
  | Readonly<{ kind: "tuple"; elements: readonly OptimisticTransportTypeV1[] }>
  | Readonly<{
      kind: "object";
      fields: Readonly<Record<string, OptimisticTransportTypeV1>>;
      optional?: readonly string[];
    }>
  | Readonly<{ kind: "union"; variants: readonly OptimisticTransportTypeV1[] }>;

/** Present only when the operation declares an explicit, non-canonical transport contract. */
export interface OptimisticDeclaredContractV1 {
  readonly args: readonly OptimisticTransportTypeV1[];
  readonly result: OptimisticTransportTypeV1;
}

/** KST_OPTIMISTIC_MAPPING_UNSUPPORTED repair location and identity; the failing check supplies reason and field. */
export interface OptimisticDiagnosticContextV1 {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly mapping: string;
  readonly action: string;
  readonly query: string;
}

/**
 * The complete closed KST_OPTIMISTIC_MAPPING_UNSUPPORTED reason set owned by `docs/specs/diagnostics.md`.
 * Producers narrow it; no consumer declares a parallel union.
 */
export type OptimisticMappingReasonV1 =
  | "unsupported-template"
  | "unsupported-operation"
  | "unsupported-query-vehicle"
  | "duplicate-mapping"
  | "invalid-argument-projection"
  | "invalid-result-key"
  | "invalid-view-key"
  | "key-edit"
  | "incomplete-insert"
  | "field-type";

/**
 * One owning KST_OPTIMISTIC_MAPPING_UNSUPPORTED `repair.params` record, shared by every emitter. A type
 * alias, not an interface: repair params must stay assignable to
 * `Readonly<Record<string, unknown>>` for generic diagnostic consumers.
 */
export type OptimisticMappingRepairParamsV1 = Readonly<{
  path: string;
  start: number;
  end: number;
  mapping: string;
  action: string;
  query: string;
  reason: OptimisticMappingReasonV1;
  field?: string;
}>;

/** The subset of {@link OptimisticMappingReasonV1} a generated witness check can raise. */
export type OptimisticCheckReasonV1 = Extract<
  OptimisticMappingReasonV1,
  | "unsupported-template"
  | "unsupported-query-vehicle"
  | "invalid-argument-projection"
  | "invalid-result-key"
  | "invalid-view-key"
  | "incomplete-insert"
  | "field-type"
>;

export type OptimisticCheckTargetV1 =
  | Readonly<{
      kind: "view";
      /** Stable identity, unique within the owning document. */
      targetId: string;
      /** The authored `createOptimisticView(...)` call. */
      site: OptimisticSourceSpanV1;
      query: OptimisticValueReferenceV1;
      shape: OptimisticViewShapeV1;
      queryContract?: OptimisticDeclaredContractV1;
      diagnostic: OptimisticDiagnosticContextV1;
    }>
  | Readonly<{
      kind: "mapping";
      /** Stable identity, unique within the owning document (the mapping site id). */
      targetId: string;
      /** The authored `{ query, args, predict }` update element. */
      site: OptimisticSourceSpanV1;
      /** The first argument of the authored `withOptimism(...)` call. */
      action: OptimisticValueReferenceV1;
      query: OptimisticValueReferenceV1;
      shape: OptimisticViewShapeV1;
      queryArguments: readonly OptimisticTermV1[];
      predictions: readonly OptimisticPredictionV1[];
      actionContract?: OptimisticDeclaredContractV1;
      queryContract?: OptimisticDeclaredContractV1;
      diagnostic: OptimisticDiagnosticContextV1;
    }>;
