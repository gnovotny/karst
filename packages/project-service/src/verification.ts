import { effectsAnalysisEnabledV1, type AdmissionConfigurationV1 } from "@karst/nf-core";

import type { ProjectActivityEventV1 } from "./activity.js";
import type { KarstAdmissionConfirmations } from "./definition.js";
import { karstConfigurationInvalid } from "./diagnostics.js";

/** Parsed once by service startup and passed to the gate and delivery. */
export interface KarstVerification {
  readonly serving: boolean;
}

export function parseKarstVerification(value: string | undefined): KarstVerification {
  const selected = { serving: false };
  for (const token of (value ?? "").split(",").map((item) => item.trim())) {
    if (token === "") continue;
    if (token !== "serving") {
      throw karstConfigurationInvalid(
        "KARST_VERIFY",
        "unknown-key",
        "expected a comma-separated list of serving",
      );
    }
    selected[token] = true;
  }
  return Object.freeze(selected);
}

/**
 * The startup note for `admission.confirmations` over a project with effects analysis off: the
 * confirmation gate's `external-auth-effect-widening` reason is derived from analysis facts, so
 * it cannot fire. The removal and blast-radius reasons are unaffected.
 */
export function effectsAnalysisConfirmationsNote(
  confirmations: KarstAdmissionConfirmations,
  configuration: AdmissionConfigurationV1,
): ProjectActivityEventV1 | undefined {
  if (confirmations === false || effectsAnalysisEnabledV1(configuration)) return undefined;
  return Object.freeze({
    kind: "note",
    component: "verification",
    level: "warn",
    message:
      "admission.confirmations cannot raise external-auth-effect-widening: admission.effectsAnalysis is off, so no effects are derived; the blast-radius budget still applies",
  });
}
