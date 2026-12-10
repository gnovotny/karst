/**
 * Authored classification of the production catalog runtime surface.
 *
 * The roster generator compares this data with the real TypeScript Program.
 * Component detection is checker-derived; sidecars record component names;
 * this file keeps the deliberate disposition of non-component runtime exports.
 */
export const PUBLIC_UTILITY_EXPORTS = [
  {
    exportName: "createForm",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "useField",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "useFieldArray",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "focus",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "getDeepError",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "getDeepErrorEntries",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "getDeepErrorEntry",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "getDeepErrors",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "getDirtyInput",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "getDirtyPaths",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "getErrors",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "getInput",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "handleSubmit",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "insert",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "isDirty",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "isEdited",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "isTouched",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "isValid",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "move",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "pickDirty",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "remove",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "replace",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "reset",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "setErrors",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "setInput",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "submit",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "swap",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "validate",
    modulePath: "formisch",
    kind: "callable",
    reason: "Public Formisch form-state API; native and relaxed interpretation only.",
  },
  {
    exportName: "v",
    modulePath: "formisch",
    kind: "value",
    reason: "Complete Valibot namespace for authored form schemas.",
  },
  {
    exportName: "validateFormStep",
    modulePath: "form-step",
    kind: "callable",
    reason: "Validate only the current step paths of a multi-step Formisch form.",
  },

  {
    exportName: "cn",
    modulePath: "class-merge",
    directoryNote: "merge Tailwind classes",
    kind: "callable",
    reason: "Public class-name composition utility.",
  },
  {
    exportName: "colorMode",
    modulePath: "color-mode",
    directoryNote: "the light or dark mode the page shows",
    kind: "callable",
    reason: "Public reactive read of the app's applied light/dark mode.",
  },
  {
    exportName: "setColorMode",
    modulePath: "color-mode",
    directoryNote: "keep this browser's light/dark choice",
    kind: "callable",
    reason: "Public writer of this browser's app light/dark choice.",
  },
  {
    exportName: "createMotionValue",
    modulePath: "vendor/solid-motion/values",
    kind: "callable",
    reason: "Public per-frame value source for the Motion family.",
  },
  {
    exportName: "createSpring",
    modulePath: "vendor/solid-motion/values",
    kind: "callable",
    reason: "Public spring-following value for the Motion family.",
  },
  {
    exportName: "createTransform",
    modulePath: "vendor/solid-motion/values",
    kind: "callable",
    reason: "Public derived value for the Motion family.",
  },
  {
    exportName: "motion",
    modulePath: "vendor/solid-motion/primitives",
    kind: "callable",
    reason: "Public ref factory that animates an element rendered by another component.",
  },
  {
    exportName: "readableLabel",
    modulePath: "readable-label",
    directoryNote: "readable label of a key",
    kind: "callable",
    reason:
      "Public label rule shared by generated list headers, form labels, record details and page headings.",
  },
  {
    exportName: "pluralLabel",
    modulePath: "readable-label",
    directoryNote: "plural readable label of a key",
    kind: "callable",
    reason: "Public plural label rule shared by generated list headings and their links.",
  },
  {
    exportName: "provideApp",
    modulePath: "app-config",
    directoryNote: "record the app's metadata in the entry",
    kind: "callable",
    reason: "Public writer of the app metadata that pageTitle and AppNav read.",
  },
  {
    exportName: "pageTitle",
    modulePath: "app-config",
    directoryNote: "page title with the app's name",
    kind: "callable",
    reason: "Public page-title rule shared by generated pages and hand-written ones.",
  },
  {
    exportName: "listHref",
    modulePath: "record-routes",
    directoryNote: "list page link of a collection",
    kind: "callable",
    reason:
      "Public lookup of the running revision's list page for a collection, beside recordHref.",
  },
  {
    exportName: "recordHref",
    modulePath: "record-routes",
    directoryNote: "record page link of an id",
    kind: "callable",
    reason: "Public lookup of the running revision's record page for a collection.",
  },
  {
    exportName: "filterBarQueryWhere",
    modulePath: "composite/filter-bar",
    directoryNote: "a FilterBar's where from a URL query",
    kind: "callable",
    reason:
      "Public reading of a FilterBar's URL query, which RecordListView loads with before its bar renders.",
  },
  {
    exportName: "showToast",
    modulePath: "ui/toast",
    kind: "callable",
    reason: "Public imperative entrance for the Toast component family.",
  },
  {
    exportName: "showToastPromise",
    modulePath: "ui/toast",
    kind: "callable",
    reason: "Public promise-aware entrance for the Toast component family.",
  },
  {
    exportName: "useScroll",
    modulePath: "vendor/solid-motion/primitives",
    kind: "callable",
    reason: "Public scroll-progress source for the Motion family.",
  },
  {
    exportName: "useSidebar",
    modulePath: "ui/sidebar",
    kind: "callable",
    reason: "Public context accessor for authored Sidebar extensions.",
  },
] as const;

/**
 * Public type-only exports, re-exported by the barrels. `@karst/nf-transform`'s type roster
 * (`AUTHOR_IMPORTABLE_TYPE_EXPORTS`) lists the same names for `karst/catalog`.
 */
