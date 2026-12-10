/** Style compile-input, artifact, candidate and evidence identity. */
import { hashCanonicalId } from "@karst/crypto";
import { PROJECT_ASSET_LIMITS_V2 } from "@karst/nf-transform/project-asset-roster";
import {
  asCandidateDiscoveryMode,
  asProjectCandidateSetId,
  canonicalBytewiseCompare,
  isExactContentId,
  isIdentityArray,
  isIdentityRecord,
  isNonemptyPrimitiveString,
  isNonNegativeSafeInteger,
  isPortableLogicalPath,
  isPrimitiveString,
  type CandidateDiscoveryMode,
  type ProjectCandidateSetId,
  type StyleDependencyGraphId,
} from "@karst/nf-transform/style-dependency";

const utf8 = new TextEncoder();

const CANDIDATE_SET_DOMAIN = "project-candidate-set-v1";
const COMPILE_INPUT_DOMAIN = "style-compile-input-v1";
const ARTIFACT_DOMAIN = "style-artifact-v1";
const EVIDENCE_DOMAIN = "style-evidence-v1";

declare const styleCompileInputIdBrand: unique symbol;
declare const styleArtifactIdBrand: unique symbol;
declare const styleEvidenceIdBrand: unique symbol;

export type StyleCompileInputId = `b3:${string}` & {
  readonly [styleCompileInputIdBrand]: true;
};
export type StyleArtifactId = `b3:${string}` & {
  readonly [styleArtifactIdBrand]: true;
};
export type StyleEvidenceId = `b3:${string}` & {
  readonly [styleEvidenceIdBrand]: true;
};

export interface SelectedNativeBindingIdentity {
  readonly role: "oxide" | "lightningcss";
  readonly wrapper: {
    readonly name: string;
    readonly version: string;
    readonly integrity: string;
  };
  readonly binding: {
    readonly name: string;
    readonly version: string;
    readonly integrity: string;
  };
  readonly policyVersion: "style-native-selection-v2";
}

export type StyleCompileIdentityPhase = "compile-input" | "artifact" | "evidence";

export type StyleCompileIdentityReason =
  | "duplicate-logical-path"
  | "invalid-native-role"
  | "invalid-native-wrapper"
  | "invalid-asset-byte-length"
  | "invalid-asset-logical-path"
  | "invalid-asset-content-id"
  | "invalid-evidence-span-start"
  | "invalid-evidence-span-end"
  | "invalid-evidence-span-range"
  | "invalid-oxide-utf16-offset"
  | "invalid-structure"
  | "invalid-text"
  | "invalid-logical-path"
  | "invalid-content-id"
  | "invalid-byte-length";

export type StyleCompileIdentityField =
  | "input"
  | "candidates"
  | "logicalRoot"
  | "graphId"
  | "sourceMatchSet"
  | "candidateSetId"
  | "assets"
  | "assets.logicalPath"
  | "assets.contentId"
  | "assets.byteLength"
  | "assets.mimeType"
  | "catalogAuthorityId"
  | "catalogCss"
  | "toolchain"
  | "toolchain.tailwindVersion"
  | "toolchain.tailwindIntegrity"
  | "toolchain.oxideVersion"
  | "toolchain.lightningcssVersion"
  | "safetyPolicyId"
  | "resolverPolicyId"
  | "optimizerPreset"
  | "selectedNative"
  | "selectedNative.oxide"
  | "selectedNative.lightningcss"
  | "selectedNative.oxide.wrapper"
  | "selectedNative.lightningcss.wrapper"
  | "selectedNative.oxide.binding"
  | "selectedNative.lightningcss.binding"
  | "selectedNative.policyVersion"
  | "css"
  | "urlRewritePolicy"
  | "urlRewritePolicy.version"
  | "paths"
  | "spans"
  | "spans.path"
  | "spans.start"
  | "spans.end"
  | "oxideSites"
  | "oxideSites.logicalPath"
  | "oxideSites.candidate"
  | "oxideSites.utf16Offset"
  | "nfSites"
  | "nfSites.candidate"
  | "nfSites.occurrencePath"
  | "nfSites.modulePath"
  | "importChains"
  | "importChains.entry"
  | "sourceMaps"
  | "compileInputId"
  | "contentId";

