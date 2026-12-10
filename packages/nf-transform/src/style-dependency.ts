import {
  isCanonicalId,
  hashCanonicalId,
  canonicalBytewiseCompare,
  idToDigest,
  uvarint,
} from "@karst/crypto";
/**
 * Unreachable style style-graph records. Live format-4 projects do not
 * construct or persist these; {@link normalizeProject} stays on v1.
 */
import { NormalizeError } from "./proto";

export { canonicalBytewiseCompare };

const GRAPH_DOMAIN = "style-dependency-graph-v1";
const utf8 = new TextEncoder();

declare const styleDependencyGraphIdBrand: unique symbol;
declare const projectCandidateSetIdBrand: unique symbol;

export type StyleDependencyGraphId = `b3:${string}` & {
  readonly [styleDependencyGraphIdBrand]: true;
};

export type ProjectCandidateSetId = `b3:${string}` & {
  readonly [projectCandidateSetIdBrand]: true;
};

export type StyleInputTrustClass = "open-workspace" | "pinned-package" | "catalog-owned";
export type CandidateDiscoveryMode = "nf" | "tailwind-scanner";
export type StyleDependencyKind = "css" | "scanner-document" | "asset";
export type StyleResolutionKind = "project-relative" | "package" | "catalog";

/** Migrated format-4 heads stay explicit NF. New format-5 projects default to scanner. */
export const UNSELECTED_CANDIDATE_DISCOVERY: CandidateDiscoveryMode = "nf";
export const DEFAULT_CANDIDATE_DISCOVERY: CandidateDiscoveryMode = "tailwind-scanner";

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

const TRUST_FOR_RESOLUTION: Readonly<Record<StyleResolutionKind, StyleInputTrustClass>> = {
  "project-relative": "open-workspace",
  package: "pinned-package",
  catalog: "catalog-owned",
};

const SOURCE_TUPLE_ARITY = 7;
const EDGE_TUPLE_ARITY = 3;

export interface StyleDependencySource {
  readonly logicalPath: string;
  readonly contentId: `b3:${string}`;
  readonly byteLength: number;
  readonly kind: StyleDependencyKind;
  readonly trustClass: StyleInputTrustClass;
  readonly resolutionKind: StyleResolutionKind;
  readonly mimeType?: string;
}

export interface StyleDependencyEdge {
  readonly importer: string;
  readonly logicalPath: string;
  readonly resolutionKind: StyleResolutionKind;
}

export interface StyleDependencySourceDraft {
  readonly logicalPath: string;
  readonly contentId: string;
  readonly byteLength: number;
  readonly kind: StyleDependencyKind;
  readonly trustClass?: StyleInputTrustClass;
  readonly resolutionKind: StyleResolutionKind;
  readonly mimeType?: string;
  readonly importer?: string;
}

export interface CanonicalStyleDependencyGraph {
  readonly sources: readonly StyleDependencySource[];
  readonly edges: readonly StyleDependencyEdge[];
}

/** Karst's style graph builders set the trust class and the discovery mode, so every refusal here is a system fault. */
export class StyleDependencyError extends Error {
  readonly fault = "system" as const;

  constructor(
    readonly code:
      | "KST_STYLE_TRUST_CLASS_MISSING"
      | "KST_STYLE_TRUST_CLASS_CONFLICT"
      | "KST_CANDIDATE_DISCOVERY_MODE_INVALID",
    message: string,
    readonly repair: {
      readonly id: "classify-style-trust" | "reconcile-style-trust" | "refresh-candidate-discovery";
      readonly params: Readonly<Record<string, string>>;
    },
  ) {
    super(`${code}: ${message}`);
    this.name = "StyleDependencyError";
  }
}

export type StyleDependencyGraphErrorReason =
  | "duplicate-logical-path"
  | "invalid-logical-path"
  | "invalid-content-id"
  | "invalid-byte-length"
  | "invalid-structure"
  | "invalid-text"
  | "invalid-style-dependency-kind"
  | "invalid-style-resolution-kind"
  | "invalid-style-trust-class"
  | "invalid-style-dependency-graph-id"
  | "invalid-project-candidate-set-id";

export type StyleDependencyGraphErrorField =
  | "graphId"
  | "candidateSetId"
  | "drafts"
  | "logicalPath"
  | "importer"
  | "contentId"
  | "byteLength"
  | "mimeType"
  | "kind"
  | "resolutionKind"
  | "trustClass";

const REPORT_SYSTEM_FAULT = Object.freeze({ id: "report-system-fault" as const });

/**
 * Typed internal graph canonicalizer refusal. Always KST_INTERNAL_FAULT / system /
 * report-system-fault. The diagnostic names a closed reason and may name a
 * safe field label; it never includes the untrusted value. Task 1b authoring
 * decode of closed-enum values uses the authoring-change code; checkpoint/WAL
 * decode retains KST_INTERNAL_FAULT.
 */
