/** Curated compiled-manual baseline. Entries name authorities; they never copy signatures. */
export interface BaseAuthoringManifest {
  readonly primitives: readonly string[];
  readonly catalogComponents: readonly string[];
}

/** Curated compiled-manual baseline. Entries name authorities; they never copy signatures. */
export const BASE_AUTHORING_MANIFEST = Object.freeze({
  primitives: Object.freeze([
    "signal",
    "createMemo",
    "handler",
    "effect",
    "component",
    "props",
    "ref",
    "onCleanup",
    "Show",
    "For",
    "className",
    "onTap",
    "InlineServerCallableDecl",
    "entity",
  ]),
  /** Empty during the intentional legacy-catalog blackout. */
  catalogComponents: Object.freeze([]),
} as const satisfies BaseAuthoringManifest);
