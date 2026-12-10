/** Selected frozen CSS resolver for worker compilation. */
import { hashCanonicalId } from "@karst/crypto";
import {
  canonicalBytewiseCompare,
  isExactContentId,
  isNonNegativeSafeInteger,
  isPortableLogicalPath,
  type CandidateDiscoveryMode,
  type StyleDependencyEdge,
  type StyleDependencyKind,
  type StyleDependencySource,
  type StyleInputTrustClass,
  type StyleResolutionKind,
} from "@karst/nf-transform";

import {
  resolveTailwindStylesheet,
  TAILWIND_VIRTUAL_PATHS,
  type TailwindVirtualPath,
} from "./authority";
import { INTERNAL_CSS_ENTRY_PATH } from "./css-entry";
import type { StyleRefusalDiagnostic } from "./model";
import {
  authoredSpanForNodePath,
  parseCssGraph,
  type CssByteSpan,
  type CssGraph,
  type CssNode,
  type CssSpanMap,
} from "./css-graph";
import {
  inspectStyleGraphEnvelope,
  type StyleGraphLimits,
  type StyleGraphLimitDiagnostic,
} from "./identity";

const utf8 = new TextEncoder();

const TRUST_FOR_RESOLUTION: Readonly<Record<StyleResolutionKind, StyleInputTrustClass>> = {
  "project-relative": "open-workspace",
  package: "pinned-package",
  catalog: "catalog-owned",
};

const STYLE_DEPENDENCY_KINDS = new Set<StyleDependencyKind>(["css", "scanner-document", "asset"]);
const STYLE_RESOLUTION_KINDS = new Set<StyleResolutionKind>([
  "project-relative",
  "package",
  "catalog",
]);
const STYLE_TRUST_CLASSES = new Set<StyleInputTrustClass>([
  "open-workspace",
  "pinned-package",
  "catalog-owned",
]);

const INPUT_KEYS = new Set([
  "sources",
  "bytes",
  "edges",
  "packageCssExports",
  "limits",
  "candidateDiscovery",
]);
const SOURCE_KEYS = new Set([
  "logicalPath",
  "contentId",
  "byteLength",
  "kind",
  "trustClass",
  "resolutionKind",
  "mimeType",
]);
const EDGE_KEYS = new Set(["importer", "logicalPath", "resolutionKind"]);
const PACKAGE_CSS_EXPORT_KEYS = new Set(["specifier", "logicalPath"]);
const LIMIT_KEYS = new Set([
  "fileCount",
  "graphDepth",
  "totalBytes",
  "globMatches",
  "candidateCount",
  "candidateBytes",
  "assetCount",
  "assetBytes",
  "outputBytes",
]);

const VIRTUAL_PATHS = new Set<string>(TAILWIND_VIRTUAL_PATHS);

type ResolverErrorReason =
  | "invalid-structure"
  | "invalid-text"
  | "invalid-content-id"
  | "invalid-byte-length";

class ResolverError extends Error {
  readonly code = "KST_STYLE_TRANSFER_INVARIANT_BROKEN" as const;
  readonly fault = "system" as const;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: { readonly component: "resolver"; readonly phase: "compile-input" };
  };

  constructor(
    readonly reason: ResolverErrorReason,
    readonly field?: string,
  ) {
    super(`KST_STYLE_TRANSFER_INVARIANT_BROKEN: ${reason}`);
    this.name = "ResolverError";
    this.repair = {
      id: "report-system-fault",
      params: { component: "resolver", phase: "compile-input" },
    };
  }
}

function systemDiagnostic(error: ResolverError): ResolverSystemDiagnostic {
  return {
    code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    fault: "system",
    category: "transfer-coherence",
    message: error.message,
    primarySite: { path: INTERNAL_CSS_ENTRY_PATH },
    relatedSites: [],
    repair: error.repair,
  };
}

interface ResolverSystemDiagnostic {
  readonly code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly category: "transfer-coherence";
  readonly message: string;
  readonly primarySite: { readonly path: string };
  readonly relatedSites: readonly { readonly path: string }[];
  readonly repair: ResolverError["repair"];
}

interface ResolverSite {
  readonly path: string;
  readonly start?: number;
  readonly end?: number;
}

export interface ResolverUserDiagnostic {
  readonly code:
    | "KST_STYLE_DEPENDENCY_MISSING"
    | "KST_STYLE_IMPORT_CYCLE"
    | "KST_STYLE_PATH_ESCAPE"
    | "KST_STYLE_ROOT_ABSOLUTE_URL"
    | "KST_STYLE_REMOTE_IMPORT"
    | "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED"
    | "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED"
    | "KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED";
  readonly fault: "user";
  readonly category: "import-resolution";
  readonly message: string;
  readonly primarySite: ResolverSite;
  readonly relatedSites: readonly ResolverSite[];
  readonly repair: {
    readonly id:
      | "create-style-dependency"
      | "break-style-import-cycle"
      | "use-relative-style-path"
      | "use-relative-asset-url"
      | "remove-remote-style-import"
      | "replace-config-with-native-css"
      | "replace-plugin-with-native-css"
      | "select-tailwind-scanner";
    readonly params: Readonly<Record<string, unknown>>;
  };
}

/** A source without its trust class, or with another than its resolution records: Karst's graph builders set it, so it is a system fault. */
export interface ResolverTrustDiagnostic {
  readonly code: "KST_STYLE_TRUST_CLASS_MISSING" | "KST_STYLE_TRUST_CLASS_CONFLICT";
  readonly fault: "system";
  readonly category: "import-resolution";
  readonly message: string;
  readonly primarySite: { readonly path: string };
  readonly relatedSites: readonly ResolverSite[];
  readonly repair: {
    readonly id: "classify-style-trust" | "reconcile-style-trust";
    readonly params: Readonly<Record<string, string>>;
  };
}

