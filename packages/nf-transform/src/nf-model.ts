/**
 * The normalized-file model main reads without TypeScript: `NormFile`, its spans, issue records and
 * sidecars, and restore, which issues a file from an accepted record without parsing.
 */
import type { NormNode } from "@karst/nf-core";
import {
  atomAt,
  childAt,
  childCount,
  deriveImportManifestV1,
  isIssuedContentAddressedNode,
  nodeAtPath,
} from "@karst/nf-core";
import type { ClassDegrade } from "./class-degrade";
import type { ImportBinding } from "./normalize";
import {
  restoreInlineServerFunctionSitesV1,
  type InlineServerFunctionOffsetsV1,
} from "./inline-server-function-sites";
import type { SourceCommentTableV1 } from "./source-comments";
import type { ProjectRewrite } from "./project-rewrites";
import {
  authenticatedInlineServerFunctionSitesOf,
  authenticatedNameRowsOf,
  authenticatedSourceCommentsOf,
  isNonNegativeSafeInteger,
  isSourceSpan,
  issuedScopeOf,
  issueScope,
  issueSidecars,
  sourceUseSourceFingerprint,
  spanTableOfRows,
} from "./issued-file-state";

/** One normalized project file: path + content-addressed NF + import manifest. */
export interface NormFile {
  readonly path: string;
  readonly nf: NormNode;
  /**
   * The routed value-import manifest, derived once per file from the module's import nodes
   * (`deriveImportManifestV1`): one row per non-exported value binding, a project
   * binding routed through re-exports to its declaring module. Package rows keep their specifier;
   * `buildDeclIndex` skips them by specifier.
   */
  readonly imports: ReadonlyArray<ImportBinding>;
  /**
   * Manifest rows cold derivation keeps unresolved: the target module exists (the node's target
   * stays `project`) but does not export the imported name. Consumers must not bind these rows by
   * name to another module.
   */
  readonly unresolvedProjectImports?: ReadonlyArray<ImportBinding>;
  /** Exact authored trivia, bound to this file's accepted source outside NF identity. */
  readonly sourceComments?: SourceCommentTableV1;
}

/**
 * Project normal form. Files are in canonical path order. There is no project export table: a
 * module's exports are read from its own NF ({@link exportedValueNamesV1}), and an import binds the
 * export of the module it names.
 * `autofixCount` counts synthesized import bindings (telemetry, not a gate).
 * `rewrites` explains every deterministic source repair that contributed to
 * the accepted normal form; it is derived and excluded from identity.
 */
export interface NormProject {
  readonly files: ReadonlyArray<NormFile>;
  readonly autofixCount: number;
  readonly rewrites: ReadonlyArray<ProjectRewrite>;
  /**
   * Dynamic-class degrades (KST_CLASS_STRING_NOT_STATIC) — PRICES on an admitted
   * project, never refusals. Empty when every `className` is a static literal.
   */
  readonly classDegrades: ReadonlyArray<ClassDegrade>;
}

/** A span: `[start, end)` in a file's source, in UTF-16 code units. */
export interface SpanV1 {
  readonly start: number;
  readonly end: number;
}

/** A span table row: the node at `occurrencePath` spans `[start, end)`. */
export interface SpanRowV1 extends SpanV1 {
  readonly occurrencePath: readonly number[];
}

/**
 * An issued file's span table: the span of each spanned occurrence by its dotted child-index path
 * (`""` is the module, `"0.3"` child 3 of statement 0). A node lowering synthesized has none.
 */
export type SpanTableV1 = ReadonlyMap<string, SpanV1>;

/** Exact UTF-16 source binding used by normalization-issued comment tables. */
export function sourceCommentFingerprintV1(source: string): string {
  return sourceUseSourceFingerprint(source);
}

/**
 * The stored form of a span table (`NormalizationSidecarV1.spans`): one entry per occurrence below
 * the module, in preorder (`Missing` included), 0 for a node without a span, else its length plus
 * one followed by its start less the previous span's start.
 */
