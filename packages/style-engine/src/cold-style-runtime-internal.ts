/** Concrete pinned cold discovery and compilation runtime for cold style preparation. */
import { createFrozenStyleCompiler } from "./frozen-style-compiler.js";
import { coldStyleCatalogActiveV1 } from "./nf-project-candidates.js";
import { composePrebuiltStyleRules, normalizeStyleRules } from "./style-rule-normalization.js";
import { verifyCatalogStyleContract } from "./catalog-style-contract.js";
import { catalogCustomizationWarnings } from "./catalog-style-customization.js";
import { isCatalogThemeGraph } from "./catalog-theme.js";
import {
  offTokenDiagnostics,
  offTokenFileOf,
  offTokenThemeOf,
  type OffTokenFileV1,
} from "./off-token-colors.js";
import type { StyleRuleKey } from "./style-rule-key.js";
import { channel } from "node:diagnostics_channel";
import postcss from "postcss";
import { hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import {
  canonicalBytewiseCompare,
  isPortableLogicalPath,
  type CandidateDiscoveryMode,
  type CandidateProvenance,
  type NormFile,
  type StyleDependencyEdge,
  type StyleDependencySource,
  type StyleInputTrustClass,
} from "@karst/nf-transform";

import type { CatalogCandidateStyleContract } from "./catalog-style-contract-value.js";
import {
  COLD_STYLE_LIMITS_ID,
  type ColdStyleCompileAttempt,
  type ColdStyleCompileRequest,
  type ColdStyleCompilerFrontier,
  type ColdStyleDiagnostic,
  type ColdStyleDiscoveryAttempt,
  type ColdStyleFrozenAssetV1,
  type RetainedStyleEvidenceV1,
  type ColdStyleProviderOptions,
  type IncrementalStyleProviderOptions,
  type WarmStyleCompileAttempt,
  type WarmStyleDiscoveryRequest,
  type ColdStyleRuntimeCorpusV1,
  type ColdStyleCorpusV1,
  type AcceptedColdStyleMaterialV1,
} from "./cold-style-provider.js";
import {
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  finalStyleEvidenceV2,
  finalStyleSafetyCertificateV1,
  encodeFinalStyleArtifactV1,
  encodeFinalStyleSafetyCertificateV1,
  type FinalStyleEvidenceV2,
} from "./final-style-codecs.js";
import { INTERNAL_CSS_ENTRY_PATH } from "./css-entry.js";
import {
  LIGHTNINGCSS_PACKAGE,
  NATIVE_SELECTION_POLICY_VERSION,
  OXIDE_PACKAGE,
  TAILWIND_V432_OPTIMIZER_PRESET,
  type StyleCompileNativeAuthority,
} from "./native-authority.js";
import {
  captureCssTransformProvider,
  optimizeCss,
  type CssTransformProvider,
} from "./optimizer.js";
import {
  captureClassScannerProvider,
  discoverProjectSourceCandidates,
  type ClassScannerProvider,
} from "./project-candidates.js";
import { resolveCssGraph, type ResolvedCssClosure } from "./resolver.js";
import {
  finalProjectAssetContentIdV1,
  resolveRelativeAssetPath,
  rewriteFrozenAssets,
  assetMimeFromBytes,
  ASSET_MIME_ROSTER,
  type RewrittenAsset,
} from "./assets.js";
import { collectCssResourceRefs, splitUrlFragment } from "./css-urls.js";
import { inspectFinalCss, type InspectFinalCssInput } from "./css-inspect.js";
import { pinnedTailwindMetadata } from "./authority.js";
import { parseCssGraph, printCssGraph, cssGraphIdOf, type CssNode } from "./css-graph.js";
import { deriveSourceSetFromFrozenGraph } from "./project-candidates.js";
import { inspectStyleGraphEnvelope, STYLE_GRAPH_LIMITS } from "./identity.js";
import { expandSourceSet, type SourceSetInput } from "./source-set.js";

const STYLE_ASSET_MIMES: ReadonlySet<string> = new Set(ASSET_MIME_ROSTER);
const tailwindMeasurement = channel("karst.style.tailwind.measurement.v1");

/** Optional compiler completion evidence. Clocks never enter compiled material or identity. */
function measuredTailwindBuild(
  compiler: { build(candidates: string[]): string },
  candidates: string[],
  compileInputId: string,
  purpose: ColdStyleCompileRequest["purpose"],
): string {
  if (!tailwindMeasurement.hasSubscribers) return compiler.build(candidates);
  const started = process.hrtime.bigint();
  const css = compiler.build(candidates);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
  tailwindMeasurement.publish(
    Object.freeze({
      kind: "tailwind-build-complete",
      compileInputId,
      purpose,
      elapsedMs,
      completedWallMs: Date.now(),
      publisherProcessId: process.pid,
    }),
  );
  return css;
}

const UTF8 = new TextEncoder();

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function moduleAt(modules: readonly NormFile[], path: string): NormFile | undefined {
  let low = 0;
  let high = modules.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const candidate = modules[middle]!;
    const compared = canonicalBytewiseCompare(candidate.path, path);
    if (compared === 0) return candidate;
    if (compared < 0) low = middle + 1;
    else high = middle - 1;
  }
  return undefined;
}

function modulesWithWarmOverlay(input: ColdStyleRuntimeCorpusV1): readonly NormFile[] {
  if (input.warmChangedModules === undefined) return input.modules;
  const overlay = new Map(input.warmChangedModules.map((entry) => [entry.path, entry.module]));
  if (overlay.size !== input.warmChangedModules.length) {
    throw new TypeError("warm changed-module projection contains duplicate paths");
  }
  const modules = input.modules.filter((module) => !overlay.has(module.path));
  for (const [path, module] of overlay) {
    if (module !== null) {
      if (module.path !== path)
        throw new TypeError("warm changed-module projection names another path");
      modules.push(module);
    }
  }
  return Object.freeze(
    modules.sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
  );
}

function authorityId(domain: string, value: unknown): `b3:${string}` {
  return hashCanonicalId("b3:", UTF8.encode(JSON.stringify({ domain, value }))) as `b3:${string}`;
}

export function pinnedColdStyleAuthority(input: {
  readonly native: StyleCompileNativeAuthority;
  readonly sourceSelectionId: `b3:${string}`;
  readonly catalogActive: boolean;
  readonly catalogCss?: "prebuilt" | "compiled";
  readonly catalogContract: CatalogCandidateStyleContract;
}) {
  const tailwind = pinnedTailwindMetadata();
  return Object.freeze({
    sourceSelectionId: input.sourceSelectionId,
    catalogAuthorityId: authorityId("cold-style-catalog-authority", {
      contractId: input.catalogContract.id,
      active: input.catalogActive,
      catalogCss: input.catalogCss ?? "prebuilt",
    }),
    scannerAuthorityId: authorityId("cold-style-scanner", {
      oxide: OXIDE_PACKAGE,
      native: input.native.oxide,
    }),
    harvesterAuthorityId: authorityId("cold-style-nf-harvester", 1),
    canonicalPrinterId: authorityId("cold-style-canonical-printer", 1),
    tailwindAuthorityId: authorityId("cold-style-tailwind", tailwind),
    lightningAuthorityId: authorityId("cold-style-lightning", {
      package: LIGHTNINGCSS_PACKAGE,
      preset: TAILWIND_V432_OPTIMIZER_PRESET,
    }),
    toolchainAuthorityId: authorityId("cold-style-toolchain", {
      tailwind,
      oxide: OXIDE_PACKAGE,
      lightning: LIGHTNINGCSS_PACKAGE,
    }),
    nativeBindingAuthorityId: authorityId("cold-style-native-bindings", input.native),
    resolverPolicyId: authorityId("cold-style-resolver", 1),
    optimizerPolicyId: authorityId("cold-style-optimizer", TAILWIND_V432_OPTIMIZER_PRESET),
    safetyPolicyId: authorityId("cold-style-final-inspection", 1),
    limitsId: COLD_STYLE_LIMITS_ID,
    urlRewritePolicyId: authorityId("cold-style-url-rewrite", 1),
  });
}

export interface ColdStyleCanonicalFactInput {
  readonly sourceFiles: readonly Readonly<{
    readonly path: string;
    readonly kind: "module" | "stylesheet";
    readonly bytes: Uint8Array;
  }>[];
  readonly selectedCssPaths: readonly string[];
  readonly modules: readonly NormFile[];
  readonly assets: readonly Readonly<{
    readonly path: string;
    readonly contentId: `pa1_b3:${string}`;
    readonly bytes: Uint8Array;
    /** Any project asset type; a reachable one outside the style roster refuses KST_STYLE_ASSET_LIMIT_EXCEEDED. */
    readonly mimeType: string;
  }>[];
  readonly candidateDiscovery: CandidateDiscoveryMode;
  readonly catalogCss?: "prebuilt" | "compiled";
  readonly provenance: CandidateProvenance;
  readonly native: StyleCompileNativeAuthority;
  /** Runtime-authenticated admitted package/catalog manifest composed by the preparer join. */
  readonly admitted: ColdStyleAdmittedManifestV1;
  /** The session's catalog style contract. */
  readonly catalogContract: CatalogCandidateStyleContract;
}

export interface ColdStyleAdmittedManifestV1 {
  readonly kind: "cold-style-admitted-manifest-v1";
  readonly authorityId: `b3:${string}`;
}

export interface ColdStylePinnedAdmittedRosterV1 {
  readonly stylesheets: readonly Readonly<{
    readonly logicalPath: string;
    readonly contentId: `b3:${string}`;
    readonly byteLength: number;
    readonly bytes: Uint8Array;
    readonly resolutionKind: "package" | "catalog";
    readonly trustClass: "pinned-package" | "catalog-owned";
  }>[];
  readonly edges: readonly StyleDependencyEdge[];
  readonly assets: readonly Readonly<{
    readonly logicalPath: string;
    readonly contentId: `pa1_b3:${string}`;
    readonly byteLength: number;
    readonly bytes: Uint8Array;
    readonly mimeType: ColdStyleFrozenAssetV1["mimeType"];
    readonly resolutionKind: "package" | "catalog";
    readonly trustClass: "pinned-package" | "catalog-owned";
  }>[];
  readonly scannerDocuments: readonly Readonly<{
    readonly logicalPath: string;
    readonly extension: string;
    readonly contentId: `b3:${string}`;
    readonly byteLength: number;
    readonly bytes: Uint8Array;
    readonly resolutionKind: "package" | "catalog";
    readonly trustClass: "pinned-package" | "catalog-owned";
  }>[];
  /** Bare CSS specifiers (`tw-animate-css`, `karst/catalog/theme.css`) and their admitted stylesheet. */
  readonly packageCssExports?: readonly Readonly<{
    readonly specifier: string;
    readonly logicalPath: string;
  }>[];
}

export type ColdStyleAdmittedManifestAttempt =
  | { readonly kind: "admitted"; readonly manifest: ColdStyleAdmittedManifestV1 }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
    };

interface ClosedAdmittedMaterial {
  readonly roster: ColdStylePinnedAdmittedRosterV1;
  readonly authorityId: `b3:${string}`;
  readonly packageCssExports: readonly Readonly<{
    readonly specifier: string;
    readonly logicalPath: string;
  }>[];
}

const admittedMaterials = new WeakMap<ColdStyleAdmittedManifestV1, ClosedAdmittedMaterial>();

function exactTrust(resolutionKind: "package" | "catalog"): "pinned-package" | "catalog-owned" {
  return resolutionKind === "package" ? "pinned-package" : "catalog-owned";
}

function exactExtension(path: string): string {
  const slash = path.lastIndexOf("/");
  const base = slash < 0 ? path : path.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 || dot === base.length - 1 ? "tsx" : base.slice(dot + 1);
}

function assertPortable(path: string): void {
  if (!isPortableLogicalPath(path))
    throw new TypeError(`non-portable admitted path ${String(path)}`);
}

