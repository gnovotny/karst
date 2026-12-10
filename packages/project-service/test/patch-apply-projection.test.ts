import { describe, expect, it } from "vitest";
import type { AuthoringDiagnosticV2 } from "@karst/authoring-surface/authoring-results-v2";
import { admissionReasonsDiagnosticV1 } from "@karst/authoring/project-session";
import { serveRegisteredDiagnosticV1 } from "@karst/authoring-surface/final-authoring-surface";
import { publicAssessmentDiagnosticRowV1 } from "../src/patch-apply-projection.js";

const diagnostic: AuthoringDiagnosticV2 = Object.freeze({
  code: "KST_PROMOTION_HELD",
  fault: "system" as const,
  message: "held",
  repair: {
    id: "retain-prior-project-application" as const,
    params: { reason: "worker-quiescing" as const, evidence: "test" },
  },
});

describe("canonical assessment diagnostic projection", () => {
  it("serves a canonical assessment diagnostic, including the admission-reason report", () => {
    const reasons = ["auth-input-widening", "visibility-widening"] as const;
    const canonical = admissionReasonsDiagnosticV1(reasons);
    const expected = {
      code: "KST_ADMISSION_REASONS_REPORTED",
      fault: "user",
      message: "authoring assessment KST_ADMISSION_REASONS_REPORTED",
      repair: { id: "review-admission-reasons", params: { reasons: JSON.stringify([...reasons]) } },
    };
    // The gate's canonical row carries no message and no repair object.
    expect(canonical).not.toHaveProperty("message");
    // Objects projects the canonical row through the registered-diagnostic serving check.
    expect(serveRegisteredDiagnosticV1(publicAssessmentDiagnosticRowV1(canonical))).toEqual(
      expected,
    );
    // An already-public row is passed through untouched.
    expect(publicAssessmentDiagnosticRowV1(diagnostic)).toBe(diagnostic);
  });
});