export class StyleDependencyGraphError extends NormalizeError {
  constructor(
    readonly reason: StyleDependencyGraphErrorReason,
    readonly field?: StyleDependencyGraphErrorField,
  ) {
    super("KST_INTERNAL_FAULT", `style dependency graph refused (${reason})`, REPORT_SYSTEM_FAULT, {
      fault: "system",
    });
    this.name = "StyleDependencyGraphError";
  }
}

export function refuseStyleGraph(
  reason: StyleDependencyGraphErrorReason,
  field?: StyleDependencyGraphErrorField,
): never {
  throw new StyleDependencyGraphError(reason, field);
}

export function isIdentityRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isIdentityArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function isPrimitiveString(value: unknown): value is string {
  return typeof value === "string";
}

export function isNonemptyPrimitiveString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function isExactContentId(value: unknown): value is `b3:${string}` {
  return typeof value === "string" && isCanonicalId("b3:", value);
}

export function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isPortableLogicalPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.startsWith("/") || value.includes("\\") || value.includes("\0")) {
    return false;
  }
  if (/^[a-zA-Z]:/.test(value) || value.includes("://")) return false;
  const parts = value.split("/");
  return parts.every((part) => part.length > 0 && part !== "." && part !== "..");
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

function compareLogicalPath(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

function isStyleDependencyKind(value: unknown): value is StyleDependencyKind {
  return typeof value === "string" && STYLE_DEPENDENCY_KINDS.has(value as StyleDependencyKind);
}

function isStyleResolutionKind(value: unknown): value is StyleResolutionKind {
  return typeof value === "string" && STYLE_RESOLUTION_KINDS.has(value as StyleResolutionKind);
}

function isStyleInputTrustClass(value: unknown): value is StyleInputTrustClass {
  return typeof value === "string" && STYLE_TRUST_CLASSES.has(value as StyleInputTrustClass);
}

function recordedTrust(resolutionKind: StyleResolutionKind): StyleInputTrustClass {
  return TRUST_FOR_RESOLUTION[resolutionKind];
}

function sourceIdentityKey(source: StyleDependencySource): string {
  return [
    source.logicalPath,
    source.contentId,
    String(source.byteLength),
    source.kind,
    source.trustClass,
    source.resolutionKind,
    source.mimeType ?? "",
  ].join("\0");
}

function compareEdge(left: StyleDependencyEdge, right: StyleDependencyEdge): number {
  return (
    compareLogicalPath(left.importer, right.importer) ||
    compareLogicalPath(left.logicalPath, right.logicalPath) ||
    compareLogicalPath(left.resolutionKind, right.resolutionKind)
  );
}

function admitSource(draft: unknown): StyleDependencySource {
  if (!isIdentityRecord(draft)) {
    refuseStyleGraph("invalid-structure", "drafts");
  }
  if (!isPrimitiveString(draft.logicalPath)) {
    refuseStyleGraph("invalid-text", "logicalPath");
  }
  if (!isPortableLogicalPath(draft.logicalPath)) {
    refuseStyleGraph("invalid-logical-path", "logicalPath");
  }
  if (draft.importer !== undefined) {
    if (!isPrimitiveString(draft.importer)) {
      refuseStyleGraph("invalid-text", "importer");
    }
    if (!isPortableLogicalPath(draft.importer)) {
      refuseStyleGraph("invalid-logical-path", "importer");
    }
  }
  if (!isExactContentId(draft.contentId)) {
    refuseStyleGraph("invalid-content-id", "contentId");
  }
  if (!isNonNegativeSafeInteger(draft.byteLength)) {
    refuseStyleGraph("invalid-byte-length", "byteLength");
  }
  if (!isStyleDependencyKind(draft.kind)) {
    refuseStyleGraph("invalid-style-dependency-kind", "kind");
  }
  if (!isStyleResolutionKind(draft.resolutionKind)) {
    refuseStyleGraph("invalid-style-resolution-kind", "resolutionKind");
  }
  if (draft.trustClass === undefined) {
    throw new StyleDependencyError(
      "KST_STYLE_TRUST_CLASS_MISSING",
      `admitted style input is missing StyleInputTrustClass: ${draft.logicalPath}`,
      { id: "classify-style-trust", params: { logicalPath: draft.logicalPath } },
    );
  }
  if (!isStyleInputTrustClass(draft.trustClass)) {
    refuseStyleGraph("invalid-style-trust-class", "trustClass");
  }
  const recorded = recordedTrust(draft.resolutionKind);
  if (draft.trustClass !== recorded) {
    throw new StyleDependencyError(
      "KST_STYLE_TRUST_CLASS_CONFLICT",
      `admitted style input has contradictory StyleInputTrustClass: ${draft.logicalPath}`,
      {
        id: "reconcile-style-trust",
        params: {
          logicalPath: draft.logicalPath,
          claimed: draft.trustClass,
          recorded,
        },
      },
    );
  }
  if (draft.mimeType !== undefined && !isNonemptyPrimitiveString(draft.mimeType)) {
    refuseStyleGraph("invalid-text", "mimeType");
  }
  return Object.freeze({
    logicalPath: draft.logicalPath,
    contentId: draft.contentId,
    byteLength: draft.byteLength,
    kind: draft.kind,
    trustClass: draft.trustClass,
    resolutionKind: draft.resolutionKind,
    ...(draft.mimeType === undefined ? {} : { mimeType: draft.mimeType }),
  });
}

function candidateDiscoverySnapshot(value: unknown): string {
  if (value === null) return "<null>";
  if (typeof value === "string") return value;
  return `<${typeof value}>`;
}

export function asCandidateDiscoveryMode(value: unknown): CandidateDiscoveryMode {
  if (value === "nf" || value === "tailwind-scanner") return value;
  throw new StyleDependencyError(
    "KST_CANDIDATE_DISCOVERY_MODE_INVALID",
    "candidateDiscovery names an invalid mode",
    {
      id: "refresh-candidate-discovery",
      params: { tool: "candidateDiscovery", snapshot: candidateDiscoverySnapshot(value) },
    },
  );
}

export function asStyleDependencyGraphId(value: unknown): StyleDependencyGraphId {
  if (!isExactContentId(value)) {
    refuseStyleGraph("invalid-style-dependency-graph-id", "graphId");
  }
  return value as StyleDependencyGraphId;
}

export function asProjectCandidateSetId(value: unknown): ProjectCandidateSetId {
  if (!isExactContentId(value)) {
    refuseStyleGraph("invalid-project-candidate-set-id", "candidateSetId");
  }
  return value as ProjectCandidateSetId;
}

export function canonicalStyleDependencyGraph(
  drafts: readonly StyleDependencySourceDraft[],
): CanonicalStyleDependencyGraph {
  if (!isIdentityArray(drafts)) {
    refuseStyleGraph("invalid-structure", "drafts");
  }
  const sourcesByPath = new Map<string, StyleDependencySource>();
  const edges: StyleDependencyEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const draft of drafts) {
    const admitted = admitSource(draft);
    const existing = sourcesByPath.get(admitted.logicalPath);
    if (existing !== undefined && sourceIdentityKey(existing) !== sourceIdentityKey(admitted)) {
      refuseStyleGraph("duplicate-logical-path");
    }
    if (existing === undefined) sourcesByPath.set(admitted.logicalPath, admitted);
    if (draft.importer !== undefined) {
      const edge: StyleDependencyEdge = Object.freeze({
        importer: draft.importer,
        logicalPath: admitted.logicalPath,
        resolutionKind: admitted.resolutionKind,
      });
      const key = `${edge.importer}\0${edge.logicalPath}\0${edge.resolutionKind}`;
      if (!edgeKeys.has(key)) {
        edgeKeys.add(key);
        edges.push(edge);
      }
    }
  }
  return {
    sources: Object.freeze(
      [...sourcesByPath.values()].sort((left, right) =>
        compareLogicalPath(left.logicalPath, right.logicalPath),
      ),
    ),
    edges: Object.freeze([...edges].sort(compareEdge)),
  };
}