export type ResolverDiagnostic =
  | ResolverUserDiagnostic
  | ResolverTrustDiagnostic
  | ResolverSystemDiagnostic
  | StyleGraphLimitDiagnostic
  | StyleRefusalDiagnostic;

export type ResolverResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly diagnostics: readonly ResolverDiagnostic[] };

type ResolvedOrigin =
  | {
      readonly source: "frozen";
      readonly kind: StyleDependencyKind;
      readonly resolutionKind: StyleResolutionKind;
      readonly trustClass: StyleInputTrustClass;
    }
  | { readonly source: "virtual"; readonly path: TailwindVirtualPath };

interface ResolvedCssFile {
  readonly logicalPath: string;
  readonly contentId: `b3:${string}`;
  readonly byteLength: number;
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly graph: CssGraph;
  readonly map: CssSpanMap;
  readonly origin: ResolvedOrigin;
  readonly importChain: readonly string[];
}

interface ResolvedCssEdge {
  readonly importer: string;
  readonly specifier: string;
  readonly logicalPath: string;
  readonly contentId: `b3:${string}`;
  readonly resolutionKind: StyleResolutionKind;
  readonly trustClass: StyleInputTrustClass;
  readonly kind: "import" | "reference";
}

export interface ResolvedCssClosure {
  readonly root: string;
  readonly files: readonly ResolvedCssFile[];
  readonly edges: readonly ResolvedCssEdge[];
}

export interface ResolverInput {
  readonly sources: readonly StyleDependencySource[];
  readonly bytes: { readonly [logicalPath: string]: Uint8Array };
  readonly edges: readonly StyleDependencyEdge[];
  readonly packageCssExports?: readonly Readonly<{
    readonly specifier: string;
    readonly logicalPath: string;
  }>[];
  readonly limits?: StyleGraphLimits;
  readonly candidateDiscovery?: CandidateDiscoveryMode;
}

type ClosedSource = {
  readonly logicalPath: string;
  readonly contentId: `b3:${string}`;
  readonly byteLength: number;
  readonly kind: StyleDependencyKind;
  readonly trustClass: StyleInputTrustClass;
  readonly resolutionKind: StyleResolutionKind;
};

type ClosedEdge = {
  readonly importer: string;
  readonly logicalPath: string;
  readonly resolutionKind: StyleResolutionKind;
};

type ClosedInput = {
  readonly sources: readonly ClosedSource[];
  readonly bytes: ReadonlyMap<string, Uint8Array>;
  readonly edges: ReadonlySet<string>;
  readonly packageCssExports: ReadonlyMap<string, string>;
  readonly limits: StyleGraphLimits | undefined;
  readonly candidateDiscovery: CandidateDiscoveryMode | undefined;
};

type ResolvedTarget =
  | { readonly kind: "virtual"; readonly path: TailwindVirtualPath }
  | { readonly kind: "frozen"; readonly source: ClosedSource; readonly bytes: Uint8Array };

function refuse(reason: ResolverErrorReason, field?: string): never {
  throw new ResolverError(reason, field);
}

