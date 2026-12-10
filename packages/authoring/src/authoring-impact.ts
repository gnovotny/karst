/**
 * Subject-scoped authored impact: one cell per `(subject, axis)`.
 * A missing, duplicate, or foreign cell is a provider system fault.
 * `conservative` is a complete sound superset, never "I could not resolve this".
 * Gaps carry a membership-testable `mayTarget` domain; a too-narrow domain
 * loses reverse paths silently, so unjustified narrowing is forbidden.
 */

import type { ModuleEffects } from "@karst/nf-effects";
import {
  AUTHORED_DECLARATION_KINDS,
  elementAttributeFacts,
  isProjectSpecifier,
  nativeDataDeclarationParts,
  projectPathSet,
  resolveSpecifier,
  forEachRuntimeChild,
  someRuntimeChild,
  unwrapAsExpr,
  type AuthoredDeclarationKind,
  type KindNode,
  type NormKind,
  type NormNode,
} from "@karst/nf-core";
import {
  Attr,
  Call,
  ChainCall,
  CollectionDecl,
  ComputedMethodProp,
  ComputedProp,
  CoreActionDecl,
  Element,
  Ident,
  MethodProp,
  New,
  OptionalChain,
  Prop,
  RouterDeclaration,
  SpreadAttr,
  VarDecl,
} from "@karst/nf-core/nodes";
import { canonicalBytewiseCompare, sha256Hex } from "@karst/crypto";
import { type AuthoredDeclarationRef } from "@karst/atlas";

import { authoredRefKey, type AuthoredIndex, type AuthoredIndexEntry } from "./authored-index";
import {
  walkAuthoredProject,
  type AuthoredDeclarationInventoryRow,
} from "./authored-project-inventory";
import { classifyObservedTarget, type ObservedTargetResolution } from "./authoring-impact-classify";
import { entityStatementFromNode } from "./entity-statement";
import type { CatalogRoster } from "./project-derive";
import type { GateDiagnostic } from "./diagnostics";
import type { DerivedProject } from "./project-derive";
import {
  IMPACT_AXES,
  IMPACT_MODEL_TAG,
  type AnsweredImpactReportV1,
  type AuthoredRef,
  type ImpactAnalysisPhase,
  type ImpactAxis,
  type ImpactAxisSummaryV1,
  type ImpactDeltaRowV1,
  type ImpactDeltaV1,
  type ImpactEdgeV1,
  type ImpactDeclaredLimitationV1,
  type ImpactGapV1,
  type ImpactMayTargetDomainV1,
  type ImpactProviderRevisionV1,
  type ImpactRelationV1,
  type ImpactReportV1,
  type ImpactRequestV1,
  type ImpactSideEvidenceV1,
  type ImpactSubjectCoverageV1,
  type RefusedImpactRequestV1,
  type SiteAuthoredRef,
  type SubjectAxisKnowledgeV1,
} from "./project-authoring-contracts";
import type { ProjectSnapshotV3 } from "./project-revision-values.js";
import { encodeProjectSnapshotV3 } from "./project-revision-codecs.js";

export type AuthoredImpactProjectV1 = Pick<DerivedProject, "files">;

export { impactSideGaps, resolveRelevantGaps } from "./authoring-impact-gaps";

/**
 * Bump when the closure/delta algorithm changes. It enters only the impact evidence
 * digest, through the provider revision; no prepared id binds it.
 */
const IMPACT_ALGORITHM_REVISION = 1 as const;

/**
 * The provider contract: one canonical outgoing subject-by-axis knowledge matrix.
 *
 * NF/effect facts and Function Graph facts are ADAPTERS to this one
 * matrix. Neither duplicates closure, delta or policy-relevance logic.
 */
export interface AuthoredImpactMatrixV1 {
  readonly modelTag: typeof IMPACT_MODEL_TAG;
  readonly provider: ImpactProviderRevisionV1;
  readonly cells: readonly ImpactSubjectCoverageV1[];
  /** The closed target domain shared by every gap in this matrix. */
  readonly mayTarget: ImpactMayTargetDomainV1;
  /** Declared once each, referenced by id from the cells they degrade. */
  readonly declaredLimitations: readonly ImpactDeclaredLimitationV1[];
}

/* -------------------------------------------------------------------------- */
/* Diagnostics                                                                */
/* -------------------------------------------------------------------------- */

function diagnostic(
  code: "KST_INTERNAL_FAULT" | "KST_PROJECT_CHANGE_INVALID",
  fault: "user" | "system",
  message: string,
  repair: GateDiagnostic["repair"],
): GateDiagnostic {
  return Object.freeze({ code, fault, message, repair });
}

/**
 * A gap's or declared limitation's diagnostic: a notice, since incomplete evidence refuses nothing.
 * A stop row here would fence the agent's mutations after every result carrying impact evidence.
 */
function incompleteEvidence(message: string): GateDiagnostic {
  return Object.freeze({ code: "KST_IMPACT_EVIDENCE_INCOMPLETE", fault: "system", message });
}

function impactSystemFault(reason: string): GateDiagnostic {
  return diagnostic(
    "KST_INTERNAL_FAULT",
    "system",
    `authored impact evidence invariant failed: ${reason}`,
    Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason }),
    }),
  );
}

function gapDiagnostic(
  axis: ImpactAxis,
  phase: ImpactAnalysisPhase,
  reason: string,
): GateDiagnostic {
  return incompleteEvidence(`${axis} impact evidence incomplete at ${phase}: ${reason}`);
}

