/** Source-bound comments emitted at the printer's existing occurrence anchors. */
import { NormalizeError } from "./proto";
import {
  sourceCommentRowV1,
  type SourceCommentRowV1,
  type SourceCommentTableV1,
} from "./source-comments";

export interface CommentPrintSinkV1 {
  readonly offset: number;
  readonly indent: string;
  readonly endsWithSpace: boolean;
  /** Whether the text written so far ends with an empty line. */
  readonly endsWithBlankLine: boolean;
  /** Whether nothing but whitespace follows the start of the text or the last `{`. */
  readonly opensScope: boolean;
  checkLineBreak(row: SourceCommentRowV1, addsLineBreak: boolean): void;
  write(text: string): void;
  requireLineBreak(): void;
}

/** A comment outside JSX attributes, which the statement-level printer places. */
const plain = (row: SourceCommentRowV1): boolean => row.jsxAttribute === undefined;

/** An inline comment printed at `anchor` of the node at `path`. */
const inlineAt = (row: SourceCommentRowV1, path: string, anchor: string): boolean =>
  row.placement === "inline" &&
  row.jsxAttribute === undefined &&
  row.printAnchorOccurrencePath === path &&
  row.printInlineAnchor === anchor;

/** The side of its owner that a direct comment prints on; inline comments print within. */
const directSide = (row: SourceCommentRowV1): "before" | "after" | undefined =>
  row.placement === "leading" || (row.placement === "directive" && row.directiveSide === "before")
    ? "before"
    : row.placement === "trailing" ||
        (row.placement === "directive" && row.directiveSide === "after")
      ? "after"
      : undefined;

/**
 * A note before a statement starts after an empty line unless it opens its scope, so it prints
 * as a note after the previous statement does: normalization of the printed text anchors a note
 * after the nearest statement before it, and one gap prints one way whichever side anchors it.
 */
const separateNote = (sink: CommentPrintSinkV1): void => {
  if (!sink.opensScope && !sink.endsWithBlankLine) sink.write("\n");
};

/** Notes print outside a statement's own comments: before its leading ones, after its trailing ones. */
const scopedFirst = (
  rows: readonly SourceCommentRowV1[],
  first: boolean,
): readonly SourceCommentRowV1[] => {
  const notes = rows.filter((row) => row.placement === "scoped");
  if (notes.length === 0 || notes.length === rows.length) return rows;
  const direct = rows.filter((row) => row.placement !== "scoped");
  return first ? [...notes, ...direct] : [...direct, ...notes];
};

export class PrintedCommentsV1 {
  private readonly consumed = new Set<SourceCommentRowV1>();
  private readonly emitted: SourceCommentRowV1[] = [];
  /** The table's rows in order; an import binding the print omits gives its comments a surviving slot. */
  private readonly current: SourceCommentRowV1[];

  constructor(
    readonly table: SourceCommentTableV1,
    source: string,
  ) {
    this.current = [...table.rows];
    const ranges = new Set<string>();
    for (const row of table.rows) {
      const range = `${row.start}:${row.end}`;
      if (ranges.has(range)) this.refuse(row);
      ranges.add(range);
      if (row.printSupport !== "supported" || source.slice(row.start, row.end) !== row.text) {
        this.refuse(row, row.printRefusalReason ?? "unsupported-placement");
      }
    }
  }

  refuse(row: SourceCommentRowV1 | undefined, reason = "attachment-mismatch"): never {
    throw new NormalizeError(
      "KST_COMMENT_PLACEMENT_UNSUPPORTED",
      `cannot print comments in ${this.table.path}: ${reason}`,
      {
        id: "edit-comment-placement",
        params: { path: this.table.path, start: row?.start ?? 0, end: row?.end ?? 0, reason },
      },
    );
  }

  private rows(predicate: (row: SourceCommentRowV1) => boolean): SourceCommentRowV1[] {
    return this.current.filter((row) => !this.consumed.has(row) && predicate(row));
  }

  private emit(row: SourceCommentRowV1, sink: CommentPrintSinkV1): void {
    if (this.consumed.has(row)) this.refuse(row);
    sink.checkLineBreak(row, row.style === "line" || /[\r\n\u2028\u2029]/.test(row.text));
    const start = sink.offset;
    sink.write(row.text);
    this.emitted.push({ ...row, start, end: sink.offset });
    this.consumed.add(row);
  }

  header(sink: CommentPrintSinkV1): void {
    for (const row of this.rows(
      (row) =>
        row.printHeader === true ||
        (row.placement === "scoped" &&
          row.ownerOccurrencePath === "root" &&
          row.printAnchorOccurrencePath === undefined),
    )) {
      this.emit(row, sink);
      sink.write("\n");
    }
  }

