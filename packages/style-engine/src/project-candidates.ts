/**
 * Exactly-one project-source candidate dispatcher. Static-imports
 * the NF arm. Dynamic-imports the Oxide adapter only on tailwind-scanner.
 */
import {
  asCandidateDiscoveryMode,
  canonicalBytewiseCompare,
  harvestClassCandidates,
  printModule,
  StyleDependencyError,
  type CandidateDiscoveryMode,
  type CandidateHarvest,
  type CandidateProvenance,
  type CandidateSite,
  type NormFile,
  type ProjectCandidateSetId,
} from "@karst/nf-transform";

import {
  closeNfModules,
  closeNfProvenance,
  coldStyleCatalogActiveV1,
  discoverNfProjectCandidates,
} from "./nf-project-candidates";
import { projectCandidateSetIdOf, type StyleGraphLimitDiagnostic } from "./identity";
import {
  resolveCssGraph,
  type ResolvedCssClosure,
  type ResolverDiagnostic,
  type ResolverInput,
} from "./resolver";
import {
  deriveSourceSetFromCssClosure,
  type FrozenDocument,
  type SourceSetDerivationResult,
  type SourceSetInput,
} from "./source-set";
export {
  deriveSourceSetFromCssClosure,
  projectFrozenScannerDocument,
  type ReachableCssSource,
  type SourceSetDerivationResult,
} from "./source-set";

/** Resolve once from admitted topology, then derive directives from frozen reachable CSS only. */
export function deriveSourceSetFromFrozenGraph(
  input: (ResolverInput | { readonly closure: ResolvedCssClosure }) & {
    readonly documents: readonly FrozenDocument[];
  },
): SourceSetDerivationResult<ResolverDiagnostic> {
  let closure: ResolvedCssClosure;
  if ("closure" in input) {
    closure = input.closure;
  } else {
    const resolved = resolveCssGraph({
      sources: input.sources,
      bytes: input.bytes,
      edges: input.edges,
      ...(input.limits === undefined ? {} : { limits: input.limits }),
      ...(input.candidateDiscovery === undefined
        ? {}
        : { candidateDiscovery: input.candidateDiscovery }),
    });
    if (!resolved.ok) return { ok: false, diagnostics: resolved.diagnostics };
    closure = resolved.value;
  }
  return deriveSourceSetFromCssClosure({
    cssSources: closure.files
      .filter((file) => file.origin.source === "frozen" && file.origin.kind === "css")
      .map((file) => ({ logicalPath: file.logicalPath, source: file.bytes })),
    documents: input.documents,
  });
}

export type OxideScannerReason = "oxide-throw" | "native-binding";

export type ProjectSourceDiagnostic =
  | {
      readonly code: "KST_STYLE_SCANNER_FAILED";
      readonly fault: "system";
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          /** `nf-candidates`: the NF arm refused its input or its harvest threw. */
          readonly component: "oxide-scanner" | "nf-candidates";
          readonly reason: OxideScannerReason;
        };
      };
    }
  | {
      readonly code: "KST_STYLE_FILESYSTEM_SCAN_REACHED";
      readonly fault: "system";
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly component: "oxide-scanner" };
      };
    }
  | {
      readonly code: "KST_CANDIDATE_DISCOVERY_MODE_INVALID";
      readonly fault: "system";
      readonly repair: {
        readonly id: "refresh-candidate-discovery";
        readonly params: { readonly tool: string; readonly snapshot: string };
      };
    }
  | {
      readonly code: "KST_STYLE_SOURCE_OUTSIDE_GRAPH";
      readonly fault: "user";
      readonly repair: {
        readonly id: "author-style-dependency";
        readonly params: { readonly logicalPath: string };
      };
    }
  | StyleGraphLimitDiagnostic;

export interface ProjectOxideSite {
  readonly candidate: string;
  readonly utf16Offset: number;
  readonly logicalPath: string;
  readonly corpus: "canonical-print" | "frozen-document";
  readonly exactOnScannedCorpus: boolean;
}

export type ProjectSourceDiscovery =
  | {
      readonly ok: true;
      readonly candidateDiscovery: "tailwind-scanner" | "nf";
      readonly usesSolidCatalog: boolean;
      readonly candidateSetId: ProjectCandidateSetId;
      readonly tokens: readonly string[];
      /**
       * Each matched module's own candidates and the rest (scanner documents, the inline
       * safelist); their union is `tokens`. A module's are a function of its printed text alone.
       */
      readonly moduleTokens: readonly Readonly<{
        readonly logicalPath: string;
        readonly tokens: readonly string[];
      }>[];
      readonly fixedTokens: readonly string[];
      readonly sourceMatchSet: readonly string[];
      readonly oxideSites: readonly ProjectOxideSite[];
      readonly nfSites: readonly CandidateSite[];
      readonly harvestDegradations: CandidateHarvest["degradations"];
    }
  | { readonly ok: false; readonly diagnostic: ProjectSourceDiagnostic };