function malformedImpactDiagnostic(reason: string, path: string): GateDiagnostic {
  return diagnostic(
    "KST_PROJECT_CHANGE_INVALID",
    "user",
    `impact request is malformed: ${reason}`,
    Object.freeze({
      id: "fix-project-change",
      params: Object.freeze({ reason, path }),
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Canonical helpers                                                          */
/* -------------------------------------------------------------------------- */

function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort(canonicalBytewiseCompare)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function cellKey(subject: AuthoredRef, axis: ImpactAxis): string {
  return `${authoredRefKey(subject)}\u0000${axis}`;
}

function relationKey(to: AuthoredRef, reason: string): string {
  return `${authoredRefKey(to)}\u0000${reason}`;
}

/** Canonical gap id: a pure function of what the gap SAYS, never of walk order. */
export function impactGapId(
  subject: AuthoredRef,
  axis: ImpactAxis,
  phase: ImpactAnalysisPhase,
  reason: string,
): string {
  return `ig1_${sha256Hex(canonicalJson([authoredRefKey(subject), axis, phase, reason])).slice(0, 24)}`;
}

/**
 * Stable canonical id for a declared limitation: a function of phase, axes and reason.
 *
 * Deliberately NOT a function of any subject — that is the whole point. Two components
 * degraded by the same analyzer limit reference one id, so the reason is paid for once.
 */
function impactLimitationId(
  phase: ImpactAnalysisPhase,
  axes: readonly ImpactAxis[],
  reason: string,
): string {
  return `il1_${sha256Hex(canonicalJson([phase, [...axes].sort(canonicalBytewiseCompare), reason])).slice(0, 24)}`;
}

const AXIS_ORDER = new Map<ImpactAxis, number>(IMPACT_AXES.map((axis, at) => [axis, at]));

function compareCoverage(left: ImpactSubjectCoverageV1, right: ImpactSubjectCoverageV1): number {
  return (
    (AXIS_ORDER.get(left.axis) ?? 0) - (AXIS_ORDER.get(right.axis) ?? 0) ||
    canonicalBytewiseCompare(authoredRefKey(left.subject), authoredRefKey(right.subject))
  );
}

/* -------------------------------------------------------------------------- */
/* `mayTarget` membership                                                     */
/* -------------------------------------------------------------------------- */

function declarationKindOf(ref: AuthoredRef): AuthoredDeclarationKind | undefined {
  switch (ref.kind) {
    case "module-declaration":
    case "component-declaration":
      return ref.declarationKind;
    case "project":
    case "file":
    case "site":
      return undefined;
  }
  const exhaustive: never = ref;
  return exhaustive;
}

function refPath(ref: AuthoredRef): string | undefined {
  switch (ref.kind) {
    case "file":
    case "module-declaration":
    case "component-declaration":
      return ref.path;
    case "site":
      return ref.owner.path;
    case "project":
      return undefined;
  }
  const exhaustive: never = ref;
  return exhaustive;
}

/**
 * Is `ref` a member of `domain`?
 *
 * Total over the domain union with a terminal `never`: a new domain arm is a compile
 * error here rather than a membership test that silently answers `false` — and a
 * membership test that silently answers `false` is precisely how reverse projection
 * loses a path without saying so.
 */
export function impactMayTargetContains(
  domain: ImpactMayTargetDomainV1,
  ref: AuthoredRef,
): boolean {
  switch (domain.kind) {
    case "project":
      return true;
    case "refs": {
      const key = authoredRefKey(ref);
      return domain.refs.some((candidate) => authoredRefKey(candidate) === key);
    }
    case "container": {
      if (domain.container.kind === "file") {
        if (refPath(ref) !== domain.container.path) return false;
      }
      if (domain.declarationKinds === undefined) return true;
      const kind = declarationKindOf(ref);
      return kind !== undefined && domain.declarationKinds.includes(kind);
    }
  }
  const exhaustive: never = domain;
  return exhaustive;
}

/* -------------------------------------------------------------------------- */
/* Matrix validation                                 */
/* -------------------------------------------------------------------------- */

export type AuthoredImpactModelResultV1 =
  | { readonly ok: true; readonly model: AuthoredImpactModelV1 }
  | {
      readonly ok: false;
      readonly diagnostics: readonly [GateDiagnostic, ...GateDiagnostic[]];
    };

interface AuthoredImpactModelV1 {
  readonly snapshot: ProjectSnapshotV3;
  readonly provider: ImpactProviderRevisionV1;
  /** Every validated cell, canonically ordered. */
  cells(): readonly ImpactSubjectCoverageV1[];
  analyze(request: ImpactRequestV1): ImpactReportV1;
}

function knowledgeFaults(
  cell: ImpactSubjectCoverageV1,
  index: AuthoredIndex,
  gapIds: Map<string, string>,
  declaredById: ReadonlyMap<string, ImpactDeclaredLimitationV1>,
): readonly string[] {
  const faults: string[] = [];
  const where = `${authoredRefKey(cell.subject)}/${cell.axis}`;
  const knowledge = cell.knowledge as SubjectAxisKnowledgeV1 & {
    readonly relations?: readonly ImpactRelationV1[];
    readonly gaps?: readonly ImpactGapV1[];
    readonly cause?: string;
    readonly limitations?: readonly string[];
    readonly nonAuthored?: readonly string[];
  };
  if (!Array.isArray(knowledge.relations)) {
    faults.push(`cell ${where} carries no relation list`);
    return faults;
  }
  for (const relation of knowledge.relations) {
    if (relation.certainty !== "present" && relation.certainty !== "possible") {
      faults.push(
        `cell ${where} relation certainty ${String(relation.certainty)} is not a verdict`,
      );
      continue;
    }
    if (index.resolve(relation.to) === undefined) {
      faults.push(`cell ${where} relation targets unresolved ${authoredRefKey(relation.to)}`);
    }
  }
  if (knowledge.nonAuthored !== undefined) {
    if (knowledge.precision !== "exact") {
      faults.push(`cell ${where} carries nonAuthored but is not exact`);
    }
    if (knowledge.nonAuthored.length === 0) {
      faults.push(`cell ${where} carries an empty nonAuthored list`);
    }
    for (const name of knowledge.nonAuthored) {
      if (name.trim() === "") {
        faults.push(`cell ${where} carries a blank nonAuthored name`);
      }
    }
  }
  switch (knowledge.precision) {
    case "exact":
      if (knowledge.relations.some((relation) => relation.certainty !== "present")) {
        faults.push(`cell ${where} is exact but carries a possible relation`);
      }
      if (knowledge.gaps !== undefined) faults.push(`cell ${where} is exact but carries gaps`);
      break;
    case "conservative":
      if (knowledge.gaps !== undefined) {
        faults.push(`cell ${where} is conservative but carries gaps`);
      }
      break;
    case "unknown": {
      const gaps = Array.isArray(knowledge.gaps) ? knowledge.gaps : [];
      const limitations = Array.isArray(knowledge.limitations) ? knowledge.limitations : [];
      // An `unknown` cell must say WHY it is unknown. Either cause is honest; NEITHER is
      // the false empty wearing an `unknown` label, and that is the invariant this guard
      // exists for — it is what caught the declared-limitation arm before it shipped.
      if (gaps.length === 0 && limitations.length === 0) {
        faults.push(`cell ${where} is unknown but declares neither a gap nor a limitation`);
        break;
      }
      if (knowledge.cause === "gaps" && gaps.length === 0) {
        faults.push(`cell ${where} claims gaps as its cause but declares none`);
      }
      if (knowledge.cause === "declared-limitation" && gaps.length > 0) {
        faults.push(`cell ${where} claims a declared limitation as its cause but carries gaps`);
      }
      if (knowledge.cause !== "gaps" && knowledge.cause !== "declared-limitation") {
        faults.push(`cell ${where} is unknown but names no cause`);
      }
      // A cell may not reference a limitation the matrix never declared: the roster is
      // the only place the reason lives now, so a dangling id would be a cell that is
      // incomplete for a reason nobody can read.
      for (const id of limitations) {
        const declared = declaredById.get(id);
        if (declared === undefined) {
          faults.push(`cell ${where} references undeclared limitation ${id}`);
          continue;
        }
        // THE JOIN. A limitation's `axes` is a claim about which cells may cite it, and
        // nothing checked it — so the roster declared five body axes while the
        // `references` projection cited it from a sixth. A field that reads like a
        // promise and is never joined to what it promises is how that stays invisible.
        if (!declared.axes.includes(cell.axis)) {
          faults.push(
            `cell ${where} cites limitation ${id}, which does not declare the ${cell.axis} axis`,
          );
        }
      }
      for (const gap of gaps) {
        if (authoredRefKey(gap.subject) !== authoredRefKey(cell.subject)) {
          faults.push(`cell ${where} carries a gap for ${authoredRefKey(gap.subject)}`);
        }
        if (gap.axis !== cell.axis) faults.push(`cell ${where} carries a ${gap.axis} gap`);
        const previous = gapIds.get(gap.id);
        if (previous !== undefined && previous !== where) {
          faults.push(`gap id ${gap.id} is shared by ${previous} and ${where}`);
        }
        gapIds.set(gap.id, where);
      }
      break;
    }
    default: {
      const exhaustive: never = knowledge;
      faults.push(`cell ${where} precision ${JSON.stringify(exhaustive)} is not a verdict`);
    }
  }
  return faults;
}

/**
 * Validate the matrix and hand back the one model that owns every derived view.
 *
 * THE POPULATION JOIN. The expected key set is DERIVED — `impactSeeds() x IMPACT_AXES` —
 * and the provider's own key set must equal it. Missing, duplicate and foreign cells are
 * each a distinct system fault. Nothing here trusts "covered by construction": that is
 * the claim that failed when the impact seeds and the walk population turned out to be
 * two independently derived lists.
 */
export function buildAuthoredImpactModel(
  index: AuthoredIndex,
  matrix: AuthoredImpactMatrixV1,
): AuthoredImpactModelResultV1 {
  const faults: string[] = [];
  if (matrix.modelTag !== IMPACT_MODEL_TAG) {
    faults.push(`matrix declares model tag ${String(matrix.modelTag)}`);
  }

  const declaredById = new Map((matrix.declaredLimitations ?? []).map((row) => [row.id, row]));
  const seeds = index.impactSeeds();
  const expected = new Map<string, { readonly subject: AuthoredRef; readonly axis: ImpactAxis }>();
  for (const seed of seeds) {
    for (const axis of IMPACT_AXES) {
      expected.set(cellKey(seed.ref, axis), { subject: seed.ref, axis });
    }
  }

  const byKey = new Map<string, ImpactSubjectCoverageV1>();
  const gapIds = new Map<string, string>();
  for (const cell of matrix.cells) {
    if (!(IMPACT_AXES as readonly unknown[]).includes(cell.axis)) {
      faults.push(`foreign cell axis ${String(cell.axis)}`);
      continue;
    }
    const key = cellKey(cell.subject, cell.axis);
    if (!expected.has(key)) {
      faults.push(
        `foreign cell ${authoredRefKey(cell.subject)}/${cell.axis} is not an impact seed`,
      );
      continue;
    }
    if (byKey.has(key)) {
      faults.push(`duplicate cell ${authoredRefKey(cell.subject)}/${cell.axis}`);
      continue;
    }
    byKey.set(key, cell);
    faults.push(...knowledgeFaults(cell, index, gapIds, declaredById));
  }

  const missing = [...expected.keys()]
    .filter((key) => !byKey.has(key))
    .map((key) => {
      const row = expected.get(key)!;
      return `${authoredRefKey(row.subject)}/${row.axis}`;
    })
    .sort(canonicalBytewiseCompare);
  if (missing.length > 0) {
    faults.push(`missing cell(s) ${missing.join(", ")}`);
  }

  if (faults.length > 0) {
    return Object.freeze({
      ok: false,
      diagnostics: Object.freeze([
        impactSystemFault(
          `provider matrix is not a total subject-by-axis join: ${[...new Set(faults)]
            .sort(canonicalBytewiseCompare)
            .join("; ")}`,
        ),
      ]) as unknown as readonly [GateDiagnostic, ...GateDiagnostic[]],
    });
  }

  const cells = Object.freeze([...byKey.values()].sort(compareCoverage));
  return Object.freeze({
    ok: true,
    model: createImpactModel(
      index,
      matrix.provider,
      cells,
      byKey,
      matrix.mayTarget,
      matrix.declaredLimitations,
    ),
  });
}

/* -------------------------------------------------------------------------- */
/* Requests and refusals                                                     */
/* -------------------------------------------------------------------------- */

function sameSnapshot(left: ProjectSnapshotV3, right: ProjectSnapshotV3): boolean {
  return (
    left.revision === right.revision &&
    left.accepted.acceptedRevisionId === right.accepted.acceptedRevisionId &&
    left.accepted.acceptedRecordId === right.accepted.acceptedRecordId &&
    left.head.sessionId === right.head.sessionId &&
    left.head.walEpoch === right.head.walEpoch &&
    left.head.seq === right.head.seq &&
    left.head.projectId === right.head.projectId &&
    left.derivationContextId === right.derivationContextId
  );
}

function refusedAuthoredImpactReport(
  snapshot: ProjectSnapshotV3,
  roots: readonly AuthoredRef[],
  axes: readonly ImpactAxis[],
  refusal: GateDiagnostic,
): RefusedImpactRequestV1 {
  return Object.freeze({
    kind: "refused",
    snapshot,
    roots: Object.freeze([...roots]),
    axes: Object.freeze([...axes]),
    diagnostics: Object.freeze([refusal]) as unknown as readonly [
      GateDiagnostic,
      ...GateDiagnostic[],
    ],
  });
}

function validateRequest(
  index: AuthoredIndex,
  request: ImpactRequestV1,
): GateDiagnostic | undefined {
  if (!sameSnapshot(index.snapshot, request.snapshot)) {
    return malformedImpactDiagnostic(
      "snapshot does not match the indexed project",
      "request.snapshot",
    );
  }
  if (request.roots.length === 0) {
    return malformedImpactDiagnostic("at least one root is required", "request.roots");
  }
  if (
    request.direction !== "dependencies" &&
    request.direction !== "dependents" &&
    request.direction !== "both"
  ) {
    return malformedImpactDiagnostic("unknown direction", "request.direction");
  }
  if (request.depth !== "direct" && request.depth !== "transitive") {
    return malformedImpactDiagnostic("unknown depth", "request.depth");
  }
  if (request.axes.length === 0 || new Set(request.axes).size !== request.axes.length) {
    return malformedImpactDiagnostic("axes must be non-empty and unique", "request.axes");
  }
  if (request.axes.some((axis) => !(IMPACT_AXES as readonly unknown[]).includes(axis))) {
    return malformedImpactDiagnostic("unknown impact axis", "request.axes");
  }
  for (let indexOfRoot = 0; indexOfRoot < request.roots.length; indexOfRoot++) {
    let resolved: AuthoredIndexEntry | undefined;
    try {
      resolved = index.resolve(request.roots[indexOfRoot]!);
    } catch {
      resolved = undefined;
    }
    if (resolved === undefined) {
      return malformedImpactDiagnostic("root does not resolve", `request.roots[${indexOfRoot}]`);
    }
  }
  return undefined;
}

function requestFingerprint(request: ImpactRequestV1): string {
  const preimage = canonicalJson({
    snapshot: Buffer.from(encodeProjectSnapshotV3(request.snapshot)).toString("base64"),
    roots: request.roots.map(authoredRefKey),
    direction: request.direction,
    depth: request.depth,
    axes: request.axes,
  });
  return sha256Hex(`authored-impact-request-v2\u0000${preimage}`);
}

/* -------------------------------------------------------------------------- */
/* Edges                                                                      */
/* -------------------------------------------------------------------------- */

function edgeKey(edge: ImpactEdgeV1): string {
  return canonicalJson([
    edge.distance,
    edge.direction,
    edge.axis,
    authoredRefKey(edge.from),
    authoredRefKey(edge.to),
    edge.evidence,
    edge.path,
    edge.reason,
    edge.gap ?? null,
  ]);
}

function compareEdges(left: ImpactEdgeV1, right: ImpactEdgeV1): number {
  return left.distance - right.distance || canonicalBytewiseCompare(edgeKey(left), edgeKey(right));
}

/* -------------------------------------------------------------------------- */
/* The model                                                                  */
/* -------------------------------------------------------------------------- */

interface IncomingRow {
  readonly from: AuthoredRef;
  readonly axis: ImpactAxis;
  readonly reason: string;
  readonly certainty: "present" | "possible";
}

function createImpactModel(
  index: AuthoredIndex,
  provider: ImpactProviderRevisionV1,
  cells: readonly ImpactSubjectCoverageV1[],
  byKey: ReadonlyMap<string, ImpactSubjectCoverageV1>,
  mayTarget: ImpactMayTargetDomainV1,
  limitations: readonly ImpactDeclaredLimitationV1[],
): AuthoredImpactModelV1 {
  // The COMPLETE source census, built once. Dependent traversal is derived from it —
  // never from a second incoming matrix a provider would have to keep consistent.
  const incomingByTarget = new Map<string, IncomingRow[]>();
  const gapsByAxis = new Map<ImpactAxis, ImpactGapV1[]>();
  for (const cell of cells) {
    for (const relation of cell.knowledge.relations) {
      const key = authoredRefKey(relation.to);
      const rows = incomingByTarget.get(key) ?? [];
      rows.push(
        Object.freeze({
          from: cell.subject,
          axis: cell.axis,
          reason: relation.reason,
          certainty: relation.certainty,
        }),
      );
      incomingByTarget.set(key, rows);
    }
    if (cell.knowledge.precision !== "unknown") continue;
    const rows = gapsByAxis.get(cell.axis) ?? [];
    rows.push(...cell.knowledge.gaps);
    gapsByAxis.set(cell.axis, rows);
  }

  const analyze = (raw: ImpactRequestV1): ImpactReportV1 => {
    const invalid = validateRequest(index, raw);
    if (invalid !== undefined) {
      return refusedAuthoredImpactReport(index.snapshot, raw.roots, raw.axes, invalid);
    }
    const request = Object.freeze({
      ...raw,
      snapshot: index.snapshot,
      roots: Object.freeze(raw.roots.map((root) => index.resolve(root)!.ref)),
      axes: Object.freeze([...raw.axes]),
    }) as ImpactRequestV1;
    const axes = request.axes;
    const selected = new Set<ImpactAxis>(axes);

    const selectedCells = cells.filter((cell) => selected.has(cell.axis));
    // ELIDED AT THE REPORT BOUNDARY ONLY. `cells` remains the total, validated matrix;
    // what ships is the non-default remainder plus the population and the default value,
    // so `expandImpactCoverage` puts the total matrix back.
    const coverage = Object.freeze(
      selectedCells.filter((cell) => !isDefaultCoverage(cell.knowledge)),
    );
    const coverageSubjects = Object.freeze(
      [
        ...new Map(
          selectedCells.map((cell) => [authoredRefKey(cell.subject), cell.subject] as const),
        ).values(),
      ].sort((left, right) =>
        canonicalBytewiseCompare(authoredRefKey(left), authoredRefKey(right)),
      ),
    );
    const gaps = Object.freeze(
      coverage
        .flatMap((cell) => (cell.knowledge.precision === "unknown" ? [...cell.knowledge.gaps] : []))
        .sort((left, right) => canonicalBytewiseCompare(left.id, right.id)),
    );

    // The CONSULTED closure, accumulated across both walks. Gap relevance is decided
    // against exactly the refs this request actually consulted — never against the
    // project at large, which is how an unrelated gap used to gate an unrelated change.
    const consulted = new Map<string, AuthoredRef>();
    for (const root of request.roots) consulted.set(authoredRefKey(root), root);
    const walk = (direction: "dependency" | "dependent"): readonly ImpactEdgeV1[] => {
      const emitted = new Map<string, ImpactEdgeV1>();
      const queue: {
        readonly ref: AuthoredRef;
        readonly distance: number;
        readonly path: "certain" | "possible";
      }[] = request.roots
        .map((ref) => ({ ref, distance: 0, path: "certain" as const }))
        .sort((left, right) =>
          canonicalBytewiseCompare(authoredRefKey(left.ref), authoredRefKey(right.ref)),
        );
      const reached = new Map<string, number>(queue.map((row) => [authoredRefKey(row.ref), 0]));
      for (let position = 0; position < queue.length; position++) {
        const current = queue[position]!;
        if (request.depth === "direct" && current.distance >= 1) continue;
        const distance = current.distance + 1;
        const currentKey = authoredRefKey(current.ref);
        const hops: ImpactEdgeV1[] = [];
        if (direction === "dependency") {
          for (const axis of axes) {
            const cell = byKey.get(cellKey(current.ref, axis));
            if (cell === undefined) continue;
            for (const relation of cell.knowledge.relations) {
              hops.push(
                Object.freeze({
                  direction,
                  from: current.ref,
                  to: relation.to,
                  axis,
                  reason: relation.reason,
                  evidence: relation.certainty,
                  path:
                    current.path === "certain" && relation.certainty === "present"
                      ? "certain"
                      : "possible",
                  distance,
                }),
              );
            }
          }
        } else {
          for (const row of incomingByTarget.get(currentKey) ?? []) {
            if (!selected.has(row.axis)) continue;
            hops.push(
              Object.freeze({
                direction,
                from: row.from,
                to: current.ref,
                axis: row.axis,
                reason: row.reason,
                evidence: row.certainty,
                path:
                  current.path === "certain" && row.certainty === "present"
                    ? "certain"
                    : "possible",
                distance,
              }),
            );
          }
          // The frontier. A gap degrades this reverse answer ONLY when its closed
          // domain contains the target actually being queried.
          for (const axis of axes) {
            for (const gap of gapsByAxis.get(axis) ?? []) {
              if (!impactMayTargetContains(mayTarget, current.ref)) continue;
              hops.push(
                Object.freeze({
                  direction,
                  from: gap.subject,
                  to: current.ref,
                  axis,
                  reason: gap.diagnostic.message,
                  evidence: "possible",
                  path: "possible",
                  distance,
                  gap: gap.id,
                }),
              );
            }
          }
        }
        hops.sort(compareEdges);
        for (const hop of hops) {
          const key = edgeKey(hop);
          const previous = emitted.get(key);
          if (previous === undefined || hop.distance < previous.distance) emitted.set(key, hop);
          const next = direction === "dependency" ? hop.to : hop.from;
          const nextKey = authoredRefKey(next);
          consulted.set(nextKey, next);
          const known = reached.get(nextKey);
          if (known !== undefined && known <= hop.distance) continue;
          reached.set(nextKey, hop.distance);
          queue.push({ ref: next, distance: hop.distance, path: hop.path });
        }
      }
      return [...emitted.values()];
    };

    // `both` is TWO independent directed closures unioned, never an alternating walk:
    // each walk owns its own queue and follows one relation direction only, so a path
    // cannot change direction between hops.
    const allEdges = Object.freeze(
      [
        ...(request.direction === "dependents" ? [] : walk("dependency")),
        ...(request.direction === "dependencies" ? [] : walk("dependent")),
      ].sort(compareEdges),
    );

    // Relevant = the gap's own subject was consulted, OR the gap is a frontier that
    // could reach something consulted. Both halves are needed: the first covers a
    // degraded subject inside the closure, the second covers a reverse-projected
    // frontier that never appeared as a node.
    const consultedRefs = [...consulted.values()];
    const scopedGaps = Object.freeze(
      gaps.filter(
        (gap) =>
          consulted.has(authoredRefKey(gap.subject)) ||
          consultedRefs.some((ref) => impactMayTargetContains(mayTarget, ref)),
      ),
    );

    const summaries = Object.freeze(
      axes.map((axis): ImpactAxisSummaryV1 => {
        // THE TOTAL matrix, never the elided `coverage`. These are counts over every
        // subject on this axis; taking them from the served remainder would report
        // `exact: 0` on a project where every cell is exact — the elision's population
        // and the summary's population are the same one, and it is `selectedCells`.
        const axisCells = selectedCells.filter((cell) => cell.axis === axis);
        const axisEdges = allEdges.filter((edge) => edge.axis === axis);
        const count = (path: "certain" | "possible", direct: boolean): number =>
          axisEdges.filter(
            (edge) => edge.path === path && (direct ? edge.distance === 1 : edge.distance > 1),
          ).length;
        return Object.freeze({
          axis,
          display: "counts",
          subjects: Object.freeze({
            exact: axisCells.filter((cell) => cell.knowledge.precision === "exact").length,
            conservative: axisCells.filter((cell) => cell.knowledge.precision === "conservative")
              .length,
            unknown: axisCells.filter((cell) => cell.knowledge.precision === "unknown").length,
          }),
          certain: Object.freeze({
            direct: count("certain", true),
            transitive: count("certain", false),
          }),
          possible: Object.freeze({
            direct: count("possible", true),
            transitive: count("possible", false),
          }),
        });
      }),
    );

    // DERIVED from the coverage actually served, never the full roster: a limitation no
    // served cell references would be a declaration about nothing.
    const servedLimitations = Object.freeze(
      limitations.filter((limitation) =>
        coverage.some(
          (cell) =>
            cell.knowledge.precision === "unknown" &&
            cell.knowledge.limitations.includes(limitation.id),
        ),
      ),
    );

    // `declaredLimitations` is bound here EXPLICITLY. A limitation id already hashes its
    // own reason, so a content change would reach the digest through `coverage` anyway —
    // but that is a two-step argument about a hash, and binding the served value costs
    // nothing and cannot be reasoned wrong later.
    const evidencePreimage = canonicalJson({
      modelTag: IMPACT_MODEL_TAG,
      provider,
      request: requestFingerprint(request),
      coverage,
      coverageDefault: IMPACT_COVERAGE_DEFAULT,
      coverageSubjects,
      gaps,
      relevantGaps: scopedGaps,
      mayTarget,
      declaredLimitations: servedLimitations,
      edges: allEdges,
    });
    const evidenceDigest = `ie2_${sha256Hex(`authored-impact-evidence-v2\u0000${evidencePreimage}`).slice(0, 32)}`;

    return Object.freeze({
      kind: "report" as const,
      modelTag: IMPACT_MODEL_TAG,
      provider,
      snapshot: index.snapshot,
      roots: Object.freeze([...request.roots]),
      axes,
      edges: allEdges,
      coverage,
      coverageDefault: IMPACT_COVERAGE_DEFAULT,
      coverageSubjects,
      gaps,
      relevantGaps: scopedGaps,
      mayTarget,
      declaredLimitations: servedLimitations,
      summaries,
      evidenceDigest,
      diagnostics: Object.freeze([]),
    });
  };

  return Object.freeze({
    snapshot: index.snapshot,
    provider,
    cells: () => cells,
    analyze,
  });
}

/**
 * Analyze impact through the one deep model.
 *
 * A provider matrix that is not a total subject-by-axis join refuses distinctly; it is
 * never represented as an answered report whose axes happen to read `unknown`.
 */
export function analyzeAuthoredImpact(
  index: AuthoredIndex,
  matrix: AuthoredImpactMatrixV1,
  request: ImpactRequestV1,
): ImpactReportV1 {
  const built = buildAuthoredImpactModel(index, matrix);
  if (!built.ok) {
    return Object.freeze({
      kind: "refused",
      snapshot: index.snapshot,
      roots: Object.freeze([...request.roots]),
      axes: Object.freeze([...request.axes]),
      diagnostics: built.diagnostics,
    });
  }
  return built.model.analyze(request);
}

/* -------------------------------------------------------------------------- */
/* Knowledge-aware comparison                                                 */
/* -------------------------------------------------------------------------- */

interface SideRelation {
  readonly axis: ImpactAxis;
  readonly from: AuthoredRef;
  readonly to: AuthoredRef;
  readonly certainty: "present" | "possible";
  readonly reasons: readonly string[];
}

function sideRelations(report: AnsweredImpactReportV1): ReadonlyMap<string, SideRelation> {
  const rows = new Map<
    string,
    {
      certainty: "present" | "possible";
      reasons: Set<string>;
      row: Omit<SideRelation, "certainty" | "reasons">;
    }
  >();
  for (const cell of report.coverage) {
    for (const relation of cell.knowledge.relations) {
      const key = `${cell.axis}\u0000${authoredRefKey(cell.subject)}\u0000${authoredRefKey(relation.to)}`;
      const existing = rows.get(key);
      if (existing === undefined) {
        rows.set(key, {
          certainty: relation.certainty,
          reasons: new Set([relation.reason]),
          row: { axis: cell.axis, from: cell.subject, to: relation.to },
        });
        continue;
      }
      existing.reasons.add(relation.reason);
      if (relation.certainty === "present") existing.certainty = "present";
    }
  }
  return new Map(
    [...rows].map(([key, value]) => [
      key,
      Object.freeze({
        ...value.row,
        certainty: value.certainty,
        reasons: Object.freeze([...value.reasons].sort(canonicalBytewiseCompare)),
      }),
    ]),
  );
}

function sideKnowledge(
  report: AnsweredImpactReportV1,
): ReadonlyMap<string, SubjectAxisKnowledgeV1> {
  return new Map(report.coverage.map((cell) => [cellKey(cell.subject, cell.axis), cell.knowledge]));
}

function sideEvidence(report: AnsweredImpactReportV1): ImpactSideEvidenceV1 {
  return Object.freeze({
    provider: report.provider,
    coverage: report.coverage,
    coverageDefault: report.coverageDefault,
    coverageSubjects: report.coverageSubjects,
    axes: report.axes,
    mayTarget: report.mayTarget,
    declaredLimitations: report.declaredLimitations,
    evidenceDigest: report.evidenceDigest,
  });
}

/**
 * The verdict an omitted cell carries: analyzed, and genuinely nothing there.
 *
 * The exact arm with empty relations AND no `nonAuthored` evidence is the only spelling
 * of that, so eliding cells carrying it loses nothing a consumer cannot reconstruct —
 * provided the population and this value travel with the report, which is what
 * `coverageSubjects` and `coverageDefault` exist for.
 */
export const IMPACT_COVERAGE_DEFAULT: SubjectAxisKnowledgeV1 = Object.freeze({
  precision: "exact" as const,
  relations: Object.freeze([]),
});

function isDefaultCoverage(knowledge: SubjectAxisKnowledgeV1): boolean {
  return (
    knowledge.precision === "exact" &&
    knowledge.relations.length === 0 &&
    knowledge.nonAuthored === undefined
  );
}

/**
 * Reconstruct the TOTAL subject-by-axis matrix from an elided side or report.
 *
 * The inverse of the elision, and the reason the elision is honest rather than a false
 * empty: one cell per subject per axis comes back, with `coverageDefault` filling every
 * position `coverage` omitted.
 */
export function expandImpactCoverage(side: {
  readonly coverage: readonly ImpactSubjectCoverageV1[];
  readonly coverageDefault: SubjectAxisKnowledgeV1;
  readonly coverageSubjects: readonly AuthoredRef[];
  readonly axes: readonly ImpactAxis[];
}): readonly ImpactSubjectCoverageV1[] {
  const present = new Map(
    side.coverage.map((cell) => [cellKey(cell.subject, cell.axis), cell] as const),
  );
  const rows: ImpactSubjectCoverageV1[] = [];
  for (const subject of side.coverageSubjects) {
    for (const axis of side.axes) {
      rows.push(
        present.get(cellKey(subject, axis)) ??
          Object.freeze({
            subject,
            axis,
            knowledge: side.coverageDefault,
          }),
      );
    }
  }
  return Object.freeze(rows.sort(compareCoverage));
}

/**
 * Compare two complete analyses.
 *
 * `added`/`removed` require the opposite side to PROVE absence. An exact inventory
 * proves it, a complete conservative superset that omits the relation proves it, and a
 * subject the opposite side never had proves it. An `unknown` cell proves nothing — so a
 * relation seen beside an unknown opposite is `possibly-added`/`possibly-removed`, and a
 * merely POSSIBLE relation beside an unknown opposite is `indeterminate`: neither its
 * existence nor its novelty is established.
 */
export function authoredImpactDelta(
  before: AnsweredImpactReportV1,
  after: AnsweredImpactReportV1,
): ImpactDeltaV1 {
  const beforeRelations = sideRelations(before);
  const afterRelations = sideRelations(after);
  const beforeKnowledge = sideKnowledge(before);
  const afterKnowledge = sideKnowledge(after);

  const rows: ImpactDeltaRowV1[] = [];
  const classify = (
    relation: SideRelation,
    opposite: SubjectAxisKnowledgeV1 | undefined,
    appeared: "added" | "removed",
  ): ImpactDeltaRowV1 => {
    // A subject the opposite side never carried cannot have held the relation, and an
    // exact or complete-conservative cell that omits it says so outright.
    const provesAbsence = opposite === undefined || opposite.precision !== "unknown";
    const blockingGaps =
      opposite !== undefined && opposite.precision === "unknown"
        ? Object.freeze(opposite.gaps.map((gap) => gap.id).sort(canonicalBytewiseCompare))
        : Object.freeze([]);
    const common = {
      axis: relation.axis,
      from: relation.from,
      to: relation.to,
      reasons: relation.reasons,
    };
    if (provesAbsence && relation.certainty === "present") {
      return Object.freeze({
        ...common,
        status: appeared,
        certainty: "present",
        blockingGaps: Object.freeze([]) as readonly [],
      });
    }
    if (relation.certainty === "possible" && !provesAbsence) {
      return Object.freeze({
        ...common,
        status: "indeterminate",
        certainty: "possible",
        blockingGaps,
      });
    }
    return Object.freeze({
      ...common,
      status: appeared === "added" ? "possibly-added" : "possibly-removed",
      certainty: relation.certainty,
      blockingGaps,
    });
  };

  for (const [key, relation] of afterRelations) {
    if (beforeRelations.has(key)) continue;
    rows.push(
      classify(relation, beforeKnowledge.get(cellKey(relation.from, relation.axis)), "added"),
    );
  }
  for (const [key, relation] of beforeRelations) {
    if (afterRelations.has(key)) continue;
    rows.push(
      classify(relation, afterKnowledge.get(cellKey(relation.from, relation.axis)), "removed"),
    );
  }

  // IDS. Both sides' `coverage` already carries these gap objects, and that is the
  // authoritative copy; repeating them here made the delta carry a third of its bytes
  // twice. `resolveRelevantGaps` reads them back out of the coverage they came from.
  const relevantGaps = new Set<string>();
  for (const gap of [...before.relevantGaps, ...after.relevantGaps]) relevantGaps.add(gap.id);

  return Object.freeze({
    modelTag: IMPACT_MODEL_TAG,
    before: sideEvidence(before),
    after: sideEvidence(after),
    rows: Object.freeze(
      rows.sort((left, right) =>
        canonicalBytewiseCompare(
          canonicalJson([
            left.status,
            left.axis,
            authoredRefKey(left.from),
            authoredRefKey(left.to),
          ]),
          canonicalJson([
            right.status,
            right.axis,
            authoredRefKey(right.from),
            authoredRefKey(right.to),
          ]),
        ),
      ),
    ),
    relevantGaps: Object.freeze([...relevantGaps].sort(canonicalBytewiseCompare)),
    diagnostics: Object.freeze([...before.diagnostics, ...after.diagnostics]),
  });
}

/* -------------------------------------------------------------------------- */
/* NF + effect facts provider                                                 */
/* -------------------------------------------------------------------------- */

export const PHASE_1_IMPACT_PROVIDER: ImpactProviderRevisionV1 = Object.freeze({
  providerId: "phase1-nf-effect-facts",
  providerRevision: 1,
  evidenceRevision: 2,
  algorithmRevision: IMPACT_ALGORITHM_REVISION,
});

/**
 * The domain these gaps declare, and why it is not narrower.
 *
 * Every relation this provider can record targets a module- or component-declaration on
 * every axis, so excluding the project ref, file refs and site refs is sound. Nothing
 * narrower is: `resolveModuleTarget` accepts a `path#name` runtime identity, which can name
 * a declaration of any project file, and a callback parameter can carry any authored function
 * from anywhere, so neither a file container nor a lexical-scope ref list would be a
 * sound bound on what an unseen construct could have reached. A domain that is too
 * NARROW loses reverse paths silently, so the broad one wins.
 */
const PHASE_1_GAP_DOMAIN: ImpactMayTargetDomainV1 = Object.freeze({
  kind: "container",
  container: Object.freeze({ kind: "project" }),
  declarationKinds: AUTHORED_DECLARATION_KINDS,
});

const STYLESHEET_FILE_LIMITATION_REASON =
  "the NF and effect-facts provider does not analyze stylesheet files";
const STYLESHEET_FILE_LIMITATION_AXES = Object.freeze(
  [...IMPACT_AXES].sort(canonicalBytewiseCompare),
) as unknown as readonly [ImpactAxis, ...ImpactAxis[]];

const PHASE_1_STYLESHEET_FILE_LIMITATION: ImpactDeclaredLimitationV1 = Object.freeze({
  id: impactLimitationId(
    "population",
    STYLESHEET_FILE_LIMITATION_AXES,
    STYLESHEET_FILE_LIMITATION_REASON,
  ),
  phase: "population",
  axes: STYLESHEET_FILE_LIMITATION_AXES,
  diagnostic: incompleteEvidence(
    `impact evidence incomplete at population: ${STYLESHEET_FILE_LIMITATION_REASON}`,
  ),
  mayTarget: PHASE_1_GAP_DOMAIN,
});

type ProviderImpactAxis = Exclude<ImpactAxis, "references">;

type BodyBehavioralImpactAxis = "calls" | "reads" | "writes" | "effects" | "policy";

function isBodyBehavioralImpactAxis(axis: ImpactAxis): axis is BodyBehavioralImpactAxis {
  switch (axis) {
    case "calls":
    case "reads":
    case "writes":
    case "effects":
    case "policy":
      return true;
    case "references":
    case "imports":
    case "instantiations":
    case "bindings":
    case "queries":
      return false;
  }
  const exhaustive: never = axis;
  return exhaustive;
}

/**
 * The axes a declaration's BODY owns. Exported so a consumer counting cells degraded by
 * the component-boundary limitation derives the count instead of transcribing it.
 */
export const BODY_BEHAVIORAL_IMPACT_AXES = Object.freeze(
  IMPACT_AXES.filter(isBodyBehavioralImpactAxis),
);

const COMPONENT_BODY_LIMITATION_REASON =
  "ModuleEffects cannot completely analyze this component body";

/**
 * The one limitation this provider declares.
 *
 * It holds for EVERY component subject on EVERY body-behavioural axis, unconditionally —
 * so it is a property of the analyzer, not evidence about any one subject. Declared once
 * here and referenced by id from the cells it degrades; see `ImpactDeclaredLimitationV1`
 * for why that is not a false empty and why the gate must not consult it.
 */
/**
 * Every axis this limitation degrades: the body axes it is declared over, PLUS
 * `references`, which the body degradation projects into.
 *
 * `references` belongs here because cells on that axis really do reference this
 * limitation. Declaring only the body axes made `axes` a field that read like a promise
 * and was false — and the omission was invisible, because nothing joined the roster to
 * the cells that cite it. `knowledgeFaults` now checks that join.
 */
const COMPONENT_BODY_LIMITATION_AXES = Object.freeze(
  [...BODY_BEHAVIORAL_IMPACT_AXES, "references" as const]
    .filter((axis, at, all) => all.indexOf(axis) === at)
    .sort(canonicalBytewiseCompare),
) as unknown as readonly [ImpactAxis, ...ImpactAxis[]];

export const PHASE_1_COMPONENT_BODY_LIMITATION: ImpactDeclaredLimitationV1 = Object.freeze({
  id: impactLimitationId(
    "population",
    COMPONENT_BODY_LIMITATION_AXES,
    COMPONENT_BODY_LIMITATION_REASON,
  ),
  phase: "population" as const,
  axes: COMPONENT_BODY_LIMITATION_AXES,
  // NO axis prefix. `gapDiagnostic` opens with the one axis a gap belongs to; a
  // limitation spans `axes`, so borrowing one of their names states a falsehood — the
  // message used to open "references impact evidence incomplete" while declaring five
  // axes that did not include it.
  diagnostic: incompleteEvidence(
    `impact evidence incomplete at population: ${COMPONENT_BODY_LIMITATION_REASON}`,
  ),
  mayTarget: PHASE_1_GAP_DOMAIN,
});

// These reasons are deliberately SUBJECT-FREE: makes a limitation id a
// function of phase, axes and reason and explicitly not of any subject, so one
// limitation is paid for once however many cells it degrades. They therefore cannot
// name the path or declaration they came from.
//
// What they can do is say so in prose. They used to spell that genericity as `<path>`
// and `<X>`, which reads to the authoring model as a message whose substitution
// FAILED — and it arrives on every preview and apply, so the natural reading is "the
// tool is broken." Same information, same one-id-per-class contract, without inviting
// a bug report.
const COMPONENT_DECLARATION_SIGNATURE_LIMITATION_REASON =
  "ModuleEffects describe no component-body signature for some declaration in this file";
const SERVER_OPERATION_SIGNATURE_LIMITATION_REASON =
  "ModuleEffects omit some server-operation signature in this file";
const MEMBER_CALLEE_LIMITATION_REASON =
  "some subject contains a member callee the analyzer cannot resolve";
const COMPONENT_QUERY_SOURCE_LIMITATION_REASON = "some query declaration has no addressable source";
const POLICY_LIMITATION_REASON = "ModuleEffects record no policy relations";

const SIGNATURE_LIMITATION_AXES = Object.freeze(
  [
    "effects" as const,
    "policy" as const,
    "reads" as const,
    "writes" as const,
    "references" as const,
  ]
    .filter((axis, at, all) => all.indexOf(axis) === at)
    .sort(canonicalBytewiseCompare),
) as unknown as readonly [ImpactAxis, ...ImpactAxis[]];
const MEMBER_CALLEE_LIMITATION_AXES = Object.freeze(
  ["calls" as const, "references" as const].sort(canonicalBytewiseCompare),
) as unknown as readonly [ImpactAxis, ...ImpactAxis[]];
const COMPONENT_QUERY_SOURCE_LIMITATION_AXES = Object.freeze(
  ["queries" as const, "references" as const].sort(canonicalBytewiseCompare),
) as unknown as readonly [ImpactAxis, ...ImpactAxis[]];
const POLICY_LIMITATION_AXES = Object.freeze(["policy" as const]) as unknown as readonly [
  ImpactAxis,
  ...ImpactAxis[],
];

export const PHASE_1_COMPONENT_DECLARATION_SIGNATURE_LIMITATION: ImpactDeclaredLimitationV1 =
  Object.freeze({
    id: impactLimitationId(
      "observation",
      SIGNATURE_LIMITATION_AXES,
      COMPONENT_DECLARATION_SIGNATURE_LIMITATION_REASON,
    ),
    phase: "observation" as const,
    axes: SIGNATURE_LIMITATION_AXES,
    diagnostic: incompleteEvidence(
      `impact evidence incomplete at observation: ${COMPONENT_DECLARATION_SIGNATURE_LIMITATION_REASON}`,
    ),
    mayTarget: PHASE_1_GAP_DOMAIN,
  });

export const PHASE_1_SERVER_OPERATION_SIGNATURE_LIMITATION: ImpactDeclaredLimitationV1 =
  Object.freeze({
    id: impactLimitationId(
      "observation",
      SIGNATURE_LIMITATION_AXES,
      SERVER_OPERATION_SIGNATURE_LIMITATION_REASON,
    ),
    phase: "observation" as const,
    axes: SIGNATURE_LIMITATION_AXES,
    diagnostic: incompleteEvidence(
      `impact evidence incomplete at observation: ${SERVER_OPERATION_SIGNATURE_LIMITATION_REASON}`,
    ),
    mayTarget: PHASE_1_GAP_DOMAIN,
  });

export const PHASE_1_MEMBER_CALLEE_LIMITATION: ImpactDeclaredLimitationV1 = Object.freeze({
  id: impactLimitationId(
    "resolution",
    MEMBER_CALLEE_LIMITATION_AXES,
    MEMBER_CALLEE_LIMITATION_REASON,
  ),
  phase: "resolution" as const,
  axes: MEMBER_CALLEE_LIMITATION_AXES,
  diagnostic: incompleteEvidence(
    `impact evidence incomplete at resolution: ${MEMBER_CALLEE_LIMITATION_REASON}`,
  ),
  mayTarget: PHASE_1_GAP_DOMAIN,
});

const PHASE_1_COMPONENT_QUERY_SOURCE_LIMITATION: ImpactDeclaredLimitationV1 = Object.freeze({
  id: impactLimitationId(
    "observation",
    COMPONENT_QUERY_SOURCE_LIMITATION_AXES,
    COMPONENT_QUERY_SOURCE_LIMITATION_REASON,
  ),
  phase: "observation" as const,
  axes: COMPONENT_QUERY_SOURCE_LIMITATION_AXES,
  diagnostic: incompleteEvidence(
    `impact evidence incomplete at observation: ${COMPONENT_QUERY_SOURCE_LIMITATION_REASON}`,
  ),
  mayTarget: PHASE_1_GAP_DOMAIN,
});

/**
 * Nothing records a `policy` relation yet, so a present signature still leaves the
 * `policy` cell unresolved. Declared until a producer of policy relations exists. It
 * covers `policy` alone: `references` does not inherit it (see the projection below).
 */
export const PHASE_1_POLICY_LIMITATION: ImpactDeclaredLimitationV1 = Object.freeze({
  id: impactLimitationId("observation", POLICY_LIMITATION_AXES, POLICY_LIMITATION_REASON),
  phase: "observation" as const,
  axes: POLICY_LIMITATION_AXES,
  diagnostic: incompleteEvidence(
    `impact evidence incomplete at observation: ${POLICY_LIMITATION_REASON}`,
  ),
  mayTarget: PHASE_1_GAP_DOMAIN,
});

const EFFECTS_ANALYSIS_OFF_LIMITATION_REASON =
  "effects analysis is off (admission.effectsAnalysis), so no file has a signature";

/**
 * Off mode runs no effects analysis, so every body's signature axes are unknown. It is a
 * limitation of the mode, not something this analysis ran into, so it gates no change.
 */
export const EFFECTS_ANALYSIS_OFF_LIMITATION: ImpactDeclaredLimitationV1 = Object.freeze({
  id: impactLimitationId(
    "observation",
    SIGNATURE_LIMITATION_AXES,
    EFFECTS_ANALYSIS_OFF_LIMITATION_REASON,
  ),
  phase: "observation" as const,
  axes: SIGNATURE_LIMITATION_AXES,
  diagnostic: incompleteEvidence(
    `impact evidence incomplete at observation: ${EFFECTS_ANALYSIS_OFF_LIMITATION_REASON}`,
  ),
  mayTarget: PHASE_1_GAP_DOMAIN,
});

type BodyAxisEvidenceSource = "call-walk" | "effect-signature";

/**
 * WHICH EVIDENCE OWNS EACH BODY AXIS. The five body-behavioural axes do not share a
 * source, and treating them as one bucket makes every claim about one of them a claim
 * about all five.
 *
 * - `calls` is owned by the NF call walk. `directCallObservations` is total over
 *   `NormKind` and every construct it meets either records a target through the
 *   resolve-or-degrade chokepoint or records an `unresolved` observation, so a walk
 *   that finished with nothing unresolved HAS established the complete call
 *   inventory. `ModuleEffects` adds call EDGES on top of that; it does not supply the
 *   completeness, and what it would have added the NF walk already marks unresolved
 *   (a `ref.focus()` method call is a `Member` callee, which degrades).
 * - `reads` / `writes` / `effects` / `policy` are owned by the `ModuleEffects`
 *   signature and have no other source at all. No NF walk can enumerate them.
 *
 * So a missing signature is silence about four axes and says nothing about the fifth.
 * Degrading `calls` for it claimed the producer had not looked when observation had
 * completed with a complete inventory — the mirror image of the false empty this
 * producer exists to prevent, and PERMANENT for the subject classes `ModuleEffects`
 * never keys at all (`InlineServerCallableDecl`, every
 * component-body name).
 *
 * `BodyBehavioralImpactAxis` is closed and this terminates in `never`: a new body
 * axis must name its evidence source rather than inherit one.
 */
function bodyAxisEvidenceSource(axis: BodyBehavioralImpactAxis): BodyAxisEvidenceSource {
  switch (axis) {
    case "calls":
      return "call-walk";
    case "reads":
    case "writes":
    case "effects":
    case "policy":
      return "effect-signature";
  }
  const exhaustive: never = axis;
  return exhaustive;
}

/** The axes a missing or impossible `ModuleEffects` signature actually silences. */
const SIGNATURE_EVIDENCE_AXES = Object.freeze(
  BODY_BEHAVIORAL_IMPACT_AXES.filter((axis) => bodyAxisEvidenceSource(axis) === "effect-signature"),
);

type DirectCallObservation =
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "structural"; readonly name: string }
  | { readonly kind: "field"; readonly name: string }
  | { readonly kind: "unresolved"; readonly description: string };

function observationKey(observation: DirectCallObservation): string {
  switch (observation.kind) {
    case "named":
      return `named:${observation.name}`;
    case "structural":
      return `structural:${observation.name}`;
    case "field":
      return `field:${observation.name}`;
    case "unresolved":
      return `unresolved:${observation.description}`;
  }
  const exhaustive: never = observation;
  return exhaustive;
}

type ImpactDeclarationDisposition =
  | { readonly kind: "walk-calls" }
  | { readonly kind: "query" }
  | { readonly kind: "component-boundary" }
  | { readonly kind: "declarative" };

/**
 * The inventory kind is closed; every authored declaration must choose a walk disposition.
 *
 * This says WHAT TO WALK. It deliberately no longer says whether the row needs a
 * `ModuleEffects` signature: that is a property of the row's NF node, not of its
 * inventory kind, and keeping the two answers in one table is what made
 * `server-operation` — which covers `InlineServerCallableDecl` and native action leaves —
 * unable to give either of them the right answer. See
 * {@link executableBodyDisposition}.
 */
function impactDeclarationDisposition(
  kind: AuthoredDeclarationInventoryRow["kind"],
): ImpactDeclarationDisposition {
  switch (kind) {
    case "createMemo":
    case "effect":
    case "fn":
    case "class":
    case "server-operation":
      return Object.freeze({ kind: "walk-calls" });
    case "server-query":
      return Object.freeze({ kind: "query" });
    case "component":
      return Object.freeze({ kind: "component-boundary" });
    case "signal":
    case "entity":
    // An enum's members are constants: it calls nothing.
    case "enum":
      return Object.freeze({ kind: "declarative" });
  }
  const exhaustive: never = kind;
  return exhaustive;
}

export type ExecutableBodyDisposition = "executable-body" | "not-a-body";

/**
 * Does this NF node OPEN an executable body — a region whose reads, writes, effects
 * and policy only a `ModuleEffects` signature can describe?
 *
 * This is a second, independent question about a declaration and the inventory kind
 * cannot answer it. `server-operation` covers both `InlineServerCallableDecl` — a real
 * `"use server"` body which `analyzeModule` measurably does NOT analyze
 * ([#641](../../..): `functions` has no key for it) — and
 * a native action leaf, which wraps an exact lowering call and has no body of
 * its own. #641 forbids the one-character fix of flipping a kind-level
 * `requiresEffects` precisely because it would demand of `saveAction` a signature
 * that can never exist. Asking the NODE separates them, and it also catches
 * `action(async (): Promise<T> => { "use server"; ... })`, whose inline body has no
 * signature either (measured: `analyzeModule(...).functions` holds only the
 * surrounding plain functions).
 *
 * `NormKind` is closed and this switch terminates in `never`, so a new syntax kind
 * must DECLARE whether it opens a body rather than inherit "no" by omission.
 */
export function executableBodyDisposition(kind: NormKind): ExecutableBodyDisposition {
  switch (kind) {
    case "FuncDecl":
    case "InlineServerCallableDecl":
    case "InlineServerFunction":
    case "ComponentDecl":
    case "Arrow":
    case "FunctionExpr":
    // A class runs its heritage and static initializers; each member is a body of its own.
    case "ClassDecl":
    case "ClassField":
    case "ClassMethod":
    case "ClassConstructor":
    case "ClassComputedField":
    case "ClassComputedMethod":
    case "ClassMethodOverload":
      return "executable-body";
    // Enum member initializers are constant expressions: they run nothing.
    case "EnumDecl":
    case "EnumMember":
    case "Super":
    case "Module":
    case "Block":
    case "Missing":
    case "ExprStmt":
    case "Return":
    case "Throw":
    case "Try":
    case "If":
    case "While":
    case "ForOf":
    case "For":
    case "SwitchStmt":
    case "Case":
    case "Default":
    case "Break":
    case "Continue":
    case "ComponentParams":
    case "ComponentPropsParam":
    case "Ident":
    case "This":
    case "ImportMetaEnv":
    case "NumLit":
    case "StrLit":
    case "RegexLit":
    case "BoolLit":
    case "NullLit":
    case "TemplateLit":
    case "TaggedTemplate":
    case "Unary":
    case "Await":
    case "Yield":
    case "Binary":
    case "Logical":
    case "Cond":
    case "Assign":
    case "Update":
    case "Call":
    case "CollectionDecl":
    case "DynamicImport":
    case "New":
    case "Member":
    case "PrivateMember":
    case "Index":
    case "OptionalChain":
    case "ChainMember":
    case "ChainIndex":
    case "ChainCall":
    case "ParamList":
    case "Param":
    case "PatternParam":
    case "ObjectLit":
    case "Prop":
    // A method's body opens in its FunctionExpr child.
    case "MethodProp":
    case "ComputedProp":
    case "ComputedMethodProp":
    case "ArrayLit":
    case "TypeAnn":
    case "TypeArgs":
    case "TypeParams":
    case "TypeParam":
    case "AsExpr":
    case "NonNull":
    case "Element":
    case "AttrList":
    case "Fragment":
    case "Attr":
    case "SpreadAttr":
    case "JsxText":
    case "RefWire":
    case "PropRead":
    case "Spread":
    case "CoreActionDecl":
    case "RouterClientActionDecl":
    case "RouterServerActionDecl":
    case "RouterClientQueryDecl":
    case "RouterServerQueryDecl":
    case "VarDecl":
    case "VarDeclList":
    case "ArrayPattern":
    case "AssignArrayPattern":
    case "AssignObjectPattern":
    case "AssignPatternProp":
    case "AssignDefault":
    case "AssignRest":
    case "ObjectPattern":
    case "PatternProp":
    case "PatternDefault":
    case "RestElement":
    case "TypeAliasDecl":
    case "InterfaceDecl":
    case "InterfaceHeritageList":
    case "InterfaceMembers":
    case "GlobalAugmentation":
    case "FuncOverload":
    case "AmbientVar":
    // Type space: below the type edge.
    case "ComputedPatternProp":
    case "TypeRef":
    case "TypeKeyword":
    case "LiteralType":
    case "TemplateType":
    case "UnionType":
    case "IntersectionType":
    case "ArrayType":
    case "TupleType":
    case "OptionalType":
    case "RestType":
    case "NamedTupleMember":
    case "FunctionType":
    case "ConstructorType":
    case "ObjectType":
    case "PropertySig":
    case "MethodSig":
    case "GetterSig":
    case "SetterSig":
    case "CallSig":
    case "ConstructSig":
    case "IndexSig":
    case "ComputedPropertySig":
    case "ComputedMethodSig":
    case "ComputedGetterSig":
    case "ComputedSetterSig":
    case "ComputedName":
    case "TypeOperator":
    case "IndexedAccessType":
    case "ConditionalType":
    case "InferType":
    case "MappedType":
    case "TypeQuery":
    case "ImportType":
    case "ImportAttrs":
    case "ThisType":
    case "TypePredicate":
    case "ImportDecl":
    case "NamespaceImportDecl":
    case "SideEffectImport":
    case "Instance":
    case "InstanceMember":
    case "Assembly":
      return "not-a-body";
  }
  const exhaustive: never = kind;
  return exhaustive;
}

/**
 * A declaration carries a body when any node in its own subtree opens one. The
 * enclosing kinds above are containers: `createMemo(() => count() * 2)` is a
 * call whose behaviour lives in the `Arrow` beneath it, and the reads that
 * arrow performs are exactly what no NF walk can enumerate.
 */
function carriesExecutableBody(node: NormNode): boolean {
  return (
    executableBodyDisposition(node.kind as NormKind) === "executable-body" ||
    someRuntimeChild(node, carriesExecutableBody)
  );
}

type CallHeadObservation =
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "unresolved"; readonly description: string };

type ImpactWalkNodeDisposition =
  | "call"
  | "optional-chain"
  | "structural-reference"
  | "native-data-declaration"
  | "skipped-declaration"
  | "recurse";

/** `NormKind` is closed; a new syntax kind must declare its impact-walk treatment here. */
function impactWalkNodeDisposition(kind: NormKind): ImpactWalkNodeDisposition {
  switch (kind) {
    case "Call":
    // A collection declaration lowers to a call; its operands are the name, fields and options.
    case "CollectionDecl":
    case "DynamicImport":
    case "New":
    case "TaggedTemplate":
      return "call";
    case "OptionalChain":
      return "optional-chain";
    // Native data leaves own their lowering head. It is structural syntax, not
    // a dependency on the reserved `action` / `query` helper. The call's
    // arguments are visited below by `directCallObservations`.
    case "CoreActionDecl":
    case "RouterClientActionDecl":
    case "RouterServerActionDecl":
    case "RouterClientQueryDecl":
    case "RouterServerQueryDecl":
      return "native-data-declaration";
    case "FuncDecl":
    case "InlineServerCallableDecl":
    case "InlineServerFunction":
    case "ComponentDecl":
    case "ClassDecl":
    case "EnumDecl":
      return "skipped-declaration";
    // Reached only below an EnumDecl.
    case "EnumMember":
    // Reached only below a ClassDecl.
    case "ClassField":
    case "ClassMethod":
    case "ClassConstructor":
    case "ClassComputedField":
    case "ClassComputedMethod":
    case "ClassMethodOverload":
    case "Super":
    case "Module":
    case "Block":
    case "Missing":
    case "ExprStmt":
    case "Return":
    case "Throw":
    case "Try":
    case "If":
    case "While":
    case "ForOf":
    case "For":
    case "VarDeclList":
    case "SwitchStmt":
    case "Case":
    case "Default":
    case "Break":
    case "Continue":
    case "ComponentParams":
    case "ComponentPropsParam":
    case "Ident":
    case "This":
    case "ImportMetaEnv":
    case "NumLit":
    case "StrLit":
    case "RegexLit":
    case "BoolLit":
    case "NullLit":
    case "TemplateLit":
    case "Unary":
    case "Await":
    case "Yield":
    case "Binary":
    case "Logical":
    case "Cond":
    case "Assign":
    case "Update":
    case "Member":
    case "PrivateMember":
    case "Index":
    case "ChainMember":
    case "ChainIndex":
    case "ChainCall":
    case "Arrow":
    case "FunctionExpr":
    case "ParamList":
    case "Param":
    case "PatternParam":
    case "ObjectLit":
    case "Prop":
    case "MethodProp":
    case "ComputedProp":
    case "ComputedMethodProp":
    case "ArrayLit":
    case "TypeAnn":
    case "TypeArgs":
    case "TypeParams":
    case "TypeParam":
    case "AsExpr":
    case "NonNull":
    case "Element":
    case "AttrList":
    case "Fragment":
    case "Attr":
    case "SpreadAttr":
    case "JsxText":
    case "RefWire":
    case "PropRead":
    case "Spread":
    case "VarDecl":
    case "ArrayPattern":
    case "AssignArrayPattern":
    case "AssignObjectPattern":
    case "AssignPatternProp":
    case "AssignDefault":
    case "AssignRest":
    case "ObjectPattern":
    case "PatternProp":
    case "PatternDefault":
    case "RestElement":
    case "TypeAliasDecl":
    case "InterfaceDecl":
    case "InterfaceHeritageList":
    case "InterfaceMembers":
    case "GlobalAugmentation":
    case "FuncOverload":
    case "AmbientVar":
    // Type space: below the type edge.
    case "ComputedPatternProp":
    case "TypeRef":
    case "TypeKeyword":
    case "LiteralType":
    case "TemplateType":
    case "UnionType":
    case "IntersectionType":
    case "ArrayType":
    case "TupleType":
    case "OptionalType":
    case "RestType":
    case "NamedTupleMember":
    case "FunctionType":
    case "ConstructorType":
    case "ObjectType":
    case "PropertySig":
    case "MethodSig":
    case "GetterSig":
    case "SetterSig":
    case "CallSig":
    case "ConstructSig":
    case "IndexSig":
    case "ComputedPropertySig":
    case "ComputedMethodSig":
    case "ComputedGetterSig":
    case "ComputedSetterSig":
    case "ComputedName":
    case "TypeOperator":
    case "IndexedAccessType":
    case "ConditionalType":
    case "InferType":
    case "MappedType":
    case "TypeQuery":
    case "ImportType":
    case "ImportAttrs":
    case "ThisType":
    case "TypePredicate":
    case "ImportDecl":
    case "NamespaceImportDecl":
    case "SideEffectImport":
    case "Instance":
    case "InstanceMember":
    case "Assembly":
      return "recurse";
  }
  const exhaustive: never = kind;
  return exhaustive;
}

/** Runtime arguments of a call; a collection declaration's are its name, fields and options. */
function callRuntimeOperands(node: NormNode): readonly NormNode[] {
  if (CollectionDecl.is(node)) {
    const options = CollectionDecl.options(node);
    return options === undefined
      ? [CollectionDecl.name(node), CollectionDecl.fields(node)]
      : [CollectionDecl.name(node), CollectionDecl.fields(node), options];
  }
  if (Call.is(node)) return Call.args(node);
  if (New.is(node)) return New.args(node);
  if (ChainCall.is(node)) return ChainCall.args(node);
  return [];
}

/**
 * The head a call observes, or `undefined` for a collection declaration: it declares a
 * collection and names no callee, as with the native data leaves above.
 */
function callHeadObservation(node: NormNode): CallHeadObservation | undefined {
  if (CollectionDecl.is(node)) return undefined;
  const callee = Call.is(node) ? Call.callee(node) : New.is(node) ? New.callee(node) : undefined;
  const name = callee !== undefined && Ident.is(callee) ? Ident.name(callee) : undefined;
  if (name === undefined) {
    return Object.freeze({
      kind: "unresolved",
      description: `${callee?.kind ?? "missing"} callee`,
    });
  }
  return Object.freeze({ kind: "named", name });
}

function containsCall(node: NormNode): boolean {
  const disposition = impactWalkNodeDisposition(node.kind as NormKind);
  if (disposition === "call") return true;
  if (
    disposition === "optional-chain" &&
    OptionalChain.is(node) &&
    OptionalChain.segments(node).some((segment) => ChainCall.is(segment))
  )
    return true;
  return someRuntimeChild(node, containsCall);
}

function directCallObservations(
  declaration: NormNode,
  options?: { readonly skipRootInitializerCallee?: boolean },
): readonly DirectCallObservation[] {
  const observations = new Map<string, DirectCallObservation>();
  const record = (observation: DirectCallObservation): void => {
    observations.set(observationKey(observation), observation);
  };
  const recordCallHead = (observation: CallHeadObservation): void => {
    switch (observation.kind) {
      case "named":
        record(observation);
        return;
      case "unresolved":
        record(observation);
        return;
      default: {
        const exhaustive: never = observation;
        return exhaustive;
      }
    }
  };
  const visit = (node: NormNode, root: boolean): void => {
    if (
      root &&
      options?.skipRootInitializerCallee === true &&
      VarDecl.is(node) &&
      VarDecl.init(node) !== undefined
    ) {
      const initializer = unwrapAsExpr(VarDecl.init(node)!);
      if (impactWalkNodeDisposition(initializer.kind as NormKind) === "call") {
        for (const argument of callRuntimeOperands(initializer)) visit(argument, false);
        return;
      }
    }
    const disposition = impactWalkNodeDisposition(node.kind as NormKind);
    switch (disposition) {
      case "structural-reference":
        forEachRuntimeChild(node, (child) => {
          if (Ident.is(child)) record({ kind: "structural", name: Ident.name(child) });
        });
        break;
      case "native-data-declaration": {
        // Structural classification observes the exact native Call but does not treat its reserved
        // lowering head as an authored dependency. Nested argument calls still
        // contribute their ordinary observations.
        const call = CoreActionDecl.is(node)
          ? CoreActionDecl.call(node)
          : RouterDeclaration.is(node)
            ? RouterDeclaration.call(node)
            : undefined;
        if (call !== undefined) {
          for (const argument of callRuntimeOperands(call)) visit(argument, false);
        }
        return;
      }
      case "skipped-declaration":
        if (!root) {
          if (containsCall(node)) {
            record({
              kind: "unresolved",
              description: `calls in skipped ${node.kind} subtree`,
            });
          }
          return;
        }
        break;
      case "call": {
        const observation = callHeadObservation(node);
        if (observation !== undefined) {
          recordCallHead(observation);
        }
        break;
      }
      case "optional-chain": {
        if (!OptionalChain.is(node)) break;
        const base = OptionalChain.base(node);
        let bareCallee = Ident.is(base) ? Ident.name(base) : undefined;
        for (const segment of OptionalChain.segments(node)) {
          if (ChainCall.is(segment)) {
            const observation: CallHeadObservation =
              bareCallee === undefined
                ? Object.freeze({
                    kind: "unresolved",
                    description: "OptionalChain callee",
                  })
                : Object.freeze({ kind: "named", name: bareCallee });
            recordCallHead(observation);
            bareCallee = undefined;
          } else {
            // A member or index segment changes the callable from the bare base
            // binding to a value-selected receiver, matching ordinary Member/Index.
            bareCallee = undefined;
          }
        }
        break;
      }
      case "recurse":
        break;
      default: {
        const exhaustive: never = disposition;
        return exhaustive;
      }
    }
    forEachRuntimeChild(node, (child) => visit(child, false));
  };
  visit(declaration, true);
  return Object.freeze(
    [...observations.entries()]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([, observation]) => Object.freeze(observation)),
  );
}

/**
 * A no-op disposition is a CLAIM that a row holds no behaviour, and a
 * claim that nothing verifies is forbidden: a declarative row that does hold a call would
 * otherwise report an exact empty over it.
 *
 * The row's own lowering call is the construct being declared rather than a
 * dependency on a peer — `const Task = entity("task", {...})` does not depend on
 * `entity` — so its callee is exempt. Its ARGUMENTS are not, and neither is a
 * call reached any other way: the exemption is positional (a direct child of the
 * declaration), never a name, so a lowering this walk has never heard of cannot
 * widen it. Everything surviving that is residue the arm must not silently drop.
 */
function declarativeResidueObservations(
  node: NormNode,
  namesAuthoredObject: (name: string) => boolean,
): readonly DirectCallObservation[] {
  const subjects: NormNode[] = [];
  forEachRuntimeChild(node, (child) => {
    if (impactWalkNodeDisposition(child.kind as NormKind) === "call") {
      subjects.push(...callRuntimeOperands(child));
    } else {
      subjects.push(child);
    }
  });
  const residue = new Map<string, DirectCallObservation>();
  for (const subject of subjects) {
    for (const observation of directCallObservations(subject)) {
      residue.set(observationKey(observation), observation);
    }
    for (const observation of declarativeFieldReferences(subject, namesAuthoredObject)) {
      residue.set(observationKey(observation), observation);
    }
  }
  return Object.freeze(
    [...residue.entries()]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([, observation]) => Object.freeze(observation)),
  );
}