export class StyleCompileIdentityError extends Error {
  readonly code = "KST_STYLE_TRANSFER_INVARIANT_BROKEN" as const;
  readonly fault = "system" as const;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly component: "identity";
      readonly phase: StyleCompileIdentityPhase;
    };
  };

  constructor(
    readonly reason: StyleCompileIdentityReason,
    phase: StyleCompileIdentityPhase,
    readonly field?: StyleCompileIdentityField,
  ) {
    super(`KST_STYLE_TRANSFER_INVARIANT_BROKEN: ${reason}`);
    this.name = "StyleCompileIdentityError";
    this.repair = {
      id: "report-system-fault",
      params: { component: "identity", phase },
    };
  }
}

function refuseIdentity(
  reason: StyleCompileIdentityReason,
  phase: StyleCompileIdentityPhase,
  field?: StyleCompileIdentityField,
): never {
  throw new StyleCompileIdentityError(reason, phase, field);
}

export interface StyleCompileNativeIdentity {
  readonly oxide: SelectedNativeBindingIdentity;
  readonly lightningcss: SelectedNativeBindingIdentity;
  readonly policyVersion: "style-native-selection-v2";
}

export interface StyleCompileAssetInput {
  readonly logicalPath: string;
  readonly contentId: string;
  readonly byteLength: number;
  readonly mimeType: string;
}

export interface StyleCompileIdentityInput {
  readonly logicalRoot: string;
  readonly graphId: StyleDependencyGraphId;
  readonly candidateDiscovery: CandidateDiscoveryMode;
  readonly sourceMatchSet: readonly string[];
  readonly candidateSetId: ProjectCandidateSetId;
  readonly assets: readonly StyleCompileAssetInput[];
  readonly catalogAuthorityId: string;
  readonly catalogCss?: "prebuilt" | "compiled";
  readonly toolchain: {
    readonly tailwindVersion: string;
    readonly tailwindIntegrity: string;
    readonly oxideVersion: string;
    readonly lightningcssVersion: string;
  };
  readonly safetyPolicyId: string;
  readonly resolverPolicyId: string;
  readonly optimizerPreset: string;
  readonly selectedNative: StyleCompileNativeIdentity;
}

export interface StyleArtifactAssetInput {
  readonly logicalPath: string;
  readonly contentId: string;
  readonly byteLength: number;
  readonly mimeType: string;
}

export interface StyleArtifactIdentityInput {
  readonly css: string;
  readonly assets: readonly StyleArtifactAssetInput[];
  readonly urlRewritePolicy: { readonly version: string };
}

export interface StyleEvidenceSpan {
  readonly path: string;
  readonly start: number;
  readonly end: number;
}

export interface StyleEvidenceOxideSite {
  readonly logicalPath: string;
  readonly candidate: string;
  readonly utf16Offset: number;
}

export interface StyleEvidenceNfSite {
  readonly candidate: string;
  readonly occurrencePath: string;
  readonly modulePath: string;
}

export interface StyleEvidenceIdentityInput {
  readonly paths: readonly string[];
  readonly spans: readonly StyleEvidenceSpan[];
  readonly oxideSites: readonly StyleEvidenceOxideSite[];
  readonly nfSites: readonly StyleEvidenceNfSite[];
  readonly importChains: readonly (readonly string[])[];
  readonly sourceMaps: readonly string[];
}

export interface StyleGraphLimits {
  readonly fileCount: number;
  readonly graphDepth: number;
  readonly totalBytes: number;
  readonly globMatches: number;
  readonly candidateCount: number;
  readonly candidateBytes: number;
  readonly assetCount: number;
  readonly assetBytes: number;
  readonly outputBytes: number;
}

export const STYLE_GRAPH_LIMITS: StyleGraphLimits = Object.freeze({
  fileCount: 4_096,
  graphDepth: 128,
  totalBytes: 32_000_000,
  globMatches: 16_384,
  candidateCount: 50_000,
  candidateBytes: 1_000,
  assetCount: PROJECT_ASSET_LIMITS_V2.count,
  assetBytes: PROJECT_ASSET_LIMITS_V2.bytes,
  outputBytes: 32_000_000,
});

