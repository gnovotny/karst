/**
 * Record-grammar predicate for server requests. The interpreter-runtime codes and every
 * `system` fault record `{aborted}`; user-domain rejects (KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS, shape rejects) record
 * `{rejected}`. Transport body is uniform either way.
 */
import type { RequestRecord } from "./record.js";
import { INTERP_FAULT } from "./serve-helpers.js";

/** Quarantine class: system fault OR an interpreter-runtime code ({@link INTERP_FAULT}). */
export function isAbortOutcome(code: string, fault: "user" | "system"): boolean {
  return fault === "system" || Object.hasOwn(INTERP_FAULT, code);
}

/** Build the record `outcome` for a captured non-ok branch. */
export function classifyOutcome(code: string, fault: "user" | "system"): RequestRecord["outcome"] {
  if (isAbortOutcome(code, fault)) return { aborted: code };
  return { rejected: code };
}