type FieldValueDisposition = "name" | "compose" | "literal" | "owned-elsewhere" | "opaque";

/**
 * What a node sitting in a FIELD VALUE position contributes to the peers a
 * declarative row names. `NormKind` is closed and this switch terminates in a
 * `never`, so a new syntax kind must declare its field treatment rather than
 * inherit silence — the previous spelling of this walk was a hand-written
 * container list with a `default: return`, which is the same defect it was
 * written to close, and it left seven admitted shapes reporting exact emptiness
 * over live peers (`ComputedProp`, `Cond`, `Logical`, `TemplateLit`, `Index`,
 * `Unary`, and bare `Attr` values).
 *
 * - `name` — an `Ident` here IS the peer.
 * - `compose` — pure value composition; every child is itself a field value, so
 *   recursion finds names that are really named.
 * - `literal` — carries no name. Genuinely nothing to see, and saying so is a
 *   decision rather than a default.
 * - `owned-elsewhere` — another walk already records this subtree, so recording
 *   it again would double-count. `Call` heads belong to the call walk; a `Member`
 *   base is the ambient type namespace (`t.string` is `Member[string] ->
 *   Ident[t]`), and opening it would resolve `t` to nothing and degrade every
 *   entity-bearing subject. The local-object spelling `ns.Thing` is the known
 *   cost of that cut and is filed.
 * - `opaque` — binds its own names or is otherwise not a peer-naming position,
 *   so an `Ident` under it may be a local rather than a peer. Never silent: the
 *   caller records a degradation instead of guessing.
 */