export interface ClassScannerProvider {
  readonly observeDocumentScans: <T>(observer: () => void, operation: () => T) => T;
  readonly discoverProjectCandidates: (input: unknown) => {
    readonly candidateSetId: string;
    readonly tokens: readonly string[];
    readonly oxideSites: readonly {
      readonly candidate: string;
      readonly utf16Offset: number;
      readonly logicalPath: string;
    }[];
    readonly sourceMatchSet: readonly string[];
    readonly moduleTokens: readonly Readonly<{
      readonly logicalPath: string;
      readonly tokens: readonly string[];
    }>[];
    readonly fixedTokens: readonly string[];
  };
}

/** Keep one scanner selection stable for a runtime generation. */
export function captureClassScannerProvider(provider: ClassScannerProvider): ClassScannerProvider {
  return Object.freeze({
    observeDocumentScans: provider.observeDocumentScans,
    discoverProjectCandidates: provider.discoverProjectCandidates,
  });
}

export type OxideAdapterLoader = () => Promise<
  Pick<ClassScannerProvider, "discoverProjectCandidates">
>;

const DISPATCH_KEYS = new Set([
  "candidateDiscovery",
  "modules",
  "sourceSet",
  "catalogCandidates",
  "provenance",
]);
const SOURCE_SET_KEYS = new Set([
  "documents",
  "sourceNone",
  "includeGlobs",
  "excludeGlobs",
  "inlineSafelist",
]);
const DOCUMENT_KEYS = new Set(["logicalPath", "kind", "extension", "content", "file"]);

class DispatchCloseError extends Error {
  constructor(readonly diagnostic: ProjectSourceDiagnostic) {
    super(diagnostic.code);
    this.name = "DispatchCloseError";
  }
}

function diag3837(reason: OxideScannerReason): ProjectSourceDiagnostic {
  return Object.freeze({
    code: "KST_STYLE_SCANNER_FAILED",
    fault: "system",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "oxide-scanner" as const, reason }),
    }),
  });
}

function diag3840(): ProjectSourceDiagnostic {
  return Object.freeze({
    code: "KST_STYLE_FILESYSTEM_SCAN_REACHED",
    fault: "system",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "oxide-scanner" as const }),
    }),
  });
}

function fail(diagnostic: ProjectSourceDiagnostic): ProjectSourceDiscovery {
  return Object.freeze({ ok: false, diagnostic: Object.freeze(diagnostic) });
}

function refuse(reason: OxideScannerReason = "oxide-throw"): never {
  throw new DispatchCloseError(diag3837(reason));
}

function refuseFilesystem(): never {
  throw new DispatchCloseError(diag3840());
}

