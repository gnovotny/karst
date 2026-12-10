/**
 * The issued state of normalized files, private to nf-transform (no package subpath): the scope
 * and authenticated sidecars normalization or restore issues for a file, the only functions that
 * issue them (`issueScope`, `issueSidecars`), and their readers. A file made any other way reads as
 * not issued.
 */
import type { NormNode } from "@karst/nf-core";
import { bytesToHex, sha256 } from "@karst/crypto";
import {
  moduleStatements,
  nodeAtPath,
  type NormalizedInlineServerFunctionSite,
} from "@karst/nf-core";
import type { SourceCommentTableV1 } from "./source-comments";
import type { NameRowV1, NormFile, SpanRowV1, SpanTableV1, SpanV1 } from "./nf-model";

const SOURCE_USE_SOURCE_FINGERPRINT_DOMAIN = new TextEncoder().encode(
  "source-use-provenance-source-v1\0",
);

export interface IssuedScope {
  readonly file: NormFile;
  readonly path: string;
  readonly nf: NormNode;
  readonly nfId: string;
  readonly source: string;
  readonly sourceFingerprint: string;
  readonly spans: SpanTableV1;
}
const ISSUED_SCOPES = new WeakMap<object, IssuedScope>();

const AUTHENTICATED_SOURCE_COMMENTS = new WeakMap<object, SourceCommentTableV1>();
const AUTHENTICATED_NAME_ROWS = new WeakMap<object, readonly NameRowV1[]>();

const AUTHENTICATED_INLINE_SERVER_FUNCTION_SITES = new WeakMap<
  object,
  readonly NormalizedInlineServerFunctionSite[]
>();
const NORMALIZED_TOP_LEVEL_DECLARATIONS = new WeakMap<object, ReadonlySet<NormNode>>();

export function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isUtf16Boundary(source: string, offset: number): boolean {
  if (offset <= 0 || offset >= source.length) return true;
  const before = source.charCodeAt(offset - 1);
  const after = source.charCodeAt(offset);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}

/** Whether `[start, end)` is a span of `source`: in it, on UTF-16 boundaries, possibly empty. */
export function isSourceSpan(source: string, start: unknown, end: unknown): boolean {
  return (
    isNonNegativeSafeInteger(start) &&
    isNonNegativeSafeInteger(end) &&
    start <= end &&
    end <= source.length &&
    isUtf16Boundary(source, start) &&
    isUtf16Boundary(source, end)
  );
}

export function sourceUseSourceFingerprint(source: string): string {
  const payload = new Uint8Array(SOURCE_USE_SOURCE_FINGERPRINT_DOMAIN.length + source.length * 2);
  payload.set(SOURCE_USE_SOURCE_FINGERPRINT_DOMAIN);
  let offset = SOURCE_USE_SOURCE_FINGERPRINT_DOMAIN.length;
  for (let index = 0; index < source.length; index += 1) {
    const codeUnit = source.charCodeAt(index);
    payload[offset] = codeUnit >>> 8;
    payload[offset + 1] = codeUnit & 0xff;
    offset += 2;
  }
  return `sha256:${bytesToHex(sha256(payload))}`;
}

/**
 * The span table of `rows` over `nf` and `source`. A row whose span is not one of `source`, or
 * (unless the rows were read from the tree itself, `fromTree`) whose path names no node, is refused
 * (`refuse`); of two rows for one occurrence the later wins.
 */
export function spanTableOfRows(
  nf: NormNode,
  source: string,
  rows: Iterable<SpanRowV1>,
  refuse: (detail: string) => never,
  fromTree: boolean,
): Map<string, SpanV1> {
  const spans = new Map<string, SpanV1>();
  for (const row of rows) {
    if (!isSourceSpan(source, row.start, row.end))
      refuse(`span ${row.start}-${row.end} is not a span of the source`);
    if (!fromTree && nodeAtPath(nf, row.occurrencePath) === undefined)
      refuse(`span row ${row.occurrencePath.join(".")} names no NF node`);
    spans.set(row.occurrencePath.join("."), Object.freeze({ start: row.start, end: row.end }));
  }
  return spans;
}

/** Issue `file` as the file of `source` with the span table `spans`; the module spans the whole source. */
export function issueScope(
  file: NormFile,
  source: string,
  spans: Map<string, SpanV1>,
  /** `sourceUseSourceFingerprint(source)`, when the caller already computed it. */
  sourceFingerprint: string = sourceUseSourceFingerprint(source),
): void {
  spans.set("", Object.freeze({ start: 0, end: source.length }));
  ISSUED_SCOPES.set(
    file,
    Object.freeze({
      file,
      path: file.path,
      nf: file.nf,
      nfId: file.nf.id,
      source,
      sourceFingerprint,
      spans,
    }),
  );
}

/** Issue `file`'s authenticated sidecars, after its scope (`issueScope`). */
export function issueSidecars(
  file: NormFile,
  sourceComments: SourceCommentTableV1,
  nameRows: readonly NameRowV1[],
  inlineSites: readonly NormalizedInlineServerFunctionSite[],
): void {
  AUTHENTICATED_SOURCE_COMMENTS.set(file, sourceComments);
  AUTHENTICATED_NAME_ROWS.set(file, nameRows);
  AUTHENTICATED_INLINE_SERVER_FUNCTION_SITES.set(file, inlineSites);
  NORMALIZED_TOP_LEVEL_DECLARATIONS.set(file, new Set(moduleStatements(file.nf)));
}

/** The scope of the exact normalization-issued file object and NF, or undefined. */
export function issuedScopeOf(file: NormFile): IssuedScope | undefined {
  if (file === null || typeof file !== "object") return undefined;
  const scope = ISSUED_SCOPES.get(file);
  return scope === undefined ||
    scope.file !== file ||
    file.path !== scope.path ||
    file.nf !== scope.nf ||
    file.nf.id !== scope.nfId
    ? undefined
    : scope;
}

/**
 * The inline server function sites of a normalization-issued file, with offsets into its own
 * source. Null for a copied or reconstructed file; `inlineServerFunctionSitesOf(nf, path)` gives
 * any file's sites without offsets.
 */
export function authenticatedInlineServerFunctionSitesOf(
  file: NormFile,
): readonly NormalizedInlineServerFunctionSite[] | null {
  if (issuedScopeOf(file) === undefined) return null;
  return AUTHENTICATED_INLINE_SERVER_FUNCTION_SITES.get(file) ?? null;
}

/** Exact table only for a normalization-issued file bound to its source and NF. */
export function authenticatedSourceCommentsOf(file: NormFile): SourceCommentTableV1 | null {
  if (issuedScopeOf(file) === undefined) return null;
  const issued = AUTHENTICATED_SOURCE_COMMENTS.get(file);
  return issued !== undefined && file.sourceComments === issued ? issued : null;
}

/** The name rows of a normalization-issued file bound to its source and NF. */
export function authenticatedNameRowsOf(file: NormFile): readonly NameRowV1[] | null {
  if (issuedScopeOf(file) === undefined) return null;
  return AUTHENTICATED_NAME_ROWS.get(file) ?? null;
}

/** @internal Exact O(1) membership in a normalization-produced file's top-level roster. */
export function normalizedFileOwnsDeclarationV1(file: NormFile, declaration: NormNode): boolean {
  return (
    issuedScopeOf(file) !== undefined &&
    NORMALIZED_TOP_LEVEL_DECLARATIONS.get(file)?.has(declaration) === true
  );
}