function fieldValueDisposition(kind: NormKind): FieldValueDisposition {
  switch (kind) {
    // A receiver may carry any authored value; it has no lexical peer name.
    // Keep that unresolved dependency visible instead of claiming literal absence.
    case "This":
    case "Super":
      return "opaque";
    case "Ident":
      return "name";
    case "ObjectLit":
    case "ArrayLit":
    case "Prop":
    // A method's FunctionExpr child records as opaque.
    case "MethodProp":
    case "ComputedProp":
    case "ComputedMethodProp":
    case "Spread":
    case "Cond":
    case "Logical":
    case "Binary":
    case "Unary":
    case "AsExpr":
    case "NonNull":
    case "TemplateLit":
    case "Index":
    case "Attr":
    case "SpreadAttr":
    case "ChainIndex":
      return "compose";
    case "NumLit":
    case "StrLit":
    case "RegexLit":
    case "BoolLit":
    case "NullLit":
    case "JsxText":
    case "Missing":
    case "TypeAnn":
    case "TypeArgs":
    case "TypeParams":
    case "TypeParam":
    case "ChainMember":
    // `import.meta.env` is a constant that names no lexical peer.
    case "ImportMetaEnv":
      return "literal";
    case "Call":
    case "CollectionDecl":
    case "DynamicImport":
    case "New":
    case "TaggedTemplate":
    case "Member":
    case "PrivateMember":
    case "OptionalChain":
    case "ChainCall":
      return "owned-elsewhere";
    case "Module":
    case "Block":
    case "VarDecl":
    case "ExprStmt":
    case "Return":
    case "Throw":
    case "Try":
    case "If":
    case "While":
    case "ForOf":
    case "For":
    case "VarDeclList":
    case "SwitchStmt":
    case "Case":
    case "Default":
    case "Break":
    case "Continue":
    case "FuncDecl":
    case "InlineServerCallableDecl":
    case "InlineServerFunction":
    case "ComponentDecl":
    case "ClassDecl":
    case "ClassField":
    case "ClassMethod":
    case "ClassConstructor":
    case "ClassComputedField":
    case "ClassComputedMethod":
    case "ClassMethodOverload":
    case "ComponentParams":
    case "ComponentPropsParam":
    case "Await":
    case "Yield":
    case "Assign":
    case "Update":
    case "Arrow":
    case "FunctionExpr":
    case "ParamList":
    case "Param":
    case "PatternParam":
    case "ArrayPattern":
    case "AssignArrayPattern":
    case "AssignObjectPattern":
    case "AssignPatternProp":
    case "AssignDefault":
    case "AssignRest":
    case "ObjectPattern":
    case "PatternProp":
    case "PatternDefault":
    case "RestElement":
    case "Element":
    case "AttrList":
    case "Fragment":
    case "RefWire":
    case "PropRead":
    case "CoreActionDecl":
    case "RouterClientActionDecl":
    case "RouterServerActionDecl":
    case "RouterClientQueryDecl":
    case "RouterServerQueryDecl":
    case "TypeAliasDecl":
    case "InterfaceDecl":
    case "InterfaceHeritageList":
    case "InterfaceMembers":
    case "GlobalAugmentation":
    case "FuncOverload":
    case "AmbientVar":
    // Type space: below the type edge.
    case "ComputedPatternProp":
    case "TypeRef":
    case "TypeKeyword":
    case "LiteralType":
    case "TemplateType":
    case "UnionType":
    case "IntersectionType":
    case "ArrayType":
    case "TupleType":
    case "OptionalType":
    case "RestType":
    case "NamedTupleMember":
    case "FunctionType":
    case "ConstructorType":
    case "ObjectType":
    case "PropertySig":
    case "MethodSig":
    case "GetterSig":
    case "SetterSig":
    case "CallSig":
    case "ConstructSig":
    case "IndexSig":
    case "ComputedPropertySig":
    case "ComputedMethodSig":
    case "ComputedGetterSig":
    case "ComputedSetterSig":
    case "ComputedName":
    case "TypeOperator":
    case "IndexedAccessType":
    case "ConditionalType":
    case "InferType":
    case "MappedType":
    case "TypeQuery":
    case "ImportType":
    case "ImportAttrs":
    case "ThisType":
    case "TypePredicate":
    case "ImportDecl":
    case "NamespaceImportDecl":
    case "SideEffectImport":
    case "Instance":
    case "InstanceMember":
    case "Assembly":
    // An enum binds its member names.
    case "EnumDecl":
    case "EnumMember":
      return "opaque";
  }
  const exhaustive: never = kind;
  return exhaustive;
}

