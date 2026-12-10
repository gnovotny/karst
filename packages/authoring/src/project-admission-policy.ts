/** Admission compares immutable facts produced before policy evaluation. */
import { isEnvelopeAuthoritySubject, type EffectEdge } from "@karst/nf-effects";
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import type { AuthoredDeclarationRef, AuthoredSiteRef } from "@karst/atlas";
import type {
  FinalAuthoringPolicyAuthorityV1,
  FinalAuthoringPolicyVerdictV1,
} from "./authoring-policy.js";
import type { CanonicalAssessmentDiagnosticV1 } from "./project-revision-values.js";
import type {
  PreparedProjectAdmissionPolicyFactsV1,
  PreparedProjectAdmissionPolicySnapshotV1,
} from "./project-admission-policy-facts.js";
import type { PreparedProjectAdmissionImpactGapFactV1 } from "./project-admission-impact-gaps.js";
import type { ProjectAdmissionObjectFactV1 } from "./project-admission-object-facts.js";

const BLAST_RADIUS_BUDGET = 32;

type ProjectAdmissionConfirmationsV1 =
  | boolean
  | Readonly<{
      readonly enabled: true;
      readonly removals?: boolean;
      readonly blastRadius?: boolean;
    }>;

function confirmationSelection(value: ProjectAdmissionConfirmationsV1): Readonly<{
  enabled: boolean;
  removals: boolean;
  blastRadius: boolean;
}> {
  return typeof value === "boolean"
    ? { enabled: value, removals: false, blastRadius: false }
    : { enabled: true, removals: value.removals === true, blastRadius: value.blastRadius === true };
}

/**
 * Project-wide admission configuration. Required, not
 * defaulted: a call site that forgets the setting must be a type error, never a
 * silently changed verdict.
 */
export interface ProjectAdmissionPolicyConfigurationV1 {
  readonly confirmations: ProjectAdmissionConfirmationsV1;
}

/** Informational carrier for computed reasons when confirmations are off. */
export const ADMISSION_REASONS_DIAGNOSTIC_CODE_V1 = "KST_ADMISSION_REASONS_REPORTED";

/**
 * Select only the non-blocking admission-reason rows out of an assessment.
 * An ingress that does not project assessment diagnostics wholesale still owes
 * these, and must not start carrying unrelated rows to get them.
 */
export function admissionReasonDiagnosticsV1(
  diagnostics: readonly CanonicalAssessmentDiagnosticV1[],
): readonly CanonicalAssessmentDiagnosticV1[] {
  return Object.freeze(
    diagnostics.filter((row) => row.code === ADMISSION_REASONS_DIAGNOSTIC_CODE_V1),
  );
}

/**
 * Reasons are always computed. With confirmations off the change is allowed and
 * the reasons travel on the result as this non-blocking diagnostic, so an
 * authority widening is reported even when it is not held.
 */
export function admissionReasonsDiagnosticV1(
  reasons: readonly [string, ...string[]],
): CanonicalAssessmentDiagnosticV1 {
  return Object.freeze({
    code: ADMISSION_REASONS_DIAGNOSTIC_CODE_V1,
    fault: "user",
    repairId: "review-admission-reasons",
    params: Object.freeze([Object.freeze({ key: "reasons", value: JSON.stringify([...reasons]) })]),
  });
}

function declarationKey(ref: AuthoredDeclarationRef): string {
  return JSON.stringify(
    ref.scope === "module"
      ? [ref.scope, ref.modulePath, ref.localName]
      : [ref.scope, ref.modulePath, ref.componentName, ref.localName],
  );
}

/**
 * The rows the policy's reasons are computed from. Removed and updated rows name accepted
 * objects; widening rows name a current callable and its new edge; gap rows keep their side.
 */
interface ProjectAdmissionPolicyRowsV1 {
  readonly removed: readonly ProjectAdmissionObjectFactV1[];
  /** `accepted` is the counterpart whose `siteKey(row, "previous")` equals `current`'s next key. */
  readonly updated: readonly Readonly<{
    readonly current: ProjectAdmissionObjectFactV1;
    readonly accepted: ProjectAdmissionObjectFactV1;
  }>[];
  readonly widening: readonly Readonly<{
    readonly callable: AuthoredDeclarationRef;
    readonly edge: EffectEdge;
  }>[];
  readonly gaps: readonly Readonly<{
    readonly side: "current" | "accepted";
    readonly gap: PreparedProjectAdmissionImpactGapFactV1;
  }>[];
}