function mintPinnedColdStyleAdmittedManifestInternal(
  input: ColdStylePinnedAdmittedRosterV1,
  verifyContentIdentity: boolean,
): ColdStyleAdmittedManifestAttempt {
  try {
    if (input.scannerDocuments.length !== 0) {
      throw new TypeError("installed and catalog files cannot be style scanner inputs");
    }
    const paths = new Set<string>();
    const stylesheets = input.stylesheets.map((source) => {
      assertPortable(source.logicalPath);
      if (paths.has(source.logicalPath))
        throw new TypeError(`duplicate admitted path ${source.logicalPath}`);
      paths.add(source.logicalPath);
      const bytes = new Uint8Array(source.bytes);
      if (
        source.byteLength !== bytes.byteLength ||
        (verifyContentIdentity && hashCanonicalId("b3:", bytes) !== source.contentId)
      ) {
        throw new TypeError(`admitted stylesheet identity disagrees at ${source.logicalPath}`);
      }
      if (source.trustClass !== exactTrust(source.resolutionKind)) {
        throw new TypeError(`admitted stylesheet trust disagrees at ${source.logicalPath}`);
      }
      return Object.freeze({ ...source, bytes });
    });
    const assets = input.assets.map((asset) => {
      assertPortable(asset.logicalPath);
      if (paths.has(asset.logicalPath))
        throw new TypeError(`duplicate admitted path ${asset.logicalPath}`);
      paths.add(asset.logicalPath);
      const bytes = new Uint8Array(asset.bytes);
      if (
        asset.byteLength !== bytes.byteLength ||
        (verifyContentIdentity && finalProjectAssetContentIdV1(bytes) !== asset.contentId) ||
        (verifyContentIdentity && assetMimeFromBytes(bytes) !== asset.mimeType)
      )
        throw new TypeError(`admitted asset identity disagrees at ${asset.logicalPath}`);
      if (asset.trustClass !== exactTrust(asset.resolutionKind)) {
        throw new TypeError(`admitted asset trust disagrees at ${asset.logicalPath}`);
      }
      return Object.freeze({ ...asset, bytes });
    });
    const scannerDocuments = input.scannerDocuments.map((document) => {
      assertPortable(document.logicalPath);
      if (paths.has(document.logicalPath))
        throw new TypeError(`duplicate admitted path ${document.logicalPath}`);
      paths.add(document.logicalPath);
      const bytes = new Uint8Array(document.bytes);
      if (
        document.byteLength !== bytes.byteLength ||
        (verifyContentIdentity && hashCanonicalId("b3:", bytes) !== document.contentId) ||
        document.extension !== exactExtension(document.logicalPath)
      )
        throw new TypeError(`admitted scanner identity disagrees at ${document.logicalPath}`);
      if (document.trustClass !== exactTrust(document.resolutionKind)) {
        throw new TypeError(`admitted scanner trust disagrees at ${document.logicalPath}`);
      }
      return Object.freeze({ ...document, bytes });
    });
    const stylesheetPaths = new Set(stylesheets.map((source) => source.logicalPath));
    const edges = input.edges.map((edge) => {
      assertPortable(edge.importer);
      assertPortable(edge.logicalPath);
      const target = stylesheets.find((source) => source.logicalPath === edge.logicalPath);
      if (target === undefined || target.resolutionKind !== edge.resolutionKind) {
        throw new TypeError(`admitted edge authority disagrees at ${edge.logicalPath}`);
      }
      return Object.freeze({ ...edge });
    });
    if (stylesheetPaths.size !== stylesheets.length)
      throw new TypeError("duplicate admitted stylesheet");
    stylesheets.sort((a, b) => canonicalBytewiseCompare(a.logicalPath, b.logicalPath));
    assets.sort((a, b) => canonicalBytewiseCompare(a.logicalPath, b.logicalPath));
    scannerDocuments.sort((a, b) => canonicalBytewiseCompare(a.logicalPath, b.logicalPath));
    edges.sort((a, b) =>
      canonicalBytewiseCompare(
        `${a.importer}\0${a.logicalPath}\0${a.resolutionKind}`,
        `${b.importer}\0${b.logicalPath}\0${b.resolutionKind}`,
      ),
    );
    for (let index = 1; index < edges.length; index += 1) {
      const previous = edges[index - 1]!;
      const current = edges[index]!;
      if (
        previous.importer === current.importer &&
        previous.logicalPath === current.logicalPath &&
        previous.resolutionKind === current.resolutionKind
      )
        throw new TypeError(
          `duplicate admitted edge ${current.importer} to ${current.logicalPath}`,
        );
    }
    const packageCssExports = (input.packageCssExports ?? [])
      .map((exported) => {
        if (
          exported.specifier.startsWith(".") ||
          !isPortableLogicalPath(exported.specifier) ||
          !stylesheetPaths.has(exported.logicalPath)
        ) {
          throw new TypeError(
            `admitted CSS export is not an admitted stylesheet: ${exported.specifier}`,
          );
        }
        return Object.freeze({ specifier: exported.specifier, logicalPath: exported.logicalPath });
      })
      .sort((a, b) => canonicalBytewiseCompare(a.specifier, b.specifier));
    if (new Set(packageCssExports.map((row) => row.specifier)).size !== packageCssExports.length) {
      throw new TypeError("admitted CSS export specifier is ambiguous");
    }
    const canonical = {
      stylesheets: stylesheets.map(({ bytes: _bytes, ...row }) => row),
      edges,
      assets: assets.map(({ bytes: _bytes, ...row }) => row),
      scannerDocuments: scannerDocuments.map(({ bytes: _bytes, ...row }) => row),
      ...(packageCssExports.length === 0 ? {} : { packageCssExports }),
    };
    const authorityId = root("cold-style-admitted-manifest-v1", canonical);
    const roster = Object.freeze({
      stylesheets: Object.freeze(stylesheets),
      edges: Object.freeze(edges),
      assets: Object.freeze(assets),
      scannerDocuments: Object.freeze(scannerDocuments),
    });
    const manifest = Object.freeze({
      kind: "cold-style-admitted-manifest-v1" as const,
      authorityId,
    });
    admittedMaterials.set(manifest, {
      roster,
      authorityId,
      packageCssExports: Object.freeze(packageCssExports),
    });
    return { kind: "admitted", manifest };
  } catch (error) {
    const failure = diagnostic(error, "pinned admitted style manifest refused");
    return { kind: failure.fault === "user" ? "refused" : "held", diagnostics: [failure] };
  }
}

export function mintPinnedColdStyleAdmittedManifest(
  input: ColdStylePinnedAdmittedRosterV1,
): ColdStyleAdmittedManifestAttempt {
  return mintPinnedColdStyleAdmittedManifestInternal(input, true);
}

const emptyAdmittedAttempt = mintPinnedColdStyleAdmittedManifest({
  stylesheets: [],
  edges: [],
  assets: [],
  scannerDocuments: [],
});
if (emptyAdmittedAttempt.kind !== "admitted")
  throw new Error("empty admitted style manifest failed");
export const EMPTY_COLD_STYLE_ADMITTED_MANIFEST = emptyAdmittedAttempt.manifest;

export type ColdStyleCorpusBuildAttempt =
  | { readonly kind: "unselected" }
  | { readonly kind: "selected"; readonly corpus: ColdStyleCorpusV1 }
  | {
      readonly kind: "refused" | "held";
      readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
    };

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

function relativePath(from: string, to: string): string {
  const fromParts = dirname(from).split("/").filter(Boolean);
  const toParts = to.split("/").filter(Boolean);
  while (fromParts.length > 0 && toParts.length > 0 && fromParts[0] === toParts[0]) {
    fromParts.shift();
    toParts.shift();
  }
  const path = [...fromParts.map(() => ".."), ...toParts].join("/");
  return path.startsWith(".") ? path : `./${path}`;
}

function resolveRelative(importer: string, specifier: string): string | undefined {
  if (!(specifier.startsWith("./") || specifier.startsWith("../"))) return undefined;
  const parts = dirname(importer).split("/").filter(Boolean);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function cssImports(nodes: readonly CssNode[], out: string[] = []): readonly string[] {
  for (const node of nodes) {
    if (node.kind === "import" || node.kind === "reference") out.push(node.specifier);
    if ((node.kind === "rule" || node.kind === "at-rule") && node.nodes !== undefined) {
      cssImports(node.nodes, out);
    }
  }
  return out;
}

function sourceOf(
  path: string,
  bytes: Uint8Array,
  resolutionKind: StyleDependencySource["resolutionKind"],
  trustClass: StyleDependencySource["trustClass"],
): StyleDependencySource {
  return Object.freeze({
    logicalPath: path,
    contentId: hashCanonicalId("b3:", bytes) as `b3:${string}`,
    byteLength: bytes.byteLength,
    kind: "css" as const,
    trustClass,
    resolutionKind,
  });
}

function isRemoteLocator(locator: string): boolean {
  const trimmed = locator.trim();
  if (trimmed.startsWith("//")) return true;
  const colon = trimmed.indexOf(":");
  return colon > 0 && /^[A-Za-z][A-Za-z0-9+.-]*$/u.test(trimmed.slice(0, colon));
}

function reachableAssetPaths(closure: ResolvedCssClosure): readonly string[] {
  const paths = new Set<string>();
  for (const file of closure.files) {
    const root = postcss.parse(file.text, { from: undefined });
    const collect = (value: string) => {
      for (const ref of collectCssResourceRefs(value)) {
        if (ref.kind !== "url") continue;
        const { locator, fragment } = splitUrlFragment(ref.value.trim());
        if ((locator === "" && fragment.startsWith("#")) || isRemoteLocator(locator)) continue;
        const path = resolveRelativeAssetPath(file.logicalPath, locator);
        if (path !== undefined) paths.add(path);
      }
    };
    root.walkDecls((declaration) => collect(declaration.value));
    root.walkAtRules((rule) => {
      const name = rule.name.toLowerCase();
      if (name !== "import" && name !== "reference" && name !== "config" && name !== "plugin") {
        collect(rule.params);
      }
    });
  }
  return Object.freeze([...paths].sort());
}

function finalCssRoutesMatch(root: postcss.Root, compileInputId: `sci2_b3:${string}`): boolean {
  const prefix = `/__karst/style/${compileInputId}/`;
  let matches = true;
  const check = (value: string) => {
    for (const ref of collectCssResourceRefs(value)) {
      if (ref.kind !== "url") continue;
      const { locator } = splitUrlFragment(ref.value.trim());
      if (locator.startsWith("/__karst/style/") && !locator.startsWith(prefix)) matches = false;
    }
  };
  root.walkDecls((declaration) => check(declaration.value));
  root.walkAtRules((rule) => check(rule.params));
  return matches;
}

export async function buildColdStyleCorpus(
  input: ColdStyleCanonicalFactInput,
): Promise<ColdStyleCorpusBuildAttempt> {
  try {
    const selected = [...new Set(input.selectedCssPaths)];
    const catalogActive = coldStyleCatalogActiveV1(input.modules);
    if (selected.length === 0 && !catalogActive) return { kind: "unselected" };
    const catalogContract = input.catalogContract;
    const admittedMaterial = admittedMaterials.get(input.admitted);
    if (admittedMaterial === undefined) {
      throw new TypeError("admitted style manifest is not owned by this runtime");
    }
    const admitted = admittedMaterial.roster;
    type AvailableCss = Readonly<{
      bytes: Uint8Array;
      resolutionKind: StyleDependencySource["resolutionKind"];
      trustClass: StyleDependencySource["trustClass"];
    }>;
    const available = new Map<string, AvailableCss>();
    for (const file of input.sourceFiles) {
      if (file.kind !== "stylesheet") continue;
      if (available.has(file.path)) throw new TypeError(`duplicate stylesheet path ${file.path}`);
      available.set(
        file.path,
        Object.freeze({
          bytes: new Uint8Array(file.bytes),
          resolutionKind: "project-relative" as const,
          trustClass: "open-workspace" as const,
        }),
      );
    }
    for (const file of admitted.stylesheets) {
      if (available.has(file.logicalPath)) {
        throw new TypeError(`duplicate admitted stylesheet path ${file.logicalPath}`);
      }
      const expectedTrust = file.resolutionKind === "package" ? "pinned-package" : "catalog-owned";
      if (file.trustClass !== expectedTrust) {
        throw new TypeError(`admitted stylesheet trust disagrees at ${file.logicalPath}`);
      }
      available.set(
        file.logicalPath,
        Object.freeze({
          bytes: new Uint8Array(file.bytes),
          resolutionKind: file.resolutionKind,
          trustClass: file.trustClass,
        }),
      );
    }
    const packageCssExports = new Map<string, string>();
    for (const exported of admittedMaterial.packageCssExports) {
      if (!available.has(exported.logicalPath)) {
        throw new TypeError(`installed CSS export target is absent: ${exported.specifier}`);
      }
      if (available.has(exported.specifier) && exported.specifier !== exported.logicalPath) {
        throw new TypeError(
          `installed CSS export conflicts with a stylesheet path: ${exported.specifier}`,
        );
      }
      if (packageCssExports.has(exported.specifier)) {
        throw new TypeError(`installed CSS export specifier is ambiguous: ${exported.specifier}`);
      }
      packageCssExports.set(exported.specifier, exported.logicalPath);
    }
    // A catalog project without CSS still compiles its utilities with Tailwind; the catalog theme
    // is the project's own import, so KST_CATALOG_THEME_MISSING asks it to create the stylesheet.
    const rootCss =
      selected.length === 0
        ? '@import "tailwindcss";\n'
        : selected
            .map(
              (path) => `@import ${JSON.stringify(relativePath(INTERNAL_CSS_ENTRY_PATH, path))};`,
            )
            .join("\n") + "\n";
    available.set(
      INTERNAL_CSS_ENTRY_PATH,
      Object.freeze({
        bytes: UTF8.encode(rootCss),
        resolutionKind: "project-relative",
        trustClass: "open-workspace",
      }),
    );
    const canonicalByPath = new Map<
      string,
      Readonly<{
        bytes: Uint8Array;
        graphId: `b3:${string}`;
        resolutionKind: StyleDependencySource["resolutionKind"];
        trustClass: StyleDependencySource["trustClass"];
      }>
    >();
    const edges: StyleDependencyEdge[] = [];
    const queued = new Set<string>([INTERNAL_CSS_ENTRY_PATH]);
    const queue: string[] = [INTERNAL_CSS_ENTRY_PATH];
    while (queue.length > 0) {
      const path = queue.shift()!;
      const source = available.get(path);
      if (source === undefined) continue;
      const parsed = parseCssGraph({ source: source.bytes, logicalPath: path });
      if (!parsed.ok) {
        return {
          kind: "refused",
          diagnostics: parsed.diagnostics.map((row) => diagnostic(row)) as [
            ColdStyleDiagnostic,
            ...ColdStyleDiagnostic[],
          ],
        };
      }
      const bytes = UTF8.encode(printCssGraph(parsed.value.graph));
      canonicalByPath.set(
        path,
        Object.freeze({
          bytes,
          graphId: cssGraphIdOf(parsed.value.graph),
          resolutionKind: source.resolutionKind,
          trustClass: source.trustClass,
        }),
      );
      for (const specifier of cssImports(parsed.value.graph.nodes)) {
        const target =
          resolveRelative(path, specifier) ??
          packageCssExports.get(specifier) ??
          (available.has(specifier) ? specifier : undefined);
        if (target === undefined) continue;
        const targetSource = available.get(target);
        if (targetSource === undefined) continue;
        const edge = Object.freeze({
          importer: path,
          logicalPath: target,
          resolutionKind: targetSource.resolutionKind,
        });
        // Non-project targets exist only when captured by the installed admitted authority.
        edges.push(edge);
        if (!queued.has(target)) {
          queued.add(target);
          queue.push(target);
        }
      }
    }
    const sources = [...canonicalByPath].map(([path, value]) =>
      sourceOf(path, value.bytes, value.resolutionKind, value.trustClass),
    );
    const bytes = Object.freeze(
      Object.fromEntries(
        [...canonicalByPath].map(([path, value]) => [path, new Uint8Array(value.bytes)]),
      ),
    );
    const resolved = resolveCssGraph({
      sources,
      bytes,
      edges,
      packageCssExports: admittedMaterial.packageCssExports,
      candidateDiscovery: input.candidateDiscovery,
    });
    if (!resolved.ok) {
      return {
        kind: "refused",
        diagnostics: resolved.diagnostics.map((row) => diagnostic(row)) as [
          ColdStyleDiagnostic,
          ...ColdStyleDiagnostic[],
        ],
      };
    }

    type AssetRow = Omit<ColdStyleFrozenAssetV1, "mimeType"> & { readonly mimeType: string };
    const projectAssets: AssetRow[] = input.assets.map((asset) =>
      Object.freeze({
        logicalPath: asset.path,
        contentId: asset.contentId,
        bytes: new Uint8Array(asset.bytes),
        mimeType: asset.mimeType,
        trustClass: "open-workspace" as const,
      }),
    );
    const assetRows = [
      ...projectAssets,
      ...admitted.assets.map((asset) =>
        Object.freeze({
          logicalPath: asset.logicalPath,
          contentId: asset.contentId,
          bytes: new Uint8Array(asset.bytes),
          mimeType: asset.mimeType,
          trustClass: asset.trustClass,
        }),
      ),
    ];
    const byAssetPath = new Map<string, AssetRow[]>();
    for (const asset of assetRows) {
      const rows = byAssetPath.get(asset.logicalPath) ?? [];
      rows.push(asset);
      byAssetPath.set(asset.logicalPath, rows);
    }
    const frozenAssets: ColdStyleFrozenAssetV1[] = [];
    for (const path of reachableAssetPaths(resolved.value)) {
      const matches = byAssetPath.get(path) ?? [];
      if (matches.length === 0) {
        return {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_STYLE_ASSET_MISSING",
              fault: "user",
              message: `local style asset is missing from the frozen graph: ${path}`,
              repair: { id: "add-style-asset", params: { logicalPath: path } },
            },
          ],
        };
      }
      if (matches.length !== 1) {
        return {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_STYLE_ASSET_DUPLICATE_BYTES",
              fault: "user",
              message: `reachable style asset path is ambiguous: ${path}`,
              repair: { id: "disambiguate-style-asset", params: { paths: [path] } },
            },
          ],
        };
      }
      const asset = matches[0]!;
      const mimeType = asset.mimeType;
      if (!STYLE_ASSET_MIMES.has(mimeType)) {
        return {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
              fault: "user",
              message: `style asset MIME ${mimeType} is outside the style asset roster: ${path}`,
              repair: {
                id: "reduce-style-input",
                params: {
                  resource: "asset-mime",
                  limit: ASSET_MIME_ROSTER.join(","),
                  actual: mimeType,
                },
              },
            },
          ],
        };
      }
      if (
        finalProjectAssetContentIdV1(asset.bytes) !== asset.contentId ||
        assetMimeFromBytes(asset.bytes) !== mimeType
      )
        throw new TypeError(`reachable style asset identity disagrees at ${path}`);
      frozenAssets.push(
        Object.freeze({
          logicalPath: asset.logicalPath,
          contentId: asset.contentId,
          bytes: new Uint8Array(asset.bytes),
          mimeType: mimeType as ColdStyleFrozenAssetV1["mimeType"],
          trustClass: asset.trustClass,
        }),
      );
    }
    if (
      frozenAssets.length > STYLE_GRAPH_LIMITS.assetCount ||
      frozenAssets.reduce((sum, asset) => sum + asset.bytes.byteLength, 0) >
        STYLE_GRAPH_LIMITS.assetBytes
    ) {
      const countExceeded = frozenAssets.length > STYLE_GRAPH_LIMITS.assetCount;
      const totalBytes = frozenAssets.reduce((sum, asset) => sum + asset.bytes.byteLength, 0);
      return {
        kind: "refused",
        diagnostics: [
          {
            code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
            fault: "user",
            message: "reachable style asset projection exceeds its envelope",
            repair: {
              id: "reduce-style-input",
              params: {
                resource: countExceeded ? "asset-count" : "asset-bytes",
                limit: countExceeded
                  ? STYLE_GRAPH_LIMITS.assetCount
                  : STYLE_GRAPH_LIMITS.assetBytes,
                actual: countExceeded ? frozenAssets.length : totalBytes,
              },
            },
          },
        ],
      };
    }
    const contentPaths = new Map<string, string[]>();
    for (const asset of frozenAssets) {
      const paths = contentPaths.get(asset.contentId) ?? [];
      paths.push(asset.logicalPath);
      contentPaths.set(asset.contentId, paths);
    }
    const ambiguous = [...contentPaths.values()].find((paths) => paths.length > 1);
    if (ambiguous !== undefined) {
      return {
        kind: "refused",
        diagnostics: [
          {
            code: "KST_STYLE_ASSET_DUPLICATE_BYTES",
            fault: "user",
            message: "same reachable asset bytes occur at distinct paths",
            repair: {
              id: "disambiguate-style-asset",
              params: { paths: Object.freeze([...ambiguous].sort()) },
            },
          },
        ],
      };
    }
    frozenAssets.sort((left, right) =>
      canonicalBytewiseCompare(left.logicalPath, right.logicalPath),
    );
    const selectedAssets = Object.freeze(
      frozenAssets.map((asset) =>
        Object.freeze({
          path: asset.logicalPath,
          contentId: asset.contentId,
          byteLength: asset.bytes.byteLength,
          mimeType: asset.mimeType,
        }),
      ),
    );
    const selectedCssGraphId = root("cold-style-selected-css-v1", {
      files: resolved.value.files.map((file) => [
        file.logicalPath,
        canonicalByPath.get(file.logicalPath)?.graphId,
        file.origin.source === "frozen" ? file.origin.resolutionKind : "package",
        file.origin.source === "frozen" ? file.origin.trustClass : "pinned-package",
      ]),
      edges: resolved.value.edges.map((edge) => [
        edge.importer,
        edge.specifier,
        edge.logicalPath,
        edge.kind,
        edge.resolutionKind,
        edge.trustClass,
      ]),
    });
    const projectAssetGraphId = root("cold-style-selected-assets-v1", selectedAssets);
    const sourceSelectionId = root("cold-style-source-selection-v1", selected);
    const scannerDocumentFacts = Object.freeze([]);
    // The corpus carries no project-module documents: discovery prints the exact modules it scans.
    const sourceSet = deriveSourceSetFromFrozenGraph({ closure: resolved.value, documents: [] });
    if (!sourceSet.ok) {
      return {
        kind: "refused",
        diagnostics: sourceSet.diagnostics.map((row) => diagnostic(row)) as [
          ColdStyleDiagnostic,
          ...ColdStyleDiagnostic[],
        ],
      };
    }
    const offTokenTheme = offTokenThemeOf(resolved.value);
    const authority = pinnedColdStyleAuthority({
      native: input.native,
      sourceSelectionId,
      catalogActive,
      catalogCss: input.catalogCss ?? "prebuilt",
      catalogContract,
    });
    return {
      kind: "selected",
      corpus: Object.freeze({
        selectedCssGraphId,
        projectAssetGraphId,
        candidateDiscovery: input.candidateDiscovery,
        catalogActive,
        catalogCss: input.catalogCss ?? "prebuilt",
        warnings:
          catalogActive && (input.catalogCss ?? "prebuilt") === "prebuilt"
            ? catalogCustomizationWarnings(
                resolved.value.files
                  .filter(
                    (file) =>
                      file.origin.source === "frozen" &&
                      !isCatalogThemeGraph(file.graph, catalogContract),
                  )
                  .map((file) => file.text),
                catalogContract.candidates,
              )
            : [],
        selectedAssets,
        authority,
        providerInput: Object.freeze({
          admittedAuthorityId: admittedMaterial.authorityId,
          sources: Object.freeze([...sources]),
          selectedStyleSources: Object.freeze(
            resolved.value.files
              .map((file) => Object.freeze({ path: file.logicalPath }))
              .sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
          ),
          bytes,
          edges: Object.freeze([...edges]),
          packageCssExports: admittedMaterial.packageCssExports,
          modules: Object.freeze([...input.modules]),
          provenance: Object.freeze({ ...input.provenance }),
          sourceSet: sourceSet.value,
          scannerDocumentFacts,
          catalogCandidates: Object.freeze([]),
          frozenAssets: Object.freeze([...frozenAssets]),
          ...(offTokenTheme === undefined ? {} : { offTokenTheme }),
        }),
      }),
    };
  } catch (error) {
    return {
      kind: "held",
      diagnostics: [diagnostic(error, "cold style corpus construction failed")],
    };
  }
}