/**
 * A declarative row names peers by BARE IDENT as well as by call:
 * `entity("deal", { company: Company })` depends on `Company` with no `Call`
 * anywhere in the row, so a residue walk that records only call heads sees
 * nothing and the row reports exact emptiness over a live edge.
 *
 * Every field position resolves through `fieldValueDisposition`, so the only way
 * to contribute nothing is for a kind to be *declared* as contributing nothing.
 */
/**
 * Does an effective attribute's occurrence path select an explicit `Attr`, rather than a key
 * supplied by a spread? The path starts at its attribute's `Element.attrPath`.
 */
function isExplicitAttributeOccurrence(
  element: KindNode<"Element">,
  occurrencePath: readonly number[],
): boolean {
  for (let index = 0; index < Element.attrCount(element); index += 1) {
    const attributePath = Element.attrPath(element, index);
    if (attributePath.every((step, at) => occurrencePath[at] === step)) {
      return Attr.is(Element.attr(element, index));
    }
  }
  return false;
}

function declarativeFieldReferences(
  node: NormNode,
  namesAuthoredObject: (name: string) => boolean,
): readonly DirectCallObservation[] {
  const found = new Map<string, DirectCallObservation>();
  const record = (observation: DirectCallObservation): void => {
    found.set(observationKey(observation), observation);
  };
  const fieldValue = (value: NormNode): void => {
    const disposition = fieldValueDisposition(value.kind as NormKind);
    switch (disposition) {
      case "name":
        // Resolve-or-SKIP, not resolve-or-degrade, and the distinction is the
        // difference between a useful cell and a permanently unknown one. A field
        // value Ident that names no authored object is a plain local value
        // (`const label = "hello"` in `data={{ label, n }}`), and a local value is
        // not an unaddressable dependency — it is not a dependency. Recording it
        // would open a resolution gap on a shape as ordinary as an object
        // attribute, which is false rather than merely imprecise. This is a
        // decision about what COUNTS as an observation, taken before the
        // chokepoint; every name that does count still degrades through it.
        if (Ident.is(value) && namesAuthoredObject(Ident.name(value))) {
          record({ kind: "field", name: Ident.name(value) });
        }
        return;
      case "compose":
        forEachRuntimeChild(value, fieldValue);
        return;
      case "literal":
      case "owned-elsewhere":
        return;
      case "opaque":
        // Not a guess in either direction: an Ident under here may be a local,
        // so naming it would be wrong and dropping it would be silent.
        record({ kind: "unresolved", description: `field value ${value.kind}` });
        return;
      default: {
        const exhaustive: never = disposition;
        return exhaustive;
      }
    }
  };
  const visit = (current: NormNode): void => {
    // A field is anything whose value position a declarative row can address:
    // object entries under a lowering argument, and element attributes.
    // Object methods are field entries too: their FunctionExpr value records as opaque.
    if (
      Prop.is(current) ||
      MethodProp.is(current) ||
      ComputedProp.is(current) ||
      ComputedMethodProp.is(current) ||
      Attr.is(current) ||
      SpreadAttr.is(current)
    ) {
      forEachRuntimeChild(current, fieldValue);
      return;
    }
    forEachRuntimeChild(current, visit);
  };
  visit(node);
  return Object.freeze(
    [...found.entries()]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([, observation]) => Object.freeze(observation)),
  );
}