function encodeSpanTable(nf: NormNode, spans: SpanTableV1): readonly number[] {
  const out: number[] = [];
  let previous = 0;
  const visit = (node: NormNode, key: string): void => {
    for (let child = 0; child < childCount(node); child += 1) {
      const at = key === "" ? `${child}` : `${key}.${child}`;
      const span = spans.get(at);
      if (span === undefined) out.push(0);
      else {
        out.push(span.end - span.start + 1, span.start - previous);
        previous = span.start;
      }
      visit(childAt(node, child), at);
    }
  };
  visit(nf, "");
  return Object.freeze(out);
}

/**
 * The span table `encodeSpanTable` stored over `nf` and `source`. A table without exactly one entry
 * per occurrence, or with a span that is not one of `source` or leaves its nearest spanned
 * ancestor's, is refused (`refuse`). An instance marker (`Instance`, `InstanceMember`) spans its
 * comment above the declaration that holds it, so only its range is checked.
 */
function decodeSpanTable(
  nf: NormNode,
  source: string,
  encoded: readonly number[],
  refuse: (detail: string) => never,
): Map<string, SpanV1> {
  if (!Array.isArray(encoded)) refuse("span table is missing");
  const spans = new Map<string, SpanV1>();
  let cursor = 0;
  let previous = 0;
  const visit = (node: NormNode, key: string, outer: SpanV1): void => {
    for (let child = 0; child < childCount(node); child += 1) {
      const at = key === "" ? `${child}` : `${key}.${child}`;
      if (cursor >= encoded.length) refuse("span table has fewer entries than the NF has nodes");
      const length = encoded[cursor++]!;
      const next = childAt(node, child);
      let span = outer;
      if (length !== 0) {
        const start = previous + encoded[cursor++]!;
        const end = start + length - 1;
        const inside =
          (start >= outer.start && end <= outer.end) ||
          next.kind === "Instance" ||
          next.kind === "InstanceMember";
        if (!isSourceSpan(source, start, end) || !inside)
          refuse(`span ${start}-${end} at ${at} is not a span of the source inside its parent's`);
        span = Object.freeze({ start, end });
        spans.set(at, span);
        previous = start;
      }
      visit(next, at, span);
    }
  };
  visit(nf, "", { start: 0, end: source.length });
  if (cursor !== encoded.length) refuse("span table has more entries than the NF has nodes");
  return spans;
}

/**
 * The span table of a file normalization issued (parsed, printed, spliced or restored), or null for
 * a copy or a reconstruction: what binds positions to its source and NF.
 */
export function issuedSpansOfV1(file: NormFile): SpanTableV1 | null {
  return issuedScopeOf(file)?.spans ?? null;
}

/** Return the exact source text that issued an authenticated normalized file. */
export function authenticatedAuthoredSourceTextOf(file: NormFile): string | null {
  return issuedScopeOf(file)?.source ?? null;
}

/**
 * A token that spells a name atom: `[start, end)` in the
 * source spells atom `atom` of the node at `occurrencePath`. `role` marks a second token of the
 * same atom: a closing tag, or a local export list entry or `export default` naming a declaration.
 * Outside NF identity and hashing, as the other sidecar rows are.
 */
export interface NameRowV1 {
  readonly start: number;
  readonly end: number;
  readonly occurrencePath: readonly number[];
  readonly atom: number;
  readonly role?: "closing" | "export";
}

/** Name rows in source order. */
export function compareNameRowsV1(left: NameRowV1, right: NameRowV1): number {
  return left.start - right.start || left.end - right.end;
}

/**
 * Restored name rows that check against `nf` and `source`: each range lies in the source, its
 * holder exists, and the range spells the holder's atom. `refuse` receives the first that does not.
 */
function checkedNameRows(
  path: string,
  nf: NormNode,
  source: string,
  rows: readonly NameRowV1[],
  refuse: (detail: string) => never,
): readonly NameRowV1[] {
  const out: NameRowV1[] = [];
  for (const row of rows) {
    const target = nodeAtPath(nf, row.occurrencePath);
    const fits =
      isNonNegativeSafeInteger(row.start) &&
      isNonNegativeSafeInteger(row.end) &&
      row.start < row.end &&
      row.end <= source.length &&
      Number.isInteger(row.atom) &&
      target !== undefined &&
      source.slice(row.start, row.end) === atomAt(target, row.atom);
    if (!fits) refuse(`name row at ${row.start}-${row.end} does not spell its atom in ${path}`);
    out.push(
      Object.freeze({
        start: row.start,
        end: row.end,
        occurrencePath: Object.freeze([...row.occurrencePath]),
        atom: row.atom,
        ...(row.role === undefined ? {} : { role: row.role }),
      }),
    );
  }
  return Object.freeze(out.sort(compareNameRowsV1));
}