function diagnostic(value: unknown, fallback = "cold style pipeline refused"): ColdStyleDiagnostic {
  const row = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const repair =
    typeof row.repair === "object" && row.repair !== null
      ? (row.repair as Record<string, unknown>)
      : {};
  return Object.freeze({
    code:
      typeof row.code === "string" && /^KST_[A-Z0-9_]+$/u.test(row.code)
        ? row.code
        : "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    fault: row.fault === "user" ? "user" : "system",
    message: typeof row.message === "string" ? row.message : fallback,
    repair: Object.freeze({
      id: typeof repair.id === "string" ? repair.id : "report-system-fault",
      params: Object.freeze(
        typeof repair.params === "object" && repair.params !== null
          ? { ...(repair.params as Record<string, unknown>) }
          : { component: "cold-style-runtime" },
      ),
    }),
  });
}

function root(domain: string, value: unknown): `b3:${string}` {
  return authorityId(domain, value);
}

function sameRuntimeAuthority(
  corpus: ColdStyleCorpusV1,
  native: StyleCompileNativeAuthority,
  catalogContract: CatalogCandidateStyleContract,
): boolean {
  const expected = pinnedColdStyleAuthority({
    native,
    sourceSelectionId: corpus.authority.sourceSelectionId,
    catalogActive: corpus.catalogActive,
    catalogCss: corpus.catalogCss ?? "prebuilt",
    catalogContract,
  });
  return Object.entries(expected).every(
    ([key, value]) => corpus.authority[key as keyof typeof corpus.authority] === value,
  );
}

function exactAdmittedCorpus(
  input: ColdStyleRuntimeCorpusV1,
  admitted: ClosedAdmittedMaterial,
): boolean {
  if (input.admittedAuthorityId !== admitted.authorityId) return false;
  const packageCssExports = input.packageCssExports ?? [];
  if (
    packageCssExports.length !== admitted.packageCssExports.length ||
    packageCssExports.some((row, index) => {
      const expected = admitted.packageCssExports[index];
      return (
        expected === undefined ||
        row.specifier !== expected.specifier ||
        row.logicalPath !== expected.logicalPath
      );
    })
  )
    return false;
  const stylesheetByPath = new Map(
    admitted.roster.stylesheets.map((row) => [row.logicalPath, row]),
  );
  for (const source of input.sources) {
    if (source.resolutionKind === "project-relative") continue;
    const expected = stylesheetByPath.get(source.logicalPath);
    const bytes = input.bytes[source.logicalPath];
    const parsed =
      expected === undefined
        ? undefined
        : parseCssGraph({ source: expected.bytes, logicalPath: expected.logicalPath });
    const canonicalBytes =
      parsed?.ok === true ? UTF8.encode(printCssGraph(parsed.value.graph)) : undefined;
    if (
      expected === undefined ||
      bytes === undefined ||
      expected.resolutionKind !== source.resolutionKind ||
      expected.trustClass !== source.trustClass ||
      canonicalBytes === undefined ||
      source.contentId !== hashCanonicalId("b3:", canonicalBytes) ||
      source.byteLength !== canonicalBytes.byteLength ||
      hashCanonicalId("b3:", bytes) !== hashCanonicalId("b3:", canonicalBytes)
    )
      return false;
  }
  for (const edge of input.edges) {
    if (edge.resolutionKind === "project-relative") continue;
    const target = stylesheetByPath.get(edge.logicalPath);
    if (target === undefined || target.resolutionKind !== edge.resolutionKind) return false;
  }
  const assetByPath = new Map(admitted.roster.assets.map((row) => [row.logicalPath, row]));
  for (const asset of input.frozenAssets) {
    if (asset.trustClass === "open-workspace") continue;
    const expected = assetByPath.get(asset.logicalPath);
    if (
      expected === undefined ||
      expected.trustClass !== asset.trustClass ||
      expected.contentId !== asset.contentId ||
      expected.byteLength !== asset.bytes.byteLength ||
      expected.mimeType !== asset.mimeType ||
      finalProjectAssetContentIdV1(asset.bytes) !== asset.contentId
    )
      return false;
  }
  if (input.scannerDocumentFacts.length !== admitted.roster.scannerDocuments.length) return false;
  const scannerDocuments = input.sourceSet.documents.filter(
    (row) => row.kind === "scanner-document",
  );
  if (scannerDocuments.length !== input.scannerDocumentFacts.length) return false;
  for (let index = 0; index < input.scannerDocumentFacts.length; index += 1) {
    const fact = input.scannerDocumentFacts[index]!;
    const expected = admitted.roster.scannerDocuments[index];
    const document = scannerDocuments[index];
    if (
      expected === undefined ||
      document === undefined ||
      fact.logicalPath !== expected.logicalPath ||
      document.logicalPath !== fact.logicalPath ||
      fact.extension !== expected.extension ||
      fact.contentId !== expected.contentId ||
      fact.byteLength !== expected.byteLength ||
      document.extension !== fact.extension ||
      hashCanonicalId("b3:", UTF8.encode(document.content)) !== fact.contentId ||
      UTF8.encode(document.content).byteLength !== fact.byteLength
    )
      return false;
  }
  return true;
}

/** One key's entry; a node is its entry plus children. */
interface EvidenceIndexEntry<T> {
  readonly key: string;
  readonly value: T;
  /** Hash of `value`, computed once when the entry is made and reused by every rebuilt node. */
  readonly valueId: `b3:${string}`;
  readonly ownUnits: number;
  readonly priority: `b3:${string}`;
}

interface EvidenceIndexNode<T> extends EvidenceIndexEntry<T> {
  readonly rootId: `b3:${string}`;
  readonly units: number;
  readonly left: EvidenceIndexNode<T> | null;
  readonly right: EvidenceIndexNode<T> | null;
}

