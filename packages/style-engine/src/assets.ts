/**
 * Frozen asset rewriter. MIME authority is signatures/container headers on
 * detached bytes, never path extensions. SVG is refused, not sanitized.
 *
 * PNG+SVG polyglots that start with a valid PNG container sniff as image/png.
 * Deep polyglot inspection is a later confined-tier concern, not V1 roster expansion.
 */
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import {
  isNonNegativeSafeInteger,
  isPortableLogicalPath,
  type StyleInputTrustClass,
} from "@karst/nf-transform";
import postcss from "postcss";

import { assetMimeFromBytes } from "./asset-mime.js";
export { assetMimeFromBytes } from "./asset-mime.js";

import { collectCssResourceRefs, splitUrlFragment } from "./css-urls";
import { STYLE_GRAPH_LIMITS } from "./identity";
import { INTERNAL_CSS_ENTRY_PATH } from "./css-entry";

export const ASSET_MIME_ROSTER = Object.freeze([
  "image/png",
  "image/jpeg",
  "font/woff",
  "font/woff2",
] as const);

type AssetMime = (typeof ASSET_MIME_ROSTER)[number];

const MIME_ROSTER = new Set<string>(ASSET_MIME_ROSTER);
const TRUST_CLASSES = new Set<StyleInputTrustClass>([
  "open-workspace",
  "pinned-package",
  "catalog-owned",
]);
const ROSTER_LIMIT = ASSET_MIME_ROSTER.join(",");

interface FrozenStylesheet {
  readonly logicalPath: string;
  readonly css: string;
}

interface FrozenAssetInput {
  readonly logicalPath: string;
  readonly contentId?: `pa1_b3:${string}`;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly trustClass: StyleInputTrustClass;
}

interface AssetLimits {
  readonly assetCount: number;
  readonly assetBytes: number;
}

export interface RewriteFrozenAssetsInput {
  readonly compileInputId: `sci2_b3:${string}`;
  readonly stylesheets: readonly FrozenStylesheet[];
  readonly assets: readonly FrozenAssetInput[];
  readonly limits?: Partial<AssetLimits>;
}

/** A referenced asset by its project content id: the artifact names it, the bytes stay the project's. */
export interface RewrittenAsset {
  readonly logicalPath: string;
  readonly contentId: `pa1_b3:${string}`;
  readonly byteLength: number;
  readonly mimeType: AssetMime;
  readonly route: string;
  readonly trustClass: StyleInputTrustClass;
}

type AssetDiagnostic =
  | {
      readonly code: "KST_STYLE_ASSET_MISSING";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "add-style-asset";
        readonly params: { readonly logicalPath: string };
      };
    }
  | {
      readonly code: "KST_STYLE_ASSET_URL_ESCAPE";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "use-relative-asset-url";
        readonly params: { readonly url: string };
      };
    }
  | {
      readonly code: "KST_STYLE_ASSET_LIMIT_EXCEEDED";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "reduce-style-input";
        readonly params: {
          readonly resource: "asset-mime" | "asset-bytes" | "asset-count";
          readonly limit: string | number;
          readonly actual: string | number;
        };
      };
    }
  | {
      readonly code: "KST_STYLE_ASSET_DUPLICATE_BYTES";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "disambiguate-style-asset";
        readonly params: { readonly paths: readonly string[] };
      };
    }
  | {
      readonly code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN";
      readonly fault: "system";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly component: "assets"; readonly phase: "compile-input" };
      };
    };

export type AssetRewriteResult =
  | {
      readonly ok: true;
      readonly stylesheets: readonly FrozenStylesheet[];
      readonly assets: readonly RewrittenAsset[];
    }
  | { readonly ok: false; readonly diagnostics: readonly AssetDiagnostic[] };

interface ClosedAsset {
  readonly logicalPath: string;
  readonly bytes: Uint8Array;
  readonly mimeType: AssetMime;
  readonly trustClass: StyleInputTrustClass;
  readonly projectContentId: `pa1_b3:${string}`;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function uvarint(value: number): Uint8Array {
  const out: number[] = [];
  let remaining = value;
  do {
    let byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) byte |= 0x80;
    out.push(byte);
  } while (remaining > 0);
  return Uint8Array.from(out);
}

