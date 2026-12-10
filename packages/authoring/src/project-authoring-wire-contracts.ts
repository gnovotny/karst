/** Pure authoring wire values and ownership codecs; no execution producer imports. */
import { types as utilTypes } from "node:util";

import { AUTHORED_DECLARATION_KINDS, type AuthoredDeclarationKind } from "@karst/nf-core";
import type { GateDiagnostic } from "./diagnostics";
import type { SourceChangeV1 } from "./project-source-change.js";
import type { AssetChangeV1 } from "./project-asset-change.js";
import type { ProjectSnapshotV3 } from "./project-revision-values.js";

export type ProjectSnapshot = ProjectSnapshotV3;

/**
 * Detached accepted-source bytes captured from history for the patch observation
 * seam. The bytes are deliberately not a workspace revision: they are one
 * accepted-head observation and carry no attachment, cursor, or mutation
 * authority.
 */
export interface AcceptedSourceFileSnapshotV1 {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly contentHash: `b3:${string}`;
}

export interface AcceptedSourceSnapshotV1 {
  readonly revision: 1;
  readonly snapshot: ProjectSnapshotV3;
  readonly files: readonly AcceptedSourceFileSnapshotV1[];
}

export interface ProjectAuthoredRef {
  readonly kind: "project";
}

export interface FileAuthoredRef {
  readonly kind: "file";
  readonly path: string;
}

export interface ModuleDeclarationAuthoredRef {
  readonly kind: "module-declaration";
  readonly path: string;
  readonly declarationKind: AuthoredDeclarationKind;
  readonly name: string;
}

export interface ComponentDeclarationAuthoredRef {
  readonly kind: "component-declaration";
  readonly path: string;
  readonly component: string;
  readonly declarationKind: AuthoredDeclarationKind;
  readonly name: string;
}

export type AuthoredSiteKind = "element" | "binding";

export interface SiteAuthoredRef {
  readonly kind: "site";
  readonly owner: ModuleDeclarationAuthoredRef | ComponentDeclarationAuthoredRef;
  readonly siteKind: AuthoredSiteKind;
  readonly siteId: string;
}

export type AuthoredRef =
  | ProjectAuthoredRef
  | FileAuthoredRef
  | ModuleDeclarationAuthoredRef
  | ComponentDeclarationAuthoredRef
  | SiteAuthoredRef;

export interface CorrespondenceHintV1 {
  readonly previous: AuthoredRef;
  readonly next: AuthoredRef;
  readonly intent: "preserve" | "break";
}

export interface ProjectChangeBasis {
  readonly basis: ProjectSnapshot | "current";
  readonly correspondence?: readonly CorrespondenceHintV1[];
}

/**
 * Final Project Change vocabulary: source units, or one asset. Typed NF and Semantic Graph
 * operation grammars remain deferred; their reserved discriminants do not authorize invented
 * payloads.
 */
export type ProjectChange = ProjectChangeBasis & (SourceChangeV1 | AssetChangeV1);

/** A Project Change bound to an exact basis; each arm stays discriminated by `kind`. */
export type BoundProjectChange = ProjectChange & { readonly basis: ProjectSnapshot };

export const IMPACT_AXES = Object.freeze([
  "references",
  "imports",
  "calls",
  "instantiations",
  "bindings",
  "reads",
  "writes",
  "queries",
  "effects",
  "policy",
] as const);

export type ImpactAxis = (typeof IMPACT_AXES)[number];

export interface ImpactRequestV1 {
  readonly snapshot: ProjectSnapshotV3;
  readonly roots: readonly AuthoredRef[];
  readonly direction: "dependencies" | "dependents" | "both";
  readonly depth: "direct" | "transitive";
  readonly axes: readonly [ImpactAxis, ...ImpactAxis[]];
}

/**
 * The version tag of the impact evidence model (2026-08-07 amendment).
 *
 * It rides inside every report and every delta, so it is bound into the prepared-proof
 * preimage by the structural encoder without `project-authoring-proof.ts` naming it.
 */
