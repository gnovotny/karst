/**
 * The catalog a deployment posture serves, as data: the serving policy, the capabilities a posture
 * holds and the components it teaches (`catalog_components`). Serving loads this module only, so
 * it reads the product-static catalog knowledge without the authoring catalog surface.
 */
import {
  CATALOG_CAPABILITIES,
  solidCatalogKnowledge,
  type CatalogCapability,
} from "@karst/catalog/solid-knowledge";
import type { FeatureFlags } from "@karst/app-host/feature-flags";
import {
  HELM_CATALOG_COMPONENTS_MAX,
  HELM_CATALOG_DESCRIPTION_MAX_CHARS,
  type HelmCatalogComponentsV1,
} from "@karst/chat/protocol";

/** The catalog stays out of the agent prompt, behind exact retrieval. */
export const PROJECT_CATALOG_SERVING_POLICY = Object.freeze({
  prompt: Object.freeze({ mode: "omitted" as const }),
  retrieval: Object.freeze({ enabled: true as const }),
});

/**
 * The catalog capabilities a posture holds. Each names a boolean deployment flag, so a capability
 * that is not one fails to typecheck here. The pre-capability surface (no posture) holds all.
 */
export function catalogCapabilitiesOf(
  posture: FeatureFlags | undefined,
): readonly CatalogCapability[] {
  return Object.freeze(
    CATALOG_CAPABILITIES.filter((capability) => posture === undefined || posture[capability]),
  );
}

/**
 * The components the catalog projection a posture serves teaches, by export name with their
 * descriptions, in catalog order (`catalog_components`): an entry needing a capability the posture
 * lacks is absent, as it is from the agent's catalog.
 */
export function servedCatalogComponents(
  posture: FeatureFlags | undefined,
): HelmCatalogComponentsV1 {
  const served = solidCatalogKnowledge.project({
    ...PROJECT_CATALOG_SERVING_POLICY,
    capabilities: catalogCapabilitiesOf(posture),
  }).served;
  const descriptions = new Map(served.entries.map((entry) => [entry.id, entry.description]));
  return Object.freeze({
    components: Object.freeze(
      served.runtime.components.slice(0, HELM_CATALOG_COMPONENTS_MAX).map((row) =>
        Object.freeze({
          name: row.exportName,
          description: (descriptions.get(row.guidanceEntry) ?? "").slice(
            0,
            HELM_CATALOG_DESCRIPTION_MAX_CHARS,
          ),
        }),
      ),
    ),
  });
}