function admissionPolicyRows(
  facts: PreparedProjectAdmissionPolicyFactsV1,
  accepted: PreparedProjectAdmissionPolicySnapshotV1,
): ProjectAdmissionPolicyRowsV1 {
  const before = new Map(accepted.callables.map((row) => [declarationKey(row.ref), row]));
  const previousRefs = new Map<string, string>();
  const previousDeclarationRefs = new Map<string, string>();
  if (facts.correspondence.kind !== "opening") {
    for (const row of facts.correspondence.value.declarations) {
      previousDeclarationRefs.set(declarationKey(row.next), declarationKey(row.previous));
      if (row.identity === "equal")
        previousRefs.set(declarationKey(row.next), declarationKey(row.previous));
    }
  }
  const gaps = [
    ...facts.current.impactGaps.map((gap) => Object.freeze({ side: "current" as const, gap })),
    ...accepted.impactGaps.map((gap) => Object.freeze({ side: "accepted" as const, gap })),
  ];
  // Preserved, added and removed site refs, indexed once: the site lookups below are by ref.
  const preservedNext = new Map<string, AuthoredSiteRef>();
  const addedRefs = new Set<string>();
  const removedRefs = new Set<string>();
  if (facts.correspondence.kind !== "opening") {
    for (const row of facts.correspondence.value.authoredSites) {
      if (row.kind === "add") addedRefs.add(JSON.stringify(row.next));
      else if (row.kind === "remove") removedRefs.add(JSON.stringify(row.previous));
      else if (row.kind === "preserve") {
        const previous = JSON.stringify(row.previous);
        if (!preservedNext.has(previous)) preservedNext.set(previous, row.next);
      }
    }
  }
  const siteKey = (row: ProjectAdmissionObjectFactV1, side: "previous" | "next"): string => {
    if (row.authoredSite === undefined) return row.key;
    if (facts.correspondence.kind === "opening") return row.key;
    const transition = facts.correspondence.value;
    let ref = row.authoredSite.ref;
    if (side === "previous") {
      const encoded = JSON.stringify(ref);
      const preserved = preservedNext.get(encoded);
      if (preserved === undefined)
        return `removed:${transition.previousRosterId}:${encoded}:${row.authoredSite.siteKind}:${row.authoredSite.event ?? ""}`;
      ref = preserved;
    }
    return JSON.stringify([
      { rosterId: transition.nextRosterId, ref },
      row.authoredSite.siteKind,
      row.authoredSite.event ?? null,
    ]);
  };
  const previousObjects = new Map(accepted.objects.map((row) => [siteKey(row, "previous"), row]));
  const currentObjects = new Set(facts.current.objects.map((row) => siteKey(row, "next")));
  const replacementGroups = new Set<string>();
  for (const row of facts.current.objects) {
    const site = row.authoredSite;
    if (site === undefined || !addedRefs.has(JSON.stringify(site.ref))) continue;
    const container = site.ref.container;
    if (container.kind !== "declaration") continue;
    const previousDeclaration = previousDeclarationRefs.get(declarationKey(container.declaration));
    if (previousDeclaration !== undefined) {
      replacementGroups.add(
        JSON.stringify([previousDeclaration, site.siteKind, site.event ?? null]),
      );
    }
  }
  const isNonBlockingReplacement = (row: ProjectAdmissionObjectFactV1): boolean => {
    const site = row.authoredSite;
    if (site === undefined || !removedRefs.has(JSON.stringify(site.ref))) return false;
    const container = site.ref.container;
    if (container.kind !== "declaration") return false;
    return replacementGroups.has(
      JSON.stringify([declarationKey(container.declaration), site.siteKind, site.event ?? null]),
    );
  };
  const removed = accepted.objects.filter(
    (row) => !currentObjects.has(siteKey(row, "previous")) && !isNonBlockingReplacement(row),
  );
  const updated: {
    current: ProjectAdmissionObjectFactV1;
    accepted: ProjectAdmissionObjectFactV1;
  }[] = [];
  for (const row of facts.current.objects) {
    const counterpart = previousObjects.get(siteKey(row, "next"));
    if (counterpart !== undefined && counterpart.revision !== row.revision)
      updated.push(Object.freeze({ current: row, accepted: counterpart }));
  }
  const widening: { callable: AuthoredDeclarationRef; edge: EffectEdge }[] = [];
  for (const after of facts.current.callables) {
    const key = declarationKey(after.ref);
    const previous = before.get(previousRefs.get(key) ?? key);
    const previousEdges = new Set(
      previous?.effects.map((edge) => JSON.stringify([edge.kind, edge.subject])),
    );
    for (const edge of after.effects) {
      if (previousEdges.has(JSON.stringify([edge.kind, edge.subject]))) continue;
      if (
        !isEnvelopeAuthoritySubject(edge.subject) &&
        (edge.kind === "calls" ||
          edge.subject.startsWith("env.") ||
          edge.subject.startsWith("ctx."))
      ) {
        widening.push(Object.freeze({ callable: after.ref, edge }));
      }
    }
  }
  return Object.freeze({
    removed: Object.freeze(removed),
    updated: Object.freeze(updated),
    widening: Object.freeze(widening),
    gaps: Object.freeze(gaps),
  });
}

