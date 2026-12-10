export interface ReservedStyleDiagnostic {
  readonly code: `KST_${string}`;
  readonly family:
    | "resolution"
    | "dependency-authoring"
    | "scanner-mode"
    | "safety"
    | "assets"
    | "optimization"
    | "migration"
    | "eject"
    | "delivery";
  /** The repair the live registry row offers. */
  readonly repair?: { readonly id: string; readonly params?: string };
  readonly owningTask: `task-${1 | 2 | 3 | 4 | 5 | 6 | 7}`;
  readonly emitter: string;
  readonly refusalRosterId?: string;
}

/**
 * Forward-reserved CSS-entry codes. A row holds only the plan's metadata; fault, meaning and
 * retirement are the registry's (`packages/authoring-surface/src/registry/diagnostics.ts`), and the contract
 * test checks each row against it. Each row has a future emitter and Task
 * owner; none is permanently unreachable. A later change must make every row reachable
 * or explicitly dispose it. Live emitters must not land without these codes.
 */
export const CSS_ENTRY_RESERVED_DIAGNOSTICS: readonly ReservedStyleDiagnostic[] = Object.freeze([
  {
    code: "KST_STYLE_DEPENDENCY_MISSING",
    family: "resolution",
    repair: { id: "create-style-dependency", params: "{logicalPath, importer}" },
    owningTask: "task-2",
    emitter: "@karst/style-engine resolveCssGraph",
  },
  {
    code: "KST_STYLE_IMPORT_CYCLE",
    family: "resolution",
    repair: { id: "break-style-import-cycle", params: "{cycle}" },
    owningTask: "task-2",
    emitter: "@karst/style-engine resolveCssGraph",
  },
  {
    code: "KST_STYLE_PATH_ESCAPE",
    family: "resolution",
    repair: { id: "use-relative-style-path", params: "{path}" },
    owningTask: "task-2",
    emitter: "@karst/style-engine resolveCssGraph",
  },
  {
    code: "KST_STYLE_GRAPH_TOO_LARGE",
    family: "resolution",
    repair: { id: "reduce-style-graph", params: "{axis,limit,actual}" },
    owningTask: "task-1",
    emitter: "@karst/style-engine inspectStyleGraphEnvelope",
  },
  {
    code: "KST_STYLE_ROOT_ABSOLUTE_URL",
    family: "resolution",
    repair: { id: "use-relative-asset-url", params: "{url}" },
    owningTask: "task-2",
    emitter: "@karst/style-engine resolveCssGraph",
    refusalRosterId: "policy.root-absolute-url",
  },
  {
    code: "KST_STYLE_REMOTE_IMPORT",
    family: "resolution",
    repair: { id: "remove-remote-style-import", params: "{specifier}" },
    owningTask: "task-2",
    emitter: "@karst/style-engine resolveCssGraph",
    refusalRosterId: "policy.external-url",
  },
  {
    code: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    family: "resolution",
    repair: { id: "replace-config-with-native-css", params: "{path,span}" },
    owningTask: "task-2",
    emitter: "@karst/style-engine resolveCssGraph",
    refusalRosterId: "policy.config-directive",
  },
  {
    code: "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    family: "resolution",
    repair: { id: "replace-plugin-with-native-css", params: "{path,span}" },
    owningTask: "task-2",
    emitter: "@karst/style-engine resolveCssGraph",
    refusalRosterId: "policy.plugin-directive",
  },
  {
    code: "KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED",
    family: "scanner-mode",
    repair: { id: "select-tailwind-scanner", params: "{form}" },
    owningTask: "task-2",
    emitter: "@karst/style-engine resolveCssGraph",
  },
  {
    code: "KST_STYLE_SOURCE_OUTSIDE_GRAPH",
    family: "dependency-authoring",
    repair: { id: "author-style-dependency", params: "{logicalPath}" },
    owningTask: "task-1",
    emitter: "@karst/daemon planStyleAuthoring; @karst/style-engine expandSourceSet",
    refusalRosterId: "policy.envelope-glob-vs-vite-fs",
  },
  {
    code: "KST_STYLE_TRUST_CLASS_MISSING",
    family: "dependency-authoring",
    repair: { id: "classify-style-trust", params: "{logicalPath}" },
    owningTask: "task-1",
    emitter: "@karst/nf-transform canonicalStyleDependencyGraph",
  },
  {
    code: "KST_STYLE_TRUST_CLASS_CONFLICT",
    family: "dependency-authoring",
    repair: { id: "reconcile-style-trust", params: "{logicalPath,claimed,recorded}" },
    owningTask: "task-1",
    emitter: "@karst/nf-transform canonicalStyleDependencyGraph",
  },
  {
    code: "KST_STYLE_SCANNER_FAILED",
    family: "scanner-mode",
    repair: { id: "report-system-fault", params: "{component, reason}" },
    owningTask: "task-3",
    emitter: "@karst/style-engine discoverProjectCandidates / OxideScannerError",
  },
  {
    code: "KST_CANDIDATE_DISCOVERY_MODE_INVALID",
    family: "scanner-mode",
    repair: { id: "refresh-candidate-discovery", params: "{tool,snapshot}" },
    owningTask: "task-1",
    emitter: "@karst/nf-transform asCandidateDiscoveryMode",
  },
  {
    code: "KST_STYLE_FILESYSTEM_SCAN_REACHED",
    family: "scanner-mode",
    repair: { id: "report-system-fault", params: "{component}" },
    owningTask: "task-3",
    emitter: "@karst/style-engine discoverProjectCandidates / OxideScannerError",
  },
  {
    code: "KST_FINAL_CSS_UNRESOLVED_IMPORT",
    family: "safety",
    repair: { id: "remove-unresolved-import", params: "{specifier}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine inspectFinalCss",
  },
  {
    code: "KST_FINAL_CSS_EXTERNAL_URL",
    family: "safety",
    repair: { id: "remove-external-ref", params: "{url}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine inspectFinalCss",
  },
  {
    code: "KST_STYLE_DATA_URL",
    family: "safety",
    repair: { id: "replace-data-url-with-dependency", params: "{span}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine inspectFinalCss",
    refusalRosterId: "policy.data-url",
  },
  {
    code: "KST_STYLE_LOCAL_FONT",
    family: "safety",
    repair: { id: "replace-local-font-with-dependency", params: "{span}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine inspectFinalCss",
    refusalRosterId: "policy.local-font",
  },
  {
    code: "KST_STYLE_EXECUTABLE_CSS",
    family: "safety",
    repair: { id: "remove-unsafe-style", params: "{reason}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine inspectFinalCss",
  },
  {
    code: "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID",
    family: "safety",
    repair: { id: "classify-style-trust", params: "{logicalPath}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine inspectFinalCss",
  },
  {
    code: "KST_STYLE_ASSET_MISSING",
    family: "assets",
    repair: { id: "add-style-asset", params: "{logicalPath}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine rewriteFrozenAssets",
  },
  {
    code: "KST_STYLE_ASSET_URL_ESCAPE",
    family: "assets",
    repair: { id: "use-relative-asset-url", params: "{url}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine rewriteFrozenAssets / inspectFinalCss",
    refusalRosterId: "policy.no-public-root",
  },
  {
    code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
    family: "assets",
    repair: { id: "reduce-style-input", params: "{resource,limit,actual}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine rewriteFrozenAssets",
  },
  {
    code: "KST_STYLE_ASSET_DUPLICATE_BYTES",
    family: "assets",
    repair: { id: "disambiguate-style-asset", params: "{paths}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine rewriteFrozenAssets",
  },
  {
    code: "KST_CSS_OPTIMIZER_WARNING",
    family: "optimization",
    repair: { id: "review-optimizer-warning", params: "{message,span}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine optimizeCss",
  },
  {
    code: "KST_CSS_OPTIMIZER_PIN_MISMATCH",
    family: "optimization",
    repair: { id: "report-system-fault", params: "{component}" },
    owningTask: "task-4",
    emitter: "@karst/style-engine optimizeCss",
  },
  {
    code: "KST_EJECT_PATH_UNSAFE",
    family: "eject",
    repair: { id: "fix-eject-path", params: "{path}" },
    owningTask: "task-1",
    emitter: "@karst/cli eject",
  },
  {
    code: "KST_EJECT_PATH_COLLISION",
    family: "eject",
    repair: { id: "disambiguate-eject-collision", params: "{paths}" },
    owningTask: "task-1",
    emitter: "@karst/cli eject",
  },
  {
    code: "KST_EJECT_INTEGRITY_FAILED",
    family: "eject",
    repair: { id: "report-system-fault", params: "{identity}" },
    owningTask: "task-1",
    emitter: "@karst/cli eject",
  },
]);