export const IMPACT_MODEL_TAG = "impact-subject-coverage/1" as const;
export type ImpactModelTag = typeof IMPACT_MODEL_TAG;

/**
 * Where in the analysis a gap was opened. Closed union; a provider must choose one.
 *
 * `population` — a subject the walk never visited.
 * `observation` — a walked subject whose construct could not be observed.
 * `resolution` — an observed name whose target did not resolve.
 * `provider` — the fact source itself could not attribute what it saw.
 */
const IMPACT_ANALYSIS_PHASES = Object.freeze([
  "population",
  "observation",
  "resolution",
  "provider",
] as const);

export type ImpactAnalysisPhase = (typeof IMPACT_ANALYSIS_PHASES)[number];

/**
 * The closed, membership-testable set of authored refs a gap could reach.
 *
 * A gap is an open analysis FRONTIER, never an edge to a project sink: this domain
 * answers "could the thing I failed to see have been a relation to X?", which is the
 * only question reverse projection needs. A domain that is too NARROW silently loses
 * reverse paths, so a producer that cannot justify a narrowing must emit the broad one.
 */
export type ImpactMayTargetDomainV1 =
  | { readonly kind: "refs"; readonly refs: readonly AuthoredRef[] }
  | {
      readonly kind: "container";
      readonly container: ProjectAuthoredRef | FileAuthoredRef;
      readonly declarationKinds?: readonly AuthoredDeclarationKind[];
    }
  | { readonly kind: "project" };

export interface ImpactGapV1 {
  /** Stable canonical id: a function of subject, axis, phase and reason, nothing else. */
  readonly id: string;
  readonly subject: AuthoredRef;
  readonly axis: ImpactAxis;
  readonly phase: ImpactAnalysisPhase;
  readonly diagnostic: GateDiagnostic;
}

/** The relation exists. */
export interface PresentRelationV1 {
  readonly certainty: "present";
  readonly to: AuthoredRef;
  readonly reason: string;
}

/** The relation may exist; it is a member of a complete but not exact inventory. */
export interface PossibleRelationV1 {
  readonly certainty: "possible";
  readonly to: AuthoredRef;
  readonly reason: string;
}

export type ImpactRelationV1 = PresentRelationV1 | PossibleRelationV1;

/**
 * What is known about ONE subject's outgoing inventory on ONE axis.
 *
 * The arms make s three claims structural rather than documentary:
 *
 * - `exact` — the inventory is complete and every relation exists. `nonAuthored`
 *   distinguishes observed targets outside the authored population from "analyzed and
 *   genuinely nothing here".
 * - `conservative` — the inventory is a COMPLETE SOUND SUPERSET: everything real is in
 *   it, some members may be spurious. It is not a synonym for "unresolved".
 * - `unknown` — the inventory is incomplete. Known relations survive beside one or more
 *   gaps; nothing about this cell is a false empty.
 */
export type SubjectAxisKnowledgeV1 =
  | {
      readonly precision: "exact";
      readonly relations: readonly PresentRelationV1[];
      /**
       * Observed targets PROVEN to lie outside the authored population — host
       * elements and other host-owned or non-authored targets. Present so that
       * "analyzed, found only non-authored targets" and "analyzed, found nothing"
       * are DIFFERENT VALUES. 's defect was that they were the same one,
       * and no shape validator could see it. Names, not refs: a ref would have to
       * resolve in the index, and these deliberately do not.
       */
      readonly nonAuthored?: readonly string[];
    }
  | {
      readonly precision: "conservative";
      readonly relations: readonly ImpactRelationV1[];
    }
  | {
      readonly precision: "unknown";
      readonly cause: "gaps";
      readonly relations: readonly ImpactRelationV1[];
      readonly gaps: readonly [ImpactGapV1, ...ImpactGapV1[]];
      readonly limitations: readonly string[];
    }
  | {
      readonly precision: "unknown";
      readonly cause: "declared-limitation";
      readonly relations: readonly ImpactRelationV1[];
      readonly gaps: readonly [];
      readonly limitations: readonly [string, ...string[]];
    };