export type StyleGraphLimitNumber =
  | number
  | "NaN"
  | "Infinity"
  | "-Infinity"
  | "missing"
  | "undefined"
  | "non-number"
  | "unsafe-integer";

export interface StyleGraphLimitDiagnostic {
  readonly code: "KST_STYLE_GRAPH_TOO_LARGE";
  readonly fault: "user";
  readonly repair: {
    readonly id: "reduce-style-graph";
    readonly params: {
      readonly axis: keyof StyleGraphLimits;
      readonly limit: StyleGraphLimitNumber;
      readonly actual: StyleGraphLimitNumber;
    };
  };
}

export type StyleGraphEnvelopeResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly diagnostic: StyleGraphLimitDiagnostic };

function uvarint(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`uvarint: ${value}`);
  const out: number[] = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) byte |= 0x80;
    out.push(byte);
  } while (remaining > 0);
  return Uint8Array.from(out);
}

function framedText(value: string): readonly Uint8Array[] {
  const bytes = utf8.encode(value);
  return [uvarint(bytes.length), bytes];
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function digest(parts: readonly Uint8Array[]): `b3:${string}` {
  return hashCanonicalId("b3:", join(parts)) as `b3:${string}`;
}

function sortedDistinct(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(canonicalBytewiseCompare);
}

function compareStringList(left: readonly string[], right: readonly string[]): number {
  const n = Math.min(left.length, right.length);
  for (let i = 0; i < n; i += 1) {
    const delta = canonicalBytewiseCompare(left[i]!, right[i]!);
    if (delta !== 0) return delta;
  }
  return left.length - right.length;
}

function requireRecord(
  value: unknown,
  phase: StyleCompileIdentityPhase,
  field: StyleCompileIdentityField,
): asserts value is Record<string, unknown> {
  if (!isIdentityRecord(value)) refuseIdentity("invalid-structure", phase, field);
}

function requireArray(
  value: unknown,
  phase: StyleCompileIdentityPhase,
  field: StyleCompileIdentityField,
): asserts value is readonly unknown[] {
  if (!isIdentityArray(value)) refuseIdentity("invalid-structure", phase, field);
}

function requireNonemptyText(
  value: unknown,
  phase: StyleCompileIdentityPhase,
  field: StyleCompileIdentityField,
): asserts value is string {
  if (!isNonemptyPrimitiveString(value)) refuseIdentity("invalid-text", phase, field);
}

function requirePortablePath(
  value: unknown,
  phase: StyleCompileIdentityPhase,
  field: StyleCompileIdentityField,
): asserts value is string {
  if (!isPrimitiveString(value)) refuseIdentity("invalid-text", phase, field);
  if (!isPortableLogicalPath(value)) refuseIdentity("invalid-logical-path", phase, field);
}

function requireContentId(
  value: unknown,
  phase: StyleCompileIdentityPhase,
  field: StyleCompileIdentityField,
): asserts value is string {
  if (!isExactContentId(value)) refuseIdentity("invalid-content-id", phase, field);
}

function requirePortablePathList(
  values: unknown,
  phase: StyleCompileIdentityPhase,
  field: StyleCompileIdentityField,
): readonly string[] {
  requireArray(values, phase, field);
  const paths: string[] = [];
  for (const value of values) {
    requirePortablePath(value, phase, field);
    paths.push(value);
  }
  return paths;
}

function sortedUniqueAssets<
  T extends {
    readonly logicalPath: string;
    readonly contentId: string;
    readonly byteLength: number;
    readonly mimeType: string;
  },
>(assets: unknown, phase: "compile-input" | "artifact"): readonly T[] {
  requireArray(assets, phase, "assets");
  const admitted: T[] = [];
  for (const asset of assets) {
    requireRecord(asset, phase, "assets");
    if (!isPrimitiveString(asset.logicalPath) || !isPortableLogicalPath(asset.logicalPath)) {
      refuseIdentity("invalid-asset-logical-path", phase, "assets.logicalPath");
    }
    if (!isExactContentId(asset.contentId)) {
      refuseIdentity("invalid-asset-content-id", phase, "assets.contentId");
    }
    if (!isNonNegativeSafeInteger(asset.byteLength)) {
      refuseIdentity("invalid-asset-byte-length", phase, "assets.byteLength");
    }
    if (!isNonemptyPrimitiveString(asset.mimeType)) {
      refuseIdentity("invalid-text", phase, "assets.mimeType");
    }
    admitted.push(asset as T);
  }
  const sorted = [...admitted].sort((left, right) =>
    canonicalBytewiseCompare(left.logicalPath, right.logicalPath),
  );
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index]!.logicalPath === sorted[index - 1]!.logicalPath) {
      refuseIdentity("duplicate-logical-path", phase, "assets");
    }
  }
  return sorted;
}