function lp(value: Uint8Array): Uint8Array {
  return concat([uvarint(value.length), value]);
}

export function finalProjectAssetContentIdV1(bytes: Uint8Array): `pa1_b3:${string}` {
  return hashCanonicalId(
    "pa1_b3:",
    concat([lp(new TextEncoder().encode("project-asset-v1")), uvarint(1), lp(bytes)]),
  ) as `pa1_b3:${string}`;
}

export function finalStyleAssetRouteOf(input: {
  readonly compileInputId: `sci2_b3:${string}`;
  readonly contentId: `pa1_b3:${string}`;
}): string {
  if (!isCanonicalId("sci2_b3:", input.compileInputId)) {
    throw new TypeError("final style asset route requires an exact StyleCompileInputId");
  }
  if (!isCanonicalId("pa1_b3:", input.contentId)) {
    throw new TypeError("final style asset route requires an exact ProjectAssetContentId");
  }
  return `/__karst/style/${input.compileInputId}/${input.contentId.slice("pa1_b3:".length)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function detachBytes(value: unknown): Uint8Array | undefined {
  if (!(value instanceof Uint8Array)) return undefined;
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy;
}

function refuse(diagnostic: AssetDiagnostic): AssetRewriteResult {
  return { ok: false, diagnostics: [diagnostic] };
}

function systemFault(reason: string): AssetDiagnostic {
  return {
    code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    fault: "system",
    message: `KST_STYLE_TRANSFER_INVARIANT_BROKEN: ${reason}`,
    primarySite: { path: INTERNAL_CSS_ENTRY_PATH },
    relatedSites: [],
    repair: {
      id: "report-system-fault",
      params: { component: "assets", phase: "compile-input" },
    },
  };
}

function mimeRefusal(path: string, limit: string, actual: string): AssetDiagnostic {
  return {
    code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
    fault: "user",
    message: `style asset MIME ${actual} is outside the V1 roster or disagrees with ${limit}`,
    primarySite: { path },
    relatedSites: [],
    repair: {
      id: "reduce-style-input",
      params: { resource: "asset-mime", limit, actual },
    },
  };
}

function dirname(logicalPath: string): string {
  const index = logicalPath.lastIndexOf("/");
  return index === -1 ? "" : logicalPath.slice(0, index);
}

export function resolveRelativeAssetPath(importer: string, specifier: string): string | undefined {
  const base = dirname(importer);
  const parts = base === "" ? [] : base.split("/");
  const source = specifier.startsWith("/") ? specifier.slice(1) : specifier;
  for (const part of source.split("/")) {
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

function isRemoteLocator(locator: string): boolean {
  const trimmed = locator.trim();
  if (trimmed.startsWith("//")) return true;
  const colon = trimmed.indexOf(":");
  if (colon <= 0) return false;
  return /^[A-Za-z][A-Za-z0-9+.-]*$/u.test(trimmed.slice(0, colon));
}

function cssUrlLiteral(route: string, fragment: string): string {
  return `url("${route}${fragment}")`;
}

function closeAsset(value: unknown): ClosedAsset | AssetDiagnostic {
  if (!isRecord(value)) return systemFault("invalid-structure");
  if (typeof value.logicalPath !== "string" || !isPortableLogicalPath(value.logicalPath)) {
    return systemFault("invalid-logical-path");
  }
  const bytes = detachBytes(value.bytes);
  if (bytes === undefined) return systemFault("invalid-structure");
  if (typeof value.mimeType !== "string") return systemFault("invalid-text");
  if (
    typeof value.trustClass !== "string" ||
    !TRUST_CLASSES.has(value.trustClass as StyleInputTrustClass)
  ) {
    return systemFault("invalid-text");
  }
  if (!MIME_ROSTER.has(value.mimeType)) {
    return mimeRefusal(value.logicalPath, ROSTER_LIMIT, value.mimeType);
  }
  const sniffed = assetMimeFromBytes(bytes);
  if (sniffed !== value.mimeType) {
    return mimeRefusal(value.logicalPath, value.mimeType, sniffed);
  }
  const projectContentId = value.contentId;
  if (
    !isCanonicalId("pa1_b3:", projectContentId) ||
    finalProjectAssetContentIdV1(bytes) !== projectContentId
  ) {
    return systemFault("invalid-content-id");
  }
  return {
    logicalPath: value.logicalPath,
    bytes,
    mimeType: value.mimeType as AssetMime,
    trustClass: value.trustClass as StyleInputTrustClass,
    projectContentId: projectContentId as `pa1_b3:${string}`,
  };
}

function rewriteValue(
  value: string,
  importer: string,
  assets: ReadonlyMap<string, ClosedAsset>,
  compileInputId: `sci2_b3:${string}`,
  referenced: Set<string>,
): string | AssetDiagnostic {
  const refs = collectCssResourceRefs(value);
  if (refs.length === 0) return value;
  let output = value;
  for (let index = refs.length - 1; index >= 0; index -= 1) {
    const ref = refs[index]!;
    if (ref.kind !== "url") continue;
    const trimmed = ref.value.trim();
    const { locator, fragment } = splitUrlFragment(trimmed);
    if (locator === "" && fragment.startsWith("#")) continue;
    if (isRemoteLocator(locator) || locator.toLowerCase().startsWith("data:")) continue;
    if (locator.startsWith("/")) {
      return {
        code: "KST_STYLE_ASSET_URL_ESCAPE",
        fault: "user",
        message: "asset URL escapes the admitted graph",
        primarySite: { path: importer },
        relatedSites: [],
        repair: { id: "use-relative-asset-url", params: { url: trimmed } },
      };
    }
    const joined = resolveRelativeAssetPath(importer, locator);
    if (joined === undefined) {
      return {
        code: "KST_STYLE_ASSET_URL_ESCAPE",
        fault: "user",
        message: "asset URL escapes the admitted graph",
        primarySite: { path: importer },
        relatedSites: [],
        repair: { id: "use-relative-asset-url", params: { url: trimmed } },
      };
    }
    const asset = assets.get(joined);
    if (asset === undefined) {
      return {
        code: "KST_STYLE_ASSET_MISSING",
        fault: "user",
        message: `local style asset is missing from the frozen graph: ${joined}`,
        primarySite: { path: importer },
        relatedSites: [],
        repair: { id: "add-style-asset", params: { logicalPath: joined } },
      };
    }
    referenced.add(joined);
    const route = finalStyleAssetRouteOf({ compileInputId, contentId: asset.projectContentId });
    output = `${output.slice(0, ref.start)}${cssUrlLiteral(route, fragment)}${output.slice(ref.end)}`;
  }
  return output;
}

function rewriteStylesheet(
  css: string,
  importer: string,
  assets: ReadonlyMap<string, ClosedAsset>,
  compileInputId: `sci2_b3:${string}`,
  referenced: Set<string>,
): string | AssetDiagnostic {
  // Only `url(` references are rewritten, and a parsed stylesheet prints back to its exact text
  // apart from a leading U+FEFF/U+FFFE that postcss drops, so a stylesheet with neither is
  // unchanged (Tailwind's own sheets have none).
  if (!/url\(/iu.test(css) && !/^[\uFEFF\uFFFE]/u.test(css)) return css;
  let root: postcss.Root;
  try {
    root = postcss.parse(css, { from: undefined });
  } catch {
    return css;
  }
  let failure: AssetDiagnostic | undefined;
  root.walkDecls((declaration) => {
    if (failure !== undefined) return;
    const next = rewriteValue(declaration.value, importer, assets, compileInputId, referenced);
    if (typeof next !== "string") {
      failure = next;
      return;
    }
    declaration.value = next;
  });
  root.walkAtRules((rule) => {
    if (failure !== undefined) return;
    const name = rule.name.toLowerCase();
    if (name === "import" || name === "reference" || name === "config" || name === "plugin") return;
    const next = rewriteValue(rule.params, importer, assets, compileInputId, referenced);
    if (typeof next !== "string") {
      failure = next;
      return;
    }
    rule.params = next;
  });
  if (failure !== undefined) return failure;
  return root.toString();
}

export function rewriteFrozenAssets(input: RewriteFrozenAssetsInput): AssetRewriteResult {
  if (!isRecord(input)) return refuse(systemFault("invalid-structure"));
  if (!isCanonicalId("sci2_b3:", input.compileInputId))
    return refuse(systemFault("invalid-content-id"));
  if (!Array.isArray(input.stylesheets) || !Array.isArray(input.assets)) {
    return refuse(systemFault("invalid-structure"));
  }
  const closed: ClosedAsset[] = [];
  const byPath = new Map<string, ClosedAsset>();
  for (const raw of input.assets) {
    const asset = closeAsset(raw);
    if ("code" in asset) return refuse(asset);
    if (byPath.has(asset.logicalPath)) {
      return refuse({
        code: "KST_STYLE_ASSET_DUPLICATE_BYTES",
        fault: "user",
        message: "same asset bytes at distinct paths or MIME types",
        primarySite: { path: asset.logicalPath },
        relatedSites: [],
        repair: { id: "disambiguate-style-asset", params: { paths: [asset.logicalPath] } },
      });
    }
    byPath.set(asset.logicalPath, asset);
    closed.push(asset);
  }
  const byContent = new Map<string, string[]>();
  for (const asset of closed) {
    const paths = byContent.get(asset.projectContentId) ?? [];
    paths.push(asset.logicalPath);
    byContent.set(asset.projectContentId, paths);
  }
  for (const paths of byContent.values()) {
    if (paths.length > 1) {
      return refuse({
        code: "KST_STYLE_ASSET_DUPLICATE_BYTES",
        fault: "user",
        message: "same asset bytes at distinct paths or MIME types",
        primarySite: { path: paths[0]! },
        relatedSites: [],
        repair: {
          id: "disambiguate-style-asset",
          params: { paths: Object.freeze([...paths].sort()) },
        },
      });
    }
  }
  const limits = {
    assetCount: input.limits?.assetCount ?? STYLE_GRAPH_LIMITS.assetCount,
    assetBytes: input.limits?.assetBytes ?? STYLE_GRAPH_LIMITS.assetBytes,
  };
  if (
    !isNonNegativeSafeInteger(limits.assetCount) ||
    !isNonNegativeSafeInteger(limits.assetBytes)
  ) {
    return refuse(systemFault("invalid-byte-length"));
  }
  if (closed.length > limits.assetCount) {
    return refuse({
      code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
      fault: "user",
      message: `asset count is ${closed.length}; the configured limit is ${limits.assetCount}`,
      primarySite: { path: INTERNAL_CSS_ENTRY_PATH },
      relatedSites: [],
      repair: {
        id: "reduce-style-input",
        params: { resource: "asset-count", limit: limits.assetCount, actual: closed.length },
      },
    });
  }
  const totalBytes = closed.reduce((sum, asset) => sum + asset.bytes.byteLength, 0);
  if (totalBytes > limits.assetBytes) {
    return refuse({
      code: "KST_STYLE_ASSET_LIMIT_EXCEEDED",
      fault: "user",
      message: `asset bytes are ${totalBytes}; the configured limit is ${limits.assetBytes}`,
      primarySite: { path: INTERNAL_CSS_ENTRY_PATH },
      relatedSites: [],
      repair: {
        id: "reduce-style-input",
        params: { resource: "asset-bytes", limit: limits.assetBytes, actual: totalBytes },
      },
    });
  }

  const referenced = new Set<string>();
  const stylesheets: FrozenStylesheet[] = [];
  for (const raw of input.stylesheets) {
    if (!isRecord(raw) || typeof raw.logicalPath !== "string" || typeof raw.css !== "string") {
      return refuse(systemFault("invalid-structure"));
    }
    if (!isPortableLogicalPath(raw.logicalPath)) return refuse(systemFault("invalid-logical-path"));
    const rewritten = rewriteStylesheet(
      raw.css,
      raw.logicalPath,
      byPath,
      input.compileInputId,
      referenced,
    );
    if (typeof rewritten !== "string") return refuse(rewritten);
    stylesheets.push({ logicalPath: raw.logicalPath, css: rewritten });
  }

  const emitted: RewrittenAsset[] = [...referenced].sort().map((logicalPath) => {
    const asset = byPath.get(logicalPath)!;
    return {
      logicalPath: asset.logicalPath,
      contentId: asset.projectContentId,
      byteLength: asset.bytes.byteLength,
      mimeType: asset.mimeType,
      route: finalStyleAssetRouteOf({
        compileInputId: input.compileInputId,
        contentId: asset.projectContentId,
      }),
      trustClass: asset.trustClass,
    };
  });

  return { ok: true, stylesheets, assets: emitted };
}