/**
 * An analyzer limitation that holds UNCONDITIONALLY over a class of subjects.
 *
 * `ModuleEffects` cannot analyze any component body, so every component subject degrades
 * on all five body-behavioural axes every time. Minting one gap per subject per axis
 * spends payload restating one sentence — the cost grows with the product, not with the
 * change — and it drowns the confirmation gate: `impact-gaps-relevant` fires on a
 * hello world, so a rule meant to flag risk flags everything and therefore nothing.
 *
 * Declaring it once is NOT a false empty. The cells stay `unknown`; they carry
 * `cause: "declared-limitation"` and reference this record by id, so a consumer still
 * learns the inventory is incomplete and can still read why. What it no longer does is
 * pay for the reason once per cell.
 *
 * A limitation is NOT a gap: a gap is something this change ran into, a limitation is
 * something the analyzer never does. Only the former may gate a change.
 */
export interface ImpactDeclaredLimitationV1 {
  /** Stable canonical id: a function of phase, axes and reason, nothing else. */
  readonly id: string;
  readonly phase: ImpactAnalysisPhase;
  readonly axes: readonly [ImpactAxis, ...ImpactAxis[]];
  readonly diagnostic: GateDiagnostic;
  readonly mayTarget: ImpactMayTargetDomainV1;
}

/** One cell of the canonical outgoing subject-by-axis knowledge matrix. */
export interface ImpactSubjectCoverageV1 {
  readonly subject: AuthoredRef;
  readonly axis: ImpactAxis;
  readonly knowledge: SubjectAxisKnowledgeV1;
}

export interface ImpactProviderRevisionV1 {
  readonly providerId: string;
  readonly providerRevision: number;
  readonly evidenceRevision: number;
  readonly algorithmRevision: number;
}

export interface ImpactEdgeV1 {
  /** Which of the two independent directed closures produced this hop. */
  readonly direction: "dependency" | "dependent";
  /** Canonical relation direction: dependent/source -> dependency/target. */
  readonly from: AuthoredRef;
  readonly to: AuthoredRef;
  readonly axis: ImpactAxis;
  readonly reason: string;
  /** Relation evidence for THIS hop (claim 1). */
  readonly evidence: "present" | "possible";
  /** Status of the whole path that reached this hop (claim 3). */
  readonly path: "certain" | "possible";
  readonly distance: number;
  /** Set when this hop is a reverse-projected frontier rather than a known relation. */
  readonly gap?: string;
}

/**
 * A DISPLAY summary. Deliberately carries no verdict member.
 *
 * A summary "is not an authoritative axis verdict". That is enforced
 * structurally rather than in prose: there is no `precision`, no `evaluated`, and no
 * diagnostic here, so a consumer that wants to know what is known about an axis has to
 * read `coverage` — the per-subject cells — and cannot read a verdict off a count.
 */
export interface ImpactAxisSummaryV1 {
  readonly axis: ImpactAxis;
  readonly display: "counts";
  readonly subjects: {
    readonly exact: number;
    readonly conservative: number;
    readonly unknown: number;
  };
  readonly certain: { readonly direct: number; readonly transitive: number };
  readonly possible: { readonly direct: number; readonly transitive: number };
}

