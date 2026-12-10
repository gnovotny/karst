/** Source correspondence issued from the executor's own canonical print. */
import { childAt, collectInlineServerFunctionSites, type NormNode } from "@karst/nf-core";
import {
  commentOccurrencesV1,
  compareNameRowsV1,
  restoreNormalizedFileV1,
  sourceCommentFingerprintV1,
  spanRolesV1,
  type NameRowV1,
  type NormFile,
  type SpanRowV1,
  type SpanV1,
} from "../project";
import type { PrintedNameSpan, PrintedOccurrenceSpan } from "../print";
import { issuePrintedSourceCommentsV1, type PrintedSourceCommentsV1 } from "../source-comments";
import { refuseNf } from "./refusal";

function at(root: NormNode, path: readonly number[]): NormNode | undefined {
  let node: NormNode | undefined = root;
  for (const index of path) {
    node = childAt(node, index);
    if (node === undefined) return undefined;
  }
  return node;
}

/** Child-index paths in tree order: an ancestor before its descendants, siblings by index. */
export function compareOccurrencePaths(left: readonly number[], right: readonly number[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

/** A site path (`root.0.3`) as child indices. */
export const sitePathIndices = (path: string): number[] =>
  path === "root" ? [] : path.slice(5).split(".").map(Number);

/**
 * The span table rows of printed spans, in tree order, each trimmed of white space, and the name
 * rows of the printed name tokens `names`. `spans` and `names` may cover part of the file (a
 * spliced unit); offsets are in `source`.
 */
export function printedOccurrenceRowsV1(
  file: NormFile,
  source: string,
  spans: readonly PrintedOccurrenceSpan[],
  names: readonly PrintedNameSpan[],
): { readonly spans: readonly SpanRowV1[]; readonly names: readonly NameRowV1[] } {
  const unique = [...new Map(spans.map((span) => [span.occurrencePath, span])).values()];
  const rows = unique.map((span): SpanRowV1 => {
    const occurrencePath = sitePathIndices(span.occurrencePath);
    if (at(file.nf, occurrencePath)?.id !== span.id) {
      refuseNf(
        "unsupported-construct",
        file.path,
        "the canonical printer changed an occurrence's node identity",
      );
    }
    let start = span.startOffset;
    let end = span.endOffset;
    while (/\s/.test(source[start] ?? "") && start < end) start++;
    while (/\s/.test(source[end - 1] ?? "") && start < end) end--;
    return { start, end, occurrencePath };
  });
  rows.sort((left, right) => compareOccurrencePaths(left.occurrencePath, right.occurrencePath));
  const nameRows: NameRowV1[] = names
    .map((name) => ({
      start: name.start,
      end: name.end,
      occurrencePath: sitePathIndices(name.occurrencePath),
      atom: name.atom,
      ...(name.role === undefined ? {} : { role: name.role }),
    }))
    .sort(compareNameRowsV1);
  return { spans: rows, names: nameRows };
}

/** Package-private: callers must supply the executor printer's exact spans. */
export function issuePrintedNormFileV1(
  file: NormFile,
  source: string,
  printedSpans: readonly PrintedOccurrenceSpan[],
  printedNames: readonly PrintedNameSpan[],
  comments?: PrintedSourceCommentsV1,
): NormFile {
  const { spans, names } = printedOccurrenceRowsV1(file, source, printedSpans, printedNames);
  const table = new Map<string, SpanV1>(spans.map((row) => [row.occurrencePath.join("."), row]));
  const inline = collectInlineServerFunctionSites(file.nf, file.path).map((site) => {
    const row = table.get(site.nodePath.join("."));
    if (row === undefined || row.start >= row.end)
      refuseNf(
        "unsupported-construct",
        file.path,
        "the canonical printer omitted an inline server function occurrence",
      );
    return { nodePath: site.nodePath, startOffset: row.start, endOffset: row.end };
  });
  // Comment owners and anchors as normalization of the printed text selects them from its spans.
  let sourceComments;
  if (comments === undefined) {
    sourceComments = {
      path: file.path,
      sourceFingerprint: sourceCommentFingerprintV1(source),
      rows: [],
    };
  } else {
    const { owners, anchors } = commentOccurrencesV1(
      file.nf,
      spanRolesV1(file.path, file.nf, table),
    );
    sourceComments = issuePrintedSourceCommentsV1(comments, source, file.nf, owners, anchors);
  }
  return restoreNormalizedFileV1(
    file.nf,
    source,
    {
      path: file.path,
      ...(file.unresolvedProjectImports === undefined
        ? {}
        : { unresolvedProjectImports: file.unresolvedProjectImports }),
      spans,
      sourceComments,
      inlineServerFunctionOffsets: inline,
      nameRows: names,
    },
    file.imports,
  );
}