/** What normalization issues for one file beyond its NF and its span table. */
interface NormalizationRecordV1 {
  readonly path: string;
  /** The one import fact the import nodes do not carry: a target module that lacks the name. */
  readonly unresolvedProjectImports?: ReadonlyArray<ImportBinding>;
  readonly sourceComments: SourceCommentTableV1;
  readonly inlineServerFunctionOffsets: readonly InlineServerFunctionOffsetsV1[];
  readonly nameRows: readonly NameRowV1[];
}

/**
 * What normalization issues for one file beyond its NF, as the restart analysis snapshot stores
 * it: the record and the whole span table, encoded (`encodeSpanTable`). The NF itself comes from
 * accepted history; the import manifest is derived from its import nodes.
 */
export interface NormalizationSidecarV1 extends NormalizationRecordV1 {
  readonly spans: readonly number[];
}

/** What normalization issues for one file beyond its NF, in memory: the span table as rows, in tree order. */
export interface IssuedNormalizationV1 extends NormalizationRecordV1 {
  readonly spans: readonly SpanRowV1[];
}

/** The issue record of a normalization-issued file without its spans, or undefined for any other file. */
function issuedRecordOf(file: NormFile): NormalizationRecordV1 | undefined {
  const comments = authenticatedSourceCommentsOf(file);
  const nameRows = authenticatedNameRowsOf(file);
  const inlineSites = authenticatedInlineServerFunctionSitesOf(file);
  if (comments === null || nameRows === null || inlineSites === null) return undefined;
  return {
    path: file.path,
    ...(file.unresolvedProjectImports === undefined
      ? {}
      : { unresolvedProjectImports: file.unresolvedProjectImports }),
    sourceComments: comments,
    inlineServerFunctionOffsets: inlineSites.map((site) => ({
      nodePath: site.nodePath,
      startOffset: site.startOffset,
      endOffset: site.endOffset,
    })),
    nameRows,
  };
}

/** The in-memory issue record of a normalization-issued file, or undefined for any other file. */
export function issuedNormalizationOfV1(file: NormFile): IssuedNormalizationV1 | undefined {
  const scope = issuedScopeOf(file);
  const record = scope === undefined ? undefined : issuedRecordOf(file);
  if (scope === undefined || record === undefined) return undefined;
  const spans: SpanRowV1[] = [];
  const at: number[] = [];
  const walk = (node: NormNode, key: string): void => {
    const span = scope.spans.get(key);
    if (span !== undefined)
      spans.push(Object.freeze({ start: span.start, end: span.end, occurrencePath: [...at] }));
    for (let child = 0; child < childCount(node); child += 1) {
      at.push(child);
      walk(childAt(node, child), key === "" ? `${child}` : `${key}.${child}`);
      at.pop();
    }
  };
  walk(file.nf, "");
  return Object.freeze({ ...record, spans: Object.freeze(spans) });
}

/** The stored sidecar of a normalization-issued file, or undefined for any other file. */
export function normalizationSidecarOfV1(file: NormFile): NormalizationSidecarV1 | undefined {
  const scope = issuedScopeOf(file);
  const record = scope === undefined ? undefined : issuedRecordOf(file);
  if (scope === undefined || record === undefined) return undefined;
  return Object.freeze({ ...record, spans: encodeSpanTable(scope.nf, scope.spans) });
}