function isRecord(value: unknown): value is object {
  try {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

function isExactUint8Array(value: unknown): value is Uint8Array {
  try {
    if (typeof value !== "object" || value === null) return false;
    if (Object.prototype.toString.call(value) !== "[object Uint8Array]") return false;
    if (!(value instanceof Uint8Array)) return false;
    if (value.constructor !== Uint8Array) return false;
    if (Object.getPrototypeOf(value) !== Uint8Array.prototype) return false;
    if (!ArrayBuffer.isView(value)) return false;
    const buffer = value.buffer;
    if (typeof SharedArrayBuffer === "function" && buffer instanceof SharedArrayBuffer) {
      return false;
    }
    if (!(buffer instanceof ArrayBuffer)) return false;
    try {
      if (Reflect.get(buffer, "detached") === true) return false;
    } catch {
      return false;
    }
    return true;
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
    refuse("invalid-structure", key);
  }
  if (descriptor === undefined) return { missing: true };
  if ("get" in descriptor || "set" in descriptor || !("value" in descriptor)) {
    refuse("invalid-structure", key);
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
    refuse("invalid-structure", "input");
  }
  if (symbols.length > 0) refuse("invalid-structure", "input");
  for (const name of names) {
    if (!allowed.has(name)) refuse("invalid-structure", name);
  }
}

function ownArray(value: unknown, field: string): readonly unknown[] {
  let isArray = false;
  try {
    isArray = Array.isArray(value);
  } catch {
    refuse("invalid-structure", field);
  }
  if (!isArray || value === null || typeof value !== "object") {
    refuse("invalid-structure", field);
  }
  try {
    if (value.constructor !== Array || Object.getPrototypeOf(value) !== Array.prototype) {
      refuse("invalid-structure", field);
    }
  } catch {
    refuse("invalid-structure", field);
  }
  const lengthField = ownData(value, "length");
  if (lengthField.missing || !isNonNegativeSafeInteger(lengthField.value)) {
    refuse("invalid-structure", `${field}.length`);
  }
  const items: unknown[] = [];
  for (let index = 0; index < lengthField.value; index += 1) {
    const item = ownData(value, String(index));
    if (item.missing) refuse("invalid-structure", `${field}[${index}]`);
    items.push(item.value);
  }
  return items;
}

function ownString(container: object, key: string, field: string): string {
  const owned = ownData(container, key);
  if (owned.missing || typeof owned.value !== "string") refuse("invalid-text", field);
  return owned.value;
}

function contentIdOf(bytes: Uint8Array): `b3:${string}` {
  return hashCanonicalId("b3:", bytes) as `b3:${string}`;
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function copyOwn(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Uint8Array) return copyBytes(value);
  if (Array.isArray(value)) return value.map(copyOwn);
  const copy: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    copy[key] = copyOwn((value as Record<string, unknown>)[key]);
  }
  return copy;
}

function freezeOwn(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) freezeOwn(item);
    return Object.freeze(value);
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    freezeOwn((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function closedCopy<T>(value: T): T {
  return freezeOwn(copyOwn(value)) as T;
}

function edgeKey(
  importer: string,
  logicalPath: string,
  resolutionKind: StyleResolutionKind,
): string {
  return `${importer}\0${logicalPath}\0${resolutionKind}`;
}

function virtualEdgeAuthority(_path: TailwindVirtualPath): {
  readonly resolutionKind: StyleResolutionKind;
  readonly trustClass: StyleInputTrustClass;
} {
  return { resolutionKind: "package", trustClass: "pinned-package" };
}

function userDiagnostic(
  code: ResolverUserDiagnostic["code"],
  message: string,
  repair: ResolverUserDiagnostic["repair"],
  path: string,
  extra?: {
    readonly start?: number;
    readonly end?: number;
    readonly relatedSites?: readonly ResolverSite[];
  },
): ResolverUserDiagnostic {
  return {
    code,
    fault: "user",
    category: "import-resolution",
    message,
    primarySite:
      extra?.start !== undefined && extra.end !== undefined
        ? { path, start: extra.start, end: extra.end }
        : { path },
    relatedSites: extra?.relatedSites === undefined ? [] : extra.relatedSites,
    repair,
  };
}

function missingEdge(logicalPath: string, importer: string): ResolverUserDiagnostic {
  return userDiagnostic(
    "KST_STYLE_DEPENDENCY_MISSING",
    `style dependency edge is missing from the admitted frozen graph: ${logicalPath}`,
    { id: "create-style-dependency", params: { logicalPath, importer } },
    importer,
  );
}

function cycleDiagnostic(cycle: readonly string[]): ResolverUserDiagnostic {
  return userDiagnostic(
    "KST_STYLE_IMPORT_CYCLE",
    "CSS import graph contains a cycle",
    { id: "break-style-import-cycle", params: { cycle: Object.freeze([...cycle]) } },
    cycle[0] ?? INTERNAL_CSS_ENTRY_PATH,
  );
}

function traversalDiagnostic(path: string, importer: string): ResolverUserDiagnostic {
  return userDiagnostic(
    "KST_STYLE_PATH_ESCAPE",
    "style path traversal or authoring-root escape",
    { id: "use-relative-style-path", params: { path } },
    importer,
  );
}

function rootAbsoluteDiagnostic(url: string, importer: string): ResolverUserDiagnostic {
  return userDiagnostic(
    "KST_STYLE_ROOT_ABSOLUTE_URL",
    "root-absolute project URL refused",
    { id: "use-relative-asset-url", params: { url } },
    importer,
  );
}

function remoteDiagnostic(specifier: string, importer: string): ResolverUserDiagnostic {
  return userDiagnostic(
    "KST_STYLE_REMOTE_IMPORT",
    "remote or protocol-relative CSS import refused",
    { id: "remove-remote-style-import", params: { specifier } },
    importer,
  );
}

function trustDiagnostic(
  code: ResolverTrustDiagnostic["code"],
  message: string,
  repair: ResolverTrustDiagnostic["repair"],
  path: string,
): ResolverTrustDiagnostic {
  return {
    code,
    fault: "system",
    category: "import-resolution",
    message,
    primarySite: { path },
    relatedSites: [],
    repair,
  };
}

function missingTrust(logicalPath: string): ResolverTrustDiagnostic {
  return trustDiagnostic(
    "KST_STYLE_TRUST_CLASS_MISSING",
    `admitted style input is missing StyleInputTrustClass: ${logicalPath}`,
    { id: "classify-style-trust", params: { logicalPath } },
    logicalPath,
  );
}

function contradictoryTrust(
  logicalPath: string,
  claimed: string,
  recorded: StyleInputTrustClass,
): ResolverTrustDiagnostic {
  return trustDiagnostic(
    "KST_STYLE_TRUST_CLASS_CONFLICT",
    `admitted style input has contradictory StyleInputTrustClass: ${logicalPath}`,
    { id: "reconcile-style-trust", params: { logicalPath, claimed, recorded } },
    logicalPath,
  );
}

function closeSource(value: unknown): ClosedSource | ResolverTrustDiagnostic {
  if (!isRecord(value)) refuse("invalid-structure", "sources");
  refuseUnknownOwnKeys(value, SOURCE_KEYS);
  const logicalPath = ownString(value, "logicalPath", "logicalPath");
  if (!isPortableLogicalPath(logicalPath)) refuse("invalid-text", "logicalPath");
  const contentId = ownString(value, "contentId", "contentId");
  if (!isExactContentId(contentId)) refuse("invalid-content-id", "contentId");
  const byteLengthField = ownData(value, "byteLength");
  if (byteLengthField.missing || !isNonNegativeSafeInteger(byteLengthField.value)) {
    refuse("invalid-byte-length", "byteLength");
  }
  const kind = ownString(value, "kind", "kind");
  if (!STYLE_DEPENDENCY_KINDS.has(kind as StyleDependencyKind)) {
    refuse("invalid-text", "kind");
  }
  const resolutionKind = ownString(value, "resolutionKind", "resolutionKind");
  if (!STYLE_RESOLUTION_KINDS.has(resolutionKind as StyleResolutionKind)) {
    refuse("invalid-text", "resolutionKind");
  }
  const trustField = ownData(value, "trustClass");
  if (trustField.missing || trustField.value === undefined) return missingTrust(logicalPath);
  if (
    typeof trustField.value !== "string" ||
    !STYLE_TRUST_CLASSES.has(trustField.value as StyleInputTrustClass)
  ) {
    refuse("invalid-text", "trustClass");
  }
  const recorded = TRUST_FOR_RESOLUTION[resolutionKind as StyleResolutionKind];
  if (trustField.value !== recorded) {
    return contradictoryTrust(logicalPath, trustField.value, recorded);
  }
  const mime = ownData(value, "mimeType");
  if (!mime.missing && typeof mime.value !== "string") refuse("invalid-text", "mimeType");
  return {
    logicalPath,
    contentId,
    byteLength: byteLengthField.value,
    kind: kind as StyleDependencyKind,
    trustClass: trustField.value as StyleInputTrustClass,
    resolutionKind: resolutionKind as StyleResolutionKind,
  };
}

function closeBytes(value: unknown): Map<string, Uint8Array> {
  if (!isRecord(value)) refuse("invalid-structure", "bytes");
  let names: string[];
  let symbols: symbol[];
  try {
    names = Object.getOwnPropertyNames(value);
    symbols = Object.getOwnPropertySymbols(value);
  } catch {
    refuse("invalid-structure", "bytes");
  }
  if (symbols.length > 0) refuse("invalid-structure", "bytes");
  const bytes = new Map<string, Uint8Array>();
  for (const name of names) {
    if (!isPortableLogicalPath(name)) refuse("invalid-text", "bytes");
    const field = ownData(value, name);
    if (field.missing || !isExactUint8Array(field.value)) refuse("invalid-structure", "bytes");
    bytes.set(name, copyBytes(field.value));
  }
  return bytes;
}

function closeEdge(value: unknown): ClosedEdge {
  if (!isRecord(value)) refuse("invalid-structure", "edges");
  refuseUnknownOwnKeys(value, EDGE_KEYS);
  const importer = ownString(value, "importer", "importer");
  if (!isPortableLogicalPath(importer)) refuse("invalid-text", "importer");
  const logicalPath = ownString(value, "logicalPath", "logicalPath");
  if (!isPortableLogicalPath(logicalPath)) refuse("invalid-text", "logicalPath");
  const resolutionKind = ownString(value, "resolutionKind", "resolutionKind");
  if (!STYLE_RESOLUTION_KINDS.has(resolutionKind as StyleResolutionKind)) {
    refuse("invalid-text", "resolutionKind");
  }
  return Object.freeze({
    importer,
    logicalPath,
    resolutionKind: resolutionKind as StyleResolutionKind,
  });
}

function closeEdges(value: unknown): readonly ClosedEdge[] {
  const items: ClosedEdge[] = [];
  const seen = new Set<string>();
  for (const item of ownArray(value, "edges")) {
    const closed = closeEdge(item);
    const key = edgeKey(closed.importer, closed.logicalPath, closed.resolutionKind);
    if (seen.has(key)) refuse("invalid-structure", "edges");
    seen.add(key);
    items.push(closed);
  }
  return Object.freeze(
    [...items].sort(
      (left, right) =>
        canonicalBytewiseCompare(left.importer, right.importer) ||
        canonicalBytewiseCompare(left.logicalPath, right.logicalPath) ||
        canonicalBytewiseCompare(left.resolutionKind, right.resolutionKind),
    ),
  );
}

function closePackageCssExports(value: unknown): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const item of ownArray(value, "packageCssExports")) {
    if (!isRecord(item)) refuse("invalid-structure", "packageCssExports");
    refuseUnknownOwnKeys(item, PACKAGE_CSS_EXPORT_KEYS);
    const specifier = ownString(item, "specifier", "packageCssExports.specifier");
    const logicalPath = ownString(item, "logicalPath", "packageCssExports.logicalPath");
    if (
      isRelativeSpecifier(specifier) ||
      isRemoteSpecifier(specifier) ||
      !isPortableLogicalPath(specifier) ||
      !isPortableLogicalPath(logicalPath) ||
      result.has(specifier)
    ) {
      refuse("invalid-text", "packageCssExports");
    }
    result.set(specifier, logicalPath);
  }
  return result;
}

function closeLimits(value: unknown): StyleGraphLimits {
  if (!isRecord(value)) refuse("invalid-structure", "limits");
  refuseUnknownOwnKeys(value, LIMIT_KEYS);
  const limits: Record<string, number> = {};
  for (const key of LIMIT_KEYS) {
    const field = ownData(value, key);
    if (field.missing || !isNonNegativeSafeInteger(field.value)) {
      refuse("invalid-structure", `limits.${key}`);
    }
    limits[key] = field.value;
  }
  return limits as unknown as StyleGraphLimits;
}

function closeInput(input: unknown): ClosedInput | ResolverResult<never> {
  if (!isRecord(input)) refuse("invalid-structure", "input");
  refuseUnknownOwnKeys(input, INPUT_KEYS);
  const sourcesField = ownData(input, "sources");
  if (sourcesField.missing) refuse("invalid-structure", "sources");
  const bytesField = ownData(input, "bytes");
  if (bytesField.missing) refuse("invalid-structure", "bytes");
  const edgesField = ownData(input, "edges");
  if (edgesField.missing) refuse("invalid-structure", "edges");
  const sources: ClosedSource[] = [];
  const seen = new Set<string>();
  for (const item of ownArray(sourcesField.value, "sources")) {
    const closed = closeSource(item);
    if ("code" in closed) return { ok: false, diagnostics: [closed] };
    if (seen.has(closed.logicalPath)) refuse("invalid-structure", "sources");
    seen.add(closed.logicalPath);
    sources.push(closed);
  }
  const edges = closeEdges(edgesField.value);
  const packageCssExportsField = ownData(input, "packageCssExports");
  const limitsField = ownData(input, "limits");
  const modeField = ownData(input, "candidateDiscovery");
  let candidateDiscovery: CandidateDiscoveryMode | undefined;
  if (!modeField.missing) {
    if (modeField.value !== "nf" && modeField.value !== "tailwind-scanner") {
      refuse("invalid-text", "candidateDiscovery");
    }
    candidateDiscovery = modeField.value;
  }
  return {
    sources,
    bytes: closeBytes(bytesField.value),
    edges: new Set(
      edges.map((item) => edgeKey(item.importer, item.logicalPath, item.resolutionKind)),
    ),
    packageCssExports: packageCssExportsField.missing
      ? new Map()
      : closePackageCssExports(packageCssExportsField.value),
    limits: limitsField.missing ? undefined : closeLimits(limitsField.value),
    candidateDiscovery,
  };
}

function isRemoteSpecifier(specifier: string): boolean {
  if (specifier.startsWith("//")) return true;
  const colon = specifier.indexOf(":");
  if (colon <= 0) return false;
  return /^[A-Za-z][A-Za-z0-9+.-]*$/u.test(specifier.slice(0, colon));
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

function dirname(logicalPath: string): string {
  const index = logicalPath.lastIndexOf("/");
  return index === -1 ? "" : logicalPath.slice(0, index);
}

function joinRelative(importer: string, specifier: string): string | undefined {
  const base = dirname(importer);
  const parts = base === "" ? [] : base.split("/");
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
      continue;
    }
    if (part.includes("\0") || part.includes("\\")) return undefined;
    parts.push(part);
  }
  const joined = parts.join("/");
  if (joined === "" || !isPortableLogicalPath(joined)) return undefined;
  return joined;
}