  /**
   * Comments before the node at `path`: its notes, then its leading comments and the inline ones
   * anchored before it, in source order. Leading and inline rows at one path come from adjacent
   * source comments (two block comments between `=` and a type), so any other order swaps them on
   * every print.
   * `inlineBlock`: a type node's leading block comment stays on the type's line, before it.
   */
  before(path: string, pad: string, sink: CommentPrintSinkV1, inlineBlock = false): void {
    const rows = this.rows(
      (row) =>
        inlineAt(row, path, "before") ||
        (plain(row) &&
          (row.placement === "scoped"
            ? row.printAnchorOccurrencePath === path && row.printAnchorSide === "before"
            : row.ownerOccurrencePath === path && directSide(row) === "before")),
    );
    for (const row of scopedFirst(rows, true)) {
      if (row.placement === "inline") {
        this.emitInline(row, sink);
        continue;
      }
      if (row.placement === "scoped") separateNote(sink);
      if (inlineBlock && row.placement !== "scoped" && row.style === "block") {
        sink.write(pad);
        this.emit(row, sink);
        sink.write(" ");
        continue;
      }
      sink.checkLineBreak(row, true);
      // In a type, `<// c` would scan as JSX `</`: a line comment never touches the token before it.
      if (inlineBlock && row.style === "line" && !sink.endsWithSpace) sink.write(" ");
      sink.write(pad);
      this.emit(row, sink);
      sink.write(row.placement === "scoped" ? "\n\n" : "\n");
    }
  }

  after(path: string, sink: CommentPrintSinkV1): void {
    const rows = this.rows(
      (row) =>
        plain(row) &&
        (row.placement === "scoped"
          ? row.printAnchorOccurrencePath === path && row.printAnchorSide === "after"
          : row.ownerOccurrencePath === path && directSide(row) === "after"),
    );
    // Every note takes the statement's indent, not the line a previous note ended.
    const indent = sink.indent;
    let noteEnded = false;
    for (const row of scopedFirst(rows, false)) {
      if (row.placement === "scoped") {
        sink.checkLineBreak(row, true);
        // A note ends its own line; one more line feed leaves one empty line.
        sink.write(`${noteEnded ? "\n" : "\n\n"}${indent}`);
        this.emit(row, sink);
        sink.write("\n");
        noteEnded = true;
      } else {
        sink.write(" ");
        this.emit(row, sink);
        if (row.style === "line") sink.requireLineBreak();
      }
    }
    this.inline(path, "after", sink);
  }

  inline(path: string, anchor: string, sink: CommentPrintSinkV1): void {
    for (const row of this.rows((row) => inlineAt(row, path, anchor))) this.emitInline(row, sink);
  }

  private emitInline(row: SourceCommentRowV1, sink: CommentPrintSinkV1): void {
    if (!sink.endsWithSpace) sink.write(" ");
    this.emit(row, sink);
    sink.write(row.style === "line" ? "\n" : " ");
  }

  emptyBlock(path: string, pad: string, sink: CommentPrintSinkV1): void {
    const rows = this.rows(
      (row) =>
        row.placement === "scoped" &&
        row.printAnchorOccurrencePath === path &&
        row.printAnchorSide === "inside",
    );
    const multiline = rows.some((row) => row.printInsideMultiline === true);
    for (const row of rows) {
      sink.write(multiline ? `\n${pad}  ` : " ");
      this.emit(row, sink);
    }
    if (rows.length > 0) sink.write(multiline ? `\n${pad}` : " ");
  }

  /** Whether a direct comment trails the node at `path`. */
  hasAfter(path: string): boolean {
    return this.table.rows.some(
      (row) =>
        plain(row) &&
        row.placement !== "scoped" &&
        row.ownerOccurrencePath === path &&
        directSide(row) === "after",
    );
  }

  hasAttributes(path: string): boolean {
    return this.table.rows.some(
      (row) => row.ownerOccurrencePath === path && row.jsxAttribute !== undefined,
    );
  }

  attribute(path: string, name: string, side: string, pad: string, sink: CommentPrintSinkV1): void {
    for (const row of this.rows(
      (row) =>
        row.ownerOccurrencePath === path &&
        row.jsxAttribute === name &&
        row.jsxAttributeSide === side,
    )) {
      if (side === "before") sink.write(`\n${pad}`);
      if (side === "after" || side === "value-after") sink.write(" ");
      this.emit(row, sink);
      if (side === "value-before") sink.write(row.style === "line" ? `\n${pad}  ` : " ");
      if (side === "value-after" && row.style === "line") sink.write(`\n${pad}`);
    }
  }