/**
 * An injective key for one row of the authored walk. Scope is part of the key: the
 * predecessor spelled it `${modulePath}#${localName}` for module rows only, which is
 * both lossy (a component body declaration and a module declaration of the same name
 * collide) and partial (component rows had no key at all).
 *
 * Both SIDES of the population join key through this one function — the walk row
 * below and the impact seed in {@link seedWalkCoverage}. Spelling the key twice is
 * how two lists that must agree stop agreeing.
 */
function declarationWalkKeyOf(
  modulePath: string,
  componentName: string | undefined,
  localName: string,
): string {
  return componentName === undefined
    ? JSON.stringify(["module", modulePath, localName])
    : JSON.stringify(["component", modulePath, componentName, localName]);
}

function declarationWalkKey(ref: AuthoredDeclarationRef): string {
  switch (ref.scope) {
    case "module":
      return declarationWalkKeyOf(ref.modulePath, undefined, ref.localName);
    case "component":
      return declarationWalkKeyOf(ref.modulePath, ref.componentName, ref.localName);
  }
  const exhaustive: never = ref;
  return exhaustive;
}

/** Which observed population, if any, is expected to have covered one impact seed. */
export type SeedWalkCoverage =
  | { readonly kind: "walked-declaration"; readonly walkKey: string }
  | { readonly kind: "derived-file"; readonly path: string }
  | { readonly kind: "stylesheet-file" }
  | { readonly kind: "visited-site"; readonly siteKey: string }
  | { readonly kind: "container" };

/**
 * Sites are seeds too, and this producer observes every site kind.
 * `AuthoredSiteKind` is closed and this terminates in `never`.
 */
function siteSeedWalkCoverage(ref: SiteAuthoredRef): SeedWalkCoverage {
  switch (ref.siteKind) {
    case "element":
    case "binding":
      return { kind: "visited-site", siteKey: authoredRefKey(ref) };
  }
  const exhaustive: never = ref.siteKind;
  return exhaustive;
}

/**
 * THE POPULATION JOIN, TOTAL OVER SEED KINDS.
 *
 * The observed populations and the impact SEEDS are independently derived lists, so a
 * seed nothing visited reports `exact / []` over a body no one looked at. The
 * join was then written as
 * `if (entry.ref.kind !== "module-declaration") continue`, which cannot cover a
 * component-body seed or a site seed. `AuthoredRef["kind"]` is a closed
 * union and this switch terminates in `never`: a new seed kind is a compile error
 * here, not a silently narrower report.
 */
export function seedWalkCoverage(ref: AuthoredRef): SeedWalkCoverage {
  switch (ref.kind) {
    case "project":
      // Not a walk row and never claimed to be one: the project ref is the SUBJECT an
      // unattributable observation degrades onto, so its own inventory is genuinely
      // empty until something degrades it.
      return { kind: "container" };
    case "file":
      return ref.path.endsWith(".css")
        ? { kind: "stylesheet-file" }
        : { kind: "derived-file", path: ref.path };
    case "module-declaration":
      return {
        kind: "walked-declaration",
        walkKey: declarationWalkKeyOf(ref.path, undefined, ref.name),
      };
    case "component-declaration":
      return {
        kind: "walked-declaration",
        walkKey: declarationWalkKeyOf(ref.path, ref.component, ref.name),
      };
    case "site":
      return siteSeedWalkCoverage(ref);
  }
  const exhaustive: never = ref;
  return exhaustive;
}

export interface __TestImpactCellDraft {
  readonly subject: AuthoredRef;
  readonly axis: ImpactAxis;
  readonly relations: Map<string, ImpactRelationV1>;
  readonly nonAuthored: Set<string>;
  readonly gaps: Map<string, { readonly gap: ImpactGapV1; readonly reason: string }>;
  /** Ids of declared limitations this cell is degraded by. */
  readonly limitations: Set<string>;
  observed: number;
}

type CellDraft = __TestImpactCellDraft;

interface DraftMutation {
  readonly subject: AuthoredRef;
  readonly axis: ImpactAxis;
  readonly mutate: (draft: __TestImpactCellDraft) => void;
}

/**
 * NF/effect compatibility provider. It translates accepted NF/import/effect facts once;
 * the model above owns validation, closure, reverse projection, delta and relevance, and
 * the Function Graph provider will produce this same matrix.
 */
export function phase1AuthoredImpactMatrix(
  index: AuthoredIndex,
  project: AuthoredImpactProjectV1,
  /** Each file's signature; `null` when effects analysis is off. */
  effectsByPath: ReadonlyMap<string, ModuleEffects> | null,
  catalog: CatalogRoster,
): AuthoredImpactMatrixV1 {
  return producePhase1AuthoredImpactMatrix(index, project, effectsByPath, catalog);
}

/** Test-only mutation point between the production walk and cell finalization. */
export function __testFinalizeWithMutatedDraft(
  index: AuthoredIndex,
  project: AuthoredImpactProjectV1,
  effectsByPath: ReadonlyMap<string, ModuleEffects>,
  catalog: CatalogRoster,
  subject: AuthoredRef,
  axis: ImpactAxis,
  mutate: (draft: __TestImpactCellDraft) => void,
): AuthoredImpactMatrixV1 {
  return producePhase1AuthoredImpactMatrix(index, project, effectsByPath, catalog, {
    subject,
    axis,
    mutate,
  });
}

