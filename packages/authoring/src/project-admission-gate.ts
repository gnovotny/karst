/** The sole admission gate. */
import { isAuthenticOwnerOutputsV1 } from "./project-revision-preparer.js";
import type {
  PreparedRevisionHandoffV1,
  ProjectRevisionPreparerCompositionV1,
} from "./project-revision-preparer-join.js";
import {
  admissionAssessmentV2,
  canonicalAssessmentDiagnosticV1,
  encodeCanonicalAssessmentDiagnosticV1,
  zeroGateWorkReport,
} from "./project-revision-codecs.js";
import { gateAssessmentAttempt, type GateAssessmentAttempt } from "./project-authoring-proof.js";
import type {
  AdmissionPolicyBasisV1,
  AcceptedProjectRevisionIdV2,
  CanonicalAssessmentDiagnosticV1,
  GateWorkReport,
  PreparedRevisionV3,
  ProspectiveAcceptedOccurrenceProjectionV2,
} from "./project-revision-values.js";
import {
  evaluateFinalAuthoringPolicy,
  type FinalAuthoringPolicyAuthorityV1,
} from "./authoring-policy.js";

/**
 * What the coordinator loaded the attempt against: no accepted record for an opening, or the
 * accepted predecessor's revision, which a successor must follow.
 */
export type GateAssessmentBasisV1 =
  | { readonly kind: "opening" }
  | { readonly kind: "accepted"; readonly acceptedRevisionId: AcceptedProjectRevisionIdV2 };

export interface ProjectAdmissionGate {
  assess(
    revision: PreparedRevisionV3,
    occurrence: ProspectiveAcceptedOccurrenceProjectionV2,
    basis: GateAssessmentBasisV1,
    policy: AdmissionPolicyBasisV1,
    signal: AbortSignal,
  ): Promise<GateAssessmentAttempt>;
}

type MutableGateWork = { -readonly [K in keyof GateWorkReport]: GateWorkReport[K] };

function frozenGateWork(work: MutableGateWork): GateWorkReport {
  return Object.freeze({ ...work });
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength && left.every((value, index) => value === right[index])
  );
}

function occurrenceMatches(
  prepared: PreparedRevisionV3,
  occurrence: ProspectiveAcceptedOccurrenceProjectionV2,
): boolean {
  const request = prepared.occurrenceRequest;
  if (
    occurrence.requestId !== request.requestId ||
    occurrence.kind !== request.kind ||
    occurrence.normalizedProjectRevisionId !==
      prepared.normalizedProject.normalizedProjectRevisionId ||
    occurrence.normalizedProjectRevisionId !== request.normalizedProjectRevisionId ||
    occurrence.headProjectId !== request.headProjectId ||
    occurrence.head.projectId !== request.headProjectId
  )
    return false;
  if (request.kind === "opening") {
    return occurrence.kind === "opening" && occurrence.from === null && occurrence.head.seq === 0;
  }
  return (
    occurrence.kind === "successor" &&
    occurrence.from.acceptedRevisionId === request.from.acceptedRevisionId &&
    occurrence.from.head.sessionId === request.from.head.sessionId &&
    occurrence.from.head.walEpoch === request.from.head.walEpoch &&
    occurrence.from.head.seq === request.from.head.seq &&
    occurrence.from.head.projectId === request.from.head.projectId &&
    occurrence.head.sessionId === request.from.head.sessionId &&
    occurrence.head.walEpoch === request.from.head.walEpoch &&
    occurrence.head.seq === request.from.head.seq + 1
  );
}

/**
 * Fact diagnostics and style warnings always name a repair; only a coded producer refusal omits
 * one, and a refusal is never assessed. A row without one is a gate fault.
 */
function canonicalDiagnostic(value: {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}): CanonicalAssessmentDiagnosticV1 {
  if (value.repair === undefined)
    throw new TypeError(`assessment diagnostic ${value.code} names no repair`);
  return Object.freeze({
    code: value.code,
    fault: value.fault,
    repairId: value.repair.id,
    params: Object.freeze(
      Object.entries(value.repair.params)
        .map(([key, item]) =>
          Object.freeze({ key, value: typeof item === "string" ? item : JSON.stringify(item) }),
        )
        .sort((left, right) => left.key.localeCompare(right.key)),
    ),
  });
}

function gateFault(error: unknown): CanonicalAssessmentDiagnosticV1 {
  return Object.freeze({
    code: "KST_AUTHORING_COORDINATION_FAILED",
    fault: "system",
    repairId: "report-system-fault",
    params: Object.freeze([
      Object.freeze({ key: "component", value: "project-admission-gate" }),
      Object.freeze({
        key: "reason",
        value: error instanceof Error ? error.message : "gate verification failed",
      }),
    ]),
  });
}

function canonicalDiagnostics(
  values: readonly CanonicalAssessmentDiagnosticV1[],
): readonly CanonicalAssessmentDiagnosticV1[] {
  const rows = values
    .map((value) => canonicalAssessmentDiagnosticV1(value))
    .map((value) => ({ value, bytes: encodeCanonicalAssessmentDiagnosticV1(value) }))
    .sort((left, right) => Buffer.compare(Buffer.from(left.bytes), Buffer.from(right.bytes)));
  return Object.freeze(
    rows
      .filter((row, index) => index === 0 || !sameBytes(row.bytes, rows[index - 1]!.bytes))
      .map((row) => row.value),
  );
}