export interface AnsweredImpactReportV1 {
  readonly kind: "report";
  readonly modelTag: ImpactModelTag;
  readonly provider: ImpactProviderRevisionV1;
  readonly snapshot: ProjectSnapshotV3;
  readonly roots: readonly AuthoredRef[];
  readonly axes: readonly [ImpactAxis, ...ImpactAxis[]];
  /** Every edge of the walk. */
  readonly edges: readonly ImpactEdgeV1[];
  /**
   * Unpaginated, and complete BY RECONSTRUCTION: every cell that is not
   * `coverageDefault`. The matrix behind it is still total — one cell per seed per
   * selected axis, verified by `buildAuthoredImpactModel` — but a cell whose verdict is
   * the default is not serialized, because restating "analyzed, nothing here" once per
   * subject per axis made it ~70 of 80 cells on a hello world.
   *
   * This is NOT a false empty: absence has one declared meaning, `coverageDefault`, and
   * the population it applies over is `coverageSubjects` x `axes`. Expand it with
   * `expandImpactCoverage`, which reconstructs the total matrix.
   */
  readonly coverage: readonly ImpactSubjectCoverageV1[];
  /** The verdict every (subject, axis) omitted from `coverage` carries. Stated, never assumed. */
  readonly coverageDefault: SubjectAxisKnowledgeV1;
  /** The subject population `coverage` is complete over, together with `axes`. */
  readonly coverageSubjects: readonly AuthoredRef[];
  /** COMPLETE and unpaginated: every gap on a selected axis, project-wide. */
  readonly gaps: readonly ImpactGapV1[];
  /** The subset of `gaps` that can reach this request's roots or consulted closure. */
  readonly relevantGaps: readonly ImpactGapV1[];
  /** The closed target domain shared by every gap in this report. */
  readonly mayTarget: ImpactMayTargetDomainV1;
  /** Every limitation this report's cells reference, declared once each. */
  readonly declaredLimitations: readonly ImpactDeclaredLimitationV1[];
  readonly summaries: readonly ImpactAxisSummaryV1[];
  /** Digest of the complete analysis. */
  readonly evidenceDigest: string;
  readonly diagnostics: readonly GateDiagnostic[];
}

/**
 * A malformed or stale request, refused DISTINCTLY.
 *
 * It is a separate arm, not a report whose axes happen to read `unknown`: a refusal
 * answered nothing, and representing it as an answered-but-unknown report is exactly
 * the false-empty class forbids.
 */
export interface RefusedImpactRequestV1 {
  readonly kind: "refused";
  readonly snapshot: ProjectSnapshotV3;
  readonly roots: readonly AuthoredRef[];
  readonly axes: readonly ImpactAxis[];
  readonly diagnostics: readonly [GateDiagnostic, ...GateDiagnostic[]];
}

export type ImpactReportV1 = AnsweredImpactReportV1 | RefusedImpactRequestV1;

/**
 * One knowledge-aware comparison row.
 *
 * `added`/`removed` are reachable ONLY when the opposite side proved absence, and the
 * arm makes that structural: a definite status carries an empty blocking-gap list, so a
 * definite verdict cannot be filed while resting on something unknown.
 */
export type ImpactDeltaRowV1 =
  | {
      readonly status: "added" | "removed";
      readonly axis: ImpactAxis;
      readonly from: AuthoredRef;
      readonly to: AuthoredRef;
      readonly certainty: "present";
      readonly reasons: readonly string[];
      readonly blockingGaps: readonly [];
    }
  | {
      readonly status: "possibly-added" | "possibly-removed" | "indeterminate";
      readonly axis: ImpactAxis;
      readonly from: AuthoredRef;
      readonly to: AuthoredRef;
      readonly certainty: "present" | "possible";
      readonly reasons: readonly string[];
      readonly blockingGaps: readonly string[];
    };

/**
 * One side's complete, unpaginated evidence, as the proof binds it.
 *
 * `coverage` is the authoritative and ONLY copy: each `unknown` cell carries its own
 * gaps, so the flattened ledger the report exposes is derived from this rather than
 * bound beside it. A second copy inside a hashed identity is a second derivation that
 * can disagree with the first.
 */
