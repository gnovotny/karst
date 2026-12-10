/**
 * `explain(code)` — per-failure diagnostic guidance. Rows come from the hand-authored registry
 * `./registry/diagnostics.ts`. Unknown code is KST_GUIDANCE_TOPIC_NOT_FOUND like an unknown guidance topic; miss
 * `available` is empty and `taughtBy` is absent. Posture-blind: teaching is
 * `./serving.ts`, the one `src/` reader of the registry.
 */
import type { WireDiagnostic } from "./diagnostics";
import type { RegistryEntry } from "./registry/diagnostics";
import { explainForPosture, preCapabilityProjection } from "./serving";

export type { RegistryEntry } from "./registry/diagnostics";

/**
 * Resolve a diagnostic code to its registry row, or — for an unknown code — a
 * KST_GUIDANCE_TOPIC_NOT_FOUND miss with an empty `available` (the registry served as guidance-shaped
 * data). Total and synchronous: the registry is a compiled-in constant.
 */
export function explain(code: string): RegistryEntry | { diagnostic: WireDiagnostic } {
  return explainForPosture(code, preCapabilityProjection());
}