const EMPTY_EVIDENCE_INDEX_ROOT = root("cold-style-evidence-index-empty-v1", null);

function evidenceIndexEntry<T>(
  key: string,
  value: T,
  ownUnits: number,
  priority: `b3:${string}`,
): EvidenceIndexEntry<T> {
  return {
    key,
    value,
    valueId: root("cold-style-evidence-index-value-v1", value),
    ownUnits,
    priority,
  };
}

function evidenceIndexNode<T>(
  entry: EvidenceIndexEntry<T>,
  left: EvidenceIndexNode<T> | null,
  right: EvidenceIndexNode<T> | null,
  observeHash?: () => void,
): EvidenceIndexNode<T> {
  observeHash?.();
  return Object.freeze({
    rootId: root("cold-style-evidence-index-node-v2", {
      key: entry.key,
      valueId: entry.valueId,
      left: left?.rootId ?? EMPTY_EVIDENCE_INDEX_ROOT,
      right: right?.rootId ?? EMPTY_EVIDENCE_INDEX_ROOT,
    }),
    units: entry.ownUnits + (left?.units ?? 0) + (right?.units ?? 0),
    ownUnits: entry.ownUnits,
    key: entry.key,
    value: entry.value,
    valueId: entry.valueId,
    priority: entry.priority,
    left,
    right,
  });
}

function evidencePriority(key: string): `b3:${string}` {
  return hashCanonicalId("b3:", UTF8.encode(`cold-style-evidence-key-v1\0${key}`));
}

function evidenceIndexGet<T>(node: EvidenceIndexNode<T> | null, key: string): T | undefined {
  let current = node;
  while (current !== null) {
    const order = canonicalBytewiseCompare(key, current.key);
    if (order === 0) return current.value;
    current = order < 0 ? current.left : current.right;
  }
  return undefined;
}

function evidenceHeapBefore<T>(left: EvidenceIndexNode<T>, right: EvidenceIndexNode<T>): boolean {
  const priority = canonicalBytewiseCompare(left.priority, right.priority);
  return priority < 0 || (priority === 0 && canonicalBytewiseCompare(left.key, right.key) < 0);
}

function evidenceIndexMerge<T>(
  left: EvidenceIndexNode<T> | null,
  right: EvidenceIndexNode<T> | null,
  observeHash?: () => void,
): EvidenceIndexNode<T> | null {
  if (left === null) return right;
  if (right === null) return left;
  if (evidenceHeapBefore(left, right)) {
    return evidenceIndexNode(
      left,
      left.left,
      evidenceIndexMerge(left.right, right, observeHash),
      observeHash,
    );
  }
  return evidenceIndexNode(
    right,
    evidenceIndexMerge(left, right.left, observeHash),
    right.right,
    observeHash,
  );
}

function evidenceIndexSet<T>(
  node: EvidenceIndexNode<T> | null,
  key: string,
  value: T | undefined,
  units: number,
  observeHash?: () => void,
): EvidenceIndexNode<T> | null {
  if (node === null) {
    return value === undefined
      ? null
      : evidenceIndexNode(
          evidenceIndexEntry(key, value, units, evidencePriority(key)),
          null,
          null,
          observeHash,
        );
  }
  const order = canonicalBytewiseCompare(key, node.key);
  if (order === 0) {
    return value === undefined
      ? evidenceIndexMerge(node.left, node.right, observeHash)
      : evidenceIndexNode(
          evidenceIndexEntry(key, value, units, node.priority),
          node.left,
          node.right,
          observeHash,
        );
  }
  const child = evidenceIndexSet(
    order < 0 ? node.left : node.right,
    key,
    value,
    units,
    observeHash,
  );
  let updated =
    order < 0
      ? evidenceIndexNode(node, child, node.right, observeHash)
      : evidenceIndexNode(node, node.left, child, observeHash);
  if (child !== null && evidenceHeapBefore(child, updated)) {
    updated =
      order < 0
        ? evidenceIndexNode(
            child,
            child.left,
            evidenceIndexNode(updated, child.right, updated.right, observeHash),
            observeHash,
          )
        : evidenceIndexNode(
            child,
            evidenceIndexNode(updated, updated.left, child.left, observeHash),
            child.right,
            observeHash,
          );
  }
  return updated;
}

/**
 * The index `evidenceIndexSet` builds from `rows` one by one (a later row replaces an earlier one
 * of its key). A treap is unique for its keys and priorities, so it is built from the sorted keys
 * directly and each final node's root id is hashed once; inserting one by one would hash every
 * node rebuilt on each insertion path and discard all but the last.
 */
function evidenceIndexOf<T>(
  rows: readonly Readonly<{ readonly key: string; readonly value: T; readonly units: number }>[],
): EvidenceIndexNode<T> | null {
  type Row = (typeof rows)[number];
  interface Draft {
    readonly row: Row;
    readonly priority: `b3:${string}`;
    left: Draft | null;
    right: Draft | null;
  }
  const byKey = new Map<string, Row>();
  for (const row of rows) byKey.set(row.key, row);
  const sorted = [...byKey.values()].sort((left, right) =>
    canonicalBytewiseCompare(left.key, right.key),
  );
  // The right spine of the treap over the keys so far; each key is greater than all of them.
  const spine: Draft[] = [];
  for (const row of sorted) {
    const draft: Draft = { row, priority: evidencePriority(row.key), left: null, right: null };
    let below: Draft | null = null;
    while (
      spine.length > 0 &&
      canonicalBytewiseCompare(draft.priority, spine[spine.length - 1]!.priority) < 0
    ) {
      below = spine.pop()!;
    }
    draft.left = below;
    if (spine.length > 0) spine[spine.length - 1]!.right = draft;
    spine.push(draft);
  }
  const build = (draft: Draft | null): EvidenceIndexNode<T> | null =>
    draft === null
      ? null
      : evidenceIndexNode(
          evidenceIndexEntry(draft.row.key, draft.row.value, draft.row.units, draft.priority),
          build(draft.left),
          build(draft.right),
        );
  return build(spine[0] ?? null);
}

/**
 * @internal Exported for its test: the root id of `rows` built at once by `evidenceIndexOf`, and
 * inserted one by one with `evidenceIndexSet`.
 */
export function evidenceIndexRootsV1(
  rows: readonly Readonly<{
    readonly key: string;
    readonly value: unknown;
    readonly units: number;
  }>[],
): readonly [`b3:${string}`, `b3:${string}`] {
  let inserted: EvidenceIndexNode<unknown> | null = null;
  for (const row of rows) inserted = evidenceIndexSet(inserted, row.key, row.value, row.units);
  return [evidenceIndexRoot(evidenceIndexOf(rows)), evidenceIndexRoot(inserted)];
}

/** Visits entries in key order. */
function evidenceIndexEach<T>(
  node: EvidenceIndexNode<T> | null,
  visit: (key: string, value: T) => void,
): void {
  if (node === null) return;
  evidenceIndexEach(node.left, visit);
  visit(node.key, node.value);
  evidenceIndexEach(node.right, visit);
}

function evidenceIndexRoot<T>(node: EvidenceIndexNode<T> | null): `b3:${string}` {
  return node?.rootId ?? EMPTY_EVIDENCE_INDEX_ROOT;
}

interface RetainedEvidenceFacts {
  readonly candidateDiscovery: ColdStyleCorpusV1["candidateDiscovery"];
  readonly occurrenceIndex: EvidenceIndexNode<readonly unknown[]> | null;
  readonly degradationIndex: EvidenceIndexNode<readonly unknown[]> | null;
  readonly sourceMatchIndex: EvidenceIndexNode<true> | null;
  readonly importChainRoot: `b3:${string}`;
  readonly catalogEvidenceRoot: `b3:${string}`;
  readonly scannerDocumentRoot: `b3:${string}`;
  readonly admittedAuthorityId: `b3:${string}`;
  readonly selectedCssGraphId: `b3:${string}`;
  readonly projectAssetGraphId: `b3:${string}`;
  readonly toolchainAuthorityId: `b3:${string}`;
  /**
   * Each module's own candidates, and the candidates that come from the CSS closure (scanner
   * documents, the inline safelist): their union is the discovery's project candidates. Every
   * discovery keeps them, so any retained evidence serves a complete warm discovery.
   */
  readonly moduleTokens: ReadonlyMap<string, readonly string[]>;
  readonly fixedTokens: readonly string[];
}

/** `rows` in the bytewise order of their JSON, each row stringified once. */
function sortedUnknownRows(rows: readonly unknown[]): readonly unknown[] {
  return Object.freeze(
    rows
      .map((row) => ({ row, json: JSON.stringify(row) }))
      .sort((left, right) => canonicalBytewiseCompare(left.json, right.json))
      .map(({ row }) => row),
  );
}

function groupedRows(
  rows: readonly Readonly<{ readonly path: string; readonly value: unknown }>[],
): ReadonlyMap<string, readonly unknown[]> {
  const grouped = new Map<string, unknown[]>();
  for (const row of rows) {
    const values = grouped.get(row.path) ?? [];
    values.push(row.value);
    grouped.set(row.path, values);
  }
  return new Map(
    [...grouped]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([path, values]) => [path, sortedUnknownRows(values)] as const),
  );
}

function evidenceValue(facts: RetainedEvidenceFacts): FinalStyleEvidenceV2 {
  return finalStyleEvidenceV2({
    revision: 2,
    occurrenceRoot: root("cold-style-occurrences-v2", evidenceIndexRoot(facts.occurrenceIndex)),
    importChainRoot: facts.importChainRoot,
    catalogEvidenceRoot: facts.catalogEvidenceRoot,
    preservedMappingRoot: root("cold-style-mappings-v1", {
      sourceMatchRoot: evidenceIndexRoot(facts.sourceMatchIndex),
      degradationRoot: evidenceIndexRoot(facts.degradationIndex),
      scannerDocumentRoot: facts.scannerDocumentRoot,
    }),
  });
}

function evidenceFactsOf(
  corpus: ColdStyleCorpusV1,
  input: ColdStyleRuntimeCorpusV1,
  discovery: Extract<Awaited<ReturnType<typeof discoverProjectSourceCandidates>>, { ok: true }>,
  closure: ResolvedCssClosure,
  catalogContract: CatalogCandidateStyleContract,
): RetainedEvidenceFacts {
  const occurrenceRows = groupedRows([
    ...discovery.oxideSites.map((site) => ({
      path: site.logicalPath,
      value: [site.logicalPath, site.candidate, site.utf16Offset],
    })),
    ...discovery.nfSites.map((site) => ({
      path: site.modulePath ?? "",
      value: [site.modulePath ?? "", site.candidate, site.occurrencePath],
    })),
  ]);
  const degradationRows = groupedRows(
    discovery.harvestDegradations.map((row) => ({
      path: row.modulePath,
      value: row,
    })),
  );
  const importRows = closure.edges.map((edge) => [
    edge.importer,
    edge.specifier,
    edge.logicalPath,
    edge.contentId,
    edge.kind,
  ]);
  const occurrenceIndex = evidenceIndexOf(
    [...occurrenceRows].map(([key, value]) => ({
      key,
      value,
      units: value.length,
    })),
  );
  const degradationIndex = evidenceIndexOf(
    [...degradationRows].map(([key, value]) => ({
      key,
      value,
      units: value.length,
    })),
  );
  const sourceMatchIndex = evidenceIndexOf(
    discovery.sourceMatchSet.map((key) => ({
      key,
      value: true as const,
      units: 1,
    })),
  );
  return Object.freeze({
    candidateDiscovery: discovery.candidateDiscovery,
    occurrenceIndex,
    degradationIndex,
    sourceMatchIndex,
    importChainRoot: root("cold-style-imports-v1", importRows),
    catalogEvidenceRoot: catalogEvidenceRootOf(discovery.usesSolidCatalog, catalogContract),
    scannerDocumentRoot: root("cold-style-scanner-documents-v1", input.scannerDocumentFacts),
    admittedAuthorityId: input.admittedAuthorityId,
    selectedCssGraphId: corpus.selectedCssGraphId,
    projectAssetGraphId: corpus.projectAssetGraphId,
    toolchainAuthorityId: corpus.authority.toolchainAuthorityId,
    moduleTokens: new Map(discovery.moduleTokens.map((row) => [row.logicalPath, row.tokens])),
    fixedTokens: discovery.fixedTokens,
  });
}

function catalogEvidenceRootOf(
  active: boolean,
  catalogContract: CatalogCandidateStyleContract,
): `b3:${string}` {
  return root("cold-style-catalog-v1", {
    active,
    stylesheetContentId: active ? catalogContract.stylesheet.contentId : null,
  });
}

const newCompiler = createFrozenStyleCompiler;

type CompletedStyleOutput = Readonly<{
  artifact: ReturnType<typeof finalStyleArtifactV1>;
  safetyCertificate: ReturnType<typeof finalStyleSafetyCertificateV1>;
}>;

type StyleOutputRefusal = {
  readonly ok: false;
  readonly diagnostics: readonly [ColdStyleDiagnostic, ...ColdStyleDiagnostic[]];
  readonly lightningPasses: number;
  readonly finalStyleInspections: number;
};
type StyleOutputAttempt = ({ readonly ok: true } & CompletedStyleOutput) | StyleOutputRefusal;

const trustOf = (file: ResolvedCssClosure["files"][number]): StyleInputTrustClass =>
  file.origin.source === "frozen" ? file.origin.trustClass : "pinned-package";

const TRUST_ORDER: readonly StyleInputTrustClass[] = [
  "open-workspace",
  "pinned-package",
  "catalog-owned",
];