export interface ImpactSideEvidenceV1 {
  readonly provider: ImpactProviderRevisionV1;
  /** Non-default cells only; see `AnsweredImpactReportV1.coverage`. */
  readonly coverage: readonly ImpactSubjectCoverageV1[];
  readonly coverageDefault: SubjectAxisKnowledgeV1;
  readonly coverageSubjects: readonly AuthoredRef[];
  readonly axes: readonly [ImpactAxis, ...ImpactAxis[]];
  /** The closed target domain shared by every gap in this side's coverage. */
  readonly mayTarget: ImpactMayTargetDomainV1;
  /** Every limitation this side's cells reference, declared once each. */
  readonly declaredLimitations: readonly ImpactDeclaredLimitationV1[];
  readonly evidenceDigest: string;
}

export interface ImpactDeltaV1 {
  readonly modelTag: ImpactModelTag;
  readonly before: ImpactSideEvidenceV1;
  readonly after: ImpactSideEvidenceV1;
  readonly rows: readonly ImpactDeltaRowV1[];
  /**
   * Union of both sides' relevant gap IDS — the only gaps the gate may consult.
   *
   * IDS, not objects. `coverage` is the authoritative and only copy of a gap (see
   * `ImpactSideEvidenceV1`), and carrying the whole object here made this a second copy
   * of a third of the delta's bytes — the very duplication that doc comment forbids one
   * paragraph earlier. Resolve them with `resolveRelevantGaps`.
   *
   * Declared limitations are deliberately ABSENT: they are not gaps, and a rule that
   * gates on them gates on every component that will ever be authored.
   */
  readonly relevantGaps: readonly string[];
  /**
   * NO top-level limitation roster. Each side already carries the limitations its own
   * coverage cites, and those are the authoritative, digest-bound copies — a union here
   * was a THIRD copy of the same objects, which is the duplication `relevantGaps` was
   * just converted to ids to avoid. Read them from `before`/`after`.
   */
  readonly diagnostics: readonly GateDiagnostic[];
}

type ProjectChangeOwnershipFailureReason =
  | "malformed-project-change"
  | "unknown-field"
  | "unknown-reference-kind"
  | "unknown-site-kind"
  | "unknown-correspondence-intent";

class ProjectChangeDecodeRefusal extends Error {
  constructor(
    readonly reason: ProjectChangeOwnershipFailureReason,
    readonly path: string,
  ) {
    super(`${reason}: ${path}`);
  }
}

function refuse(reason: ProjectChangeOwnershipFailureReason, path: string): never {
  throw new ProjectChangeDecodeRefusal(reason, path);
}

export function ownRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  path: string,
): Readonly<Record<string, unknown>> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    utilTypes.isProxy(value)
  ) {
    return refuse("malformed-project-change", path);
  }
  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype !== Object.prototype && prototype !== null) {
    return refuse("malformed-project-change", path);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const allowed = new Set([...required, ...optional]);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key !== "string") return refuse("unknown-field", `${path}.${String(key)}`);
    if (!allowed.has(key)) return refuse("unknown-field", `${path}.${key}`);
    const descriptor = descriptors[key]!;
    if (!descriptor.enumerable || !("value" in descriptor)) {
      return refuse("malformed-project-change", `${path}.${key}`);
    }
  }
  const owned: Record<string, unknown> = {};
  for (const key of required) {
    const descriptor = descriptors[key];
    if (descriptor === undefined) return refuse("malformed-project-change", `${path}.${key}`);
    owned[key] = descriptor.value;
  }
  for (const key of optional) {
    const descriptor = descriptors[key];
    if (descriptor !== undefined) owned[key] = descriptor.value;
  }
  return Object.freeze(owned);
}

export function ownArray<T>(
  value: unknown,
  path: string,
  decode: (entry: unknown, path: string) => T,
): readonly T[] {
  if (
    typeof value !== "object" ||
    value === null ||
    utilTypes.isProxy(value) ||
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    return refuse("malformed-project-change", path);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const length = Object.getOwnPropertyDescriptor(value, "length")?.value as unknown;
  if (
    !Number.isSafeInteger(length) ||
    (length as number) < 0 ||
    Reflect.ownKeys(descriptors).length !== (length as number) + 1
  ) {
    return refuse("malformed-project-change", path);
  }
  const owned: T[] = [];
  for (let index = 0; index < (length as number); index += 1) {
    const descriptor = descriptors[String(index)];
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      return refuse("malformed-project-change", `${path}[${index}]`);
    }
    owned.push(decode(descriptor.value, `${path}[${index}]`));
  }
  return Object.freeze(owned);
}

