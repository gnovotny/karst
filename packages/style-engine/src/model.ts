import type {
  StyleDependencyKind,
  StyleInputTrustClass,
  StyleResolutionKind,
} from "@karst/nf-transform";

import type { StyleCompileNativeAuthority } from "./native-authority";

export interface StyleEngineAuthority {
  readonly id: string;
  readonly tailwind: {
    readonly version: "4.3.2";
    readonly packageIntegrity: string;
  };
  readonly catalog: {
    readonly id: string;
    /** Closed generated candidate/style contract; verified again before compile. */
    readonly contract: unknown;
  };
  readonly safetyPolicy: {
    readonly id: string;
  };
  /** Installed-graph projection required by the selected style compiler. */
  readonly native?: StyleCompileNativeAuthority;
}

export type StyleResult<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly warnings: readonly StyleAcceptedWarning[];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly StyleRefusalDiagnostic[];
    };

interface StyleDiagnosticFields {
  readonly message: string;
  readonly primarySite: {
    readonly path: string;
    readonly start?: number;
    readonly end?: number;
  };
  readonly relatedSites: readonly {
    readonly path: string;
    readonly start?: number;
    readonly end?: number;
  }[];
}

export interface StyleRefusalDiagnostic extends StyleDiagnosticFields {
  readonly code:
    | "KST_STYLESHEET_SYNTAX_INVALID"
    | "KST_STYLE_IMPORT_INVALID"
    | "KST_STYLE_COMPILER_PIN_MISMATCH"
    | "KST_STYLE_TRANSFER_INVARIANT_BROKEN"
    | "KST_STYLE_DEPENDENCY_MISSING"
    | "KST_STYLE_IMPORT_CYCLE"
    | "KST_STYLE_PATH_ESCAPE"
    | "KST_STYLE_GRAPH_TOO_LARGE"
    | "KST_STYLE_ROOT_ABSOLUTE_URL"
    | "KST_STYLE_REMOTE_IMPORT"
    | "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED"
    | "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED"
    | "KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED"
    | "KST_STYLE_SOURCE_OUTSIDE_GRAPH"
    | "KST_STYLE_TRUST_CLASS_MISSING"
    | "KST_STYLE_TRUST_CLASS_CONFLICT"
    | "KST_STYLE_SCANNER_FAILED"
    | "KST_STYLE_FILESYSTEM_SCAN_REACHED"
    | "KST_FINAL_CSS_UNRESOLVED_IMPORT"
    | "KST_FINAL_CSS_EXTERNAL_URL"
    | "KST_STYLE_DATA_URL"
    | "KST_STYLE_LOCAL_FONT"
    | "KST_STYLE_EXECUTABLE_CSS"
    | "KST_STYLE_ASSET_MISSING"
    | "KST_STYLE_ASSET_URL_ESCAPE"
    | "KST_STYLE_ASSET_LIMIT_EXCEEDED"
    | "KST_STYLE_ASSET_DUPLICATE_BYTES"
    | "KST_CSS_OPTIMIZER_PIN_MISMATCH";
  readonly fault: "user" | "system";
  readonly category:
    | "stylesheet-syntax"
    | "import-resolution"
    | "candidate-refusal"
    | "safety-policy"
    | "compiler-fault"
    | "transfer-coherence";
  readonly repair?: {
    readonly id: string;
    readonly params: Readonly<Record<string, unknown>>;
  };
}

interface OptimizerAcceptedWarning extends StyleDiagnosticFields {
  readonly code: "KST_CSS_OPTIMIZER_WARNING";
  readonly fault: "user";
  readonly category: "safety-policy";
  readonly repair: {
    readonly id: "review-optimizer-warning";
    readonly params: Readonly<Record<string, unknown>>;
  };
}

interface CatalogCustomizationWarning extends StyleDiagnosticFields {
  readonly code: "KST_PREBUILT_CATALOG_CSS_STALE";
  readonly fault: "user";
  readonly repair: {
    readonly id: "set-catalog-css-compiled";
    readonly params: Readonly<Record<string, unknown>>;
  };
}

/** KST_CATALOG_THEME_MISSING: catalog classes need the catalog theme the project CSS does not import. */
interface CatalogThemeWarning extends StyleDiagnosticFields {
  readonly code: "KST_CATALOG_THEME_MISSING";
  readonly fault: "user";
  readonly repair: {
    readonly id: "import-catalog-theme";
    readonly params: Readonly<Record<string, unknown>>;
  };
}

export type StyleAcceptedWarning =
  | OptimizerAcceptedWarning
  | CatalogCustomizationWarning
  | CatalogThemeWarning;
export type StyleDiagnostic = StyleRefusalDiagnostic;

export interface FrozenStyleCompileSource {
  readonly logicalPath: string;
  readonly contentId: `b3:${string}`;
  readonly byteLength: number;
  readonly kind: StyleDependencyKind;
  readonly trustClass: StyleInputTrustClass;
  readonly resolutionKind: StyleResolutionKind;
  readonly mimeType?: string;
  readonly bytes: Uint8Array;
}
