/**
 * The sole production `StyleEngineAuthority`. Assembled from existing pins
 * (`pinnedTailwindMetadata`, the session's catalog style contract) — never restated
 * literals. Never constructs an engine. `assertPinnedTailwindMetadata` fails
 * closed if the named pin is not the engine's. Hosted here so launcher,
 * `cli migrate`, and harness share one authority id.
 */
import type { CatalogCandidateStyleContract } from "./catalog-style-contract-value";
import { hashCanonicalId } from "@karst/crypto";

import { assertPinnedTailwindMetadata, pinnedTailwindMetadata } from "./authority";
import type { StyleEngineAuthority } from "./model";
import type { StyleCompileNativeAuthority } from "./native-authority";

/**
 * The safety-policy id the project derivation context records. It versions the
 * compiler's safety rules: bump the domain when they change. The enforced caps
 * are `STYLE_GRAPH_LIMITS`, which `COLD_STYLE_LIMITS_ID` names.
 */
export const PRODUCTION_STYLE_SAFETY_POLICY_ID = hashCanonicalId(
  "production-style-safety-policy-b3:",
  new TextEncoder().encode(JSON.stringify({ domain: "style-safety-policy-v2" })),
);

export type ProductionStyleEngineAuthority = StyleEngineAuthority;

/**
 * Assemble the production authority. Pure and side-effect free: two callers get
 * two equal values, never two different ones, and calling it constructs nothing.
 * `contract` is the session's catalog style contract.
 */
export function productionStyleEngineAuthority(
  native: StyleCompileNativeAuthority | undefined,
  contract: CatalogCandidateStyleContract,
): ProductionStyleEngineAuthority {
  const tailwind = pinnedTailwindMetadata();
  assertPinnedTailwindMetadata(tailwind);
  return Object.freeze({
    id: `tailwindcss@${tailwind.version}:${contract.id}`,
    tailwind,
    catalog: Object.freeze({ id: contract.id, contract }),
    safetyPolicy: Object.freeze({ id: PRODUCTION_STYLE_SAFETY_POLICY_ID }),
    ...(native === undefined ? {} : { native }),
  });
}