function ownString(value: unknown, path: string): string {
  return typeof value === "string" ? value : refuse("malformed-project-change", path);
}

function ownDeclarationKind(value: unknown, path: string): AuthoredDeclarationKind {
  return typeof value === "string" &&
    (AUTHORED_DECLARATION_KINDS as readonly string[]).includes(value)
    ? (value as AuthoredDeclarationKind)
    : refuse("malformed-project-change", path);
}

function ownDeclarationRef(
  value: unknown,
  path: string,
): ModuleDeclarationAuthoredRef | ComponentDeclarationAuthoredRef {
  const record = ownRecord(value, ["kind"], ["path", "component", "declarationKind", "name"], path);
  if (record.kind === "module-declaration") {
    const exact = ownRecord(value, ["kind", "path", "declarationKind", "name"], [], path);
    return Object.freeze({
      kind: "module-declaration",
      path: ownString(exact.path, `${path}.path`),
      declarationKind: ownDeclarationKind(exact.declarationKind, `${path}.declarationKind`),
      name: ownString(exact.name, `${path}.name`),
    });
  }
  if (record.kind === "component-declaration") {
    const exact = ownRecord(
      value,
      ["kind", "path", "component", "declarationKind", "name"],
      [],
      path,
    );
    return Object.freeze({
      kind: "component-declaration",
      path: ownString(exact.path, `${path}.path`),
      component: ownString(exact.component, `${path}.component`),
      declarationKind: ownDeclarationKind(exact.declarationKind, `${path}.declarationKind`),
      name: ownString(exact.name, `${path}.name`),
    });
  }
  return refuse("unknown-reference-kind", `${path}.kind`);
}

export function ownAuthoredRef(value: unknown, path: string): AuthoredRef {
  const record = ownRecord(
    value,
    ["kind"],
    ["path", "component", "declarationKind", "name", "owner", "siteKind", "siteId"],
    path,
  );
  if (record.kind === "project") {
    ownRecord(value, ["kind"], [], path);
    return Object.freeze({ kind: "project" });
  }
  if (record.kind === "file") {
    const exact = ownRecord(value, ["kind", "path"], [], path);
    return Object.freeze({ kind: "file", path: ownString(exact.path, `${path}.path`) });
  }
  if (record.kind === "module-declaration" || record.kind === "component-declaration") {
    return ownDeclarationRef(value, path);
  }
  if (record.kind === "site") {
    const exact = ownRecord(value, ["kind", "owner", "siteKind", "siteId"], [], path);
    const siteKinds: readonly AuthoredSiteKind[] = ["element", "binding"];
    if (!siteKinds.includes(exact.siteKind as AuthoredSiteKind)) {
      return refuse("unknown-site-kind", `${path}.siteKind`);
    }
    return Object.freeze({
      kind: "site",
      owner: ownDeclarationRef(exact.owner, `${path}.owner`),
      siteKind: exact.siteKind as AuthoredSiteKind,
      siteId: ownString(exact.siteId, `${path}.siteId`),
    });
  }
  return refuse("unknown-reference-kind", `${path}.kind`);
}

export function ownCorrespondenceHint(value: unknown, path: string): CorrespondenceHintV1 {
  const record = ownRecord(value, ["previous", "next", "intent"], [], path);
  if (record.intent !== "preserve" && record.intent !== "break") {
    return refuse("unknown-correspondence-intent", `${path}.intent`);
  }
  return Object.freeze({
    previous: ownAuthoredRef(record.previous, `${path}.previous`),
    next: ownAuthoredRef(record.next, `${path}.next`),
    intent: record.intent,
  });
}