/** Pure comparison; no parser, compiler, source reader or mutable semantic cache. */
export function evaluateProjectAdmissionPolicyFactsV1(
  facts: PreparedProjectAdmissionPolicyFactsV1,
  configuration: ProjectAdmissionPolicyConfigurationV1,
): FinalAuthoringPolicyVerdictV1 {
  const confirmation = confirmationSelection(configuration.confirmations);
  const diagnostics = facts.current.diagnostics;
  if (diagnostics.length > 0)
    return {
      outcome: "refuse",
      diagnostics: [diagnostics[0]!, ...diagnostics.slice(1)],
    };
  // Opening establishes original authority. Successors must acknowledge widening it. A successor
  // of a head with no facts that changes authored source has an unknown impact: it asks as a
  // relevant impact gap does.
  if (facts.accepted === undefined)
    return facts.unknownImpact === true
      ? reasonsVerdict(confirmation, ["impact-gaps-relevant"])
      : { outcome: "allow" };
  const rows = admissionPolicyRows(facts, facts.accepted);
  const reasons = new Set<string>();
  if (rows.gaps.length > 0) reasons.add("impact-gaps-relevant");
  if (confirmation.removals && rows.removed.length > 0) {
    reasons.add("removes-authored-objects");
  }
  if (confirmation.blastRadius && rows.removed.length + rows.updated.length > BLAST_RADIUS_BUDGET) {
    reasons.add("blast-radius-budget-exceeded");
  }
  if (rows.widening.length > 0) reasons.add("external-auth-effect-widening");
  const sorted = [...reasons].sort();
  if (sorted.length === 0) return { outcome: "allow" };
  return reasonsVerdict(confirmation, [sorted[0]!, ...sorted.slice(1)]);
}

/** Asks for `reasons` with confirmations on; with them off, allows and reports them. */
function reasonsVerdict(
  confirmation: Readonly<{ enabled: boolean }>,
  reasons: readonly [string, ...string[]],
): FinalAuthoringPolicyVerdictV1 {
  return confirmation.enabled
    ? { outcome: "confirmation-required", reasons }
    : { outcome: "allow", diagnostics: [admissionReasonsDiagnosticV1(reasons)] };
}

/**
 * Display form of a subject. An element or binding names its owning declaration (`name`) and its
 * accepted site id (`site`), so two removed elements of one component read apart.
 */
export interface AdmissionReasonSubjectLabelV1 {
  readonly kind: "file" | "declaration" | "element" | "binding" | "callable" | "gap";
  readonly path: string;
  readonly name?: string;
  readonly site?: string;
  readonly event?: string;
  /** A callable's new edge. */
  readonly edge?: Readonly<{ readonly kind: EffectEdge["kind"]; readonly subject: string }>;
}

/**
 * What one admission reason is about. `key` names the same object in every candidate prepared
 * at one basis: an object's key is its accepted row's `key`, never a current site id or roster id.
 */
export interface AdmissionReasonSubjectV1 {
  readonly reason: string;
  readonly key: string;
  readonly label: AdmissionReasonSubjectLabelV1;
}

function declarationName(ref: AuthoredDeclarationRef): string {
  return ref.scope === "module" ? ref.localName : `${ref.componentName}.${ref.localName}`;
}

/** Reads `authoredRefKey`'s encoding of a file or declaration row; undefined for anything else. */
function objectLabel(row: ProjectAdmissionObjectFactV1): AdmissionReasonSubjectLabelV1 | undefined {
  const site = row.authoredSite;
  if (site !== undefined) {
    const container = site.ref.container;
    return Object.freeze({
      kind: site.siteKind,
      ...(container.kind === "declaration"
        ? { path: container.declaration.modulePath, name: declarationName(container.declaration) }
        : { path: container.modulePath }),
      site: site.ref.siteId,
      ...(site.event === undefined ? {} : { event: site.event }),
    });
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(row.key);
  } catch {
    return undefined;
  }
  if (!Array.isArray(decoded) || typeof decoded[1] !== "string") return undefined;
  const [tag, path] = decoded as [unknown, string];
  if (tag === 1 && decoded.length === 2) return Object.freeze({ kind: "file", path });
  if (tag === 2 && decoded.length === 4 && typeof decoded[3] === "string")
    return Object.freeze({ kind: "declaration", path, name: decoded[3] });
  if (
    tag === 3 &&
    decoded.length === 5 &&
    typeof decoded[2] === "string" &&
    typeof decoded[4] === "string"
  )
    return Object.freeze({ kind: "declaration", path, name: `${decoded[2]}.${decoded[4]}` });
  return undefined;
}