/** The safety certificate binding `artifact` to the compile input it is prepared under. */
function safetyCertificateFor(
  input: Readonly<{
    compileInput: ColdStyleCompileRequest["compileInput"];
    corpus: ColdStyleCorpusV1;
    resolved: ResolvedCssClosure;
    rewrittenAssets: readonly RewrittenAsset[];
    warnings: readonly ColdStyleDiagnostic[];
  }>,
  artifact: ReturnType<typeof finalStyleArtifactV1>,
): ReturnType<typeof finalStyleSafetyCertificateV1> {
  const present = new Set<StyleInputTrustClass>([
    ...(input.corpus.catalogActive ? ["catalog-owned" as const] : []),
    ...input.resolved.files.map(trustOf),
    ...input.rewrittenAssets.map((asset) => asset.trustClass),
  ]);
  return finalStyleSafetyCertificateV1({
    revision: 1,
    compileInputId: input.compileInput.compileInputId,
    artifactId: artifact.artifactId,
    safetyPolicyId: input.compileInput.safetyPolicyId,
    inputTrustClasses: TRUST_ORDER.filter((item) => present.has(item)),
    warnings: input.warnings,
  });
}

const CATALOG_TRUST = [
  { logicalPath: "@karst/catalog/full.css", trustClass: "catalog-owned" as const },
];
/**
 * @internal Exported for its test. The refusal of a composed final CSS by the route check or final
 * inspection, or `undefined` when it passes. Both judge each at-rule and declaration alone, and a
 * composition from the two parts (`projectPart` present) copies each one of the catalog stylesheet
 * or the project part verbatim, so the final CSS passes when the project part passes: the catalog
 * generator refuses a catalog stylesheet that fails either check. Otherwise, a project-part refusal
 * included, the final CSS is checked, so a refusal carries the whole output's diagnostics.
 */
export function checkComposedStyleOutputV1(input: {
  readonly css: string;
  readonly projectPart: string | undefined;
  readonly compileInputId: `sci2_b3:${string}`;
  readonly trust: InspectFinalCssInput["trust"];
}): StyleOutputRefusal | undefined {
  if (
    input.projectPart !== undefined &&
    checkFinalCss(input.projectPart, input.compileInputId, input.trust) === undefined
  )
    return undefined;
  return checkFinalCss(input.css, input.compileInputId, input.trust);
}

function checkFinalCss(
  css: string,
  compileInputId: `sci2_b3:${string}`,
  trust: InspectFinalCssInput["trust"],
): StyleOutputRefusal | undefined {
  // One parse serves the route check and the inspection. The final CSS is pinned toolchain
  // output, so a parse failure is a system fault, not the author's.
  let parsed: postcss.Root;
  try {
    parsed = postcss.parse(css, { from: undefined });
  } catch (error) {
    return {
      ok: false,
      diagnostics: [diagnostic(error, "final style CSS does not parse")],
      lightningPasses: 2,
      finalStyleInspections: 0,
    };
  }
  if (!finalCssRoutesMatch(parsed, compileInputId)) {
    return {
      ok: false,
      diagnostics: [
        diagnostic(undefined, "final emitted asset route disagrees with compile input"),
      ],
      lightningPasses: 2,
      finalStyleInspections: 0,
    };
  }
  const inspected = inspectFinalCss({ css, root: parsed, trust });
  if (inspected.ok) return undefined;
  return {
    ok: false,
    diagnostics: inspected.diagnostics.map((row) => diagnostic(row)) as [
      ColdStyleDiagnostic,
      ...ColdStyleDiagnostic[],
    ],
    lightningPasses: 2,
    finalStyleInspections: 1,
  };
}

/**
 * The final artifact and certificate for one Tailwind output. The artifact is a pure function of
 * the Tailwind CSS, the rule keys, the corpus's catalog activation and CSS mode, the session
 * catalog contract, the compile input id (only through `/__karst/style/` routes in the CSS) and
 * the epoch-bound closure, assets and URL rewrite policy. `compileWarm` relies on this to reuse
 * the accepted artifact.
 */
function completeStyleOutput(input: {
  readonly css: string;
  readonly compileInput: ColdStyleCompileRequest["compileInput"];
  readonly corpus: ColdStyleCorpusV1;
  readonly resolved: ResolvedCssClosure;
  readonly rewrittenAssets: readonly RewrittenAsset[];
  readonly native: StyleCompileNativeAuthority;
  readonly cssTransformProvider?: CssTransformProvider;
  readonly keys: ReadonlyMap<string, StyleRuleKey>;
  /** The compiler's warnings, stored in the safety certificate. */
  readonly warnings: readonly ColdStyleDiagnostic[];
  readonly catalogContract: CatalogCandidateStyleContract;
}): StyleOutputAttempt {
  const css = input.css;
  const optimized = optimizeCss({
    css,
    compile: {
      toolchain: { lightningcssVersion: LIGHTNINGCSS_PACKAGE.version },
      optimizerPreset: "lightning-two-pass-v1",
      selectedNative: {
        lightningcss: input.native.lightningcss,
        policyVersion: NATIVE_SELECTION_POLICY_VERSION,
      },
    },
    expectedNative: input.native,
    cssTransformProvider: input.cssTransformProvider,
  });
  if (!optimized.ok) {
    return {
      ok: false,
      diagnostics: optimized.diagnostics.map((row) => diagnostic(row)) as [
        ColdStyleDiagnostic,
        ...ColdStyleDiagnostic[],
      ],
      lightningPasses: 2,
      finalStyleInspections: 0,
    };
  }
  const composed: ReturnType<typeof composePrebuiltStyleRules> =
    input.corpus.catalogActive && (input.corpus.catalogCss ?? "prebuilt") === "prebuilt"
      ? composePrebuiltStyleRules(input.catalogContract.stylesheet.css, optimized.css, input.keys)
      : normalizeStyleRules(optimized.css, input.keys, { generated: "marked" });
  const finalCss = composed.css;
  const trust = [
    ...(input.corpus.catalogActive ? CATALOG_TRUST : []),
    ...input.resolved.files.map((file) => ({
      logicalPath: file.logicalPath,
      trustClass: trustOf(file),
    })),
    ...input.rewrittenAssets.map((asset) => ({
      logicalPath: asset.logicalPath,
      trustClass: asset.trustClass,
    })),
  ];
  const refused = checkComposedStyleOutputV1({
    css: finalCss,
    projectPart: composed.projectPart,
    compileInputId: input.compileInput.compileInputId,
    trust,
  });
  if (refused !== undefined) return refused;
  try {
    const cssValue = finalStyleCssV1({ revision: 1, bytes: UTF8.encode(finalCss) });
    const emittedAssets = finalStyleEmittedAssetManifestV1({
      revision: 1,
      assets: input.rewrittenAssets.map((asset) => ({
        path: asset.logicalPath,
        contentId: asset.contentId,
        byteLength: asset.byteLength,
        mimeType: asset.mimeType,
      })),
    });
    const artifact = finalStyleArtifactV1({
      revision: 1,
      cssContentId: cssValue.cssContentId,
      emittedAssetManifestId: emittedAssets.manifestId,
      urlRewritePolicyId: input.corpus.authority.urlRewritePolicyId,
      css: cssValue,
      emittedAssets,
    });
    return { ok: true, artifact, safetyCertificate: safetyCertificateFor(input, artifact) };
  } catch (error) {
    return {
      ok: false,
      diagnostics: [diagnostic(error, "final style artifact construction failed")],
      lightningPasses: 2,
      finalStyleInspections: 1,
    };
  }
}

/**
 * @internal Exported for its test. Whether a warm compile's Tailwind output completes to the
 * accepted artifact: `completeStyleOutput` is a function of the CSS, the rule keys (append-only
 * per compiler, so an equal count is an equal map), the epoch-bound catalog mode, closure and
 * assets, the session contract, the URL rewrite policy and, only through `/__karst/style/` routes
 * in the CSS, the compile input id.
 */
export function reusesAcceptedStyleOutputV1(input: {
  readonly basisCss: string | undefined;
  readonly basisKeyCount: number;
  readonly css: string;
  readonly keyCount: number;
  readonly acceptedUrlRewritePolicyId: string;
  readonly urlRewritePolicyId: string;
}): boolean {
  return (
    input.css === input.basisCss &&
    input.keyCount === input.basisKeyCount &&
    !input.css.includes("/__karst/style/") &&
    input.acceptedUrlRewritePolicyId === input.urlRewritePolicyId
  );
}

/** The request compiles in the accepted revision's epoch, selected CSS graph, assets and toolchain. */
function sameAcceptedBasis(
  accepted: AcceptedColdStyleMaterialV1,
  request: ColdStyleCompileRequest,
): boolean {
  return (
    accepted.epoch.epochId === request.epoch.epochId &&
    accepted.projection.selectedCssGraphId === request.corpus.selectedCssGraphId &&
    accepted.projection.selectedAssets.length === request.corpus.selectedAssets.length &&
    accepted.compileInput.toolchainAuthorityId === request.compileInput.toolchainAuthorityId
  );
}

/**
 * Additions that add no rule: the same Tailwind output and rule keys as `basis` (the accepted
 * artifact's), with no asset route (the only place the compile input id enters the CSS), under the
 * accepted epoch, contract and URL rewrite policy, complete to the accepted artifact. Only the
 * certificate, which names the new compile input, is new; `reused` marks that no Lightning pass or
 * inspection ran. Otherwise the output is completed.
 */
function acceptedOrCompletedOutput(
  basis: { readonly css: string | undefined; readonly keyCount: number } | undefined,
  accepted: AcceptedColdStyleMaterialV1 | undefined,
  output: Parameters<typeof completeStyleOutput>[0],
): StyleOutputAttempt & { readonly reused?: true } {
  if (
    basis !== undefined &&
    accepted !== undefined &&
    reusesAcceptedStyleOutputV1({
      basisCss: basis.css,
      basisKeyCount: basis.keyCount,
      css: output.css,
      keyCount: output.keys.size,
      acceptedUrlRewritePolicyId: accepted.artifact.urlRewritePolicyId,
      urlRewritePolicyId: output.corpus.authority.urlRewritePolicyId,
    })
  ) {
    workCount("service.style-output.reused");
    return {
      ok: true,
      reused: true,
      artifact: accepted.artifact,
      safetyCertificate: safetyCertificateFor(output, accepted.artifact),
    };
  }
  return completeStyleOutput(output);
}

function rebindCompiledStyleRoutes(
  css: string,
  from: `sci2_b3:${string}`,
  to: `sci2_b3:${string}`,
): string {
  if (from === to) return css;
  return css.split(`/__karst/style/${from}/`).join(`/__karst/style/${to}/`);
}

interface CompilerResource {
  readonly compiler: Awaited<ReturnType<typeof newCompiler>>;
  /** Route identity embedded in the compiler's immutable stylesheet input. */
  readonly compilerRouteInputId: `sci2_b3:${string}`;
  readonly corpusGraphId: `b3:${string}`;
  readonly authorityId: `b3:${string}`;
  readonly accumulatorId: `sca1_b3:${string}`;
  readonly compileInputId: `sci2_b3:${string}`;
  readonly artifactId: `b3:${string}`;
  /** Set on a warm frontier that took the accepted compiler; promotion forgets it. */
  readonly takenFrom?: TakenAcceptedCompiler;
}

/** What a discard needs to put a taken accepted compiler back exactly as it was. */
interface TakenAcceptedCompiler {
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly basis: ColdStyleCompilerFrontier;
  readonly resource: CompilerResource;
  /** The compiler's revision before the taking build. */
  readonly compilerRevision: number;
  /** The accepted-map generation right after the take. */
  readonly acceptedGeneration: number;
}

interface AcceptedCompilerMarker {
  readonly kind: "accepted-compiler-reconstruction-marker";
  readonly accumulatorId: `sca1_b3:${string}`;
  readonly compileInputId: `sci2_b3:${string}`;
  readonly artifactId: `b3:${string}`;
}

export interface PinnedColdStyleRuntime {
  readonly discover: ColdStyleProviderOptions["discover"];
  readonly compile: ColdStyleProviderOptions["compile"];
  readonly discoverWarm: IncrementalStyleProviderOptions["discoverWarm"];
  readonly compileWarm: IncrementalStyleProviderOptions["compileWarm"];
  readonly discardFrontier: ColdStyleProviderOptions["discardFrontier"];
  readonly promoteFrontier: ColdStyleProviderOptions["promoteFrontier"];
  readonly discardAcceptedFrontier: ColdStyleProviderOptions["discardAcceptedFrontier"];
  readonly rekeyAcceptedFrontier: IncrementalStyleProviderOptions["rekeyAcceptedFrontier"];
  readonly acceptedFrontierCount: () => number;
  readonly prospectiveFrontierCount: () => number;
}

