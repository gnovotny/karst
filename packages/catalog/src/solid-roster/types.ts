/**
 * Neutral Solid catalog-knowledge types for the complete public catalog.
 *
 * TypeScript is the sole public type authority. This module is type-only: it
 * names the joined canonical value, the caller-supplied serving policy, and the
 * runtime membership projection. No runtime component import may appear here.
 */

export type SolidCatalogEntryKind =
  | "component"
  | "family"
  | "utility"
  | "composite"
  | "crud"
  | "example";

export type SolidCatalogFamilyRole = "root" | "part";

/**
 * A deployment capability a catalog entry needs, named as the boolean deployment flag
 * (`FeatureFlags`, `@karst/app-host/feature-flags`) that guidance requirements read.
 */
export type CatalogCapability = "authEnabled";

export interface SolidCatalogDeclaration {
  readonly id: string;
  readonly text: string;
  readonly dependencies: readonly string[];
}

export interface SolidCatalogProp {
  readonly name: string;
  readonly optional: boolean;
  readonly type: string;
  /** Checker-derived classification, ignoring `undefined` and `null`. */
  readonly kind: "boolean" | "number" | "enum" | "other";
  /** Present exactly when `kind` is `"enum"`; string literals sorted bytewise. */
  readonly values?: readonly string[];
}

interface SolidCatalogExport {
  readonly exportName: string;
  readonly declarationIds: readonly string[];
  readonly props?: readonly SolidCatalogProp[];
}

interface SolidCatalogComponentRuntime {
  readonly exportName: string;
  readonly guidanceEntry: string;
  readonly family?: {
    readonly entry: string;
    readonly role: SolidCatalogFamilyRole;
    readonly ancestors?: readonly string[];
  };
}

interface SolidCatalogUtilityRuntime {
  readonly exportName: string;
  readonly guidanceEntry: string;
}

export interface SolidCatalogEntry {
  readonly id: string;
  readonly kind: SolidCatalogEntryKind;
  readonly title: string;
  readonly description: string;
  readonly apiExports?: readonly string[];
  readonly relatedEntries: readonly string[];
  readonly guidance: string;
  readonly examples: readonly string[];
  /** Served only by a projection whose policy holds this capability. */
  readonly requires?: CatalogCapability;
}

export interface SolidCatalogKnowledge {
  readonly schema: "solid-catalog-knowledge-v1";
  readonly id: string;
  readonly packageSpecifier: "karst/catalog";
  readonly api: {
    readonly declarations: readonly SolidCatalogDeclaration[];
    readonly exports: readonly SolidCatalogExport[];
  };
  readonly runtime: {
    readonly components: readonly SolidCatalogComponentRuntime[];
    readonly utilities: readonly SolidCatalogUtilityRuntime[];
  };
  readonly entries: readonly SolidCatalogEntry[];
}

export interface SolidCatalogServingPolicy {
  readonly prompt:
    | { readonly mode: "full" }
    | {
        readonly mode: "abridged";
        readonly includeEntries?: readonly string[];
        readonly includeKinds?: readonly string[];
      }
    | { readonly mode: "omitted" };
  readonly retrieval: { readonly enabled: boolean };
  /** The capabilities the deployment holds; an entry requiring another is withheld. */
  readonly capabilities: readonly CatalogCapability[];
}

export type SolidCatalogProjectionFailureReason =
  | "invalid-knowledge"
  | "invalid-policy"
  | "unknown-entry"
  | "unknown-kind"
  | "prompt-overflow"
  | "guidance-overflow";

export interface SolidCatalogProjectionFailure {
  readonly reason: SolidCatalogProjectionFailureReason;
  readonly path?: string;
  readonly requested?: string;
  readonly available?: readonly string[];
  readonly actualBytes?: number;
  readonly limitBytes?: number;
}

export interface SolidCatalogKnowledgeModule {
  readonly knowledgeId: string;
  readonly runtimeMembership: {
    readonly components: readonly string[];
    readonly utilities: readonly string[];
  };
  project(policy: SolidCatalogServingPolicy): SolidCatalogProjection;
}

export interface SolidCatalogProjection {
  readonly id: string;
  readonly knowledgeId: string;
  /** The knowledge this projection serves: the canonical knowledge less its withheld entries. */
  readonly served: SolidCatalogKnowledge;
  readonly promptText: string;
  /** Sections a read names exactly and no listing carries: each view composite's copy text. */
  readonly copySections: readonly string[];
  guidance(section?: string): CatalogGuidanceResult;
}

export type CatalogGuidanceResult =
  | { readonly ok: true; readonly section: string; readonly text: string }
  | {
      readonly ok: false;
      readonly reason: "disabled" | "unknown" | "ambiguous";
      readonly section: string;
      readonly available?: readonly string[];
      readonly candidates?: readonly string[];
    };

export interface SolidCatalogGuidanceComponent {
  readonly exportName: string;
  readonly entry: string;
  readonly family?: {
    readonly entry: string;
    readonly role: SolidCatalogFamilyRole;
    readonly ancestors?: readonly string[];
  };
}

export interface SolidCatalogGuidanceUtility {
  readonly exportName: string;
  readonly entry: string;
}

export interface SolidCatalogGuidanceSource {
  readonly components: readonly SolidCatalogGuidanceComponent[];
  readonly utilities: readonly SolidCatalogGuidanceUtility[];
  readonly entries: readonly SolidCatalogEntry[];
}