  hasAttributeValue(path: string, name: string): boolean {
    return this.table.rows.some(
      (row) =>
        row.ownerOccurrencePath === path &&
        row.jsxAttribute === name &&
        (row.jsxAttributeSide === "value-before" || row.jsxAttributeSide === "value-after"),
    );
  }

  hasJsx(path: string): boolean {
    return this.table.rows.some(
      (row) => row.ownerOccurrencePath === path && row.placement === "jsx",
    );
  }

  jsx(path: string, side: string, sink: CommentPrintSinkV1): void {
    for (const row of this.rows(
      (row) =>
        row.ownerOccurrencePath === path && row.placement === "jsx" && row.printJsxSide === side,
    )) {
      sink.write("{");
      this.emit(row, sink);
      sink.write("}");
    }
  }

  /**
   * Before the import statement of the node at `path` writes `bindings`, give
   * each comment whose token the print omits the slot that
   * cold normalization of the printed statement reads. A binding's comments go
   * after the nearest printed binding before it in `order`, else before the
   * nearest one after it, else inside empty braces. A comment after a `type`
   * keyword that now belongs to the statement, or no longer exists, takes the
   * nearest printed keyword. An edit that removes a binding's last use keeps
   * its comments in the statement, in table order.
   */
  omitImportTokens(
    path: string,
    bindings: readonly { readonly local: string; readonly typeKeyword: boolean }[],
    typeOnly: boolean,
    order: (left: string, right: string) => number,
  ): void {
    const printed = new Map(bindings.map((binding) => [binding.local, binding.typeKeyword]));
    this.current.forEach((row, at) => {
      if (row.placement !== "inline" || this.consumed.has(row) || row.ownerOccurrencePath !== path)
        return;
      const {
        printInlineAnchor: _event,
        printImportBinding: _binding,
        printImportSlot: _slot,
        ...rest
      } = row;
      const binding = row.printImportBinding;
      let moved: SourceCommentRowV1 | undefined;
      if (row.printInlineAnchor === "import-type" && !typeOnly)
        moved = { ...rest, printInlineAnchor: "import-keyword" };
      else if (binding === undefined || row.printInlineAnchor !== "import-binding") return;
      else if (printed.has(binding)) {
        if (row.printImportSlot === 1 && printed.get(binding) === false) {
          moved = typeOnly
            ? { ...rest, printInlineAnchor: "import-type" }
            : {
                ...rest,
                printInlineAnchor: "import-binding",
                printImportBinding: binding,
                printImportSlot: 0,
              };
        }
      } else {
        const previous = bindings.filter((entry) => order(entry.local, binding) < 0).at(-1);
        const next = bindings.find((entry) => order(entry.local, binding) > 0);
        moved =
          previous !== undefined
            ? {
                ...rest,
                printInlineAnchor: "import-binding",
                printImportBinding: previous.local,
                printImportSlot: 4,
              }
            : next !== undefined
              ? {
                  ...rest,
                  printInlineAnchor: "import-binding",
                  printImportBinding: next.local,
                  printImportSlot: 0,
                }
              : { ...rest, printInlineAnchor: "import-open" };
      }
      if (moved !== undefined) this.current[at] = sourceCommentRowV1(moved);
    });
  }

  /** Comments at one token slot of the import statement of the node at `path`. */
  importSlot(
    path: string,
    event: string,
    sink: CommentPrintSinkV1,
    binding?: string,
    slot?: number,
  ): void {
    for (const row of this.rows(
      (row) =>
        row.placement === "inline" &&
        row.printInlineAnchor === event &&
        row.ownerOccurrencePath === path &&
        row.printImportBinding === binding &&
        row.printImportSlot === slot,
    )) {
      if (!sink.endsWithSpace) sink.write(" ");
      this.emit(row, sink);
      sink.write(row.style === "line" ? "\n" : " ");
    }
  }

  finish(): readonly SourceCommentRowV1[] {
    const missing = this.rows(() => true)[0];
    if (missing !== undefined) this.refuse(missing);
    const noteStarts = new Map<number, number>();
    for (const row of this.emitted)
      noteStarts.set(row.noteStart, Math.min(noteStarts.get(row.noteStart) ?? Infinity, row.start));
    return this.emitted.map((row) => ({ ...row, noteStart: noteStarts.get(row.noteStart)! }));
  }
}