/**
 * The subjects of exactly the listed reasons, computed by the rows the verdict's kinds come from.
 * Undefined when a listed reason has no subject or a subject cannot be labelled: such a reason is
 * never covered. Every subject is returned; display capping belongs to the caller. `reasons` must
 * be the assessment reasons of these same facts: the function lists each reason's subjects and does
 * not re-derive whether the reason holds (a listed blast radius is not checked against the budget).
 */
export function admissionReasonSubjectsV1(
  facts: PreparedProjectAdmissionPolicyFactsV1,
  reasons: readonly string[],
): readonly AdmissionReasonSubjectV1[] | undefined {
  if (reasons.length === 0) return Object.freeze([]);
  if (facts.accepted === undefined) return undefined;
  const rows = admissionPolicyRows(facts, facts.accepted);
  const subjects: AdmissionReasonSubjectV1[] = [];
  for (const reason of new Set(reasons)) {
    const byKey = new Map<string, AdmissionReasonSubjectV1>();
    const add = (key: string, label: AdmissionReasonSubjectLabelV1) =>
      byKey.set(key, Object.freeze({ reason, key, label }));
    if (reason === "removes-authored-objects" || reason === "blast-radius-budget-exceeded") {
      const objects =
        reason === "removes-authored-objects"
          ? rows.removed
          : [...rows.removed, ...rows.updated.map((row) => row.accepted)];
      for (const row of objects) {
        const label = objectLabel(row);
        if (label === undefined) return undefined;
        add(row.key, label);
      }
    } else if (reason === "external-auth-effect-widening") {
      for (const { callable, edge } of rows.widening) {
        const ref =
          callable.scope === "module"
            ? [callable.modulePath, callable.localName]
            : [callable.modulePath, callable.componentName, callable.localName];
        add(
          JSON.stringify([ref, [edge.kind, edge.subject]]),
          Object.freeze({
            kind: "callable",
            path: callable.modulePath,
            name: declarationName(callable),
            edge: Object.freeze({ kind: edge.kind, subject: edge.subject }),
          }),
        );
      }
    } else if (reason === "impact-gaps-relevant") {
      for (const { side, gap } of rows.gaps) {
        add(
          JSON.stringify([side, gap.id]),
          Object.freeze({ kind: "gap", path: gap.ownerPath, name: gap.reason }),
        );
      }
    }
    if (byKey.size === 0) return undefined;
    subjects.push(
      ...[...byKey.values()].sort((left, right) => canonicalBytewiseCompare(left.key, right.key)),
    );
  }
  return Object.freeze(subjects);
}

/** Same default boundary policy for native, Patch and Objects under the selected tiers. */
export function createProjectAdmissionPolicyV1(
  configuration: ProjectAdmissionPolicyConfigurationV1,
): FinalAuthoringPolicyAuthorityV1 {
  const gateRuleEpoch = "project-service-admission/2";
  const confirmation = confirmationSelection(configuration.confirmations);
  const policyContextId = hashCanonicalId(
    "b3:",
    new TextEncoder().encode(
      JSON.stringify({
        revision: 1,
        gateRuleEpoch,
        executorTiers: ["open-client", "permissive-server", "injected-interpreter"],
        confirm: ["external-auth-effect-widening"],
        confirmOnRemoval: confirmation.removals,
        blastRadiusConfirmationEnabled: confirmation.blastRadius,
        blastRadiusBudget: BLAST_RADIUS_BUDGET,
        confirmOnUnknownImpact: true,
        confirmations: confirmation.enabled,
        declaredEffects: null,
      }),
    ),
  );
  return Object.freeze<FinalAuthoringPolicyAuthorityV1>({
    revision: 1,
    gateRuleEpoch,
    policyContextId,
    evaluate(input) {
      if (input.readPolicyFacts === undefined)
        throw new TypeError("production admission requires prepared policy facts");
      const facts = input.readPolicyFacts();
      if (
        facts.current.projectFactSnapshotId !== input.prepared.semanticFacts.projectFactSnapshotId
      ) {
        throw new TypeError("policy facts do not bind the prepared revision");
      }
      return evaluateProjectAdmissionPolicyFactsV1(facts, configuration);
    },
  });
}