function nativeParts(binding: unknown, expectedRole: "oxide" | "lightningcss"): Uint8Array[] {
  const nativeField =
    expectedRole === "oxide" ? "selectedNative.oxide" : "selectedNative.lightningcss";
  const wrapperField =
    expectedRole === "oxide"
      ? "selectedNative.oxide.wrapper"
      : "selectedNative.lightningcss.wrapper";
  const bindingField =
    expectedRole === "oxide"
      ? "selectedNative.oxide.binding"
      : "selectedNative.lightningcss.binding";
  requireRecord(binding, "compile-input", nativeField);
  if (binding.role !== "oxide" && binding.role !== "lightningcss") {
    refuseIdentity("invalid-native-role", "compile-input", nativeField);
  }
  if (binding.role !== expectedRole) {
    refuseIdentity("invalid-native-role", "compile-input", nativeField);
  }
  if (!isIdentityRecord(binding.wrapper)) {
    refuseIdentity("invalid-native-wrapper", "compile-input", wrapperField);
  }
  if (!isIdentityRecord(binding.binding)) {
    refuseIdentity("invalid-native-wrapper", "compile-input", bindingField);
  }
  if (
    !isNonemptyPrimitiveString(binding.wrapper.name) ||
    !isNonemptyPrimitiveString(binding.wrapper.version) ||
    !isNonemptyPrimitiveString(binding.wrapper.integrity) ||
    !isNonemptyPrimitiveString(binding.binding.name) ||
    !isNonemptyPrimitiveString(binding.binding.version) ||
    !isNonemptyPrimitiveString(binding.binding.integrity) ||
    binding.policyVersion !== "style-native-selection-v2"
  ) {
    refuseIdentity("invalid-native-wrapper", "compile-input", nativeField);
  }
  return [
    ...framedText(binding.role),
    ...framedText(binding.wrapper.name),
    ...framedText(binding.wrapper.version),
    ...framedText(binding.wrapper.integrity),
    ...framedText(binding.binding.name),
    ...framedText(binding.binding.version),
    ...framedText(binding.binding.integrity),
    ...framedText(binding.policyVersion),
  ];
}

export function projectCandidateSetIdOf(candidates: readonly string[]): ProjectCandidateSetId {
  requireArray(candidates, "compile-input", "candidates");
  const tokens: string[] = [];
  for (const token of candidates) {
    requireNonemptyText(token, "compile-input", "candidates");
    tokens.push(token);
  }
  const exact = sortedDistinct(tokens);
  return asProjectCandidateSetId(
    digest([
      ...framedText(CANDIDATE_SET_DOMAIN),
      uvarint(exact.length),
      ...exact.flatMap((token) => framedText(token)),
    ]),
  );
}

