import ts from "@typescript/typescript6";

/**
 * The comment ranges of one parsed module, read at every node and token boundary in one walk.
 * Normalization reads them twice, to check catalog markers while lowering and to attach comments
 * after it; each walk visits every token of the module.
 */
export interface SourceCommentScanV1 {
  /** Every range read at a node boundary, keyed by start. Ranges inside JSX text are included. */
  readonly ranges: ReadonlyMap<number, ts.CommentRange>;
  /** The JSX text spans, in walk order. */
  readonly jsxText: readonly { readonly start: number; readonly end: number }[];
  /**
   * The ranges read at the boundaries of nodes outside JSDoc and JSX text, in first-read order
   * (each node's leading ranges, then its trailing ranges, in pre-order).
   */
  readonly outsideJsDocAndJsxText: readonly ts.CommentRange[];
}

const NO_RANGES: readonly ts.CommentRange[] = Object.freeze([]);
const scans = new WeakMap<ts.SourceFile, SourceCommentScanV1>();

/** The scan of `sf`, over `text` when it differs from the parsed text (cached only for `sf.text`). */
export function sourceCommentScanV1(sf: ts.SourceFile, text = sf.text): SourceCommentScanV1 {
  const cacheable = text === sf.text;
  const cached = cacheable ? scans.get(sf) : undefined;
  if (cached !== undefined) return cached;
  const ranges = new Map<number, ts.CommentRange>();
  const jsxText: { start: number; end: number }[] = [];
  const outside = new Map<number, ts.CommentRange>();
  // A boundary's ranges depend only on its position, and nested nodes share positions.
  const leading = new Map<number, readonly ts.CommentRange[]>();
  const trailing = new Map<number, readonly ts.CommentRange[]>();
  const read = (
    cache: Map<number, readonly ts.CommentRange[]>,
    at: number,
    scan: (text: string, pos: number) => ts.CommentRange[] | undefined,
  ): readonly ts.CommentRange[] => {
    let found = cache.get(at);
    if (found === undefined) {
      found = scan(text, at) ?? NO_RANGES;
      cache.set(at, found);
      for (const range of found) ranges.set(range.pos, range);
    }
    return found;
  };
  const visit = (node: ts.Node, outsideJsDoc: boolean): void => {
    const jsx = ts.isJsxText(node);
    if (jsx) jsxText.push({ start: node.pos, end: node.end });
    const counted = outsideJsDoc && !jsx && !ts.isJSDoc(node);
    const before = read(leading, node.pos, ts.getLeadingCommentRanges);
    const after = read(trailing, node.end, ts.getTrailingCommentRanges);
    if (counted) {
      for (const range of before) if (!outside.has(range.pos)) outside.set(range.pos, range);
      for (const range of after) if (!outside.has(range.pos)) outside.set(range.pos, range);
    }
    for (const child of node.getChildren(sf)) visit(child, counted);
  };
  visit(sf, true);
  const scan: SourceCommentScanV1 = Object.freeze({
    ranges,
    jsxText: Object.freeze(jsxText),
    outsideJsDocAndJsxText: Object.freeze([...outside.values()]),
  });
  if (cacheable) scans.set(sf, scan);
  return scan;
}