export const PUBLIC_TYPE_EXPORTS = [
  { exportName: "AppConfig", modulePath: "app-config" },
  { exportName: "RecordColors", modulePath: "composite/record-value" },
] as const;

export const PRIVATE_RUNTIME_EXPORTS = [
  {
    exportName: "REGEXP_ONLY_CHARS",
    reason: "OTP implementation preset; callers can author the literal pattern.",
  },
  {
    exportName: "REGEXP_ONLY_DIGITS",
    reason: "OTP implementation preset; callers can author the literal pattern.",
  },
  {
    exportName: "REGEXP_ONLY_DIGITS_AND_CHARS",
    reason: "OTP implementation preset; callers can author the literal pattern.",
  },
  { exportName: "badgeVariants", reason: "Component styling implementation value." },
  { exportName: "buttonGroupVariants", reason: "Component styling implementation value." },
  { exportName: "buttonVariants", reason: "Component styling implementation value." },
  { exportName: "toggleVariants", reason: "Component styling implementation value." },
  {
    exportName: "useIsMobile",
    reason: "Sidebar implementation hook, not a catalog-wide responsive authority.",
  },
] as const;

export const EXCLUDED_SOURCE_SCOPES = [
  {
    scope: "src/solid/components/**",
    kind: "helper",
    reason: "Internal helper components are outside the production barrel.",
  },
  {
    scope: "src/solid/vendor/**",
    kind: "vendor-detail",
    reason: "Vendored implementation details enter only through selected components.",
  },
  {
    scope: "type-only exports",
    kind: "type-only",
    reason: "TypeScript declarations support runtime exports but are not runtime membership.",
  },
] as const;

export interface CatalogPublicSurfaceClassification {
  readonly components: readonly string[];
  readonly utilities: readonly {
    readonly exportName: string;
    readonly kind: "callable" | "value";
    readonly reason: string;
  }[];
  readonly privateRuntime: readonly { readonly exportName: string; readonly reason: string }[];
}

type CatalogRemovalDisposition =
  | "stage3a-project-package-cut"
  | "stage3a-private-knowledge-assembly"
  | "stage3a-scaffold-cut"
  | "retained-negative-control"
  /**
   * The catalog style contract pins the bytes of the catalog theme it compiles with
   * (`stylesheet.theme`). That is catalog-contract identity,
   * not a style compile-input identity field.
   */
  | "catalog-contract-theme-pin";

interface CatalogRemovalSite {
  readonly path: string;
  readonly disposition: CatalogRemovalDisposition;
}

export interface CatalogRemovalCensus {
  readonly scanRoots: readonly string[];
  readonly scannerExclusions: readonly string[];
  readonly activeAliasSites: readonly string[];
  readonly activeAliasConfigSites: readonly string[];
  readonly retiredSolidSites: readonly CatalogRemovalSite[];
  readonly retiredThemeSites: readonly CatalogRemovalSite[];
  readonly styleThemeInputIdentitySites: readonly CatalogRemovalSite[];
  readonly absentPhysicalGeneratedVirtualPaths: readonly string[];
}

/**
 * Reverse-complete Task-0 removal census. The generator scans the named roots
 * and requires exact equality with these paths.
 */
export const CATALOG_REMOVAL_CENSUS: CatalogRemovalCensus = {
  scanRoots: ["packages", "scripts", "skills"],
  scannerExclusions: [
    "packages/catalog/src/solid-roster/public-surface.ts",
    "packages/catalog/src/solid-roster/knowledge.gen.ts",
    "packages/**/dist/**",
    "packages/karst/release-input-census.json",
    "scripts/gen-solid-catalog-roster.mts",
    "scripts/gen-solid-catalog-roster.test.mjs",
  ],
  activeAliasSites: [],
  activeAliasConfigSites: [],
  retiredSolidSites: [],
  retiredThemeSites: [
    {
      path: "packages/style-engine/test/catalog-style-contract.test.ts",
      disposition: "retained-negative-control",
    },
  ],
  styleThemeInputIdentitySites: [
    {
      path: "packages/project-service/src/installed-style-authority.ts",
      disposition: "catalog-contract-theme-pin",
    },
    {
      path: "packages/project-service/src/session-authorities.ts",
      disposition: "catalog-contract-theme-pin",
    },
    {
      path: "packages/style-engine/src/catalog-style-contract-schema.ts",
      disposition: "catalog-contract-theme-pin",
    },
    { path: "scripts/gen-catalog-style.mts", disposition: "catalog-contract-theme-pin" },
    { path: "scripts/gen-catalog-style.test.mjs", disposition: "retained-negative-control" },
  ],
  absentPhysicalGeneratedVirtualPaths: [
    "packages/catalog/theme.css",
    "packages/catalog/vnext-theme.css",
    "packages/catalog/src/theme.gen.ts",
    "packages/catalog/src/vnext-style-authority.gen.ts",
    "packages/catalog/src/vnext-style-authority.ts",
    "packages/style-engine/src/vnext-catalog-authority.ts",
    "packages/style-engine/test/vnext-catalog-authority.test.ts",
    "scripts/gen-catalog-theme.mjs",
    "scripts/gen-catalog-theme.test.mjs",
  ],
};