function isRecord(value: unknown): value is object {
  try {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

function ownData(
  container: object,
  key: string,
): { readonly missing: true } | { readonly missing: false; readonly value: unknown } {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(container, key);
  } catch {
    return refuse();
  }
  if (descriptor === undefined) return { missing: true };
  if ("get" in descriptor || "set" in descriptor || !("value" in descriptor)) {
    return refuse();
  }
  return { missing: false, value: descriptor.value };
}

function refuseUnknownOwnKeys(container: object, allowed: ReadonlySet<string>): void {
  let names: string[];
  let symbols: symbol[];
  try {
    names = Object.getOwnPropertyNames(container);
    symbols = Object.getOwnPropertySymbols(container);
  } catch {
    refuse();
  }
  if (symbols.length > 0) refuse();
  for (const name of names) {
    if (!allowed.has(name)) refuse();
  }
}

function ownArray(value: unknown): readonly unknown[] {
  let isArray = false;
  try {
    isArray = Array.isArray(value);
  } catch {
    refuse();
  }
  if (!isArray || value === null || typeof value !== "object") refuse();
  const lengthField = ownData(value, "length");
  if (
    lengthField.missing ||
    typeof lengthField.value !== "number" ||
    !Number.isSafeInteger(lengthField.value) ||
    lengthField.value < 0
  ) {
    refuse();
  }
  const items: unknown[] = [];
  for (let index = 0; index < lengthField.value; index += 1) {
    const item = ownData(value, String(index));
    if (item.missing) refuse();
    items.push(item.value);
  }
  return items;
}

function hasReachableKey(value: object, key: string): boolean {
  try {
    return key in value;
  } catch {
    return refuse();
  }
}

function closeStringList(value: unknown, nonempty: boolean): readonly string[] {
  const out: string[] = [];
  for (const item of ownArray(value)) {
    if (typeof item !== "string" || (nonempty && item.length === 0)) refuse();
    out.push(item);
  }
  return Object.freeze(out);
}

function closeDocument(value: unknown): FrozenDocument {
  if (!isRecord(value)) refuse();
  if (hasReachableKey(value, "file")) refuseFilesystem();
  refuseUnknownOwnKeys(value, DOCUMENT_KEYS);
  const logicalPath = ownData(value, "logicalPath");
  const kind = ownData(value, "kind");
  const extension = ownData(value, "extension");
  const content = ownData(value, "content");
  if (logicalPath.missing || typeof logicalPath.value !== "string") refuse();
  if (kind.missing || (kind.value !== "project-module" && kind.value !== "scanner-document")) {
    refuse();
  }
  if (extension.missing || typeof extension.value !== "string") refuse();
  if (content.missing || typeof content.value !== "string") refuse();
  return {
    logicalPath: logicalPath.value,
    kind: kind.value,
    extension: extension.value,
    content: content.value,
  };
}

function closeSourceSet(value: unknown): SourceSetInput {
  if (!isRecord(value)) refuse();
  refuseUnknownOwnKeys(value, SOURCE_SET_KEYS);
  const documentsField = ownData(value, "documents");
  const sourceNoneField = ownData(value, "sourceNone");
  const includeField = ownData(value, "includeGlobs");
  const excludeField = ownData(value, "excludeGlobs");
  const safelistField = ownData(value, "inlineSafelist");
  if (
    documentsField.missing ||
    sourceNoneField.missing ||
    includeField.missing ||
    excludeField.missing ||
    safelistField.missing ||
    typeof sourceNoneField.value !== "boolean"
  ) {
    refuse();
  }
  return {
    documents: Object.freeze(ownArray(documentsField.value).map(closeDocument)),
    sourceNone: sourceNoneField.value,
    includeGlobs: closeStringList(includeField.value, true),
    excludeGlobs: closeStringList(excludeField.value, true),
    inlineSafelist: closeStringList(safelistField.value, true),
  };
}

function printedProjectDocuments(modules: readonly NormFile[]): readonly FrozenDocument[] {
  const modulePaths = new Set(modules.map((file) => file.path));
  return Object.freeze(
    modules.map((file) => {
      let content: string;
      try {
        content = printModule(file.nf, {
          specifiers: { modulePath: file.path, knownPaths: modulePaths },
        });
      } catch {
        refuse();
      }
      return {
        logicalPath: file.path,
        kind: "project-module" as const,
        extension: "tsx",
        content,
      };
    }),
  );
}

function labelOxideSites(
  sites: readonly {
    readonly candidate: string;
    readonly utf16Offset: number;
    readonly logicalPath: string;
  }[],
  printed: readonly FrozenDocument[],
  scannerDocs: readonly FrozenDocument[],
): readonly ProjectOxideSite[] {
  const printByPath = new Map(printed.map((document) => [document.logicalPath, document.content]));
  const frozenByPath = new Map(
    scannerDocs.map((document) => [document.logicalPath, document.content]),
  );
  return Object.freeze(
    sites.map((site) => {
      const frozen = frozenByPath.get(site.logicalPath);
      const printedContent = printByPath.get(site.logicalPath);
      const corpus: ProjectOxideSite["corpus"] =
        frozen !== undefined && printedContent === undefined
          ? "frozen-document"
          : "canonical-print";
      const scanned =
        corpus === "frozen-document" ? (frozen ?? "") : (printedContent ?? frozen ?? "");
      const slice = scanned.slice(site.utf16Offset, site.utf16Offset + site.candidate.length);
      return Object.freeze({
        candidate: site.candidate,
        utf16Offset: site.utf16Offset,
        logicalPath: site.logicalPath,
        corpus,
        exactOnScannedCorpus: slice === site.candidate,
      });
    }),
  );
}

function copySites(sites: readonly CandidateSite[]): readonly CandidateSite[] {
  return Object.freeze(sites.map((site) => Object.freeze({ ...site })));
}

function copyDegradations(
  degradations: CandidateHarvest["degradations"],
): CandidateHarvest["degradations"] {
  return Object.freeze(degradations.map((row) => Object.freeze({ ...row })));
}

function scannerAttribution(
  modules: readonly NormFile[],
  provenance: CandidateProvenance,
): {
  readonly nfSites: readonly CandidateSite[];
  readonly harvestDegradations: CandidateHarvest["degradations"];
} {
  // Per module, so a module's attribution never depends on another module's.
  const nfSites: CandidateSite[] = [];
  const harvestDegradations: CandidateHarvest["degradations"][number][] = [];
  for (const file of modules) {
    try {
      const harvest = harvestClassCandidates([file], provenance);
      nfSites.push(...harvest.sites);
      harvestDegradations.push(...harvest.degradations);
    } catch {
      // An unharvestable module only lacks attribution; scanner candidates are unaffected.
    }
  }
  return {
    nfSites: copySites(nfSites),
    harvestDegradations: copyDegradations(harvestDegradations),
  };
}

function readErrorOwn(error: object, key: string): unknown {
  const field = Object.getOwnPropertyDescriptor(error, key);
  if (field === undefined || "get" in field || "set" in field || !("value" in field)) {
    return undefined;
  }
  return field.value;
}

function diagnosticFromCaught(error: unknown): ProjectSourceDiagnostic {
  if (error instanceof DispatchCloseError) return error.diagnostic;
  if (
    error instanceof StyleDependencyError &&
    error.code === "KST_CANDIDATE_DISCOVERY_MODE_INVALID"
  ) {
    return Object.freeze({
      code: "KST_CANDIDATE_DISCOVERY_MODE_INVALID",
      fault: "system",
      repair: error.repair as {
        readonly id: "refresh-candidate-discovery";
        readonly params: { readonly tool: string; readonly snapshot: string };
      },
    });
  }
  if (!isRecord(error)) return diag3837("oxide-throw");
  try {
    const code = readErrorOwn(error, "code");
    const reason = readErrorOwn(error, "reason");
    const repair = readErrorOwn(error, "repair");
    if (code === "KST_STYLE_SCANNER_FAILED") {
      if (reason === "oxide-throw" || reason === "native-binding") {
        return diag3837(reason);
      }
      if (isRecord(repair)) {
        const params = readErrorOwn(repair, "params");
        if (isRecord(params)) {
          const repairReason = readErrorOwn(params, "reason");
          if (repairReason === "oxide-throw" || repairReason === "native-binding") {
            return diag3837(repairReason);
          }
        }
      }
      return diag3837("oxide-throw");
    }
    if (code === "KST_STYLE_FILESYSTEM_SCAN_REACHED") return diag3840();
    if (code === "KST_STYLE_GRAPH_TOO_LARGE" && isRecord(repair)) {
      return Object.freeze({
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        fault: "user",
        repair: repair as Extract<
          ProjectSourceDiagnostic,
          { readonly code: "KST_STYLE_GRAPH_TOO_LARGE" }
        >["repair"],
      });
    }
    if (code === "KST_STYLE_SOURCE_OUTSIDE_GRAPH") {
      let logicalPath = "non-string";
      if (isRecord(repair)) {
        const params = readErrorOwn(repair, "params");
        if (isRecord(params)) {
          const named = readErrorOwn(params, "logicalPath");
          if (typeof named === "string") logicalPath = named;
        }
      }
      return Object.freeze({
        code: "KST_STYLE_SOURCE_OUTSIDE_GRAPH",
        fault: "user",
        repair: Object.freeze({
          id: "author-style-dependency",
          params: Object.freeze({ logicalPath }),
        }),
      });
    }
    if (code === "KST_CANDIDATE_DISCOVERY_MODE_INVALID" && isRecord(repair)) {
      return Object.freeze({
        code: "KST_CANDIDATE_DISCOVERY_MODE_INVALID",
        fault: "system",
        repair: repair as {
          readonly id: "refresh-candidate-discovery";
          readonly params: { readonly tool: string; readonly snapshot: string };
        },
      });
    }
  } catch {
    return diag3837("oxide-throw");
  }
  return diag3837("oxide-throw");
}

async function defaultLoadOxideAdapter() {
  return import("./oxide-scanner.js");
}

function readAdapterDiscover(
  adapter: unknown,
): (
  input: unknown,
) => ReturnType<Awaited<ReturnType<OxideAdapterLoader>>["discoverProjectCandidates"]> {
  if (!isRecord(adapter)) refuse();
  let discover: unknown;
  try {
    discover = Reflect.get(adapter, "discoverProjectCandidates");
  } catch {
    refuse();
  }
  if (typeof discover !== "function") refuse();
  return discover as (
    input: unknown,
  ) => ReturnType<Awaited<ReturnType<OxideAdapterLoader>>["discoverProjectCandidates"]>;
}

export async function discoverProjectSourceCandidates(
  input: unknown,
  loadOxideAdapter?: OxideAdapterLoader,
): Promise<ProjectSourceDiscovery> {
  try {
    if (!isRecord(input)) return fail(diag3837("oxide-throw"));
    refuseUnknownOwnKeys(input, DISPATCH_KEYS);
    const modeField = ownData(input, "candidateDiscovery");
    const modulesField = ownData(input, "modules");
    const sourceSetField = ownData(input, "sourceSet");
    const catalogField = ownData(input, "catalogCandidates");
    const provenanceField = ownData(input, "provenance");
    if (
      modeField.missing ||
      modulesField.missing ||
      sourceSetField.missing ||
      provenanceField.missing
    ) {
      return fail(diag3837("oxide-throw"));
    }
    let mode: CandidateDiscoveryMode;
    try {
      mode = asCandidateDiscoveryMode(modeField.value);
    } catch (error) {
      return fail(diagnosticFromCaught(error));
    }
    const modules = closeNfModules(modulesField.value);
    const provenance = closeNfProvenance(provenanceField.value);
    if (catalogField.missing === false) closeStringList(catalogField.value, true);
    if (loadOxideAdapter !== undefined && typeof loadOxideAdapter !== "function") {
      return fail(diag3837("oxide-throw"));
    }

    if (mode === "nf") {
      return discoverNfProjectCandidates({ modules, provenance });
    }

    const sourceSet = closeSourceSet(sourceSetField.value);
    const printed = printedProjectDocuments(modules);
    const scannerDocs = sourceSet.documents.filter(
      (document) => document.kind === "scanner-document",
    );
    const builtSourceSet: SourceSetInput = {
      documents: Object.freeze([...printed, ...scannerDocs]),
      sourceNone: sourceSet.sourceNone,
      includeGlobs: sourceSet.includeGlobs,
      excludeGlobs: sourceSet.excludeGlobs,
      inlineSafelist: sourceSet.inlineSafelist,
    };
    const oxideInput = catalogField.missing
      ? { sourceSet: builtSourceSet }
      : { sourceSet: builtSourceSet, catalogCandidates: closeStringList(catalogField.value, true) };

    let adapter: unknown;
    try {
      adapter = await (loadOxideAdapter ?? defaultLoadOxideAdapter)();
    } catch (error) {
      return fail(diagnosticFromCaught(error));
    }
    const discover = readAdapterDiscover(adapter);
    let discovered: ReturnType<typeof discover>;
    try {
      discovered = discover(oxideInput);
    } catch (error) {
      return fail(diagnosticFromCaught(error));
    }
    if (!isRecord(discovered)) return fail(diag3837("oxide-throw"));
    const tokensField = ownData(discovered, "tokens");
    if (tokensField.missing) refuse();
    const tokens = Object.freeze(
      [...new Set(closeStringList(tokensField.value, true))].sort(canonicalBytewiseCompare),
    );
    const moduleTokensField = ownData(discovered, "moduleTokens");
    const fixedTokensField = ownData(discovered, "fixedTokens");
    if (moduleTokensField.missing || fixedTokensField.missing) refuse();
    const moduleTokens = Object.freeze(
      ownArray(moduleTokensField.value).map((row) => {
        if (!isRecord(row)) refuse();
        const logicalPath = ownData(row, "logicalPath");
        const rowTokens = ownData(row, "tokens");
        if (logicalPath.missing || typeof logicalPath.value !== "string" || rowTokens.missing)
          refuse();
        return Object.freeze({
          logicalPath: logicalPath.value,
          tokens: closeStringList(rowTokens.value, true),
        });
      }),
    );

    const attribution = scannerAttribution(modules, provenance);
    return Object.freeze({
      ok: true,
      candidateDiscovery: "tailwind-scanner" as const,
      usesSolidCatalog: coldStyleCatalogActiveV1(modules),
      candidateSetId: projectCandidateSetIdOf(tokens),
      tokens,
      moduleTokens,
      fixedTokens: closeStringList(fixedTokensField.value, true),
      sourceMatchSet: Object.freeze([...discovered.sourceMatchSet]),
      oxideSites: labelOxideSites(discovered.oxideSites, printed, scannerDocs),
      nfSites: attribution.nfSites,
      harvestDegradations: attribution.harvestDegradations,
    });
  } catch (error) {
    return fail(diagnosticFromCaught(error));
  }
}