function compileInputParts(input: StyleCompileIdentityInput): readonly Uint8Array[] {
  requireRecord(input, "compile-input", "input");
  requirePortablePath(input.logicalRoot, "compile-input", "logicalRoot");
  requireContentId(input.graphId, "compile-input", "graphId");
  const mode = asCandidateDiscoveryMode(input.candidateDiscovery);
  const matches = sortedDistinct(
    requirePortablePathList(input.sourceMatchSet, "compile-input", "sourceMatchSet"),
  );
  requireContentId(input.candidateSetId, "compile-input", "candidateSetId");
  const assets = sortedUniqueAssets(input.assets, "compile-input");
  if (
    input.catalogCss !== undefined &&
    input.catalogCss !== "prebuilt" &&
    input.catalogCss !== "compiled"
  )
    refuseIdentity("invalid-text", "compile-input", "catalogCss");
  requireNonemptyText(input.catalogAuthorityId, "compile-input", "catalogAuthorityId");
  requireRecord(input.toolchain, "compile-input", "toolchain");
  requireNonemptyText(
    input.toolchain.tailwindVersion,
    "compile-input",
    "toolchain.tailwindVersion",
  );
  requireNonemptyText(
    input.toolchain.tailwindIntegrity,
    "compile-input",
    "toolchain.tailwindIntegrity",
  );
  requireNonemptyText(input.toolchain.oxideVersion, "compile-input", "toolchain.oxideVersion");
  requireNonemptyText(
    input.toolchain.lightningcssVersion,
    "compile-input",
    "toolchain.lightningcssVersion",
  );
  requireNonemptyText(input.safetyPolicyId, "compile-input", "safetyPolicyId");
  requireNonemptyText(input.resolverPolicyId, "compile-input", "resolverPolicyId");
  requireNonemptyText(input.optimizerPreset, "compile-input", "optimizerPreset");
  requireRecord(input.selectedNative, "compile-input", "selectedNative");
  if (input.selectedNative.policyVersion !== "style-native-selection-v2") {
    refuseIdentity("invalid-native-wrapper", "compile-input", "selectedNative.policyVersion");
  }
  return [
    ...framedText(COMPILE_INPUT_DOMAIN),
    ...framedText(input.logicalRoot),
    ...framedText(input.graphId),
    ...framedText(mode),
    uvarint(matches.length),
    ...matches.flatMap((path) => framedText(path)),
    ...framedText(input.candidateSetId),
    uvarint(assets.length),
    ...assets.flatMap((asset) => [
      ...framedText(asset.logicalPath),
      ...framedText(asset.contentId),
      uvarint(asset.byteLength),
      ...framedText(asset.mimeType),
    ]),
    ...framedText(input.catalogAuthorityId),
    ...framedText(input.catalogCss ?? "prebuilt"),
    ...framedText(input.toolchain.tailwindVersion),
    ...framedText(input.toolchain.tailwindIntegrity),
    ...framedText(input.toolchain.oxideVersion),
    ...framedText(input.toolchain.lightningcssVersion),
    ...framedText(input.safetyPolicyId),
    ...framedText(input.resolverPolicyId),
    ...framedText(input.optimizerPreset),
    ...nativeParts(input.selectedNative.oxide, "oxide"),
    ...nativeParts(input.selectedNative.lightningcss, "lightningcss"),
    ...framedText(input.selectedNative.policyVersion),
  ];
}

function artifactParts(input: StyleArtifactIdentityInput): readonly Uint8Array[] {
  requireRecord(input, "artifact", "input");
  if (!isPrimitiveString(input.css)) {
    refuseIdentity("invalid-text", "artifact", "css");
  }
  const assets = sortedUniqueAssets(input.assets, "artifact");
  requireRecord(input.urlRewritePolicy, "artifact", "urlRewritePolicy");
  requireNonemptyText(input.urlRewritePolicy.version, "artifact", "urlRewritePolicy.version");
  return [
    ...framedText(ARTIFACT_DOMAIN),
    ...framedText(input.css),
    uvarint(assets.length),
    ...assets.flatMap((asset) => [
      ...framedText(asset.logicalPath),
      ...framedText(asset.contentId),
      uvarint(asset.byteLength),
      ...framedText(asset.mimeType),
    ]),
    ...framedText(input.urlRewritePolicy.version),
  ];
}

