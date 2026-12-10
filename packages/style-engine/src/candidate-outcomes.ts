import type { StyleRefusalDiagnostic } from "./model";

interface CandidateOutcomeBase {
  readonly candidate: string;
  readonly sites: readonly string[];
  readonly effects: readonly string[];
  readonly themeDependencies: readonly string[];
}

export type CandidateOutcome =
  | (CandidateOutcomeBase & {
      readonly kind: "emitting" | "structural-marker" | "catalog-owned";
    })
  | (CandidateOutcomeBase & {
      readonly kind: "refused";
      readonly diagnostic: StyleRefusalDiagnostic;
    });