function utf16ToUtf8Offset(source: string, utf16Offset: number): number {
  const clamped = Math.max(0, Math.min(source.length, utf16Offset));
  return utf8.encode(source.slice(0, clamped)).byteLength;
}

function parseCssEscape(
  source: string,
  index: number,
): { readonly char: string; readonly end: number } | undefined {
  if (source[index] !== "\\") return undefined;
  const next = source[index + 1];
  if (next === undefined) return { char: "\\", end: index + 1 };
  if (next === "\n" || next === "\f") return { char: "", end: index + 2 };
  if (next === "\r") return { char: "", end: source[index + 2] === "\n" ? index + 3 : index + 2 };
  const hex = /^[0-9a-fA-F]{1,6}/u.exec(source.slice(index + 1));
  if (hex) {
    let end = index + 1 + hex[0].length;
    if (/\s/u.test(source[end] ?? "")) end += 1;
    const code = Number.parseInt(hex[0], 16);
    const invalid = code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff;
    return { char: String.fromCodePoint(invalid ? 0xfffd : code), end };
  }
  return { char: next, end: index + 2 };
}

function skipCssComment(source: string, index: number): number | undefined {
  if (source[index] !== "/" || source[index + 1] !== "*") return undefined;
  const end = source.indexOf("*/", index + 2);
  return end === -1 ? source.length : end + 2;
}