function evidenceParts(input: StyleEvidenceIdentityInput): readonly Uint8Array[] {
  requireRecord(input, "evidence", "input");
  const pathList = requirePortablePathList(input.paths, "evidence", "paths");
  requireArray(input.spans, "evidence", "spans");
  const admittedSpans: StyleEvidenceSpan[] = [];
  for (const span of input.spans) {
    requireRecord(span, "evidence", "spans");
    requirePortablePath(span.path, "evidence", "spans.path");
    if (!isNonNegativeSafeInteger(span.start)) {
      refuseIdentity("invalid-evidence-span-start", "evidence", "spans.start");
    }
    if (!isNonNegativeSafeInteger(span.end)) {
      refuseIdentity("invalid-evidence-span-end", "evidence", "spans.end");
    }
    if (span.end < span.start) {
      refuseIdentity("invalid-evidence-span-range", "evidence", "spans.end");
    }
    admittedSpans.push({ path: span.path, start: span.start, end: span.end });
  }
  requireArray(input.oxideSites, "evidence", "oxideSites");
  const admittedOxide: StyleEvidenceOxideSite[] = [];
  for (const site of input.oxideSites) {
    requireRecord(site, "evidence", "oxideSites");
    requirePortablePath(site.logicalPath, "evidence", "oxideSites.logicalPath");
    requireNonemptyText(site.candidate, "evidence", "oxideSites.candidate");
    if (!isNonNegativeSafeInteger(site.utf16Offset)) {
      refuseIdentity("invalid-oxide-utf16-offset", "evidence", "oxideSites.utf16Offset");
    }
    admittedOxide.push({
      logicalPath: site.logicalPath,
      candidate: site.candidate,
      utf16Offset: site.utf16Offset,
    });
  }
  requireArray(input.nfSites, "evidence", "nfSites");
  const admittedNf: StyleEvidenceNfSite[] = [];
  for (const site of input.nfSites) {
    requireRecord(site, "evidence", "nfSites");
    requireNonemptyText(site.candidate, "evidence", "nfSites.candidate");
    requireNonemptyText(site.occurrencePath, "evidence", "nfSites.occurrencePath");
    requirePortablePath(site.modulePath, "evidence", "nfSites.modulePath");
    admittedNf.push({
      candidate: site.candidate,
      occurrencePath: site.occurrencePath,
      modulePath: site.modulePath,
    });
  }
  requireArray(input.importChains, "evidence", "importChains");
  const admittedChains: string[][] = [];
  for (const chain of input.importChains) {
    if (!isIdentityArray(chain) || chain.length === 0) {
      refuseIdentity("invalid-structure", "evidence", "importChains");
    }
    const entries: string[] = [];
    for (const entry of chain) {
      requirePortablePath(entry, "evidence", "importChains.entry");
      entries.push(entry);
    }
    admittedChains.push(entries);
  }
  requireArray(input.sourceMaps, "evidence", "sourceMaps");
  const admittedMaps: string[] = [];
  for (const map of input.sourceMaps) {
    requireNonemptyText(map, "evidence", "sourceMaps");
    admittedMaps.push(map);
  }
  const paths = sortedDistinct(pathList);
  const spans = [...admittedSpans].sort(
    (left, right) =>
      canonicalBytewiseCompare(left.path, right.path) ||
      left.start - right.start ||
      left.end - right.end,
  );
  const oxide = [...admittedOxide].sort(
    (left, right) =>
      canonicalBytewiseCompare(left.logicalPath, right.logicalPath) ||
      canonicalBytewiseCompare(left.candidate, right.candidate) ||
      left.utf16Offset - right.utf16Offset,
  );
  const nf = [...admittedNf].sort(
    (left, right) =>
      canonicalBytewiseCompare(left.modulePath, right.modulePath) ||
      canonicalBytewiseCompare(left.candidate, right.candidate) ||
      canonicalBytewiseCompare(left.occurrencePath, right.occurrencePath),
  );
  const chains = [...admittedChains].sort(compareStringList);
  const maps = [...admittedMaps].sort(canonicalBytewiseCompare);
  return [
    ...framedText(EVIDENCE_DOMAIN),
    uvarint(paths.length),
    ...paths.flatMap((path) => framedText(path)),
    uvarint(spans.length),
    ...spans.flatMap((span) => [...framedText(span.path), uvarint(span.start), uvarint(span.end)]),
    uvarint(oxide.length),
    ...oxide.flatMap((site) => [
      ...framedText(site.logicalPath),
      ...framedText(site.candidate),
      uvarint(site.utf16Offset),
    ]),
    uvarint(nf.length),
    ...nf.flatMap((site) => [
      ...framedText(site.modulePath),
      ...framedText(site.candidate),
      ...framedText(site.occurrencePath),
    ]),
    uvarint(chains.length),
    ...chains.flatMap((chain) => [
      uvarint(chain.length),
      ...chain.flatMap((entry) => framedText(entry)),
    ]),
    uvarint(maps.length),
    ...maps.flatMap((map) => framedText(map)),
  ];
}

