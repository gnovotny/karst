/**
 * Verdict contracts shared by the installed checker backend
 * (`installed-checker-lsp-verdict.ts`): the parse and type diagnostic shapes
 * (docs/specs/diagnostics.md), the authored type-reference directive scan, and
 * catalog diagnostic ownership.
 */
import ts from "@typescript/typescript6";
import type {
  OptimisticCheckTargetV1,
  OptimisticMappingRepairParamsV1,
} from "./optimistic-check-targets";

/** The `karst` package's catalog export specifier. */
export const INSTALLED_CATALOG_SPECIFIER = "karst/catalog" as const;
/** The installed Solid package specifier. */
export const INSTALLED_SOLID_SPECIFIER = "solid-js" as const;

/** One verdict-lane diagnostic. KST_TYPE_ERROR = user-repairable type/parse verdict;
 * KST_TYPE_CHECKER_FAILED = verdict-lane misconfiguration (system fault — the host, not the patch);
 * KST_OPTIMISTIC_MAPPING_UNSUPPORTED = an optimistic mapping refused by its generated compiler witness. */
export type VerdictDiagnostic = VerdictTypeDiagnostic | VerdictOptimisticMappingDiagnostic;

/** `optimistic-check-targets` owns the KST_OPTIMISTIC_MAPPING_UNSUPPORTED repair params; this is its seam. */
export type { OptimisticMappingRepairParamsV1 } from "./optimistic-check-targets";

export interface VerdictOptimisticMappingDiagnostic {
  readonly code: "KST_OPTIMISTIC_MAPPING_UNSUPPORTED";
  readonly fault: "user";
  readonly file: string;
  readonly line: number;
  readonly col: number;
  readonly tsCode: number;
  readonly message: string;
  readonly repair: {
    readonly id: "fix-optimistic-mapping";
    readonly params: OptimisticMappingRepairParamsV1;
  };
}

export interface VerdictTypeDiagnostic {
  readonly code: "KST_TYPE_ERROR" | "KST_TYPE_CHECKER_FAILED";
  readonly fault: "user" | "system";
  readonly file?: string;
  readonly line?: number;
  readonly col?: number;
  readonly tsCode: number;
  readonly message: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly repair: {
    readonly id: "resolve-type-error" | "fix-verdict-lane-config";
    readonly params: {
      readonly tsCode: number;
      readonly attribute?: "class" | "style";
      readonly action?: "invoke" | "use-boolean-entry";
      readonly member?: string;
      readonly expression?: string;
      readonly replacement?: string;
      readonly expected?: string;
      readonly actual?: string;
    };
  };
}

export interface Verdict {
  readonly ok: boolean;
  readonly diagnostics: VerdictDiagnostic[];
  readonly durationMs: number;
}

export interface ComponentResultTarget {
  readonly path: string;
  readonly name: string;
  readonly declarationStart: number;
}

export interface VerdictInput {
  readonly files: Readonly<Record<string, string>>;
  readonly componentTargets: readonly ComponentResultTarget[];
  /** Optional optimistic check targets keyed by owning file path. */
  readonly optimisticTargets?: Readonly<Record<string, readonly OptimisticCheckTargetV1[]>>;
}

export interface AuthoredTypeReferenceDirectiveV1 {
  readonly path: string;
  readonly specifier: string;
}

/** Actual local preparation work observed by the retained installed checker backend. */
export type VerdictPreparationEvent =
  | Readonly<{
      kind: "source-parsed";
      path: string;
      purpose: "type-reference-directive" | "component-result-witness";
    }>
  | Readonly<{ kind: "source-scan-started"; path: string; purpose: "no-check-directive" }>
  | Readonly<{ kind: "source-scan-completed"; path: string; purpose: "no-check-directive" }>
  | Readonly<{ kind: "witness-identity-hashed"; bytes: number }>;

/**
 * The `/// <reference types>` directives of one authored document, which preflight refuses.
 * TypeScript reads them only from comments starting `///`, so a source without that text holds none
 * and is not parsed.
 */
export function authoredTypeReferenceDirectives(
  path: string,
  source: string,
  observe?: (event: VerdictPreparationEvent) => void,
): readonly AuthoredTypeReferenceDirectiveV1[] {
  if (!source.includes("///")) return Object.freeze([]);
  const root = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  observe?.({ kind: "source-parsed", path, purpose: "type-reference-directive" });
  return Object.freeze(
    root.typeReferenceDirectives.map((directive) =>
      Object.freeze({ path, specifier: directive.fileName }),
    ),
  );
}

/**
 * Close diagnostic ownership over the composed verdict. Authored project
 * diagnostics stay user KST_TYPE_ERROR — except a TS2307 naming the catalog
 * specifier itself, which is a composition failure, not an author typo.
 * Anything on a catalog/dependency file, anywhere else, or without a location
 * is system KST_TYPE_CHECKER_FAILED: the lane, not the patch, owns it. The catalog specifier
 * matches on a NAME BOUNDARY — a trailing specifier character ends the name —
 * so `karst/catalog-extra` is never misattributed by substring luck.
 */
const SPECIFIER_EXTENDER = /[A-Za-z0-9_@/.~-]/;

export function attributeCatalogDiagnostics(input: {
  readonly diagnostics: readonly VerdictDiagnostic[];
  readonly authoredFiles: ReadonlySet<string>;
  readonly packageSpecifier: string;
}): VerdictDiagnostic[] {
  const asSystem = (diagnostic: VerdictDiagnostic): VerdictDiagnostic => ({
    ...diagnostic,
    code: "KST_TYPE_CHECKER_FAILED",
    fault: "system",
    repair: {
      id: "fix-verdict-lane-config",
      params: { tsCode: diagnostic.tsCode },
    },
  });
  const namesCatalogSpecifier = (message: string): boolean => {
    let at = message.indexOf(input.packageSpecifier);
    while (at >= 0) {
      // Boundary match: the next character must not extend a module name, so
      // `karst/catalog-extra` never attributes to the catalog.
      if (!SPECIFIER_EXTENDER.test(message.charAt(at + input.packageSpecifier.length))) {
        return true;
      }
      at = message.indexOf(input.packageSpecifier, at + 1);
    }
    return false;
  };
  return input.diagnostics.map((diagnostic) => {
    if (diagnostic.file !== undefined && input.authoredFiles.has(diagnostic.file)) {
      if (diagnostic.tsCode === 2307 && namesCatalogSpecifier(diagnostic.message)) {
        return asSystem(diagnostic);
      }
      return diagnostic;
    }
    return asSystem(diagnostic);
  });
}