export function createPinnedColdStyleRuntime(input: {
  readonly native: StyleCompileNativeAuthority;
  readonly admitted: ColdStyleAdmittedManifestV1;
  readonly cssTransformProvider?: CssTransformProvider;
  readonly classScannerProvider?: ClassScannerProvider;
  /** Acquire the selected scanner only when scanner discovery needs it. */
  readonly loadClassScannerProvider?: () => Promise<ClassScannerProvider>;
  /** Acquire the selected CSS transform only when compilation needs it. */
  readonly loadCssTransformProvider?: () => Promise<CssTransformProvider>;
  /** Deterministic test barrier after compiler mutation and before the output pipeline. */
  readonly warmOutputBarrier?: (acceptedRevisionId: `apr2_b3:${string}`) => Promise<void>;
  /** The session's catalog style contract. */
  readonly catalogContract: CatalogCandidateStyleContract;
}): PinnedColdStyleRuntime {
  const admitted = admittedMaterials.get(input.admitted);
  const catalogContract = input.catalogContract;
  const catalogPin = verifyCatalogStyleContract(catalogContract, undefined, input.native);
  /** Catalog contract pins (Tailwind, Lightning optimizer and preset, Oxide) disagree with this worker: KST_STYLE_COMPILER_PIN_MISMATCH. */
  const catalogPinRefusal = catalogPin.ok
    ? undefined
    : diagnostic({
        ...catalogPin.diagnostic,
        message: "catalog style contract pins do not match the pinned style tools",
      });
  let cssTransformProvider =
    input.cssTransformProvider === undefined
      ? undefined
      : captureCssTransformProvider(input.cssTransformProvider);
  let classScannerProvider =
    input.classScannerProvider === undefined
      ? undefined
      : captureClassScannerProvider(input.classScannerProvider);
  const loadClassScannerProvider = input.loadClassScannerProvider;
  const loadCssTransformProvider = input.loadCssTransformProvider;
  // Each selected provider is acquired once, by its first user; a failed acquisition can retry later.
  let scannerLoading: Promise<void> | undefined;
  const ensureClassScannerProvider = (load: () => Promise<ClassScannerProvider>): Promise<void> =>
    (scannerLoading ??= Promise.resolve()
      .then(load)
      .then((provider) => {
        classScannerProvider = captureClassScannerProvider(provider);
      })
      .catch((error: unknown) => {
        scannerLoading = undefined;
        throw error;
      }));
  let cssTransformLoading: Promise<void> | undefined;
  const ensureCssTransformProvider = (load: () => Promise<CssTransformProvider>): Promise<void> =>
    (cssTransformLoading ??= Promise.resolve()
      .then(load)
      .then((provider) => {
        cssTransformProvider = captureCssTransformProvider(provider);
      })
      .catch((error: unknown) => {
        cssTransformLoading = undefined;
        throw error;
      }));
  const resources = new WeakMap<ColdStyleCompilerFrontier, CompilerResource>();
  const prospective = new Set<ColdStyleCompilerFrontier>();
  const accepted = new Map<string, ColdStyleCompilerFrontier | AcceptedCompilerMarker>();
  /**
   * Advances on every change to `accepted` and whenever a warm compile finds no usable accepted
   * compiler. A discard puts a taken compiler back only while it is unchanged since the take, so
   * the hand-back can never reinstate a revision that an acceptance, rekey, release or sibling
   * reconstruction has moved past.
   */
  let acceptedGeneration = 0;
  const evidenceStates = new WeakMap<RetainedStyleEvidenceV1, RetainedEvidenceFacts>();
  let mutationTail: Promise<void> = Promise.resolve();
  // Per-file classification keyed by the immutable occurrence rows a warm edit leaves in place.
  const offTokenFiles = new WeakMap<readonly unknown[], OffTokenFileV1 | null>();
  const sourceWarnings = (
    corpus: ColdStyleCorpusV1,
    occurrences: EvidenceIndexNode<readonly unknown[]> | null,
  ): readonly ColdStyleDiagnostic[] => {
    const theme = corpus.providerInput.offTokenTheme;
    if (theme === undefined) return Object.freeze([]);
    const files: { readonly path: string; readonly file: OffTokenFileV1 }[] = [];
    evidenceIndexEach(occurrences, (path, rows) => {
      let file = offTokenFiles.get(rows);
      if (file === undefined) {
        file = offTokenFileOf(rows, corpus.candidateDiscovery);
        offTokenFiles.set(rows, file);
      }
      if (file !== null && path !== "") files.push({ path, file });
    });
    return offTokenDiagnostics(theme, files);
  };

  const evidenceSnapshot = (facts: RetainedEvidenceFacts): RetainedStyleEvidenceV1 => {
    const evidence = evidenceValue(facts);
    const token = Object.freeze({
      kind: "retained-style-evidence-v1" as const,
      evidenceStateId: root("retained-style-evidence-state-v1", {
        evidenceId: evidence.evidenceId,
        candidateDiscovery: facts.candidateDiscovery,
      }),
      evidenceId: evidence.evidenceId,
      candidateDiscovery: facts.candidateDiscovery,
    });
    evidenceStates.set(token, facts);
    return token;
  };

  const withMutationLock = async <T>(operation: () => Promise<T>): Promise<T> => {
    let release!: () => void;
    const prior = mutationTail;
    mutationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prior;
    try {
      return await operation();
    } finally {
      release();
    }
  };

  const runtime: PinnedColdStyleRuntime = {
    async discover(corpus, signal): Promise<ColdStyleDiscoveryAttempt> {
      if (signal.aborted) {
        return {
          ok: false,
          diagnostics: [diagnostic(undefined, "candidate discovery cancelled")],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      workCount("service.style-discovery.runs");
      const facts = corpus.providerInput;
      if (catalogPinRefusal !== undefined) {
        return {
          ok: false,
          diagnostics: [catalogPinRefusal],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      if (
        admitted === undefined ||
        !sameRuntimeAuthority(corpus, input.native, catalogContract) ||
        !exactAdmittedCorpus(facts, admitted)
      ) {
        return {
          ok: false,
          diagnostics: [
            diagnostic(undefined, "cold style runtime authority does not match its pinned tools"),
          ],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      if (facts.catalogCandidates.length !== 0) {
        return {
          ok: false,
          diagnostics: [
            diagnostic(undefined, "catalog population disagrees with its pinned contract"),
          ],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      const closure = resolveCssGraph({
        sources: facts.sources,
        bytes: facts.bytes,
        edges: facts.edges,
        packageCssExports: facts.packageCssExports,
        candidateDiscovery: corpus.candidateDiscovery,
      });
      if (!closure.ok) {
        return {
          ok: false,
          diagnostics: closure.diagnostics.map((row) => diagnostic(row)) as [
            ColdStyleDiagnostic,
            ...ColdStyleDiagnostic[],
          ],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      if (
        loadClassScannerProvider !== undefined &&
        corpus.candidateDiscovery === "tailwind-scanner"
      ) {
        try {
          await ensureClassScannerProvider(loadClassScannerProvider);
        } catch (error) {
          return {
            ok: false,
            diagnostics: [diagnostic(error, "selected class scanner failed to initialize")],
            work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
          };
        }
        if (signal.aborted) {
          return {
            ok: false,
            diagnostics: [diagnostic(undefined, "candidate discovery cancelled")],
            work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
          };
        }
      }
      let scanned = 0;
      const loadWithWork =
        corpus.candidateDiscovery === "tailwind-scanner"
          ? async () => {
              const adapter = classScannerProvider ?? (await import("./oxide-scanner.js"));
              return {
                discoverProjectCandidates(value: unknown) {
                  return adapter.observeDocumentScans(
                    () => {
                      scanned += 1;
                    },
                    () => adapter.discoverProjectCandidates(value),
                  );
                },
              };
            }
          : undefined;
      const exactModules = modulesWithWarmOverlay(facts);
      const discovered = await discoverProjectSourceCandidates(
        {
          candidateDiscovery: corpus.candidateDiscovery,
          modules: exactModules,
          sourceSet: facts.sourceSet,
          catalogCandidates: facts.catalogCandidates,
          provenance: facts.provenance,
        },
        loadWithWork,
      );
      if (corpus.candidateDiscovery === "nf") scanned = exactModules.length;
      if (!discovered.ok) {
        return {
          ok: false,
          diagnostics: [diagnostic(discovered.diagnostic)],
          work: {
            candidateSourceUnitsScanned: scanned,
            styleEvidenceUnitsRecomputed: 0,
          },
        };
      }
      if (discovered.usesSolidCatalog !== corpus.catalogActive) {
        return {
          ok: false,
          diagnostics: [
            diagnostic(undefined, "catalog activation disagrees with its pinned authority"),
          ],
          work: {
            candidateSourceUnitsScanned: scanned,
            styleEvidenceUnitsRecomputed: 0,
          },
        };
      }
      const retainedFacts = evidenceFactsOf(
        corpus,
        facts,
        discovered,
        closure.value,
        catalogContract,
      );
      const retainedEvidence = evidenceSnapshot(retainedFacts);
      return {
        ok: true,
        value: Object.freeze({
          projectCandidates: discovered.tokens,
          catalogCandidates: discovered.usesSolidCatalog
            ? facts.catalogCandidates
            : Object.freeze([]),
          evidence: evidenceValue(retainedFacts),
          retainedEvidence,
          warnings: sourceWarnings(corpus, retainedFacts.occurrenceIndex),
        }),
        work: {
          candidateSourceUnitsScanned: scanned,
          styleEvidenceUnitsRecomputed:
            discovered.oxideSites.length + discovered.nfSites.length + closure.value.edges.length,
        },
      };
    },

    async discoverWarm(
      request: WarmStyleDiscoveryRequest,
      signal: AbortSignal,
    ): Promise<ColdStyleDiscoveryAttempt> {
      const acceptedFacts = evidenceStates.get(request.acceptedEvidence);
      const facts = request.corpus.providerInput;
      if (!signal.aborted && acceptedFacts === undefined) {
        return {
          ok: false,
          evidenceUnavailable: true,
          diagnostics: [diagnostic(undefined, "accepted warm style evidence is unavailable")],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      if (
        signal.aborted ||
        acceptedFacts === undefined ||
        acceptedFacts.candidateDiscovery !== request.corpus.candidateDiscovery ||
        request.acceptedEvidence.evidenceId !== evidenceValue(acceptedFacts).evidenceId
      ) {
        return {
          ok: false,
          diagnostics: [diagnostic(undefined, "accepted warm style evidence is unavailable")],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      if (catalogPinRefusal !== undefined) {
        return {
          ok: false,
          diagnostics: [catalogPinRefusal],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      if (
        admitted === undefined ||
        !sameRuntimeAuthority(request.corpus, input.native, catalogContract) ||
        facts.admittedAuthorityId !== acceptedFacts.admittedAuthorityId ||
        request.corpus.selectedCssGraphId !== acceptedFacts.selectedCssGraphId ||
        request.corpus.projectAssetGraphId !== acceptedFacts.projectAssetGraphId ||
        request.corpus.authority.toolchainAuthorityId !== acceptedFacts.toolchainAuthorityId
      ) {
        return {
          ok: false,
          diagnostics: [
            diagnostic(undefined, "warm style runtime authority does not match its pinned tools"),
          ],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      const changed = [...new Set(request.changedSourcePaths)].sort(canonicalBytewiseCompare);
      const changedSet = new Set(changed);
      const overlay =
        facts.warmChangedModules === undefined
          ? undefined
          : new Map(facts.warmChangedModules.map((entry) => [entry.path, entry.module]));
      if (
        overlay !== undefined &&
        (overlay.size !== facts.warmChangedModules!.length ||
          [...overlay.keys()].some((path) => !changedSet.has(path)))
      ) {
        return {
          ok: false,
          diagnostics: [diagnostic(undefined, "warm changed-module projection is not exact")],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      const currentModule = (path: string): NormFile | undefined =>
        (overlay?.has(path) === true ? overlay.get(path) : moduleAt(facts.modules, path)) ??
        undefined;
      const complete = request.complete === true;
      // A complete discovery keeps every unchanged module's evidence and candidates: a module's
      // printed text and harvest depend on that module alone (a project never holds a
      // `.ts`/`.tsx` twin pair, the only other input of its import spellings, KST_MODULE_PATH_INVALID). Catalog
      // activation is no input of them, so the basis may differ in it: the catalog evidence is
      // the current project's, and an activation that disagrees with the modules refuses, as in
      // a cold discovery.
      if (
        complete &&
        acceptedFacts.scannerDocumentRoot !==
          root("cold-style-scanner-documents-v1", facts.scannerDocumentFacts)
      ) {
        return {
          ok: false,
          evidenceUnavailable: true,
          diagnostics: [diagnostic(undefined, "chained style evidence is unavailable")],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      if (
        complete &&
        coldStyleCatalogActiveV1(modulesWithWarmOverlay(facts)) !== request.corpus.catalogActive
      ) {
        return {
          ok: false,
          diagnostics: [
            diagnostic(undefined, "catalog activation disagrees with its pinned authority"),
          ],
          work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
        };
      }
      const changedModules = changed.flatMap((path) => {
        const module = currentModule(path);
        return module === undefined ? [] : [module];
      });
      let sourceSet: SourceSetInput = Object.freeze({
        ...facts.sourceSet,
        documents: Object.freeze([]),
        inlineSafelist: Object.freeze([]),
      });
      const { includeGlobs, excludeGlobs } = facts.sourceSet;
      if (
        request.corpus.candidateDiscovery === "tailwind-scanner" &&
        (includeGlobs.length > 0 || excludeGlobs.length > 0)
      ) {
        // `@source` globs match over the whole current project, as in a cold discovery (a glob
        // matching nothing refuses KST_STYLE_SOURCE_OUTSIDE_GRAPH). The changed modules they select are then named
        // exactly, so only those are scanned.
        const expanded = expandSourceSet({
          ...facts.sourceSet,
          documents: [
            ...facts.sourceSet.documents,
            ...modulesWithWarmOverlay(facts).map((module) => ({
              logicalPath: module.path,
              kind: "project-module" as const,
              extension: "tsx",
              content: "",
            })),
          ],
          inlineSafelist: [],
        });
        if (!expanded.ok) {
          return {
            ok: false,
            diagnostics: [diagnostic(expanded.diagnostic)],
            work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
          };
        }
        const selected = new Set(expanded.sourceMatchSet);
        sourceSet = Object.freeze({
          ...sourceSet,
          sourceNone: true,
          includeGlobs: Object.freeze(changed.filter((path) => selected.has(path))),
          excludeGlobs: Object.freeze([]),
        });
      }
      if (
        loadClassScannerProvider !== undefined &&
        request.corpus.candidateDiscovery === "tailwind-scanner"
      ) {
        try {
          await ensureClassScannerProvider(loadClassScannerProvider);
        } catch (error) {
          return {
            ok: false,
            diagnostics: [diagnostic(error, "selected class scanner failed to initialize")],
            work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
          };
        }
        if (signal.aborted) {
          return {
            ok: false,
            diagnostics: [diagnostic(undefined, "candidate discovery cancelled")],
            work: { candidateSourceUnitsScanned: 0, styleEvidenceUnitsRecomputed: 0 },
          };
        }
      }
      let scanned = 0;
      const loadWithWork =
        request.corpus.candidateDiscovery === "tailwind-scanner"
          ? async () => {
              const adapter = classScannerProvider ?? (await import("./oxide-scanner.js"));
              return {
                discoverProjectCandidates(value: unknown) {
                  return adapter.observeDocumentScans(
                    () => {
                      scanned += 1;
                    },
                    () => adapter.discoverProjectCandidates(value),
                  );
                },
              };
            }
          : undefined;
      const discovered = await discoverProjectSourceCandidates(
        {
          candidateDiscovery: request.corpus.candidateDiscovery,
          modules: changedModules,
          sourceSet,
          catalogCandidates: facts.catalogCandidates,
          provenance: facts.provenance,
        },
        loadWithWork,
      );
      if (request.corpus.candidateDiscovery === "nf") scanned = changedModules.length;
      if (!discovered.ok) {
        return {
          ok: false,
          diagnostics: [diagnostic(discovered.diagnostic)],
          work: { candidateSourceUnitsScanned: scanned, styleEvidenceUnitsRecomputed: 0 },
        };
      }

      const changedOccurrences = groupedRows([
        ...discovered.oxideSites.map((site) => ({
          path: site.logicalPath,
          value: [site.logicalPath, site.candidate, site.utf16Offset],
        })),
        ...discovered.nfSites.map((site) => ({
          path: site.modulePath ?? "",
          value: [site.modulePath ?? "", site.candidate, site.occurrencePath],
        })),
      ]);
      const changedDegradations = groupedRows(
        discovered.harvestDegradations.map((row) => ({
          path: row.modulePath,
          value: row,
        })),
      );
      let occurrenceIndex = acceptedFacts.occurrenceIndex;
      let degradationIndex = acceptedFacts.degradationIndex;
      let sourceMatchIndex = acceptedFacts.sourceMatchIndex;
      let replacedUnits = 0;
      let evidenceNodesHashed = 0;
      const observeEvidenceHash = () => {
        evidenceNodesHashed += 1;
      };
      for (const path of changed) {
        const oldOccurrences = evidenceIndexGet(occurrenceIndex, path) ?? [];
        const oldDegradations = evidenceIndexGet(degradationIndex, path) ?? [];
        const wasMatched = evidenceIndexGet(sourceMatchIndex, path) === true;
        replacedUnits += oldOccurrences.length + oldDegradations.length + (wasMatched ? 1 : 0);
        const occurrences = changedOccurrences.get(path);
        const degradations = changedDegradations.get(path);
        occurrenceIndex = evidenceIndexSet(
          occurrenceIndex,
          path,
          occurrences,
          occurrences?.length ?? 0,
          observeEvidenceHash,
        );
        degradationIndex = evidenceIndexSet(
          degradationIndex,
          path,
          degradations,
          degradations?.length ?? 0,
          observeEvidenceHash,
        );
        sourceMatchIndex = evidenceIndexSet(
          sourceMatchIndex,
          path,
          discovered.sourceMatchSet.includes(path) ? true : undefined,
          1,
          observeEvidenceHash,
        );
      }
      const retainedEvidenceUnitsReused =
        (acceptedFacts.occurrenceIndex?.units ?? 0) +
        (acceptedFacts.degradationIndex?.units ?? 0) +
        (acceptedFacts.sourceMatchIndex?.units ?? 0) -
        replacedUnits;
      const moduleTokens = new Map(acceptedFacts.moduleTokens);
      const changedTokens = new Map(
        discovered.moduleTokens.map((row) => [row.logicalPath, row.tokens]),
      );
      for (const path of changed) {
        const tokens = changedTokens.get(path);
        if (tokens === undefined) moduleTokens.delete(path);
        else moduleTokens.set(path, tokens);
      }
      let projectCandidates = discovered.tokens;
      if (complete) {
        const all = new Set(acceptedFacts.fixedTokens);
        for (const tokens of moduleTokens.values()) for (const token of tokens) all.add(token);
        projectCandidates = Object.freeze([...all].sort(canonicalBytewiseCompare));
        let candidateBytes = 0;
        for (const token of projectCandidates)
          candidateBytes = Math.max(candidateBytes, UTF8.encode(token).length);
        // The envelope a cold discovery checks over the whole project.
        const envelope = inspectStyleGraphEnvelope({
          fileCount: 0,
          graphDepth: 0,
          totalBytes: 0,
          globMatches:
            request.corpus.candidateDiscovery === "nf" ? 0 : (sourceMatchIndex?.units ?? 0),
          candidateCount: projectCandidates.length,
          candidateBytes,
          assetCount: 0,
          assetBytes: 0,
          outputBytes: 0,
        });
        if (!envelope.ok) {
          return {
            ok: false,
            diagnostics: [diagnostic(envelope.diagnostic)],
            work: { candidateSourceUnitsScanned: scanned, styleEvidenceUnitsRecomputed: 0 },
          };
        }
      }
      const nextFacts: RetainedEvidenceFacts = Object.freeze({
        ...acceptedFacts,
        occurrenceIndex,
        degradationIndex,
        sourceMatchIndex,
        catalogEvidenceRoot: catalogEvidenceRootOf(request.corpus.catalogActive, catalogContract),
        moduleTokens,
      });
      const retainedEvidence = evidenceSnapshot(nextFacts);
      return {
        ok: true,
        value: Object.freeze({
          projectCandidates,
          catalogCandidates: request.corpus.catalogActive
            ? facts.catalogCandidates
            : Object.freeze([]),
          evidence: evidenceValue(nextFacts),
          retainedEvidence,
          warnings: sourceWarnings(request.corpus, nextFacts.occurrenceIndex),
        }),
        work: {
          candidateSourceUnitsScanned: scanned,
          retainedEvidenceUnitsReused,
          styleEvidenceUnitsRecomputed: evidenceNodesHashed,
        },
      };
    },

    async compile(request, signal): Promise<ColdStyleCompileAttempt> {
      const buildCandidates = [...new Set(request.submittedCandidates)]
        .filter(
          (name) =>
            !request.corpus.catalogActive ||
            (request.corpus.catalogCss ?? "prebuilt") === "compiled" ||
            !catalogContract.candidates.includes(name),
        )
        .sort();
      const submitted = buildCandidates.length;
      const rebuild =
        request.purpose === "accepted-rebuild" ||
        request.purpose === "authority-rebuild" ||
        request.purpose === "recovery";
      const stopped = (
        diagnostics: readonly unknown[],
        completed: {
          readonly tailwindBuilds?: number;
          readonly tailwindCandidatesSubmitted?: number;
          readonly lightningPasses?: number;
          readonly assetRewritePasses?: number;
          readonly finalStyleInspections?: number;
        } = {},
      ): ColdStyleCompileAttempt => ({
        ok: false,
        diagnostics: diagnostics.map((row) => diagnostic(row)) as [
          ColdStyleDiagnostic,
          ...ColdStyleDiagnostic[],
        ],
        work: {
          tailwindBuilds: completed.tailwindBuilds ?? 0,
          tailwindCandidatesSubmitted: completed.tailwindCandidatesSubmitted ?? 0,
          tailwindCompilerRebuilds: rebuild ? 1 : 0,
          lightningPasses: completed.lightningPasses ?? 0,
          assetRewritePasses: completed.assetRewritePasses ?? 0,
          finalStyleInspections: completed.finalStyleInspections ?? 0,
        },
      });
      const facts = request.corpus.providerInput;
      if (catalogPinRefusal !== undefined) return stopped([catalogPinRefusal]);
      if (
        admitted === undefined ||
        !sameRuntimeAuthority(request.corpus, input.native, catalogContract) ||
        !exactAdmittedCorpus(facts, admitted)
      ) {
        return stopped([
          diagnostic(undefined, "cold style runtime authority does not match its pinned tools"),
        ]);
      }
      const resolved = resolveCssGraph({
        sources: facts.sources,
        bytes: facts.bytes,
        edges: facts.edges,
        packageCssExports: facts.packageCssExports,
        candidateDiscovery: request.corpus.candidateDiscovery,
      });
      if (!resolved.ok) return stopped(resolved.diagnostics);
      const rewritten = rewriteFrozenAssets({
        compileInputId: request.compileInput.compileInputId,
        stylesheets: resolved.value.files.map((file) => ({
          logicalPath: file.logicalPath,
          css: file.text,
        })),
        assets: facts.frozenAssets,
      });
      if (!rewritten.ok) return stopped(rewritten.diagnostics, { assetRewritePasses: 1 });
      const routePrefix = `/__karst/style/${request.compileInput.compileInputId}/`;
      if (rewritten.assets.some((asset) => !asset.route.startsWith(routePrefix))) {
        return stopped(
          [diagnostic(undefined, "emitted asset route disagrees with final compile input")],
          { assetRewritePasses: 1 },
        );
      }
      if (signal.aborted) return stopped([diagnostic(undefined, "style compilation cancelled")]);
      if (loadCssTransformProvider !== undefined) {
        try {
          await ensureCssTransformProvider(loadCssTransformProvider);
        } catch (error) {
          return stopped([diagnostic(error, "selected CSS transform failed to initialize")]);
        }
        if (signal.aborted) return stopped([diagnostic(undefined, "style compilation cancelled")]);
      }
      const transformedCss = Object.freeze(
        Object.fromEntries(rewritten.stylesheets.map((file) => [file.logicalPath, file.css])),
      );
      let compiler;
      // A basis frontier's stylesheets carry the routes of the compile input it was built for.
      let compilerRouteInputId = request.compileInput.compileInputId;
      if (request.basisFrontier !== undefined) {
        const basis = resources.get(request.basisFrontier);
        resources.delete(request.basisFrontier);
        prospective.delete(request.basisFrontier);
        if (basis === undefined)
          return stopped([diagnostic(undefined, "accepted compiler frontier is missing")]);
        compiler = basis.compiler;
        compilerRouteInputId = basis.compilerRouteInputId;
      } else {
        try {
          compiler = await newCompiler(
            resolved.value,
            transformedCss,
            request.corpus.catalogActive,
            request.corpus.catalogCss ?? "prebuilt",
            catalogContract,
          );
        } catch (error) {
          return stopped([diagnostic(error, "pinned Tailwind compiler construction failed")], {
            assetRewritePasses: 1,
          });
        }
      }
      if (signal.aborted) {
        return stopped([diagnostic(undefined, "style compilation cancelled")], {
          assetRewritePasses: 1,
        });
      }
      let css: string;
      // A restored revision's candidates build first, so additions that leave its Tailwind output
      // and rule keys unchanged reuse its artifact, as `compileWarm` does with a live frontier.
      const restored =
        request.purpose === "recovery" &&
        request.accepted !== undefined &&
        request.basisFrontier === undefined &&
        sameAcceptedBasis(request.accepted, request)
          ? request.accepted
          : undefined;
      const restoredCandidates = new Set(restored?.accumulator.candidates);
      const submittedSet = new Set(request.submittedCandidates);
      const buildsBasis =
        restored !== undefined && [...restoredCandidates].every((name) => submittedSet.has(name));
      let basisOutput: { readonly css: string; readonly keyCount: number } | undefined;
      let tailwindBuilds = 0;
      try {
        let remaining = buildCandidates;
        if (buildsBasis) {
          tailwindBuilds += 1;
          const basisCss = measuredTailwindBuild(
            compiler,
            buildCandidates.filter((name) => restoredCandidates.has(name)),
            restored!.compileInput.compileInputId,
            "accepted-rebuild",
          );
          basisOutput = { css: basisCss, keyCount: compiler.keys().size };
          remaining = buildCandidates.filter((name) => !restoredCandidates.has(name));
        }
        // A compiler with output and nothing left to submit (prebuilt catalog-only additions) runs no Tailwind build.
        if (remaining.length > 0 || compiler.lastCss() === undefined) tailwindBuilds += 1;
        css = measuredTailwindBuild(
          compiler,
          remaining,
          request.compileInput.compileInputId,
          request.purpose,
        );
      } catch (error) {
        return stopped([diagnostic(error, "pinned Tailwind build failed")], {
          tailwindBuilds,
          tailwindCandidatesSubmitted: submitted,
          assetRewritePasses: 1,
        });
      }
      const completed = acceptedOrCompletedOutput(basisOutput, restored, {
        css: rebindCompiledStyleRoutes(
          css,
          compilerRouteInputId,
          request.compileInput.compileInputId,
        ),
        compileInput: request.compileInput,
        corpus: request.corpus,
        resolved: resolved.value,
        rewrittenAssets: rewritten.assets,
        native: input.native,
        cssTransformProvider,
        keys: compiler.keys(),
        warnings: compiler.warnings,
        catalogContract,
      });
      if (!completed.ok) {
        return stopped(completed.diagnostics, {
          tailwindBuilds,
          tailwindCandidatesSubmitted: submitted,
          lightningPasses: completed.lightningPasses,
          assetRewritePasses: 1,
          finalStyleInspections: completed.finalStyleInspections,
        });
      }
      const lightningPasses = completed.reused ? 0 : 2;
      const finalStyleInspections = completed.reused ? 0 : 1;
      const { artifact, safetyCertificate } = completed;
      const frontier = Object.freeze({ kind: "cold-style-compiler-frontier" as const });
      resources.set(frontier, {
        compiler,
        compilerRouteInputId,
        corpusGraphId: request.corpus.selectedCssGraphId,
        authorityId: request.compileInput.toolchainAuthorityId,
        accumulatorId: request.accumulator.accumulatorId,
        compileInputId: request.compileInput.compileInputId,
        artifactId: artifact.artifactId,
      });
      prospective.add(frontier);
      return {
        ok: true,
        artifact,
        safetyCertificate,
        warnings: compiler.warnings,
        frontier,
        work: {
          tailwindBuilds,
          tailwindCandidatesSubmitted: submitted,
          tailwindCompilerRebuilds: rebuild ? 1 : 0,
          lightningPasses,
          assetRewritePasses: 1,
          finalStyleInspections,
        },
      };
    },

    async compileWarm(request, signal): Promise<WarmStyleCompileAttempt> {
      let tailwindBuilds = 0;
      let tailwindCandidatesSubmitted = 0;
      let tailwindCompilerRebuilds = 0;
      let lightningPasses = 0;
      let assetRewritePasses = 0;
      let finalStyleInspections = 0;
      let compilerMutationLocks = 0;
      let reconstructions = 0;
      const stopped = (reason: unknown): WarmStyleCompileAttempt => ({
        ok: false,
        diagnostics: [diagnostic(reason)],
        work: {
          tailwindBuilds,
          tailwindCandidatesSubmitted,
          tailwindCompilerRebuilds,
          lightningPasses,
          assetRewritePasses,
          finalStyleInspections,
        },
        warmWork: { compilerMutationLocks, acceptedFrontierReconstructions: reconstructions },
      });
      const facts = request.corpus.providerInput;
      if (catalogPinRefusal !== undefined) return stopped(catalogPinRefusal);
      if (
        admitted === undefined ||
        !sameRuntimeAuthority(request.corpus, input.native, catalogContract) ||
        facts.admittedAuthorityId !== admitted.authorityId ||
        !sameAcceptedBasis(request.accepted, request)
      )
        return stopped("warm compiler authority does not match accepted state");
      const resolved = resolveCssGraph({
        sources: facts.sources,
        bytes: facts.bytes,
        edges: facts.edges,
        packageCssExports: facts.packageCssExports,
        candidateDiscovery: request.corpus.candidateDiscovery,
      });
      if (!resolved.ok) return stopped(resolved.diagnostics[0]);
      assetRewritePasses += 1;
      const prospectiveRewrite = rewriteFrozenAssets({
        compileInputId: request.compileInput.compileInputId,
        stylesheets: resolved.value.files.map((file) => ({
          logicalPath: file.logicalPath,
          css: file.text,
        })),
        assets: facts.frozenAssets,
      });
      if (!prospectiveRewrite.ok) return stopped(prospectiveRewrite.diagnostics[0]);

      if (signal.aborted) return stopped("style compilation cancelled");
      if (loadCssTransformProvider !== undefined) {
        try {
          await ensureCssTransformProvider(loadCssTransformProvider);
        } catch (error) {
          return stopped(error);
        }
        if (signal.aborted) return stopped("style compilation cancelled");
      }
      const additions = [...new Set(request.submittedCandidates)]
        .filter(
          (name) =>
            !request.corpus.catalogActive ||
            (request.corpus.catalogCss ?? "prebuilt") === "compiled" ||
            !catalogContract.candidates.includes(name),
        )
        .sort(canonicalBytewiseCompare);
      let compiler: Awaited<ReturnType<typeof newCompiler>> | undefined;
      let css: string | undefined;
      let compilerRouteInputId: `sci2_b3:${string}` | undefined;
      let takenFrom: TakenAcceptedCompiler | undefined;
      // The accepted artifact's Tailwind output and rule-key count, read before the additions build.
      let basisOutput: { readonly css: string | undefined; readonly keyCount: number } | undefined;
      compilerMutationLocks += 1;
      try {
        const consumed = await withMutationLock(async () => {
          const basis = accepted.get(request.accepted.acceptedRevisionId);
          if (
            basis?.kind === "accepted-compiler-reconstruction-marker" &&
            (basis.accumulatorId !== request.accepted.accumulator.accumulatorId ||
              basis.compileInputId !== request.accepted.compileInput.compileInputId ||
              basis.artifactId !== request.accepted.artifact.artifactId)
          )
            throw new TypeError(
              "accepted compiler reconstruction marker disagrees with durable material",
            );
          const resource =
            basis?.kind === "cold-style-compiler-frontier" ? resources.get(basis) : undefined;
          if (
            basis?.kind === "cold-style-compiler-frontier" &&
            resource !== undefined &&
            resource.corpusGraphId === request.corpus.selectedCssGraphId &&
            resource.authorityId === request.compileInput.toolchainAuthorityId &&
            resource.accumulatorId === request.accepted.accumulator.accumulatorId &&
            resource.compileInputId === request.accepted.compileInput.compileInputId &&
            resource.artifactId === request.accepted.artifact.artifactId
          ) {
            accepted.delete(request.accepted.acceptedRevisionId);
            resources.delete(basis);
            acceptedGeneration += 1;
            const taken: TakenAcceptedCompiler = {
              acceptedRevisionId: request.accepted.acceptedRevisionId,
              basis,
              resource,
              compilerRevision: resource.compiler.revision(),
              acceptedGeneration,
            };
            if (additions.length > 0) tailwindBuilds += 1;
            tailwindCandidatesSubmitted += additions.length;
            basisOutput = {
              css: resource.compiler.lastCss(),
              keyCount: resource.compiler.keys().size,
            };
            return {
              compiler: resource.compiler,
              css:
                additions.length === 0
                  ? resource.compiler.lastCss()!
                  : measuredTailwindBuild(
                      resource.compiler,
                      additions,
                      request.compileInput.compileInputId,
                      request.purpose,
                    ),
              compilerRouteInputId: resource.compilerRouteInputId,
              taken,
            };
          }
          if (basis?.kind === "cold-style-compiler-frontier") resources.delete(basis);
          accepted.delete(request.accepted.acceptedRevisionId);
          acceptedGeneration += 1;
          return undefined;
        });
        if (consumed !== undefined)
          ({ compiler, css, compilerRouteInputId, taken: takenFrom } = consumed);
      } catch (error) {
        return stopped(error);
      }

      if (compiler === undefined || css === undefined) {
        reconstructions = 1;
        workCount("style-engine.accepted-frontier-reconstructions");
        assetRewritePasses += 1;
        const acceptedRewrite = rewriteFrozenAssets({
          compileInputId: request.accepted.compileInput.compileInputId,
          stylesheets: resolved.value.files.map((file) => ({
            logicalPath: file.logicalPath,
            css: file.text,
          })),
          assets: facts.frozenAssets,
        });
        if (!acceptedRewrite.ok) return stopped(acceptedRewrite.diagnostics[0]);
        const acceptedTransformedCss = Object.freeze(
          Object.fromEntries(
            acceptedRewrite.stylesheets.map((file) => [file.logicalPath, file.css]),
          ),
        );
        const replayCandidates = [...new Set(request.accepted.accumulator.candidates)]
          .filter(
            (name) =>
              !request.corpus.catalogActive ||
              (request.corpus.catalogCss ?? "prebuilt") === "compiled" ||
              !catalogContract.candidates.includes(name),
          )
          .sort(canonicalBytewiseCompare);
        let acceptedCss: string;
        compilerMutationLocks += 1;
        tailwindCompilerRebuilds += 1;
        try {
          ({ compiler, css: acceptedCss } = await withMutationLock(async () => {
            const rebuilt = await newCompiler(
              resolved.value,
              acceptedTransformedCss,
              request.corpus.catalogActive,
              request.corpus.catalogCss ?? "prebuilt",
              catalogContract,
            );
            tailwindBuilds += 1;
            tailwindCandidatesSubmitted += replayCandidates.length;
            return {
              compiler: rebuilt,
              css: measuredTailwindBuild(
                rebuilt,
                replayCandidates,
                request.accepted.compileInput.compileInputId,
                "accepted-rebuild",
              ),
            };
          }));
          compilerRouteInputId = request.accepted.compileInput.compileInputId;
        } catch (error) {
          return stopped(error);
        }
        const verified = completeStyleOutput({
          css: acceptedCss,
          compileInput: request.accepted.compileInput,
          corpus: request.corpus,
          resolved: resolved.value,
          rewrittenAssets: acceptedRewrite.assets,
          native: input.native,
          cssTransformProvider,
          keys: compiler!.keys(),
          warnings: compiler!.warnings,
          catalogContract,
        });
        if (!verified.ok) {
          lightningPasses += verified.lightningPasses;
          finalStyleInspections += verified.finalStyleInspections;
          return stopped(verified.diagnostics[0]);
        }
        lightningPasses += 2;
        finalStyleInspections += 1;
        try {
          if (
            !sameBytes(
              encodeFinalStyleArtifactV1(verified.artifact),
              encodeFinalStyleArtifactV1(request.accepted.artifact),
            ) ||
            !sameBytes(
              encodeFinalStyleSafetyCertificateV1(verified.safetyCertificate),
              encodeFinalStyleSafetyCertificateV1(request.accepted.safetyCertificate),
            )
          )
            return stopped(
              "accepted compiler frontier reconstruction disagrees with durable output",
            );
        } catch (error) {
          return stopped(error);
        }
        basisOutput = { css: acceptedCss, keyCount: compiler!.keys().size };
        compilerMutationLocks += 1;
        try {
          css = await withMutationLock(async () => {
            if (additions.length > 0) tailwindBuilds += 1;
            tailwindCandidatesSubmitted += additions.length;
            return additions.length === 0
              ? compiler!.lastCss()!
              : measuredTailwindBuild(
                  compiler!,
                  additions,
                  request.compileInput.compileInputId,
                  request.purpose,
                );
          });
        } catch (error) {
          return stopped(error);
        }
      }

      try {
        await input.warmOutputBarrier?.(request.accepted.acceptedRevisionId);
      } catch (error) {
        return stopped(error);
      }
      if (signal.aborted) return stopped("style compilation cancelled");
      const completed = acceptedOrCompletedOutput(basisOutput, request.accepted, {
        css: rebindCompiledStyleRoutes(
          css,
          compilerRouteInputId ?? request.accepted.compileInput.compileInputId,
          request.compileInput.compileInputId,
        ),
        compileInput: request.compileInput,
        corpus: request.corpus,
        resolved: resolved.value,
        rewrittenAssets: prospectiveRewrite.assets,
        native: input.native,
        cssTransformProvider,
        keys: compiler.keys(),
        warnings: compiler.warnings,
        catalogContract,
      });
      if (!completed.ok) {
        lightningPasses += completed.lightningPasses;
        finalStyleInspections += completed.finalStyleInspections;
        return stopped(completed.diagnostics[0]);
      }
      if (!completed.reused) {
        lightningPasses += 2;
        finalStyleInspections += 1;
      }
      const frontier = Object.freeze({ kind: "cold-style-compiler-frontier" as const });
      resources.set(frontier, {
        compiler,
        compilerRouteInputId: compilerRouteInputId ?? request.compileInput.compileInputId,
        corpusGraphId: request.corpus.selectedCssGraphId,
        authorityId: request.compileInput.toolchainAuthorityId,
        accumulatorId: request.accumulator.accumulatorId,
        compileInputId: request.compileInput.compileInputId,
        artifactId: completed.artifact.artifactId,
        ...(takenFrom === undefined ? {} : { takenFrom }),
      });
      prospective.add(frontier);
      return {
        ok: true,
        artifact: completed.artifact,
        safetyCertificate: completed.safetyCertificate,
        warnings: compiler.warnings,
        frontier,
        work: {
          tailwindBuilds,
          tailwindCandidatesSubmitted,
          tailwindCompilerRebuilds,
          lightningPasses,
          assetRewritePasses,
          finalStyleInspections,
        },
        warmWork: { compilerMutationLocks, acceptedFrontierReconstructions: reconstructions },
      };
    },

    discardFrontier(frontier) {
      const resource = resources.get(frontier);
      resources.delete(frontier);
      const wasProspective = prospective.delete(frontier);
      for (const [key, value] of accepted)
        if (value === frontier) {
          accepted.delete(key);
          acceptedGeneration += 1;
        }
      // A prospective frontier that took the accepted compiler and left it unchanged hands it back:
      // the accepted revision keeps its compiler as if this candidate had never been prepared.
      const taken = resource?.takenFrom;
      if (
        wasProspective &&
        taken !== undefined &&
        taken.acceptedGeneration === acceptedGeneration &&
        taken.compilerRevision === taken.resource.compiler.revision() &&
        !accepted.has(taken.acceptedRevisionId)
      ) {
        resources.set(taken.basis, taken.resource);
        accepted.set(taken.acceptedRevisionId, taken.basis);
        acceptedGeneration += 1;
      }
    },

    discardAcceptedFrontier(acceptedRevisionId) {
      const frontier = accepted.get(acceptedRevisionId);
      accepted.delete(acceptedRevisionId);
      // Unconditional: a release while a candidate holds this revision's compiler has no entry to
      // delete, yet must stop that candidate's discard from handing the compiler back.
      acceptedGeneration += 1;
      if (frontier?.kind === "cold-style-compiler-frontier") resources.delete(frontier);
    },

    promoteFrontier(frontier, acceptedRevisionId) {
      const resource = resources.get(frontier);
      if (resource === undefined || !prospective.delete(frontier)) {
        throw new TypeError("unknown prospective compiler frontier");
      }
      if (resource.takenFrom !== undefined) {
        const { takenFrom: _forgotten, ...kept } = resource;
        resources.set(frontier, kept);
      }
      accepted.set(acceptedRevisionId, frontier);
      acceptedGeneration += 1;
    },

    rekeyAcceptedFrontier(fromAcceptedRevisionId, toAcceptedRevisionId, material) {
      const frontier = accepted.get(fromAcceptedRevisionId);
      const resource =
        frontier?.kind === "cold-style-compiler-frontier" ? resources.get(frontier) : undefined;
      if (accepted.has(toAcceptedRevisionId))
        throw new TypeError("accepted compiler frontier cannot be rekeyed exactly");
      if (
        frontier?.kind === "cold-style-compiler-frontier" &&
        (resource === undefined ||
          resource.accumulatorId !== material.accumulator.accumulatorId ||
          resource.compileInputId !== material.compileInput.compileInputId ||
          resource.artifactId !== material.artifact.artifactId)
      )
        throw new TypeError("accepted compiler frontier cannot be rekeyed exactly");
      if (
        frontier?.kind === "accepted-compiler-reconstruction-marker" &&
        (frontier.accumulatorId !== material.accumulator.accumulatorId ||
          frontier.compileInputId !== material.compileInput.compileInputId ||
          frontier.artifactId !== material.artifact.artifactId)
      )
        throw new TypeError("accepted compiler frontier cannot be rekeyed exactly");
      accepted.delete(fromAcceptedRevisionId);
      acceptedGeneration += 1;
      accepted.set(
        toAcceptedRevisionId,
        frontier ??
          Object.freeze({
            kind: "accepted-compiler-reconstruction-marker",
            accumulatorId: material.accumulator.accumulatorId,
            compileInputId: material.compileInput.compileInputId,
            artifactId: material.artifact.artifactId,
          }),
      );
    },

    acceptedFrontierCount: () => accepted.size,
    prospectiveFrontierCount: () => prospective.size,
  };
  return Object.freeze(runtime);
}