function encodeCanonicalStyleDependencyGraph(graph: CanonicalStyleDependencyGraph): Uint8Array {
  const parts: Uint8Array[] = [
    utf8.encode(GRAPH_DOMAIN),
    Uint8Array.of(0),
    uvarint(graph.sources.length),
  ];
  for (const source of graph.sources) {
    parts.push(
      uvarint(SOURCE_TUPLE_ARITY),
      ...framedText(source.logicalPath),
      idToDigest(source.contentId),
      ...framedText(source.kind),
      ...framedText(source.trustClass),
      ...framedText(source.resolutionKind),
      uvarint(source.byteLength),
      ...framedText(source.mimeType ?? ""),
    );
  }
  parts.push(uvarint(graph.edges.length));
  for (const edge of graph.edges) {
    parts.push(
      uvarint(EDGE_TUPLE_ARITY),
      ...framedText(edge.importer),
      ...framedText(edge.logicalPath),
      ...framedText(edge.resolutionKind),
    );
  }
  return join(parts);
}

/**
 * Canonical graph payload. Logical paths and content hashes only; host cwd,
 * absolute paths, and original directory order are not framed. Source tuples
 * are arity 7; edge tuples are arity 3.
 */
export function styleDependencyGraphPayload(
  drafts: readonly StyleDependencySourceDraft[],
): Uint8Array {
  return encodeCanonicalStyleDependencyGraph(canonicalStyleDependencyGraph(drafts));
}

export async function styleDependencyGraphIdOf(
  drafts: readonly StyleDependencySourceDraft[],
): Promise<StyleDependencyGraphId> {
  const contentId = hashCanonicalId("b3:", styleDependencyGraphPayload(drafts));
  return asStyleDependencyGraphId(contentId);
}
