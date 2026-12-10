import {
  solidCatalogKnowledge,
  solidCatalogUsageFragments,
  type CatalogCapability,
} from "@karst/catalog/solid-knowledge";
import { SolidCatalogSurface } from "@karst/authoring/solid-catalog-surface";
import {
  catalogKnowledgeProjectionAdapter,
  composeGuidanceServing,
  generatedGuidanceProjectionAdapter,
  type GuidanceServing,
} from "@karst/authoring-surface/guidance-serving";
import {
  projectionFor,
  withCatalogServing,
  withGuidanceSet,
  type GuidanceSet,
  type ServingProjection,
} from "@karst/authoring-surface/final-authoring-surface";
import type { FeatureFlags } from "@karst/app-host/feature-flags";
import { LOCAL_PROJECT_DEPLOYMENT } from "./local-deployment.js";
import { PROJECT_CATALOG_SERVING_POLICY, catalogCapabilitiesOf } from "./catalog-components.js";

/**
 * The library template records a posture serves: a record needing a capability it lacks is
 * withheld, so `template_search`, `template_read`, fills and blueprints never see it. No library
 * blueprint or recipe names a template that needs a capability (`catalog-posture.test.ts`).
 */
export function servedLibraryTemplateRecords<Row extends { readonly requires?: CatalogCapability }>(
  records: readonly Row[],
  posture: FeatureFlags | undefined,
): readonly Row[] {
  const held = catalogCapabilitiesOf(posture);
  return records.filter(
    (record) => record.requires === undefined || held.includes(record.requires),
  );
}

/** What serves one instruction set's guidance: its projection and composed guidance serving. */
export interface InstructionSetGuidanceServing {
  readonly servingProjection: ServingProjection;
  readonly guidanceServing?: GuidanceServing;
}

export interface ProjectCatalogServing extends InstructionSetGuidanceServing {
  readonly guidanceServing: GuidanceServing;
  readonly catalogSurface: SolidCatalogSurface;
  /**
   * The same serving for instruction set guidance `guidance`: the same posture and the same
   * catalog adapter. Composes on each call; the composition material holds one per set.
   */
  forGuidance(guidance: GuidanceSet): InstructionSetGuidanceServing;
}

export interface CreateProjectCatalogServingOptions {
  readonly generated?: ServingProjection;
  /** The posture `generated` is composed under; defaults to the local auth-disabled composition. */
  readonly deployment?: FeatureFlags;
  readonly catalogSurface?: SolidCatalogSurface;
}

/**
 * Compose generated guidance and the selected catalog-knowledge projection
 * once. Prompt/tool-manifest construction and live MCP dispatch consume this
 * same immutable composition.
 */
export function createProjectCatalogServing(
  options: CreateProjectCatalogServingOptions = {},
): ProjectCatalogServing {
  // A project serves the source-target surface's diagnostic meanings.
  const generated =
    options.generated ?? projectionFor(options.deployment ?? LOCAL_PROJECT_DEPLOYMENT);
  const catalogSurface = options.catalogSurface ?? SolidCatalogSurface.open();
  // The catalog is taught under the generated guidance's own posture. The posture withholds
  // entries in the projection only: the knowledge id names the whole canonical knowledge, which the
  // membership surface also admits from, and the posture enters the projection (policy) id.
  const capabilities = catalogCapabilitiesOf(generated.posture);
  const catalogProjection = solidCatalogKnowledge.project({
    ...PROJECT_CATALOG_SERVING_POLICY,
    capabilities,
  });
  if (catalogProjection.knowledgeId !== catalogSurface.knowledgeId) {
    throw new TypeError("catalog serving knowledge id does not match membership surface");
  }
  const catalogAdapter = catalogKnowledgeProjectionAdapter(catalogProjection, () =>
    catalogDirectory(capabilities),
  );
  const guidanceServing = composeGuidanceServing([
    generatedGuidanceProjectionAdapter(generated),
    catalogAdapter,
  ]);
  const catalogCount = guidanceServing.topicNames.filter((topic) => topic === "catalog").length;
  if (catalogCount !== 1) {
    throw new TypeError("project catalog serving must advertise catalog exactly once");
  }
  const advertisement = guidanceServing.topics.find((topic) => topic.topic === "catalog");
  if (advertisement === undefined) {
    throw new TypeError("composed guidance serving lost the catalog topic");
  }
  const servingProjection = withCatalogServing(
    generated,
    {
      knowledgeId: catalogProjection.knowledgeId,
      membershipId: catalogSurface.membershipId,
      policyId: catalogProjection.id,
    },
    {
      purpose:
        advertisement.purpose ?? "Solid components, utilities, families, and authoring patterns",
      topicNames: guidanceServing.topicNames,
    },
  );
  return Object.freeze({
    servingProjection,
    guidanceServing,
    catalogSurface,
    forGuidance: (guidance: GuidanceSet): InstructionSetGuidanceServing =>
      Object.freeze({
        servingProjection: withGuidanceSet(servingProjection, guidance),
        guidanceServing: composeGuidanceServing([
          generatedGuidanceProjectionAdapter(withGuidanceSet(generated, guidance)),
          catalogAdapter,
        ]),
      }),
  });
}

/** Topic catalog section directory: the abridged directory and the usage examples. */
function catalogDirectory(capabilities: readonly CatalogCapability[]): string {
  const directory = solidCatalogKnowledge.project(
    Object.freeze({
      prompt: Object.freeze({ mode: "abridged" as const }),
      retrieval: PROJECT_CATALOG_SERVING_POLICY.retrieval,
      capabilities,
    }),
  ).promptText;
  return [
    directory,
    "",
    "Catalog usage: place imports at module scope and JSX in a client component; use the project's theme.",
    ...solidCatalogUsageFragments.map((source) => `\`\`\`tsx\n${source}\n\`\`\``),
  ].join("\n");
}