function producePhase1AuthoredImpactMatrix(
  index: AuthoredIndex,
  project: AuthoredImpactProjectV1,
  effectsByPath: ReadonlyMap<string, ModuleEffects> | null,
  catalog: CatalogRoster,
  draftMutation?: DraftMutation,
): AuthoredImpactMatrixV1 {
  // Catalog membership is injected, never discovered.
  // The type catches the compiled callers; this fence catches generated or untyped ones.
  if (catalog === undefined || typeof catalog.has !== "function") {
    throw new Error(
      "impact producer fault: phase1AuthoredImpactMatrix was called without a catalog roster",
    );
  }
  const entries = index.impactSeeds();
  const projectRef: AuthoredRef =
    entries.find((entry) => entry.ref.kind === "project")?.ref ??
    Object.freeze({ kind: "project" });

  // THE POPULATION, DERIVED. One draft per seed per axis, seeded from the index the
  // producer was handed — so totality is a property of construction here and is
  // re-verified independently by `buildAuthoredImpactModel`.
  const drafts = new Map<string, CellDraft>();
  for (const entry of entries) {
    for (const axis of IMPACT_AXES) {
      drafts.set(cellKey(entry.ref, axis), {
        subject: entry.ref,
        axis,
        relations: new Map(),
        nonAuthored: new Set(),
        gaps: new Map(),
        limitations: new Set(),
        observed: 0,
      });
    }
  }

  /** The one place a gap is minted, so its id is always a function of what it says. */
  const openGap = (draft: CellDraft, phase: ImpactAnalysisPhase, reason: string): void => {
    const id = impactGapId(draft.subject, draft.axis, phase, reason);
    draft.gaps.set(
      id,
      Object.freeze({
        gap: Object.freeze({
          id,
          subject: draft.subject,
          axis: draft.axis,
          phase,
          diagnostic: gapDiagnostic(draft.axis, phase, reason),
        }),
        reason,
      }),
    );
  };

  const draftFor = (subject: AuthoredRef, axis: ImpactAxis): CellDraft => {
    const draft = drafts.get(cellKey(subject, axis));
    if (draft !== undefined) return draft;
    // A subject the index never listed cannot own a cell. Dropping the observation
    // would be silence, so it degrades the one subject that is always a seed.
    const fallback = drafts.get(cellKey(projectRef, axis))!;
    openGap(fallback, "provider", `observation for unlisted subject ${authoredRefKey(subject)}`);
    return fallback;
  };

  const degrade = (
    subject: AuthoredRef,
    axis: ImpactAxis,
    phase: ImpactAnalysisPhase,
    reason: string,
  ): void => {
    openGap(draftFor(subject, axis), phase, reason);
  };

  /**
   * Degrade a cell by a limitation that holds unconditionally over its subject class.
   *
   * The sibling of `degrade`, and the distinction is the point: `degrade` records
   * something THIS analysis ran into, this records something the analyzer never does.
   * Both leave the cell `unknown`; only the former may gate a change.
   */
  const declaredLimitations = new Map<string, ImpactDeclaredLimitationV1>();
  const declareLimitation = (
    subject: AuthoredRef,
    axis: ImpactAxis,
    limitation: ImpactDeclaredLimitationV1,
  ): void => {
    declaredLimitations.set(limitation.id, limitation);
    draftFor(subject, axis).limitations.add(limitation.id);
  };

  const relate = (
    subject: AuthoredRef,
    axis: ImpactAxis,
    to: AuthoredRef,
    reason: string,
    certainty: "present" | "possible",
  ): void => {
    const draft = draftFor(subject, axis);
    const key = relationKey(to, reason);
    const existing = draft.relations.get(key);
    if (existing?.certainty === "present") return;
    draft.relations.set(key, Object.freeze({ certainty, to, reason }));
  };

  const moduleDeclaration = (path: string, name: string): AuthoredIndexEntry | undefined =>
    entries.find(
      (entry) =>
        entry.ref.kind === "module-declaration" &&
        entry.ref.path === path &&
        entry.ref.name === name,
    );
  // Effect subjects name the authored collection literal, not its local binder.
  // A named operation can target a collection declared in another module without
  // importing that declaration, so this lookup uses the complete derived roster.
  const collectionTargets = new Map<string, AuthoredRef | null>();
  for (const file of project.files) {
    for (const [localName, node] of file.module.entityNodes) {
      const name = entityStatementFromNode(localName, node)?.name;
      if (name === undefined) continue;
      const target = moduleDeclaration(file.path, localName)?.ref ?? null;
      collectionTargets.set(name, collectionTargets.has(name) ? null : target);
    }
  }
  const componentDeclaration = (
    path: string,
    component: string,
    name: string,
  ): AuthoredIndexEntry | undefined =>
    entries.find(
      (entry) =>
        entry.ref.kind === "component-declaration" &&
        entry.ref.path === path &&
        entry.ref.component === component &&
        entry.ref.name === name,
    );
  const fileRef = (path: string): AuthoredRef =>
    entries.find((entry) => entry.ref.kind === "file" && entry.ref.path === path)?.ref ??
    Object.freeze({ kind: "file", path });

  /**
   * The import bindings that name a PROJECT declaration.
   *
   * `DerivedProject.files[].imports` is one list carrying the whole authored
   * manifest, and since P0 (`v1-server-modules-and-capability-imports.md`) that
   * can include a non-project specifier — `karst/db` on any file, a package
   * in a server-tier file. Impact analysis resolves an import to a declaration
   * in this project, and a module binding has none: reported on the `imports`
   * axis it becomes a false "has no addressable source", and resolved by NAME it
   * would point at whatever project export happens to share the local.
   */
  const projectImportsOf = (
    file: DerivedProject["files"][number],
  ): DerivedProject["files"][number]["imports"] =>
    file.imports.filter((binding) => isProjectSpecifier(binding.specifier));

  interface ObservedImpactTarget {
    readonly axis: ProviderImpactAxis;
    readonly from: AuthoredRef | undefined;
    /** Who owns the gap when `from` or the observed name is missing. */
    readonly fallbackSubject: AuthoredRef;
    readonly observedName: string | undefined;
    readonly file: DerivedProject["files"][number];
    readonly resolution: ObservedTargetResolution;
    readonly reason: (observedName: string) => string;
    readonly unavailableReason: string;
    readonly certainty?: "present" | "possible";
  }

  const resolveModuleTarget = (
    file: DerivedProject["files"][number],
    name: string,
  ): AuthoredRef | undefined => {
    const local = moduleDeclaration(file.path, name);
    if (local !== undefined) return local.ref;
    // Project bindings only — see `projectImportsOf`. An import names the module that declares
    // it: no other module's export of the same name is a candidate.
    const binding = projectImportsOf(file).find((candidate) => candidate.local === name);
    if (binding !== undefined) return importedDeclaration(file, binding);
    // A runtime identity is `path#name`.
    const parts = name.split("#");
    return parts.length === 2 && projectPaths.has(parts[0]!)
      ? moduleDeclaration(parts[0]!, parts[1]!)?.ref
      : undefined;
  };
  const projectPaths = projectPathSet(project.files);
  const importedDeclaration = (
    file: DerivedProject["files"][number],
    binding: DerivedProject["files"][number]["imports"][number],
  ): AuthoredRef | undefined => {
    const targetPath = resolveSpecifier(file.path, binding.specifier, projectPaths);
    return targetPath === null ? undefined : moduleDeclaration(targetPath, binding.imported)?.ref;
  };
  const resolveObservedTargetRef = (
    file: DerivedProject["files"][number],
    observedName: string,
    resolution: ObservedTargetResolution,
  ): AuthoredRef | undefined => {
    switch (resolution.kind) {
      case "module":
        return resolveModuleTarget(file, observedName);
      case "import":
        return importedDeclaration(file, resolution.binding);
      case "component-or-module":
        return (
          componentDeclaration(file.path, resolution.component, observedName)?.ref ??
          resolveModuleTarget(file, observedName)
        );
      case "effect-subject": {
        const name = observedName.startsWith("module:")
          ? observedName.slice("module:".length)
          : observedName.split(/[.:]/, 1)[0]!;
        return resolveModuleTarget(file, name);
      }
      case "data-effect-subject": {
        if (observedName.startsWith("module:")) {
          return resolveModuleTarget(file, observedName.slice("module:".length));
        }
        // Context, environment and capability namespaces are not collections.
        // Even a colliding authored literal must not take their effect target.
        if (/^(?:ctx|env|db|storage|auth)\./u.test(observedName)) return undefined;
        const matches = [...collectionTargets].filter(
          ([name]) => observedName === name || observedName.startsWith(`${name}.`),
        );
        if (matches.length > 0) {
          // Dotted literal names and field-qualified effects can overlap. A
          // second possible owner is an honest resolution gap, never a guess.
          return matches.length === 1 ? (matches[0]![1] ?? undefined) : undefined;
        }
        return resolveModuleTarget(file, observedName.split(/[.:]/, 1)[0]!);
      }
      case "unresolved":
        return undefined;
    }
    const exhaustive: never = resolution;
    return exhaustive;
  };
  const resolveObservedTarget = (
    file: DerivedProject["files"][number],
    observedName: string,
    resolution: ObservedTargetResolution,
  ) =>
    classifyObservedTarget(project, catalog, file, observedName, resolution, (name) =>
      resolveObservedTargetRef(file, name, resolution),
    );

  /**
   * The one chokepoint. Every observed target reaches the matrix through here, and no
   * caller receives a nullable target to abandon.
   *
   * An unresolved observation is an `unknown` CELL with a `resolution` gap — never a
   * `conservative` edge to a project sink. Those are different claims: `conservative`
   * says "I have everything, some may be spurious", and a producer that could not
   * resolve one name has not established that it has everything.
   */
  const recordObservedTarget = (observation: ObservedImpactTarget): void => {
    if (observation.from === undefined) {
      degrade(
        observation.fallbackSubject,
        observation.axis,
        "resolution",
        observation.unavailableReason,
      );
      return;
    }
    if (observation.observedName === undefined) {
      degrade(observation.from, observation.axis, "observation", observation.unavailableReason);
      return;
    }
    const verdict = resolveObservedTarget(
      observation.file,
      observation.observedName,
      observation.resolution,
    );
    const observedDraft = draftFor(observation.from, observation.axis);
    observedDraft.observed += 1;
    switch (verdict.kind) {
      case "resolved":
        relate(
          observation.from,
          observation.axis,
          verdict.ref,
          observation.reason(observation.observedName),
          observation.certainty ?? "present",
        );
        return;
      case "non-authored":
        observedDraft.nonAuthored.add(verdict.name);
        return;
      case "unknown":
        degrade(
          observation.from,
          observation.axis,
          "resolution",
          `${observation.reason(observation.observedName)}: target does not resolve`,
        );
        return;
    }
  };

  const namesAuthoredObject = (
    file: DerivedProject["files"][number],
    name: string,
    resolution: ObservedTargetResolution,
  ): boolean => resolveObservedTarget(file, name, resolution).kind === "resolved";

  const projectWalk = walkAuthoredProject(project);

  /**
   * One walked declaration row resolved to exactly one impact subject.
   *
   * Scope is a PROPERTY of the row, never a reason to stop. Three arms below used to
   * open with `if (declaration.ref.scope === "component") break;`, which abandoned a
   * VISITED row having recorded nothing — so `inner` in
   * `function Panel() { const inner = () => peer(); ... }` reported `calls: exact / []`
   * over a live call while its owner honestly said `unknown`. Resolving the subject
   * here means no arm can express that.
   *
   * The signature lookup rides along for the same reason: whether a `ModuleEffects`
   * signature CAN exist for this row is a fact about its scope, and leaving each arm
   * to rediscover it is how the two answers drift apart.
   */
  type BodySignatureLookup =
    | { readonly kind: "module-signature"; readonly name: string }
    | { readonly kind: "no-signature"; readonly reason: string };
  interface WalkedDeclarationSubject {
    readonly subject: AuthoredRef | undefined;
    readonly name: string;
    readonly signature: BodySignatureLookup;
    /** How a name this row observes is resolved — its own scope comes first. */
    readonly resolution: ObservedTargetResolution;
  }
  const walkedDeclarationSubject = (ref: AuthoredDeclarationRef): WalkedDeclarationSubject => {
    switch (ref.scope) {
      case "module":
        return {
          subject: moduleDeclaration(ref.modulePath, ref.localName)?.ref,
          name: ref.localName,
          signature: { kind: "module-signature", name: ref.localName },
          resolution: { kind: "module" },
        };
      case "component":
        return {
          subject: componentDeclaration(ref.modulePath, ref.componentName, ref.localName)?.ref,
          name: `${ref.componentName}.${ref.localName}`,
          // A component body declaration calls its SIBLINGS first: `localDouble`'s
          // `local()` names a component-body signal, and resolving it module-first
          // finds nothing and opens a resolution gap over a perfectly ordinary edge.
          resolution: { kind: "component-or-module", component: ref.componentName },
          // `ModuleEffects.functions` is keyed by MODULE-level name, so a component
          // body declaration can never have one. Looking `localName` up there would
          // also collide with a module declaration of the same name.
          signature: {
            kind: "no-signature",
            reason:
              `ModuleEffects for ${ref.modulePath} describe no component-body ` +
              `signature for ${ref.componentName}.${ref.localName}`,
          },
        };
    }
    const exhaustive: never = ref;
    return exhaustive;
  };

  /** A body whose reads/writes/effects/policy only a signature can supply. */
  interface RequiredBodyEvidence {
    readonly subject: AuthoredRef;
    readonly signature: BodySignatureLookup;
  }
  const absentBodyEvidence = (
    signature: BodySignatureLookup,
    effects: ModuleEffects,
    path: string,
  ): string | undefined => {
    switch (signature.kind) {
      case "module-signature":
        // A present signature with an empty effects array means the analyzer looked
        // and found nothing: an exact empty is intended. Only an ABSENT key is an
        // evidence gap, and it degrades only the callable it is missing for.
        return effects.functions[signature.name] === undefined
          ? `ModuleEffects for ${path} omit ${signature.name}`
          : undefined;
      case "no-signature":
        return signature.reason;
    }
    const exhaustive: never = signature;
    return exhaustive;
  };

  const walkedDeclarationKeys = new Set(
    projectWalk.declarationRows.map((row) => declarationWalkKey(row.declaration.ref)),
  );
  const derivedFilePaths = new Set(project.files.map((file) => file.path));
  /** Site seeds the element loop below actually addressed. Filled as it runs. */
  const visitedSiteKeys = new Set<string>();

  for (const file of project.files) {
    for (const binding of projectImportsOf(file)) {
      recordObservedTarget({
        axis: "imports",
        from: fileRef(file.path),
        fallbackSubject: fileRef(file.path),
        observedName: binding.imported,
        file,
        resolution: { kind: "import", binding },
        reason: () =>
          `import ${binding.local} resolves ${binding.imported} from ${binding.specifier}`,
        unavailableReason: `import ${file.path}#${binding.local} has no addressable source`,
      });
    }

    const fileDeclarations = projectWalk.declarationRows.filter(
      (row) => row.declaration.ref.modulePath === file.path,
    );
    const requiredBodyEvidence: RequiredBodyEvidence[] = [];
    const walkedSubjects: AuthoredRef[] = [];
    // Every observation any disposition makes reaches the facts through here, so
    // an arm cannot invent a recording shape that skips the resolve-or-degrade
    // chokepoint.
    const recordCallObservations = (
      from: AuthoredRef,
      subject: string,
      resolution: ObservedTargetResolution,
      observations: readonly DirectCallObservation[],
    ): void => {
      for (const observation of observations) {
        switch (observation.kind) {
          case "named":
            recordObservedTarget({
              axis: "calls",
              from,
              fallbackSubject: from,
              observedName: observation.name,
              file,
              resolution,
              reason: (name) => `${subject} calls ${name}`,
              unavailableReason: `call ${file.path}#${subject} has no addressable callee`,
            });
            if (!projectImportsOf(file).some((binding) => binding.local === observation.name))
              break;
            recordObservedTarget({
              axis: "imports",
              from,
              fallbackSubject: from,
              observedName: observation.name,
              file,
              resolution,
              reason: (name) => `${subject} references imported ${name}`,
              unavailableReason: `import reference ${file.path}#${subject} has no addressable target`,
            });
            break;
          case "structural":
          case "field": {
            // Named statically but not invoked at this site. Both ride the calls
            // axis (and so the derived references axis) because the dependency is
            // real; the reason keeps the distinction visible to the reader.
            const verb = observation.kind === "structural" ? "wraps" : "references";
            recordObservedTarget({
              axis: "calls",
              from,
              fallbackSubject: from,
              observedName: observation.name,
              file,
              resolution,
              reason: (name) => `${subject} ${verb} ${name}`,
              unavailableReason: `source ${file.path}#${subject} has no addressable target`,
            });
            // An imported name reached this way is still an import reference of
            // this subject; omitting it left `action(importedSave)` with a
            // file-level import fact and no subject-level one, which the named
            // arm below has always recorded.
            if (!projectImportsOf(file).some((binding) => binding.local === observation.name))
              break;
            recordObservedTarget({
              axis: "imports",
              from,
              fallbackSubject: from,
              observedName: observation.name,
              file,
              resolution,
              reason: (name) => `${subject} references imported ${name}`,
              unavailableReason: `import reference ${file.path}#${subject} has no addressable target`,
            });
            break;
          }
          case "unresolved":
            if (observation.description === "Member callee") {
              declareLimitation(from, "calls", PHASE_1_MEMBER_CALLEE_LIMITATION);
            } else {
              degrade(
                from,
                "calls",
                "resolution",
                `${subject} contains ${observation.description}`,
              );
            }
            break;
          default: {
            const exhaustive: never = observation;
            return exhaustive;
          }
        }
      }
    };
    for (const row of fileDeclarations) {
      const declaration = row.declaration;
      const walked = walkedDeclarationSubject(declaration.ref);
      const subject = walked.subject;
      if (subject === undefined) {
        // A row the walk VISITED whose authored subject the index does not list. It
        // owns no cell, so its facts have nowhere to go — and WHICH axis they would
        // have reached is exactly what was not established, so the observation is
        // attributed to the file on every axis rather than dropped on all but one.
        for (const axis of IMPACT_AXES) {
          degrade(
            fileRef(file.path),
            axis,
            "resolution",
            `no authored subject for walked declaration ${file.path}#${walked.name}`,
          );
        }
        continue;
      }
      walkedSubjects.push(subject);
      // Asked of every row by one rule rather than of one kind by a flag: the answer
      // depends on the row's NF node, not on its inventory kind (see
      // `executableBodyDisposition`). Each arm below then states whether the body
      // axes are still owed — an arm that already degrades them must not add a
      // second reason for a cell it has already made `unknown`.
      const requireBodyEvidence = (): void => {
        if (!carriesExecutableBody(row.node)) return;
        requiredBodyEvidence.push({ subject, signature: walked.signature });
      };
      const disposition = impactDeclarationDisposition(declaration.kind);
      switch (disposition.kind) {
        case "walk-calls":
          requireBodyEvidence();
          recordCallObservations(
            subject,
            walked.name,
            walked.resolution,
            directCallObservations(row.node, {
              skipRootInitializerCallee:
                declaration.kind === "createMemo" || declaration.kind === "effect",
            }),
          );
          break;
        case "query": {
          requireBodyEvidence();
          // RouterClientQueryDecl is a native structural leaf, not a managed
          // server-query authority. It may still carry nested argument calls,
          // but only the exact server leaf contributes a query relation.
          if (row.node.kind !== "RouterServerQueryDecl") {
            recordCallObservations(
              subject,
              walked.name,
              walked.resolution,
              directCallObservations(row.node),
            );
            break;
          }
          const nativeCall = nativeDataDeclarationParts(row.node)?.call;
          // CollectionDecl cannot reach here (a native query's call is its query(...) lowering).
          const source =
            nativeCall !== undefined && Call.is(nativeCall) ? Call.args(nativeCall)[0] : undefined;
          const sourceName =
            source !== undefined && Ident.is(source) ? Ident.name(source) : undefined;
          if (sourceName === undefined && subject.kind === "component-declaration") {
            declareLimitation(subject, "queries", PHASE_1_COMPONENT_QUERY_SOURCE_LIMITATION);
          } else {
            recordObservedTarget({
              axis: "queries",
              from: subject,
              fallbackSubject: fileRef(file.path),
              observedName: sourceName,
              file,
              resolution: walked.resolution,
              reason: (name) => `${walked.name} queries ${name}`,
              unavailableReason: `query ${file.path}#${walked.name} has no addressable source`,
            });
          }
          // The arm's remaining premise is that a query row holds no OTHER
          // behaviour, and a premise is a claim. Its vehicle is an object literal
          // that can name a peer, so the same residue walk the declarative arm
          // carries runs here too — an unverified no-behaviour premise in one arm of
          // a switch is exactly how this defect class keeps returning.
          recordCallObservations(
            subject,
            walked.name,
            walked.resolution,
            declarativeResidueObservations(row.node, (name) =>
              namesAuthoredObject(file, name, walked.resolution),
            ),
          );
          break;
        }
        case "declarative":
          // The arm's premise is that the row holds no behaviour. Verify it: empty
          // residue means that exact emptiness is CHECKED rather than assumed, and
          // non-empty residue is walked and recorded like any other population.
          requireBodyEvidence();
          recordCallObservations(
            subject,
            walked.name,
            walked.resolution,
            declarativeResidueObservations(row.node, (name) =>
              namesAuthoredObject(file, name, walked.resolution),
            ),
          );
          break;
        case "component-boundary":
          // ModuleEffects cannot completely analyze a component body, so the component
          // subject's own body axes are declared incomplete. Its PEERS are untouched:
          // this is the whole point of a subject-scoped matrix. This arm therefore does
          // NOT also call `requireBodyEvidence`: it degrades the same axes here, and
          // unconditionally, so a second reason on an already-`unknown` cell would only
          // grow the ledger the prepared proof has to bind.
          //
          // ALL five, including `calls`, and unlike the signature path below this is
          // NOT over-degradation: no call walk runs for a component subject at all
          // (this arm records nothing), so `calls` here has no evidence source that
          // completed. Narrowing it to the signature axes would re-open the false
          // empty on every component.
          //
          // A DECLARED LIMITATION, not a gap. The degrade is unconditional over every
          // component that will ever be authored, so it says nothing about THIS change:
          // minting a gap per subject per axis grew the payload with the product and
          // made `impact-gaps-relevant` fire on every revision that authors a component.
          // The cells stay `unknown` — they reference the declaration instead.
          for (const axis of BODY_BEHAVIORAL_IMPACT_AXES) {
            declareLimitation(subject, axis, PHASE_1_COMPONENT_BODY_LIMITATION);
          }
          break;
        default: {
          const exhaustive: never = disposition;
          return exhaustive;
        }
      }
    }

    for (const element of projectWalk.elementSites.filter(
      (row) => row.ref.container.modulePath === file.path,
    )) {
      const owner = moduleDeclaration(file.path, element.ref.container.localName);
      const site = entries.find(
        (entry) =>
          entry.ref.kind === "site" &&
          entry.ref.siteKind === "element" &&
          entry.ref.siteId === element.ref.siteId &&
          owner !== undefined &&
          authoredRefKey(entry.ref.owner) === authoredRefKey(owner.ref),
      );
      // The seed side of the same join: a site seed nothing addressed here would
      // otherwise report `exact / []` on every axis, and site seeds are exactly what
      // the predecessor's `kind !== "module-declaration"` filter could never reach.
      if (site !== undefined) visitedSiteKeys.add(authoredRefKey(site.ref));
      const elementNode = element.node;
      if (!Element.is(elementNode)) {
        throw new Error(
          `impact producer fault: element site ${file.path}#${element.ref.siteId} is ${elementNode.kind}`,
        );
      }
      recordObservedTarget({
        axis: "instantiations",
        from: site?.ref,
        fallbackSubject: owner?.ref ?? fileRef(file.path),
        observedName: Element.tag(elementNode),
        file,
        resolution: { kind: "module" },
        reason: (name) => `${element.ref.siteId} instantiates ${name}`,
        unavailableReason: `no authored element site for ${file.path}#${element.ref.siteId}`,
      });

      const attributes = elementAttributeFacts(elementNode);
      const bindingFallback = site?.ref ?? owner?.ref ?? fileRef(file.path);
      if (attributes.unknown) {
        degrade(
          bindingFallback,
          "bindings",
          "observation",
          `opaque spread on ${file.path}#${element.ref.siteId} may supply event bindings`,
        );
      }
      for (const [event, attribute] of attributes.known) {
        if (!/^on[A-Z]/.test(event)) continue;
        // Named binding sites belong to explicit attributes. An effective
        // spread value cannot borrow an overridden attribute's site identity.
        const explicit = isExplicitAttributeOccurrence(elementNode, attribute.occurrencePath);
        const bindingSite = explicit
          ? entries.find(
              (entry) =>
                entry.ref.kind === "site" &&
                entry.ref.siteKind === "binding" &&
                entry.ref.siteId === JSON.stringify([element.ref.siteId, event]) &&
                owner !== undefined &&
                authoredRefKey(entry.ref.owner) === authoredRefKey(owner.ref),
            )
          : undefined;
        if (bindingSite !== undefined) visitedSiteKeys.add(authoredRefKey(bindingSite.ref));
        const handler = attribute.value;
        const derivedBinding = explicit
          ? file.module.bindings.find(
              (binding) => binding.view === element.ref.siteId && binding.event === event,
            )
          : undefined;
        const handlerName =
          handler !== undefined && Ident.is(handler)
            ? Ident.name(handler)
            : derivedBinding?.routesTo;
        const resolution: ObservedTargetResolution =
          owner?.ref.kind === "module-declaration" && owner.ref.declarationKind === "component"
            ? { kind: "component-or-module", component: owner.ref.name }
            : { kind: "module" };
        recordObservedTarget({
          axis: "bindings",
          from: bindingSite?.ref,
          fallbackSubject: bindingFallback,
          observedName: handlerName,
          file,
          resolution,
          reason: (name) => `${element.ref.siteId}.${event} binds ${name}`,
          unavailableReason: `binding ${file.path}#${element.ref.siteId}.${event} has no addressable handler`,
        });
      }
    }

    if (effectsByPath === null) {
      const limited = walkedSubjects.length > 0 ? walkedSubjects : [fileRef(file.path)];
      for (const subject of limited) {
        for (const axis of SIGNATURE_EVIDENCE_AXES) {
          declareLimitation(subject, axis, EFFECTS_ANALYSIS_OFF_LIMITATION);
        }
      }
      continue;
    }
    const effects = effectsByPath.get(file.path);
    if (effects === undefined) {
      // No effect facts for this FILE: every subject whose body those facts would have
      // described is incomplete on the axes those facts OWN. Subjects in other files
      // are untouched, and so is `calls` — the NF call walk above already ran for
      // every one of these subjects and degraded itself wherever it fell short.
      const degraded = walkedSubjects.length > 0 ? walkedSubjects : [fileRef(file.path)];
      for (const subject of degraded) {
        for (const axis of SIGNATURE_EVIDENCE_AXES) {
          degrade(subject, axis, "observation", `no ModuleEffects for ${file.path}`);
        }
      }
      continue;
    }
    for (const required of requiredBodyEvidence) {
      const absent = absentBodyEvidence(required.signature, effects, file.path);
      if (absent === undefined) {
        declareLimitation(required.subject, "policy", PHASE_1_POLICY_LIMITATION);
        continue;
      }
      // SIGNATURE axes only. `calls` is not degraded here: this subject's call walk
      // completed, and it opened its own `resolution` gap if it did not. Sending
      // `calls` down this path made every `memo`, `effect`, server body and
      // component-body row permanently `unknown` on an inventory the producer had in
      // fact enumerated.
      for (const axis of SIGNATURE_EVIDENCE_AXES) {
        if (required.signature.kind === "no-signature") {
          declareLimitation(
            required.subject,
            axis,
            PHASE_1_COMPONENT_DECLARATION_SIGNATURE_LIMITATION,
          );
        } else if (
          required.subject.kind === "module-declaration" &&
          required.subject.declarationKind === "server-operation"
        ) {
          declareLimitation(required.subject, axis, PHASE_1_SERVER_OPERATION_SIGNATURE_LIMITATION);
        } else {
          degrade(required.subject, axis, "observation", absent);
        }
      }
    }
    for (const [caller, callee] of effects.callEdges) {
      recordObservedTarget({
        axis: "calls",
        from: moduleDeclaration(file.path, caller)?.ref,
        fallbackSubject: fileRef(file.path),
        observedName: callee,
        file,
        resolution: { kind: "module" },
        reason: (name) => `${caller} calls ${name}`,
        unavailableReason: `call edge ${file.path}#${caller} has no authored caller`,
      });
    }
    for (const signature of Object.values(effects.functions)) {
      const from = moduleDeclaration(file.path, signature.name)?.ref;
      if (from === undefined) {
        // ALL five, including `calls`, and the distinction matters: this is not a
        // missing signature, it is a PRESENT signature — call edges included — that
        // could not be attributed to any subject. Evidence seen and not placed is a
        // real observation loss on every axis it carried.
        for (const axis of BODY_BEHAVIORAL_IMPACT_AXES) {
          degrade(
            fileRef(file.path),
            axis,
            "resolution",
            `effect signature ${file.path}#${signature.name} has no authored subject`,
          );
        }
        continue;
      }
      for (const edge of signature.effects) {
        // A non-exact effect tier is the ONE legitimate `possible` this provider
        // records: the analyzer enumerated every effect of the signature, so the
        // inventory is complete, and only the membership of this row is uncertain.
        const certainty = edge.tier === "exact" ? "present" : "possible";
        const effectResolution: ObservedTargetResolution =
          edge.kind === "reads" || edge.kind === "writes"
            ? { kind: "data-effect-subject" }
            : { kind: "effect-subject" };
        recordObservedTarget({
          axis: "effects",
          from,
          fallbackSubject: from,
          observedName: edge.subject,
          file,
          resolution: effectResolution,
          reason: (name) => `${signature.name} ${edge.kind} ${name}`,
          unavailableReason: `effect subject ${file.path}#${signature.name}.${edge.subject} is not addressable`,
          certainty,
        });
        if (edge.kind === "reads" || edge.kind === "writes") {
          recordObservedTarget({
            axis: edge.kind,
            from,
            fallbackSubject: from,
            observedName: edge.subject,
            file,
            resolution: effectResolution,
            reason: (name) => `${signature.name} ${edge.kind} ${name}`,
            unavailableReason: `effect subject ${file.path}#${signature.name}.${edge.subject} is not addressable`,
            certainty,
          });
        } else {
          recordObservedTarget({
            axis: "calls",
            from,
            fallbackSubject: from,
            observedName: edge.subject,
            file,
            resolution: effectResolution,
            reason: (name) => `${signature.name} calls ${name}`,
            unavailableReason: `call subject ${file.path}#${signature.name}.${edge.subject} is not addressable`,
            certainty,
          });
        }
      }
    }
  }

  // THE POPULATION JOIN. Runs after every file so the site half can be joined against
  // what the element loop actually addressed. A seed no population covered is a
  // `population` gap on THAT SEED ALONE — the predecessor blanked every axis of the
  // whole project instead, which is the blanket this subject-scoped shape deletes.
  for (const entry of entries) {
    const coverage = seedWalkCoverage(entry.ref);
    if (coverage.kind === "stylesheet-file") {
      for (const axis of IMPACT_AXES) {
        declareLimitation(entry.ref, axis, PHASE_1_STYLESHEET_FILE_LIMITATION);
      }
      continue;
    }
    const uncovered = ((): string | undefined => {
      switch (coverage.kind) {
        case "container":
          return undefined;
        case "walked-declaration":
          return walkedDeclarationKeys.has(coverage.walkKey)
            ? undefined
            : "subject is absent from the authored walk population";
        case "derived-file":
          return derivedFilePaths.has(coverage.path)
            ? undefined
            : "subject names a file the derived project does not hold";
        case "visited-site":
          return visitedSiteKeys.has(coverage.siteKey)
            ? undefined
            : "subject is absent from the observed element-site population";
      }
      const exhaustive: never = coverage;
      return exhaustive;
    })();
    if (uncovered === undefined) continue;
    for (const axis of IMPACT_AXES) {
      degrade(entry.ref, axis, "population", uncovered);
    }
  }

  // `references` is DERIVED from every other axis of the SAME subject, relations and
  // gaps alike. A reference through a known call is as certain as the call; a subject
  // whose calls are unknown has unknown references, and its peers do not.
  for (const draft of [...drafts.values()]) {
    if (draft.axis === "references") continue;
    const target = drafts.get(cellKey(draft.subject, "references"))!;
    for (const relation of draft.relations.values()) {
      const reason = `reference via ${draft.axis}: ${relation.reason}`;
      target.relations.set(
        relationKey(relation.to, reason),
        Object.freeze({
          certainty: relation.certainty,
          to: relation.to,
          reason,
        }),
      );
    }
    for (const row of draft.gaps.values()) {
      const reason = `reference via ${draft.axis}: ${row.reason}`;
      const id = impactGapId(draft.subject, "references", row.gap.phase, reason);
      target.gaps.set(
        id,
        Object.freeze({
          gap: Object.freeze({
            id,
            subject: draft.subject,
            axis: "references" as const,
            phase: row.gap.phase,
            diagnostic: gapDiagnostic("references", row.gap.phase, reason),
          }),
          reason,
        }),
      );
    }
    // LIMITATIONS PROJECT TOO. A body axis degraded by a declared limitation degrades
    // `references` for the same subject exactly as a gap does — the projection just no
    // longer falls out of the gap loop for free. Omitting this reported the component's
    // `references` cell as `exact / []`: a false empty about a body nothing analyzed,
    // and one no shape validator can see, because an exact cell with no gaps is
    // structurally perfect. The limitation is referenced, not re-minted: it is the same
    // limitation, so it keeps the same id and is still paid for once.
    // The one exception: the policy limitation says no axis has policy relations, not
    // that this subject's references are unknown, so it stays on `policy`.
    for (const id of draft.limitations) {
      if (id !== PHASE_1_POLICY_LIMITATION.id) target.limitations.add(id);
    }
  }

  if (draftMutation !== undefined) {
    const draft = drafts.get(cellKey(draftMutation.subject, draftMutation.axis));
    if (draft === undefined) {
      throw new Error(
        `impact test seam fault: no cell ${authoredRefKey(draftMutation.subject)}/${draftMutation.axis}`,
      );
    }
    draftMutation.mutate(draft);
  }

  const cells = [...drafts.values()].map((draft): ImpactSubjectCoverageV1 => {
    const relations = Object.freeze(
      [...draft.relations.values()].sort((left, right) =>
        canonicalBytewiseCompare(
          relationKey(left.to, left.reason),
          relationKey(right.to, right.reason),
        ),
      ),
    );
    const nonAuthored = [...draft.nonAuthored].sort(canonicalBytewiseCompare);
    const gaps = [...draft.gaps.values()]
      .map((row) => row.gap)
      .sort((left, right) => canonicalBytewiseCompare(left.id, right.id));
    const limitations = Object.freeze([...draft.limitations].sort(canonicalBytewiseCompare));
    if (
      draft.observed > 0 &&
      relations.length === 0 &&
      nonAuthored.length === 0 &&
      gaps.length === 0 &&
      limitations.length === 0
    ) {
      throw new Error(
        `impact producer fault: cell ${authoredRefKey(draft.subject)}/${draft.axis} was ` +
          `visited ${draft.observed} time(s) and accounts for no target`,
      );
    }
    if (gaps.length > 0) {
      return Object.freeze({
        subject: draft.subject,
        axis: draft.axis,
        knowledge: Object.freeze({
          precision: "unknown",
          cause: "gaps",
          relations,
          gaps: Object.freeze(gaps) as unknown as readonly [ImpactGapV1, ...ImpactGapV1[]],
          limitations,
        }),
      });
    }
    // No gap, but the analyzer declared it never analyzes this subject class. Still
    // `unknown` — the cell is incomplete and says so — just not incomplete because of
    // anything this change did.
    if (limitations.length > 0) {
      return Object.freeze({
        subject: draft.subject,
        axis: draft.axis,
        knowledge: Object.freeze({
          precision: "unknown",
          cause: "declared-limitation",
          relations,
          gaps: Object.freeze([]) as readonly [],
          limitations: limitations as unknown as readonly [string, ...string[]],
        }),
      });
    }
    if (relations.some((relation) => relation.certainty === "possible")) {
      return Object.freeze({
        subject: draft.subject,
        axis: draft.axis,
        knowledge: Object.freeze({ precision: "conservative", relations }),
      });
    }
    return Object.freeze({
      subject: draft.subject,
      axis: draft.axis,
      knowledge: Object.freeze({
        precision: "exact",
        relations: relations as readonly never[],
        ...(nonAuthored.length > 0 ? { nonAuthored: Object.freeze(nonAuthored) } : {}),
      }),
    });
  });

  return Object.freeze({
    modelTag: IMPACT_MODEL_TAG,
    provider: PHASE_1_IMPACT_PROVIDER,
    cells: Object.freeze(cells.sort(compareCoverage)),
    mayTarget: PHASE_1_GAP_DOMAIN,
    declaredLimitations: Object.freeze(
      [...declaredLimitations.values()].sort((left, right) =>
        canonicalBytewiseCompare(left.id, right.id),
      ),
    ),
  });
}
