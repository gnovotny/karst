/** Pure activation contracts retained by shape; physical execution is host-owned. */
import { ownShapeRowRules, type ShapeRowRule } from "./misfits";
import { ownShapeRenames, type ShapeRename } from "./renames";

/** The substrate transaction identity carried by the accepted activation binding.
 *  Seam-shaped: a different substrate changes `kind`, not the record. */
export interface SubstrateTxn {
  readonly kind: "pg-lsn" | "sqlite-seq";
  readonly value: string;
}

/** A shape to register alongside the activation (shape history). */
export interface ShapeRef {
  readonly entity: string;
  readonly ordinal: number;
  readonly contentId: string;
}

/** Artifact build inputs persisted for rematerialization. Records what
 *  was injected at accept — never discovers authority. */
export interface ActivationBuildInputs {
  /** Authoritative carrier selection for served-image rematerialization. */
  readonly carrierPath?: string;
  /** Exact derivation pins for operation/query/reference identity. */
  readonly artifactPins?: Readonly<{
    readonly programId: string;
    readonly activationId: string;
  }>;
}

/**
 * The exact accepted occurrence that a serving activation exposes.
 *
 * This remains structural instead of importing the project service history package:
 * shape is the substrate-facing writer and must not depend on history.
 */
export interface AcceptedProjectActivationSelectorV1 {
  readonly head: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: `npr2_b3:${string}`;
  };
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
}

export interface AcceptedVersionActivationSelectorV1 {
  readonly moduleId: string;
  readonly acceptedSelector: AcceptedProjectActivationSelectorV1;
}

export interface ExpectedPriorVersionActivationSelectorV1 extends AcceptedVersionActivationSelectorV1 {
  /** Exact accepted shape identities for the predecessor occurrence. */
  readonly shapes?: readonly ShapeRef[];
}

/** The activation payload — `moduleId` is the activation's served version id.
 *  The carrier module remains explicit in the published artifact/build inputs. */
export interface ActivationInput {
  readonly tenantId: string;
  readonly moduleId: string;
  readonly shapes: readonly ShapeRef[];
  /** Required for every serving activation. Offline history does not call this writer. */
  readonly acceptedSelector: AcceptedProjectActivationSelectorV1;
  /** Signed serving policy: check an already-realized compatible view without database writes. */
  readonly viewMode?: "historical";
  /** Exact serving activation this new accepted occurrence must succeed. */
  readonly expectedPriorActivation?: ExpectedPriorVersionActivationSelectorV1;
  /** Artifact build inputs; absent ⇒ SQL NULL. */
  readonly buildInputs?: ActivationBuildInputs;
  /**
   * Person-confirmed rules over misfit rows, from the accepted
   * record: non-empty, sorted by misfit, one per misfit; absent when none.
   * Activation applies them before its row checks. They are part of the
   * occurrence: an exact retry must carry the same rules.
   */
  readonly rowRules?: readonly ShapeRowRule[];
  /**
   * Declared renames of the transition to this occurrence, from
   * the accepted record: non-empty and canonical; absent when none. Activation
   * renames tables and columns before its row rules. They are part of the
   * occurrence: an exact retry must carry the same renames.
   */
  readonly renames?: readonly ShapeRename[];
}

const ACCEPTED_REVISION_ID = /^apr2_b3:[0-9a-f]{32}$/;
const ACCEPTED_RECORD_ID = /^aprr3_b3:[0-9a-f]{32}$/;
const PROJECT_ID = /^npr2_b3:[0-9a-f]{32}$/;