export function styleCompileInputPayload(input: StyleCompileIdentityInput): Uint8Array {
  return join(compileInputParts(input));
}

export function styleArtifactPayload(input: StyleArtifactIdentityInput): Uint8Array {
  return join(artifactParts(input));
}

export function styleEvidencePayload(input: StyleEvidenceIdentityInput): Uint8Array {
  return join(evidenceParts(input));
}

export function styleCompileInputIdOf(input: StyleCompileIdentityInput): StyleCompileInputId {
  return digest(compileInputParts(input)) as StyleCompileInputId;
}

export function styleArtifactIdOf(input: StyleArtifactIdentityInput): StyleArtifactId {
  return digest(artifactParts(input)) as StyleArtifactId;
}

export function styleEvidenceIdOf(input: StyleEvidenceIdentityInput): StyleEvidenceId {
  return digest(evidenceParts(input)) as StyleEvidenceId;
}

const GRAPH_LIMIT_AXES = [
  "fileCount",
  "graphDepth",
  "totalBytes",
  "globMatches",
  "candidateCount",
  "candidateBytes",
  "assetCount",
  "assetBytes",
  "outputBytes",
] as const satisfies readonly (keyof StyleGraphLimits)[];

function hasOwn(container: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(container, key);
}

function readOwn(
  container: object,
  key: string,
): { readonly missing: boolean; readonly value: unknown } {
  if (!hasOwn(container, key)) return { missing: true, value: undefined };
  return { missing: false, value: (container as Record<string, unknown>)[key] };
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function jsonSafeStyleGraphLimitNumber(field: {
  readonly missing: boolean;
  readonly value: unknown;
}): StyleGraphLimitNumber {
  if (field.missing) return "missing";
  if (field.value === undefined) return "undefined";
  if (typeof field.value !== "number") return "non-number";
  if (
    Number.isFinite(field.value) &&
    Number.isInteger(field.value) &&
    !Number.isSafeInteger(field.value)
  ) {
    return "unsafe-integer";
  }
  if (Number.isFinite(field.value)) return field.value;
  if (Number.isNaN(field.value)) return "NaN";
  return field.value > 0 ? "Infinity" : "-Infinity";
}

function styleGraphLimitDiagnostic(
  axis: keyof StyleGraphLimits,
  actualField: { readonly missing: boolean; readonly value: unknown },
  limitField: { readonly missing: boolean; readonly value: unknown },
): StyleGraphLimitDiagnostic {
  return {
    code: "KST_STYLE_GRAPH_TOO_LARGE",
    fault: "user",
    repair: {
      id: "reduce-style-graph",
      params: {
        axis,
        limit: jsonSafeStyleGraphLimitNumber(limitField),
        actual: jsonSafeStyleGraphLimitNumber(actualField),
      },
    },
  };
}

export function inspectStyleGraphEnvelope(
  input: StyleGraphLimits & { readonly limits?: StyleGraphLimits },
): StyleGraphEnvelopeResult {
  if (!isIdentityRecord(input)) {
    return {
      ok: false,
      diagnostic: styleGraphLimitDiagnostic(
        "fileCount",
        { missing: true, value: undefined },
        readOwn(STYLE_GRAPH_LIMITS, "fileCount"),
      ),
    };
  }
  const limitsField = readOwn(input, "limits");
  let limits: object;
  if (limitsField.missing) {
    limits = STYLE_GRAPH_LIMITS;
  } else if (!isIdentityRecord(limitsField.value)) {
    return {
      ok: false,
      diagnostic: styleGraphLimitDiagnostic(
        "fileCount",
        readOwn(input, "fileCount"),
        limitsField.value === undefined ? limitsField : { missing: false, value: null }, // present non-record is not an axis number
      ),
    };
  } else {
    limits = limitsField.value;
  }
  for (const axis of GRAPH_LIMIT_AXES) {
    const actualField = readOwn(input, axis);
    const limitField = readOwn(limits, axis);
    if (
      !isNonNegativeInteger(actualField.value) ||
      !isNonNegativeInteger(limitField.value) ||
      actualField.value > limitField.value
    ) {
      return {
        ok: false,
        diagnostic: styleGraphLimitDiagnostic(axis, actualField, limitField),
      };
    }
  }
  return { ok: true };
}