function skipCssString(source: string, index: number): number | undefined {
  const quote = source[index];
  if (quote !== '"' && quote !== "'") return undefined;
  let i = index + 1;
  while (i < source.length) {
    const char = source[i]!;
    if (char === quote) return i + 1;
    if (char === "\\") {
      const escaped = parseCssEscape(source, i);
      i = escaped === undefined ? i + 1 : escaped.end;
      continue;
    }
    i += 1;
  }
  return source.length;
}

function skipWsAndComments(source: string, index: number): number {
  let i = index;
  while (i < source.length) {
    const comment = skipCssComment(source, i);
    if (comment !== undefined) {
      i = comment;
      continue;
    }
    if (/\s/u.test(source[i]!)) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function isCssIdentStart(char: string): boolean {
  const code = char.codePointAt(0)!;
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 128;
}

function isCssIdentContinue(char: string): boolean {
  const code = char.codePointAt(0)!;
  return isCssIdentStart(char) || (code >= 48 && code <= 57) || char === "-";
}

function parseCssIdent(
  source: string,
  index: number,
): { readonly value: string; readonly end: number } | undefined {
  let i = index;
  let value = "";
  if (source[i] === "-") {
    value += "-";
    i += 1;
    if (source[i] === "-") {
      value += "-";
      i += 1;
    }
  }
  const first = source[i];
  if (first === undefined) return undefined;
  if (first === "\\") {
    const escaped = parseCssEscape(source, i);
    if (escaped === undefined || escaped.char === "") return undefined;
    value += escaped.char;
    i = escaped.end;
  } else if (isCssIdentStart(first)) {
    value += first;
    i += 1;
  } else {
    return undefined;
  }
  while (i < source.length) {
    const char = source[i]!;
    if (char === "\\") {
      const escaped = parseCssEscape(source, i);
      if (escaped === undefined) break;
      value += escaped.char;
      i = escaped.end;
      continue;
    }
    if (!isCssIdentContinue(char)) break;
    value += char;
    i += 1;
  }
  return { value, end: i };
}

function skipAtRulePrelude(
  source: string,
  index: number,
): { readonly end: number; readonly consume: number } {
  let i = index;
  let paren = 0;
  while (i < source.length) {
    const comment = skipCssComment(source, i);
    if (comment !== undefined) {
      i = comment;
      continue;
    }
    const quoted = skipCssString(source, i);
    if (quoted !== undefined) {
      i = quoted;
      continue;
    }
    const char = source[i]!;
    if (char === "(") paren += 1;
    else if (char === ")" && paren > 0) paren -= 1;
    else if (paren === 0 && char === "{") return { end: i, consume: i + 1 };
    else if (paren === 0 && char === ";") return { end: i + 1, consume: i + 1 };
    else if (paren === 0 && char === "}") return { end: i, consume: i };
    i += 1;
  }
  return { end: i, consume: i };
}

type SourceForm = "none" | "inline" | "path";

function classifySourceParams(params: string): SourceForm {
  let i = skipWsAndComments(params, 0);
  const ident = parseCssIdent(params, i);
  if (ident === undefined) return "path";
  const name = ident.value.toLowerCase();
  i = skipWsAndComments(params, ident.end);
  if (name === "none" && i >= params.length) return "none";
  if (name === "inline" && params[i] === "(") return "inline";
  if (name === "not") {
    const inner = parseCssIdent(params, i);
    if (inner !== undefined && inner.value.toLowerCase() === "inline") {
      const after = skipWsAndComments(params, inner.end);
      if (params[after] === "(") return "inline";
    }
    return "path";
  }
  return "path";
}

interface DirectiveHit {
  readonly start: number;
  readonly end: number;
  readonly kind: "config" | "plugin" | "source-at" | "source-path";
}

function scanDirectiveHits(source: string): readonly DirectiveHit[] {
  const hits: DirectiveHit[] = [];
  let i = 0;
  while (i < source.length) {
    const comment = skipCssComment(source, i);
    if (comment !== undefined) {
      i = comment;
      continue;
    }
    const quoted = skipCssString(source, i);
    if (quoted !== undefined) {
      i = quoted;
      continue;
    }
    if (source[i] === "@") {
      const ident = parseCssIdent(source, i + 1);
      if (ident !== undefined) {
        const name = ident.value.toLowerCase();
        const prelude = skipAtRulePrelude(source, ident.end);
        if (name === "config" || name === "plugin") {
          hits.push({
            start: utf16ToUtf8Offset(source, i),
            end: utf16ToUtf8Offset(source, prelude.end),
            kind: name,
          });
        } else if (name === "source") {
          hits.push({
            start: utf16ToUtf8Offset(source, i),
            end: utf16ToUtf8Offset(source, prelude.end),
            kind: "source-at",
          });
        }
        i = Math.max(prelude.consume, ident.end);
        continue;
      }
    }
    i += 1;
  }
  return hits;
}

function walkCssNodes(
  nodes: readonly CssNode[],
  parentPath: readonly number[],
  visit: (node: CssNode, nodePath: readonly number[]) => void,
): void {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!;
    const nodePath = [...parentPath, index];
    visit(node, nodePath);
    if ((node.kind === "rule" || node.kind === "at-rule") && node.nodes !== undefined) {
      walkCssNodes(node.nodes, nodePath, visit);
    }
  }
}

function enclosingSpan(map: CssSpanMap): CssByteSpan {
  return { start: 0, end: map.authoredUtf8ByteLength };
}

function spanForNode(map: CssSpanMap, nodePath: readonly number[]): CssByteSpan {
  try {
    return authoredSpanForNodePath(map, nodePath) ?? enclosingSpan(map);
  } catch {
    return enclosingSpan(map);
  }
}

function relatedImportSites(importChain: readonly string[]): readonly ResolverSite[] {
  return Object.freeze(importChain.map((path) => Object.freeze({ path })));
}

function directiveDiagnostic(
  hit: DirectiveHit,
  logicalPath: string,
  importChain: readonly string[],
): ResolverUserDiagnostic {
  const relatedSites = relatedImportSites(importChain);
  if (hit.kind === "config") {
    return userDiagnostic(
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
      "@config refused before any module resolution",
      {
        id: "replace-config-with-native-css",
        params: { path: logicalPath, span: Object.freeze({ start: hit.start, end: hit.end }) },
      },
      logicalPath,
      { start: hit.start, end: hit.end, relatedSites },
    );
  }
  if (hit.kind === "plugin") {
    return userDiagnostic(
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
      "@plugin refused before any module resolution",
      {
        id: "replace-plugin-with-native-css",
        params: { path: logicalPath, span: Object.freeze({ start: hit.start, end: hit.end }) },
      },
      logicalPath,
      { start: hit.start, end: hit.end, relatedSites },
    );
  }
  return userDiagnostic(
    "KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED",
    "NF mode refuses scanner-dependent @source paths and import source(path)",
    {
      id: "select-tailwind-scanner",
      params: {
        form: hit.kind === "source-path" ? "source(path)" : "@source",
        path: logicalPath,
        span: Object.freeze({ start: hit.start, end: hit.end }),
      },
    },
    logicalPath,
    { start: hit.start, end: hit.end, relatedSites },
  );
}

function inspectRefusedDirectives(input: {
  readonly graph: CssGraph;
  readonly map: CssSpanMap;
  readonly source: string;
  readonly logicalPath: string;
  readonly importChain: readonly string[];
  readonly candidateDiscovery: CandidateDiscoveryMode | undefined;
}): ResolverUserDiagnostic | undefined {
  const nfMode = input.candidateDiscovery === "nf";
  const hits: DirectiveHit[] = [];
  for (const scanned of scanDirectiveHits(input.source)) {
    if (scanned.kind === "config" || scanned.kind === "plugin") {
      hits.push(scanned);
      continue;
    }
    if (!nfMode || scanned.kind !== "source-at") continue;
    const slice = utf8.encode(input.source);
    const paramsText = new TextDecoder().decode(slice.subarray(scanned.start, scanned.end));
    const at = paramsText.indexOf("@");
    const ident = parseCssIdent(paramsText, at + 1);
    const params = ident === undefined ? "" : paramsText.slice(ident.end);
    const form = classifySourceParams(params);
    if (form === "path") hits.push(scanned);
  }
  walkCssNodes(input.graph.nodes, [], (node, nodePath) => {
    if (node.kind !== "import" && node.kind !== "reference") return;
    if (!nfMode) return;
    for (const modifier of node.modifiers) {
      if (modifier.kind !== "source" || modifier.value.type !== "path") continue;
      const span = spanForNode(input.map, nodePath);
      hits.push({ start: span.start, end: span.end, kind: "source-path" });
    }
  });
  hits.sort((left, right) => left.start - right.start || left.end - right.end);
  const first = hits[0];
  if (first === undefined) return undefined;
  return directiveDiagnostic(first, input.logicalPath, input.importChain);
}

// FILE COMMENT: declaration `url()` asset walking happens elsewhere. This door only
// walks `@import` / `@reference` nodes already admitted by the CSS graph.
function collectStyleImports(
  nodes: readonly CssNode[],
): readonly { readonly kind: "import" | "reference"; readonly specifier: string }[] {
  const imports: { readonly kind: "import" | "reference"; readonly specifier: string }[] = [];
  for (const node of nodes) {
    if (node.kind === "import" || node.kind === "reference") {
      imports.push({ kind: node.kind, specifier: node.specifier });
    }
    if ((node.kind === "rule" || node.kind === "at-rule") && node.nodes !== undefined) {
      imports.push(...collectStyleImports(node.nodes));
    }
  }
  return imports;
}

function envelopeActuals(
  fileCount: number,
  graphDepth: number,
  totalBytes: number,
  limits: StyleGraphLimits | undefined,
): StyleGraphLimits & { readonly limits?: StyleGraphLimits } {
  const actuals: StyleGraphLimits = {
    fileCount,
    graphDepth,
    totalBytes,
    globMatches: 0,
    candidateCount: 0,
    candidateBytes: 0,
    assetCount: 0,
    assetBytes: 0,
    outputBytes: 0,
  };
  return limits === undefined ? actuals : { ...actuals, limits };
}

function verifyFrozenBytes(source: ClosedSource, bytes: Uint8Array): void {
  if (bytes.byteLength !== source.byteLength || contentIdOf(bytes) !== source.contentId) {
    refuse("invalid-content-id", source.logicalPath);
  }
}

function authorizeFrozen(
  importer: string,
  logicalPath: string,
  resolutionKind: StyleResolutionKind,
  sources: ReadonlyMap<string, ClosedSource>,
  bytes: ReadonlyMap<string, Uint8Array>,
  edges: ReadonlySet<string>,
): ResolvedTarget | ResolverUserDiagnostic {
  if (!edges.has(edgeKey(importer, logicalPath, resolutionKind))) {
    return missingEdge(logicalPath, importer);
  }
  const source = sources.get(logicalPath);
  if (source === undefined || source.kind !== "css" || source.resolutionKind !== resolutionKind) {
    return missingEdge(logicalPath, importer);
  }
  const frozen = bytes.get(logicalPath);
  if (frozen === undefined) return missingEdge(logicalPath, importer);
  return { kind: "frozen", source, bytes: frozen };
}

function resolveSpecifier(
  specifier: string,
  importer: string,
  sources: ReadonlyMap<string, ClosedSource>,
  bytes: ReadonlyMap<string, Uint8Array>,
  edges: ReadonlySet<string>,
  packageCssExports: ReadonlyMap<string, string>,
): ResolvedTarget | ResolverUserDiagnostic {
  if (isRemoteSpecifier(specifier)) return remoteDiagnostic(specifier, importer);
  if (specifier.startsWith("/") && !specifier.startsWith("//")) {
    return rootAbsoluteDiagnostic(specifier, importer);
  }
  // FILE COMMENT: graph decode already maps CSS NUL spellings to the portable
  // specifier (U+FFFD). This residual check is not a forced KST_STYLE_PATH_ESCAPE path.
  if (specifier.includes("\0") || specifier.includes("\\")) {
    return traversalDiagnostic(specifier, importer);
  }
  if (isRelativeSpecifier(specifier)) {
    const joined = joinRelative(importer, specifier);
    if (joined === undefined) return traversalDiagnostic(specifier, importer);
    if (VIRTUAL_PATHS.has(importer) && !VIRTUAL_PATHS.has(joined)) {
      return missingEdge(joined, importer);
    }
    const source = sources.get(joined);
    if (source === undefined) return missingEdge(joined, importer);
    return authorizeFrozen(importer, joined, source.resolutionKind, sources, bytes, edges);
  }
  if (VIRTUAL_PATHS.has(specifier)) {
    return { kind: "virtual", path: specifier as TailwindVirtualPath };
  }
  const logicalPath = packageCssExports.get(specifier) ?? specifier;
  const source = sources.get(logicalPath);
  if (
    source === undefined ||
    source.kind !== "css" ||
    (source.resolutionKind !== "package" && source.resolutionKind !== "catalog")
  ) {
    return missingEdge(specifier, importer);
  }
  return authorizeFrozen(importer, logicalPath, source.resolutionKind, sources, bytes, edges);
}

function compareEdge(left: ResolvedCssEdge, right: ResolvedCssEdge): number {
  return (
    canonicalBytewiseCompare(left.importer, right.importer) ||
    canonicalBytewiseCompare(left.logicalPath, right.logicalPath) ||
    canonicalBytewiseCompare(left.specifier, right.specifier)
  );
}

function freezeFile(file: ResolvedCssFile): ResolvedCssFile {
  return closedCopy({
    logicalPath: file.logicalPath,
    contentId: file.contentId,
    byteLength: file.byteLength,
    bytes: file.bytes,
    text: file.text,
    graph: file.graph,
    map: file.map,
    origin: file.origin,
    importChain: [...file.importChain],
  });
}

function resolveClosed(input: ClosedInput): ResolverResult<ResolvedCssClosure> {
  const sources = new Map<string, ClosedSource>();
  for (const source of input.sources) {
    sources.set(source.logicalPath, source);
    const frozen = input.bytes.get(source.logicalPath);
    if (frozen !== undefined) verifyFrozenBytes(source, frozen);
  }
  const files = new Map<string, ResolvedCssFile>();
  const edges: ResolvedCssEdge[] = [];
  let totalBytes = 0;

  const inspectLimits = (
    fileCount: number,
    graphDepth: number,
    bytes: number,
  ): StyleGraphLimitDiagnostic | undefined => {
    const inspected = inspectStyleGraphEnvelope(
      envelopeActuals(fileCount, graphDepth, bytes, input.limits),
    );
    return inspected.ok ? undefined : inspected.diagnostic;
  };

  const load = (
    logicalPath: string,
    chain: readonly string[],
    stack: readonly string[],
    target: ResolvedTarget,
  ): ResolverDiagnostic | undefined => {
    if (stack.includes(logicalPath)) {
      return cycleDiagnostic([...stack, logicalPath]);
    }
    if (files.has(logicalPath)) return undefined;
    const depth = stack.length + 1;
    const depthLimit = inspectLimits(files.size, depth, totalBytes);
    if (depthLimit !== undefined) return depthLimit;

    let bytes: Uint8Array;
    let contentId: `b3:${string}`;
    let origin: ResolvedOrigin;
    if (target.kind === "virtual") {
      const resolved = resolveTailwindStylesheet(target.path);
      if (!resolved.ok) refuse("invalid-structure", "virtual");
      bytes = copyBytes(utf8.encode(resolved.value.content));
      contentId = hashCanonicalId("b3:", bytes);
      origin = { source: "virtual", path: target.path };
    } else {
      verifyFrozenBytes(target.source, target.bytes);
      bytes = copyBytes(target.bytes);
      contentId = target.source.contentId;
      origin = {
        source: "frozen",
        kind: target.source.kind,
        resolutionKind: target.source.resolutionKind,
        trustClass: target.source.trustClass,
      };
    }

    const nextBytes = totalBytes + bytes.byteLength;
    const countLimit = inspectLimits(files.size + 1, depth, nextBytes);
    if (countLimit !== undefined) return countLimit;

    const parsed = parseCssGraph({ source: bytes, logicalPath });
    if (!parsed.ok) return parsed.diagnostics[0];
    const refused = inspectRefusedDirectives({
      graph: parsed.value.graph,
      map: parsed.value.map,
      source: parsed.value.acceptedSource,
      logicalPath,
      importChain: chain,
      candidateDiscovery: input.candidateDiscovery,
    });
    if (refused !== undefined) return refused;
    totalBytes = nextBytes;
    const importChain = Object.freeze([...chain, logicalPath]);
    files.set(
      logicalPath,
      freezeFile({
        logicalPath,
        contentId,
        byteLength: bytes.byteLength,
        bytes,
        text: parsed.value.acceptedSource,
        graph: parsed.value.graph,
        map: parsed.value.map,
        origin,
        importChain,
      }),
    );

    const nextStack = [...stack, logicalPath];
    for (const imported of collectStyleImports(parsed.value.graph.nodes)) {
      const resolved = resolveSpecifier(
        imported.specifier,
        logicalPath,
        sources,
        input.bytes,
        input.edges,
        input.packageCssExports,
      );
      if ("code" in resolved) return resolved;
      const importedPath =
        resolved.kind === "virtual" ? resolved.path : resolved.source.logicalPath;
      const importedId = resolved.kind === "virtual" ? undefined : resolved.source.contentId;
      const walkError = load(importedPath, importChain, nextStack, resolved);
      if (walkError !== undefined) return walkError;
      const closed = files.get(importedPath);
      const content = importedId ?? closed?.contentId;
      if (content === undefined) refuse("invalid-structure", importedPath);
      const edgeOrigin =
        resolved.kind === "virtual"
          ? virtualEdgeAuthority(resolved.path)
          : {
              resolutionKind: resolved.source.resolutionKind,
              trustClass: resolved.source.trustClass,
            };
      edges.push(
        Object.freeze({
          importer: logicalPath,
          specifier: imported.specifier,
          logicalPath: importedPath,
          contentId: content,
          resolutionKind: edgeOrigin.resolutionKind,
          trustClass: edgeOrigin.trustClass,
          kind: imported.kind,
        }),
      );
    }
    return undefined;
  };

  const rootSource = sources.get(INTERNAL_CSS_ENTRY_PATH);
  const rootBytes = input.bytes.get(INTERNAL_CSS_ENTRY_PATH);
  if (
    rootSource === undefined ||
    rootSource.kind !== "css" ||
    rootSource.resolutionKind !== "project-relative" ||
    rootSource.trustClass !== "open-workspace" ||
    rootBytes === undefined
  ) {
    return {
      ok: false,
      diagnostics: [missingEdge(INTERNAL_CSS_ENTRY_PATH, INTERNAL_CSS_ENTRY_PATH)],
    };
  }
  const error = load(INTERNAL_CSS_ENTRY_PATH, [], [], {
    kind: "frozen",
    source: rootSource,
    bytes: rootBytes,
  });
  if (error !== undefined) return { ok: false, diagnostics: [error] };

  const orderedFiles = [...files.values()].sort((left, right) =>
    canonicalBytewiseCompare(left.logicalPath, right.logicalPath),
  );
  const orderedEdges = [...edges].sort(compareEdge);
  return {
    ok: true,
    // Each file already owns its copied bytes and frozen metadata; edges are frozen on insertion.
    value: Object.freeze({
      root: INTERNAL_CSS_ENTRY_PATH,
      files: Object.freeze(orderedFiles),
      edges: Object.freeze(orderedEdges),
    }),
  };
}

export function resolveCssGraph(input: ResolverInput): ResolverResult<ResolvedCssClosure> {
  try {
    const closed = closeInput(input);
    if ("ok" in closed) return closed;
    return resolveClosed(closed);
  } catch (error) {
    if (error instanceof ResolverError) {
      return { ok: false, diagnostics: [systemDiagnostic(error)] };
    }
    return {
      ok: false,
      diagnostics: [systemDiagnostic(new ResolverError("invalid-structure", "input"))],
    };
  }
}