const REFRESH = Object.freeze({
  id: "refresh-gate-assessment" as const,
  params: Object.freeze([]),
});

/**
 * The handoff check: the prepared facts are the preparer's authentic owner outputs, and the
 * prepared occurrence follows the basis the coordinator loaded: `opening` for an opening, or the
 * loaded accepted predecessor for a successor.
 */
function verifyPreparedHandoff(
  handoff: PreparedRevisionHandoffV1,
  basis: GateAssessmentBasisV1,
): void {
  if (!isAuthenticOwnerOutputsV1(handoff.facts)) {
    throw new TypeError("gate received noncanonical prospective facts");
  }
  const request = handoff.revision.occurrenceRequest;
  if (
    request.kind === "opening"
      ? basis.kind !== "opening"
      : basis.kind !== "accepted" || basis.acceptedRevisionId !== request.from.acceptedRevisionId
  ) {
    throw new TypeError("gate assessment basis does not follow the prepared occurrence");
  }
}

export function createProjectAdmissionGate(input: {
  readonly preparation: ProjectRevisionPreparerCompositionV1;
  readonly policy: FinalAuthoringPolicyAuthorityV1;
}): ProjectAdmissionGate {
  return Object.freeze({
    async assess(
      revision: PreparedRevisionV3,
      occurrence: ProspectiveAcceptedOccurrenceProjectionV2,
      basis: GateAssessmentBasisV1,
      policy: AdmissionPolicyBasisV1,
      signal: AbortSignal,
    ): Promise<GateAssessmentAttempt> {
      const work = { ...zeroGateWorkReport() };
      if (signal.aborted)
        return gateAssessmentAttempt({ kind: "cancelled", work: frozenGateWork(work) });
      const handoff = input.preparation.preparedHandoff(revision);
      if (handoff === undefined) {
        return gateAssessmentAttempt({
          kind: "held",
          diagnostics: [gateFault(new TypeError("prepared revision has no authentic handoff"))],
          repairs: [{ id: "report-system-fault", params: [] }],
          work: frozenGateWork(work),
        });
      }
      if (!occurrenceMatches(revision, occurrence)) {
        return gateAssessmentAttempt({
          kind: "stale",
          repair: REFRESH,
          work: frozenGateWork(work),
        });
      }
      try {
        verifyPreparedHandoff(handoff, basis);
        if (signal.aborted) {
          return gateAssessmentAttempt({ kind: "cancelled", work: frozenGateWork(work) });
        }
        let policyResult: ReturnType<typeof evaluateFinalAuthoringPolicy>;
        let policyActive = true;
        try {
          policyResult = evaluateFinalAuthoringPolicy(
            input.policy,
            {
              prepared: revision,
              occurrence,
              readPolicyFacts() {
                if (!policyActive) throw new TypeError("policy facts view is no longer active");
                const facts = handoff.policy;
                const rowsIn = (snapshot: typeof facts.current) =>
                  snapshot.callables.length +
                  snapshot.objects.length +
                  snapshot.addressedPaths.length +
                  snapshot.diagnostics.length +
                  snapshot.impactGaps.length;
                const rows =
                  rowsIn(facts.current) +
                  (facts.accepted === undefined ? 0 : rowsIn(facts.accepted)) +
                  (facts.correspondence.kind === "opening"
                    ? 0
                    : facts.correspondence.value.declarations.length +
                      facts.correspondence.value.authoredSites.length);
                work.policyFactRowsRead += rows;
                return facts;
              },
            },
            policy,
          );
        } finally {
          policyActive = false;
        }
        // Style warnings (KST_PREBUILT_CATALOG_CSS_STALE) describe the whole prospective style state, like fact
        // diagnostics, so every assessment reports them while the condition holds.
        const diagnostics = canonicalDiagnostics([
          ...handoff.facts.diagnostics.map(canonicalDiagnostic),
          ...(handoff.style?.material.warnings ?? []).map(canonicalDiagnostic),
          ...(policyResult.diagnostics ?? []),
        ]);
        const assessment = admissionAssessmentV2(
          (policyResult.outcome === "refuse"
            ? {
                revision: 2,
                preparedId: revision.preparedId,
                occurrence,
                policy,
                outcome: "refuse",
                diagnostics: diagnostics as [
                  CanonicalAssessmentDiagnosticV1,
                  ...CanonicalAssessmentDiagnosticV1[],
                ],
              }
            : policyResult.outcome === "confirmation-required"
              ? {
                  revision: 2,
                  preparedId: revision.preparedId,
                  occurrence,
                  policy,
                  outcome: "confirmation-required",
                  reasons: policyResult.reasons,
                  diagnostics,
                }
              : {
                  revision: 2,
                  preparedId: revision.preparedId,
                  occurrence,
                  policy,
                  outcome: "allow",
                  diagnostics,
                }) as never,
        );
        if (assessment.outcome === "refuse") {
          return gateAssessmentAttempt({ kind: "refused", assessment, work: frozenGateWork(work) });
        }
        return gateAssessmentAttempt({
          kind: assessment.outcome,
          assessment,
          work: frozenGateWork(work),
        } as GateAssessmentAttempt);
      } catch (error) {
        return gateAssessmentAttempt({
          kind: "held",
          diagnostics: [gateFault(error)],
          repairs: [{ id: "report-system-fault", params: [] }],
          work: frozenGateWork(work),
        });
      }
    },
  });
}