/** Validate and own the serving selector before opening the SQL transaction. */
function ownAcceptedSelector(value: unknown): AcceptedProjectActivationSelectorV1 {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("activation: accepted selector is required for serving");
  }
  const selector = value as unknown as Record<string, unknown>;
  const selectorKeys = Object.keys(selector);
  if (
    selectorKeys.length !== 3 ||
    !Object.hasOwn(selector, "head") ||
    !Object.hasOwn(selector, "acceptedRevisionId") ||
    !Object.hasOwn(selector, "acceptedRecordId")
  ) {
    throw new TypeError("activation: accepted selector has an invalid shape");
  }
  const headValue = selector.head;
  if (headValue === null || typeof headValue !== "object" || Array.isArray(headValue)) {
    throw new TypeError("activation: accepted selector head is required");
  }
  const head = headValue as Record<string, unknown>;
  const headKeys = Object.keys(head);
  if (
    headKeys.length !== 4 ||
    !Object.hasOwn(head, "sessionId") ||
    !Object.hasOwn(head, "walEpoch") ||
    !Object.hasOwn(head, "seq") ||
    !Object.hasOwn(head, "projectId") ||
    typeof head.sessionId !== "string" ||
    typeof head.walEpoch !== "string" ||
    typeof head.projectId !== "string" ||
    head.sessionId.length === 0 ||
    head.walEpoch.length === 0 ||
    !PROJECT_ID.test(head.projectId) ||
    !Number.isSafeInteger(head.seq) ||
    (head.seq as number) < 0 ||
    Object.is(head.seq, -0)
  ) {
    throw new TypeError("activation: accepted selector head is invalid");
  }
  if (
    typeof selector.acceptedRevisionId !== "string" ||
    !ACCEPTED_REVISION_ID.test(selector.acceptedRevisionId) ||
    typeof selector.acceptedRecordId !== "string" ||
    !ACCEPTED_RECORD_ID.test(selector.acceptedRecordId)
  ) {
    throw new TypeError("activation: accepted selector ids are invalid");
  }
  return Object.freeze({
    head: Object.freeze({
      sessionId: head.sessionId,
      walEpoch: head.walEpoch,
      seq: head.seq as number,
      projectId: head.projectId as `npr2_b3:${string}`,
    }),
    acceptedRevisionId: selector.acceptedRevisionId as `apr2_b3:${string}`,
    acceptedRecordId: selector.acceptedRecordId as `aprr3_b3:${string}`,
  });
}

export function requireAcceptedSelector(
  input: ActivationInput,
): AcceptedProjectActivationSelectorV1 {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("activation: input must be an object");
  }
  const legacyKey = ["archive", "Ref"].join("");
  if (Object.hasOwn(input, legacyKey)) {
    throw new TypeError("activation: legacy archive selector is not accepted");
  }
  return ownAcceptedSelector(input.acceptedSelector);
}

export function requireExpectedPriorActivation(
  input: ActivationInput,
): ExpectedPriorVersionActivationSelectorV1 | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("activation: input must be an object");
  }
  const value = input.expectedPriorActivation;
  if (value === undefined) return undefined;
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.keys(value).length !== 2 && Object.keys(value).length !== 3) ||
    !Object.hasOwn(value, "moduleId") ||
    !Object.hasOwn(value, "acceptedSelector") ||
    typeof value.moduleId !== "string" ||
    value.moduleId.length === 0 ||
    (Object.keys(value).length === 3 && !Object.hasOwn(value, "shapes")) ||
    (value.shapes !== undefined && !Array.isArray(value.shapes))
  ) {
    throw new TypeError("activation: expected prior activation is invalid");
  }
  const shapes =
    value.shapes === undefined
      ? undefined
      : Object.freeze(
          value.shapes.map((entry) => {
            if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
              throw new TypeError("activation: expected prior activation shape is invalid");
            }
            const shape = entry as unknown as Record<string, unknown>;
            if (
              Object.keys(shape).length !== 3 ||
              typeof shape.entity !== "string" ||
              shape.entity.length === 0 ||
              !Number.isSafeInteger(shape.ordinal) ||
              (shape.ordinal as number) < 0 ||
              typeof shape.contentId !== "string" ||
              shape.contentId.length === 0
            ) {
              throw new TypeError("activation: expected prior activation shape is invalid");
            }
            return Object.freeze({
              entity: shape.entity,
              ordinal: shape.ordinal as number,
              contentId: shape.contentId,
            });
          }),
        );
  return Object.freeze({
    moduleId: value.moduleId,
    acceptedSelector: ownAcceptedSelector(value.acceptedSelector),
    ...(shapes === undefined ? {} : { shapes }),
  });
}

/** Own the input's row rules: undefined when absent, else canonical (KST_SHAPE_ROW_RULE_INVALID when not). */
export function requireRowRules(input: ActivationInput): readonly ShapeRowRule[] | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("activation: input must be an object");
  }
  return Object.hasOwn(input, "rowRules") ? ownShapeRowRules(input.rowRules) : undefined;
}

/**
 * Own the input's renames: undefined when absent, else canonical (KST_SHAPE_RENAMES_INVALID
 * when not). Renames name a transition from a predecessor, so an input without
 * an expected prior activation that carries them is malformed.
 */
export function requireRenames(input: ActivationInput): readonly ShapeRename[] | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("activation: input must be an object");
  }
  if (!Object.hasOwn(input, "renames")) return undefined;
  if (input.expectedPriorActivation === undefined) {
    throw new TypeError("activation: renames need an expected prior activation");
  }
  return ownShapeRenames(input.renames);
}
