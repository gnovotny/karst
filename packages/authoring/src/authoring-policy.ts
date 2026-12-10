import { canonicalBytewiseCompare } from "@karst/crypto";

import type {
  AdmissionPolicyBasisV1,
  CanonicalAssessmentDiagnosticV1,
  PreparedRevisionV3,
  ProspectiveAcceptedOccurrenceProjectionV2,
} from "./project-revision-values.js";
import type { PreparedProjectAdmissionPolicyFactsV1 } from "./project-admission-policy-facts.js";

export interface FinalAuthoringPolicyInputV1 {
  readonly prepared: PreparedRevisionV3;
  readonly occurrence: ProspectiveAcceptedOccurrenceProjectionV2;
  /** Immutable, preparation-owned projection; contains no source or analysis handles. */
  readonly readPolicyFacts?: () => PreparedProjectAdmissionPolicyFactsV1;
}

export type FinalAuthoringPolicyVerdictV1 =
  | {
      readonly outcome: "allow";
      readonly diagnostics?: readonly CanonicalAssessmentDiagnosticV1[];
    }
  | {
      readonly outcome: "confirmation-required";
      readonly reasons: readonly [string, ...string[]];
      readonly diagnostics?: readonly CanonicalAssessmentDiagnosticV1[];
    }
  | {
      readonly outcome: "refuse";
      readonly diagnostics: readonly [
        CanonicalAssessmentDiagnosticV1,
        ...CanonicalAssessmentDiagnosticV1[],
      ];
    };

/**
 * Policy remains an injected authority. Its stable fields are the exact
 * AdmissionPolicyBasis; its callback receives only the already verified,
 * policy-independent gate result.
 */
export interface FinalAuthoringPolicyAuthorityV1 {
  readonly revision: 1;
  readonly gateRuleEpoch: string;
  readonly policyContextId: `b3:${string}`;
  evaluate(input: FinalAuthoringPolicyInputV1): FinalAuthoringPolicyVerdictV1;
}

function finalPolicyFault(reason: string): CanonicalAssessmentDiagnosticV1 {
  return Object.freeze({
    code: "KST_AUTHORING_COORDINATION_FAILED",
    fault: "system",
    repairId: "report-system-fault",
    params: Object.freeze([Object.freeze({ key: "reason", value: reason })]),
  });
}

export function evaluateFinalAuthoringPolicy(
  authority: FinalAuthoringPolicyAuthorityV1,
  input: FinalAuthoringPolicyInputV1,
  basis: AdmissionPolicyBasisV1,
): FinalAuthoringPolicyVerdictV1 {
  if (
    authority.revision !== 1 ||
    authority.gateRuleEpoch !== basis.gateRuleEpoch ||
    authority.policyContextId !== basis.policyContextId
  ) {
    const diagnostics: readonly [CanonicalAssessmentDiagnosticV1] = Object.freeze([
      finalPolicyFault("admission policy authority does not match its bound basis"),
    ]);
    return Object.freeze({
      outcome: "refuse",
      diagnostics,
    });
  }
  try {
    const verdict = authority.evaluate(input);
    if (verdict.outcome === "allow")
      return Object.freeze({
        outcome: "allow",
        ...(verdict.diagnostics === undefined
          ? {}
          : { diagnostics: Object.freeze([...verdict.diagnostics]) }),
      });
    if (verdict.outcome === "confirmation-required") {
      const reasons = [...verdict.reasons].sort(canonicalBytewiseCompare);
      if (reasons.length === 0 || new Set(reasons).size !== reasons.length) {
        throw new TypeError("confirmation reasons must be nonempty and unique");
      }
      return Object.freeze({
        outcome: "confirmation-required",
        reasons: Object.freeze(reasons) as [string, ...string[]],
        ...(verdict.diagnostics === undefined
          ? {}
          : { diagnostics: Object.freeze([...verdict.diagnostics]) }),
      });
    }
    if (verdict.outcome === "refuse" && verdict.diagnostics.length > 0) {
      return Object.freeze({
        outcome: "refuse",
        diagnostics: Object.freeze([...verdict.diagnostics]) as [
          CanonicalAssessmentDiagnosticV1,
          ...CanonicalAssessmentDiagnosticV1[],
        ],
      });
    }
    throw new TypeError("final admission policy returned an invalid verdict");
  } catch (error) {
    const diagnostics: readonly [CanonicalAssessmentDiagnosticV1] = Object.freeze([
      finalPolicyFault(error instanceof Error ? error.message : "final admission policy failed"),
    ]);
    return Object.freeze({
      outcome: "refuse",
      diagnostics,
    });
  }
}