function deeplyFrozen<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deeplyFrozen((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

/** One module of a restart restore: its accepted NF, exact source text and stored sidecar. */
export interface RestoredModuleV1 {
  readonly nf: NormNode;
  readonly source: string;
  readonly sidecar: NormalizationSidecarV1;
}

/**
 * Restart restore of a project's modules, in the given order. Each file is
 * issued as `restoreNormalizedFileV1` issues it, with its import manifest derived from its import
 * nodes (`deriveImportManifestV1`), routed across all restored modules, and the span table the
 * sidecar stores. A stored unresolved-import row must be a row of the derived manifest. Any
 * failure throws; the caller normalizes instead.
 */
export function restoreNormalizedProjectFilesV1(
  modules: readonly RestoredModuleV1[],
): readonly NormFile[] {
  const moduleByPath = new Map(modules.map((module) => [module.sidecar.path, module.nf] as const));
  const moduleAt = (path: string): NormNode | undefined => moduleByPath.get(path);
  return modules.map(({ nf, source, sidecar }) => {
    const imports = deriveImportManifestV1(sidecar.path, nf, moduleAt);
    const keys = new Set(imports.map((row) => `${row.local}\0${row.imported}\0${row.specifier}`));
    if (
      sidecar.unresolvedProjectImports?.some(
        (row) => !keys.has(`${row.local}\0${row.imported}\0${row.specifier}`),
      )
    ) {
      throw new TypeError(
        `restored normalization of ${JSON.stringify(sidecar.path)}: unresolved import names no import binding`,
      );
    }
    return issueRestoredNormalizedFile(
      nf,
      source,
      sidecar,
      (refuse) => decodeSpanTable(nf, source, sidecar.spans, refuse),
      Object.freeze(imports.map((row) => Object.freeze({ ...row }))),
    );
  });
}

/**
 * Re-issue a normalized file from its NF, an issue record and the import manifest the caller holds
 * in memory (an NF operation's printed or spliced file). A stored sidecar restores through
 * `restoreNormalizedProjectFilesV1`, which derives the manifest from the import nodes.
 */
export function restoreNormalizedFileV1(
  nf: NormNode,
  source: string,
  issued: IssuedNormalizationV1,
  imports: ReadonlyArray<ImportBinding>,
): NormFile {
  return issueRestoredNormalizedFile(
    nf,
    source,
    issued,
    (refuse) => spanTableOfRows(nf, source, issued.spans, refuse, false),
    imports,
  );
}

/**
 * Issue the normalized file that normalizing `source` would issue, from its accepted NF, an issue
 * record, its span table (`spansOf`, which refuses what does not fit the NF and source) and its
 * import manifest, without parsing. The snapshot's hash trusts the record. What the NF and source
 * can check is checked: every span lies in the source, the comment table is bound to this source,
 * every name row spells its atom, and the inline server sites are the NF's own.
 */
function issueRestoredNormalizedFile(
  nf: NormNode,
  source: string,
  issued: NormalizationRecordV1,
  spansOf: (refuse: (detail: string) => never) => Map<string, SpanV1>,
  imports: ReadonlyArray<ImportBinding>,
): NormFile {
  const path = issued.path;
  const refuse = (detail: string): never => {
    throw new TypeError(`restored normalization of ${JSON.stringify(path)}: ${detail}`);
  };
  if (nf.kind !== "Module" || !isIssuedContentAddressedNode(nf))
    refuse("NF is not an issued Module");
  // Accepted history reads source without hashing it, so this is what binds the stored record
  // to the exact source text; the scope below reuses the fingerprint it checked.
  const sourceFingerprint = sourceUseSourceFingerprint(source);
  if (
    issued.sourceComments.path !== path ||
    issued.sourceComments.sourceFingerprint !== sourceFingerprint
  ) {
    refuse("comment table names another source");
  }
  if (!Array.isArray(issued.nameRows)) refuse("name rows are missing");
  const nameRows = checkedNameRows(path, nf, source, issued.nameRows, refuse);
  const inlineSites = restoreInlineServerFunctionSitesV1(
    nf,
    path,
    issued.inlineServerFunctionOffsets,
  );
  const sourceComments = deeplyFrozen(issued.sourceComments);
  const file = Object.freeze({
    path,
    nf,
    imports,
    ...(issued.unresolvedProjectImports === undefined
      ? {}
      : { unresolvedProjectImports: Object.freeze([...issued.unresolvedProjectImports]) }),
    sourceComments,
  }) as NormFile;
  issueScope(file, source, spansOf(refuse), sourceFingerprint);
  issueSidecars(file, sourceComments, nameRows, inlineSites);
  return file;
}
