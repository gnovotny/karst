/**
 * Splice of a changed module: the observed text with only its
 * changed units rewritten, and the source rows that normalization of that text issues, without
 * printing or normalizing the module.
 *
 * A unit is a statement of a statement list, a JSX content child, an array element or an object
 * literal member, on its own lines. The changed units are found by comparing the observed and
 * final trees by content id.
 * A change the unit lists below a node do not hold replaces the unit that encloses the node. A
 * unit that fails a guard also passes to its enclosing unit; past the module, the caller prints
 * the module whole. A unit `jsx.move` placed keeps its observed text, re-indented. A renamed name
 * and a JSX text whose characters changed are token edits inside their unit. A JSX unit inserted
 * beside a child that shares its line, or into an empty element written on one line, is written
 * on that line; one inserted beside a text on its own lines takes a line of its own. A JSX unit
 * that shares its line leaves by its own characters.
 */
import {
  assemblyRecordNodeV1,
  atomAt,
  atomCount,
  childAt,
  childCount,
  declarationNameAtomV1,
  collectInlineServerFunctionSites,
  instanceMetadataV1,
  nodeAtPath,
  someChild,
  type NormNode,
  type NormNodeOf,
  type ProjectPathLookup,
} from "@karst/nf-core";
import {
  ArrayLit,
  Assembly,
  Block,
  Case,
  ComponentParams,
  ComponentPropsParam,
  Default,
  Element,
  Fragment,
  Ident,
  ImportDecl,
  ImportType,
  JsxText,
  LiteralType,
  Module,
  ObjectLit,
  Prop,
  PropRead,
  StrLit,
  TemplateLit,
  TemplateType,
  VarDecl,
} from "@karst/nf-core/nodes";

import { cookJsxText, escapeJsxText, jsxTextGlue } from "../jsx-text";
import {
  printModuleUnit,
  printsDefaultAlias,
  type PrintedModuleUnit,
  type PrintedNameSpan,
  type PrintedOccurrenceSpan,
} from "../print";
import { hasModuleExport } from "../print-project";
import {
  authenticatedAuthoredSourceTextOf,
  compareNameRowsV1,
  issuedNormalizationOfV1,
  issuedSpansOfV1,
  restoreNormalizedFileV1,
  sourceCommentFingerprintV1,
  sourceUseRowsV1,
  type NameRowV1,
  type NormFile,
  type SourceUseProvenanceRow,
} from "../project";
import {
  sourceCommentRowV1,
  type SourceCommentRowV1,
  type SourceCommentTableV1,
} from "../source-comments";
import { compareOccurrencePaths, printedOccurrenceRowsV1, sitePathIndices } from "./printed-source";
import type { NfSpliceHunkV1 } from "./types";

export type NfSpliceOutcomeV1 =
  | {
      readonly kind: "spliced";
      readonly text: string;
      readonly file: NormFile;
      readonly hunks: readonly NfSpliceHunkV1[];
    }
  /** The module must be printed whole; `reason` names the guard. */
  | { readonly kind: "reprint"; readonly reason: string };

type Path = readonly number[];
type ListKind = "statement" | "jsx" | "array" | "object";
/** The bracket that closes a comma-separated list; undefined for a list without commas. */
const closer = (kind: ListKind): string | undefined =>
  kind === "array" ? "]" : kind === "object" ? "}" : undefined;

/** A unit `jsx.move` placed: its final path, and the observed module and path whose text it keeps. */
export interface NfSpliceMoveV1 {
  readonly path: Path;
  readonly source: NormFile;
  readonly from: Path;
}

interface Row {
  readonly start: number;
  readonly end: number;
  readonly occurrencePath: readonly number[];
}

/** The rows a moved unit keeps, as offsets in its text, at their final paths. */
interface KeptRows {
  readonly spans: readonly Row[];
  readonly inline: readonly Row[];
  readonly names: readonly NameRowV1[];
}

/** A unit's text: printed, with its spans and name tokens, or kept from its observed text, with its rows. */
interface UnitText {
  readonly text: string;
  readonly spans: readonly PrintedOccurrenceSpan[];
  readonly names: readonly PrintedNameSpan[];
  readonly kept?: KeptRows;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Each unit's spans or kept rows and its offset in `text`. */
  readonly units: readonly (Omit<UnitText, "text"> & { readonly at: number })[];
  /**
   * A token edit: `[start, end)` is a name token or a JSX text's characters, `text` their
   * replacement. A row that starts at or before the token keeps its start; one that ends at or
   * after it moves its end.
   */
  readonly token?: true;
}

/** Old list index to new list index of one unit list, -1 for a unit the final tree does not keep. */
interface Alignment {
  readonly holder: string;
  readonly base: number;
  readonly map: readonly number[];
}

interface Diff {
  readonly edits: Edit[];
  readonly alignments: Alignment[];
}

/** A guard failed at the module itself. */
class Reprint extends Error {}

const key = (path: Path): string => path.join(".");

/** The first child of a node's unit list, or undefined for a node that holds none. */
function listBase(node: NormNode): { readonly base: number; readonly kind: ListKind } | undefined {
  if (Module.is(node) || Block.is(node)) return { base: 0, kind: "statement" };
  if (ArrayLit.is(node)) return { base: 0, kind: "array" };
  if (ObjectLit.is(node)) return { base: 0, kind: "object" };
  if (Fragment.is(node)) return { base: 0, kind: "jsx" };
  if (Element.is(node)) {
    return {
      base:
        Element.content(node).length === 0 ? childCount(node) : Element.contentChildSlot(node, 0),
      kind: "jsx",
    };
  }
  if (Case.is(node))
    return {
      base: Case.statementCount(node) === 0 ? childCount(node) : Case.statementSlot(node, 0),
      kind: "statement",
    };
  if (Default.is(node))
    return {
      base: Default.statementCount(node) === 0 ? childCount(node) : Default.statementSlot(node, 0),
      kind: "statement",
    };
  return undefined;
}

/** Same kind, flags and atom count: the nodes may differ only in atoms. */
const sameForm = (left: NormNode, right: NormNode): boolean =>
  left.kind === right.kind &&
  left.exported === right.exported &&
  left.defaultExport === right.defaultExport &&
  atomCount(left) === atomCount(right);

const sameAtoms = (left: NormNode, right: NormNode): boolean => {
  for (let atom = 0; atom < atomCount(left); atom += 1)
    if (atomAt(left, atom) !== atomAt(right, atom)) return false;
  return true;
};

/** Whether `node` holds a `PropRead`, whose text spells its component's props local. */
const holdsPropRead = (node: NormNode): boolean =>
  PropRead.is(node) || someChild(node, holdsPropRead);

/** The longest common subsequence of two id lists, as old index to new index (-1 unmatched). */
export function align(olds: readonly string[], news: readonly string[]): number[] {
  const map = olds.map(() => -1);
  let head = 0;
  while (head < olds.length && head < news.length && olds[head] === news[head]) {
    map[head] = head;
    head += 1;
  }
  let tail = 0;
  while (
    tail < olds.length - head &&
    tail < news.length - head &&
    olds[olds.length - 1 - tail] === news[news.length - 1 - tail]
  ) {
    map[olds.length - 1 - tail] = news.length - 1 - tail;
    tail += 1;
  }
  const rows = olds.length - head - tail;
  const columns = news.length - head - tail;
  // A long changed middle is one hunk.
  if (rows === 0 || columns === 0 || rows * columns > 250_000) return map;
  const table: number[][] = Array.from({ length: rows + 1 }, () =>
    Array.from({ length: columns + 1 }, () => 0),
  );
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      table[row]![column] =
        olds[head + row] === news[head + column]
          ? table[row + 1]![column + 1]! + 1
          : Math.max(table[row + 1]![column]!, table[row]![column + 1]!);
    }
  }
  for (let row = 0, column = 0; row < rows && column < columns;) {
    if (olds[head + row] === news[head + column]) {
      map[head + row] = head + column;
      row += 1;
      column += 1;
    } else if (table[row + 1]![column]! >= table[row]![column + 1]!) row += 1;
    else column += 1;
  }
  return map;
}

/**
 * The spliced text and file of `final`, whose module `observed` is the same path before the
 * batch. `comments` is the executor's comment table for the final tree, at observed offsets.
 * `moves` are the units of `final` that `jsx.move` placed; `left`, the paths in `observed` of the
 * units it took out.
 */
export function spliceChangedModuleV1(
  observed: NormFile,
  final: NormFile,
  comments: SourceCommentTableV1 | undefined,
  knownPaths: ProjectPathLookup,
  moves: readonly NfSpliceMoveV1[] = [],
  left: readonly Path[] = [],
): NfSpliceOutcomeV1 {
  const reprint = (reason: string): NfSpliceOutcomeV1 => ({ kind: "reprint", reason });
  const source = authenticatedAuthoredSourceTextOf(observed);
  const sidecar = issuedNormalizationOfV1(observed);
  if (source === null || sidecar === undefined) return reprint("no-source");
  // A module without an import or export prints with a module marker, which NF does not hold.
  if (!hasModuleExport(final)) return reprint("module-marker");
  // The assembly record is a comment outside every statement row; a print writes its change.
  if (assemblyRecordNodeV1(observed.nf)?.id !== assemblyRecordNodeV1(final.nf)?.id)
    return reprint("assembly-record");
  // A unit is written with the module's line ending. A module that mixes line endings has none.
  const eol = source.includes("\r") ? "\r\n" : "\n";
  if (eol === "\r\n" && /\r(?!\n)|(?<!\r)\n/u.test(source)) return reprint("mixed-line-endings");
  /** A printed unit, which has line feeds, with the module's line ending: its text and span offsets. */
  const withEol = (unit: PrintedModuleUnit): PrintedModuleUnit => {
    if (eol === "\n" || !unit.text.includes("\n")) return unit;
    const feeds: number[] = [];
    for (let at = unit.text.indexOf("\n"); at >= 0; at = unit.text.indexOf("\n", at + 1))
      feeds.push(at);
    // One carriage return is written before each line feed that precedes the offset.
    const moved = (offset: number): number => {
      let low = 0;
      let high = feeds.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (feeds[middle]! < offset) low = middle + 1;
        else high = middle;
      }
      return offset + low;
    };
    return {
      text: unit.text.replaceAll("\n", eol),
      occurrenceSpans: unit.occurrenceSpans.map((span) => ({
        ...span,
        startOffset: moved(span.startOffset),
        endOffset: moved(span.endOffset),
      })),
      nameSpans: unit.nameSpans.map((name) => ({
        ...name,
        start: moved(name.start),
        end: moved(name.end),
      })),
    };
  };
  const commentRows = comments?.rows ?? [];
  const observedComments = sidecar.sourceComments.rows;
  const comparable = (row: SourceCommentRowV1): string =>
    JSON.stringify({
      ...row,
      ownerOccurrencePath: "",
      ownerContentId: "",
      printAnchorOccurrencePath: row.printAnchorOccurrencePath === undefined ? undefined : "",
    });
  // The batch moved, rewrote or dropped a comment: the module's comments are placed by a print.
  if (
    commentRows.length !== observedComments.length ||
    commentRows.some((row, index) => comparable(row) !== comparable(observedComments[index]!))
  )
    return reprint("comment-edit");

  /** The observed module's node spans, by path. */
  const rows = issuedSpansOfV1(observed)!;
  // A record nested in a statement stands in a unit's text, which a splice would rewrite or drop
  // while NF keeps the record: a print writes it at the module's top instead.
  if (
    assemblyRecordNodeV1(observed.nf) !== undefined &&
    someChild(observed.nf, (node, index) => {
      const row = Assembly.is(node) ? undefined : rows.get(String(index));
      return row !== undefined && source.slice(row.start, row.end).includes("@assembly");
    })
  )
    return reprint("assembly-record");
  /** The name rows of each atom, by holder path and atom. */
  const nameRows = new Map<string, NameRowV1[]>();
  for (const row of sidecar.nameRows) {
    const at = `${key(row.occurrencePath)}#${row.atom}`;
    nameRows.set(at, [...(nameRows.get(at) ?? []), row]);
  }
  /** The source-use row of each value `Ident`, by path. */
  const valueUses = new Map<string, SourceUseProvenanceRow>();
  for (const row of sourceUseRowsV1(observed)!)
    if (row.role === "value") valueUses.set(key(sitePathIndices(row.occurrencePath)), row);
  const moved = new Map(moves.map((move) => [key(move.path), move]));
  const leftBehind = new Set(left.map(key));
  /** Whether `jsx.move` placed each new unit `[newFrom, newTo)` of the holder at `holder`. */
  const onlyMoved = (holder: Path, base: number, newFrom: number, newTo: number): boolean => {
    for (let at = newFrom; at < newTo; at += 1)
      if (!moved.has(key([...holder, base + at]))) return false;
    return true;
  };
  const specifiers = { modulePath: final.path, knownPaths };
  const lineStart = (offset: number): number => source.lastIndexOf("\n", offset - 1) + 1;
  const lineEnd = (offset: number): number => {
    const feed = source.indexOf("\n", offset);
    return feed < 0 ? source.length : feed + 1;
  };

  /** The guard that failed last: the one that kept the module's own unit list from being spliced. */
  let guard = "shape";
  const failed = (name: string): undefined => {
    guard = name;
    return undefined;
  };

  /**
   * The start of the instance marker line above the statement row starting at `rowStart` (blank
   * lines may part them), or undefined when that line is not one marker comment. A marker is one line.
   */
  const markerStart = (rowStart: number): number | undefined => {
    const above = source.slice(0, lineStart(rowStart)).trimEnd();
    const start = lineStart(above.length);
    const line = above.slice(start).trimStart();
    return line.startsWith("/** @template-instance") && line.indexOf("*/") === line.length - 2
      ? start
      : undefined;
  };

  /**
   * The whole lines of the old unit at `path`, or undefined when it does not stand alone on them.
   * Instance metadata is a marker comment above the statement, outside its row: such a unit's
   * lines start at the marker. `ends` asks only for where the lines end.
   */
  const extent = (node: NormNode, path: Path, kind: ListKind, ends = false, last = false) => {
    const row = rows.get(key(path));
    if (row === undefined) return failed("no-row");
    const marker =
      ends || instanceMetadataV1(node) === undefined
        ? undefined
        : kind === "statement"
          ? (markerStart(row.start) ?? -1)
          : -1;
    if (marker === -1) return failed("marker");
    const start = marker ?? lineStart(row.start);
    const end = lineEnd(row.end);
    const lead = source.slice(lineStart(row.start), row.start);
    const pad = /^[ \t]*/u.exec(lead)![0];
    const before = lead.slice(pad.length);
    const after = source.slice(row.end, end).trim();
    const text = source.slice(row.start, row.end);
    // The nearest characters around the row that are not white space.
    const outerLeft = source.slice(0, row.start).trimEnd().at(-1);
    const outerRight = source.slice(row.end).trimStart()[0];
    let bare = false;
    const close = closer(kind);
    if (close !== undefined) {
      // The last element or member may stand without its comma, directly before the closing bracket.
      bare = last && after === "" && outerRight === close;
      if (before !== "" || (after !== "," && !bare)) return failed(`${kind}-line`);
    } else if (kind === "jsx") {
      // Braces or parentheses on other lines wrap the child: its lines are not the whole child.
      const open =
        before === "" &&
        after === "" &&
        outerLeft !== "{" &&
        outerLeft !== "(" &&
        outerRight !== "}" &&
        outerRight !== ")";
      if (!open && !(before === "{" && after === "}")) return failed("jsx-line");
    } else {
      if (before !== "" || (after !== "" && after !== ";")) return failed("statement-line");
      // One of several declarators of a declaration is a statement in NF but not in the text.
      if (VarDecl.is(node) && !/^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\b/u.test(text))
        return failed("declarator");
      // `export { name };` and `export default name;` stand away from the declaration they export.
      if ((node.exported || node.defaultExport) && !text.startsWith("export"))
        return failed("export-apart");
    }
    return { start, end, pad, row, bare };
  };

  /** Whether the statement text ending at `end` cannot continue into the line after it. */
  const terminated = (row: { readonly start: number; readonly end: number }): boolean => {
    const left = source[row.end - 1];
    return (
      left === ";" ||
      (left === "}" &&
        /^(?:export\s+)?(?:default\s+)?(?:(?:async\s+)?function|interface)\b/u.test(
          source.slice(row.start, row.end),
        ))
    );
  };

  /**
   * The text of the unit at final `path`, which `jsx.move` placed: its observed text with each line
   * after the first moved from the old indent to `pad`, and the rows normalization issued for it,
   * moved the same way. The old indent is that of the line the unit starts on, which it may share.
   * Undefined when the unit is printed instead: the batch changed it, it holds or touches a comment,
   * a line is indented less than that, the indents and `pad` of a unit on several lines mix tabs and
   * spaces, a literal spans lines (`literalSpansLines`), or it names a project module in an import
   * type and left its directory (the specifier is relative).
   */
  const keptText = (node: NormNode, path: Path, pad: string): UnitText | undefined => {
    const move = moved.get(key(path));
    if (move === undefined || nodeAtPath(move.source.nf, move.from)?.id !== node.id)
      return undefined;
    if (directoryOf(move.source.path) !== directoryOf(final.path) && namesProjectType(node))
      return undefined;
    const text = authenticatedAuthoredSourceTextOf(move.source);
    const from = issuedNormalizationOfV1(move.source);
    if (text === null || from === undefined) return undefined;
    const row = issuedSpansOfV1(move.source)!.get(key(move.from));
    if (
      row === undefined ||
      from.sourceComments.rows.some(
        (comment) => comment.start <= row.end && comment.end >= row.start,
      )
    )
      return undefined;
    const indent = /^[ \t]*/u.exec(
      text.slice(text.lastIndexOf("\n", row.start - 1) + 1, row.start),
    )![0];
    const old = text.slice(row.start, row.end);
    if (old.includes("\n") && literalSpansLines(move.source, move.from, text)) return undefined;
    // Every indent character of the text, and of `pad`, which must agree.
    let indents = pad + indent;
    // Each line of the old text: its start, and its start in the new text.
    const lines: { readonly from: number; readonly at: number }[] = [];
    let written = "";
    for (let start = row.start; ;) {
      const feed = text.indexOf("\n", start);
      const end = feed < 0 || feed >= row.end ? row.end : feed;
      const content = text.slice(start, end).replace(/\r$/u, "");
      if (lines.length > 0) {
        if (content !== "" && !content.startsWith(indent)) return undefined;
        indents += /^[ \t]*/u.exec(content)![0];
        written += eol;
      }
      lines.push({ from: start, at: written.length });
      written +=
        lines.length === 1
          ? pad + content
          : content === ""
            ? ""
            : pad + content.slice(indent.length);
      if (end === row.end) break;
      start = feed + 1;
    }
    if (lines.length > 1 && indents.includes(" ") && indents.includes("\t")) return undefined;
    /** An old offset inside the unit, in the new text. Rows start and end on code, past the indent. */
    const offset = (old: number): number => {
      let line = lines.length - 1;
      while (lines[line]!.from > old) line -= 1;
      const { from: start, at } = lines[line]!;
      return at + pad.length + old - start - (line === 0 ? 0 : indent.length);
    };
    const below = (occurrencePath: readonly number[]) =>
      occurrencePath.length >= move.from.length &&
      move.from.every((step, at) => occurrencePath[at] === step);
    const moveRow = (entry: Row): Row => ({
      start: offset(entry.start),
      end: offset(entry.end),
      occurrencePath: [...path, ...entry.occurrencePath.slice(move.from.length)],
    });
    const nodeRows = (list: readonly Row[]) =>
      list.filter((entry) => below(entry.occurrencePath)).map(moveRow);
    return {
      text: written,
      spans: [],
      names: [],
      kept: {
        names: from.nameRows
          .filter((entry) => below(entry.occurrencePath))
          .map((entry) => ({ ...entry, ...moveRow(entry) })),
        spans: nodeRows(from.spans),
        inline: nodeRows(
          from.inlineServerFunctionOffsets.map((entry) => ({
            start: entry.startOffset,
            end: entry.endOffset,
            occurrencePath: entry.nodePath,
          })),
        ),
      },
    };
  };

  /** The text edit of one hunk on its own lines, or undefined when a guard fails. */
  const lineHunk = (
    holderPath: Path,
    finalHolderPath: Path,
    list: { base: number; kind: ListKind },
    olds: readonly NormNode[],
    news: readonly NormNode[],
    from: number,
    to: number,
    newFrom: number,
    newTo: number,
  ): Edit | undefined => {
    const { base, kind } = list;
    const top = holderPath.length === 0;
    const removed = olds
      .slice(from, to)
      .map((node, offset) =>
        extent(
          node,
          [...holderPath, base + from + offset],
          kind,
          false,
          from + offset === olds.length - 1,
        ),
      );
    if (removed.some((entry) => entry === undefined)) return undefined;
    const previous = from > 0 ? olds[from - 1]! : undefined;
    // An unchanged assembly record ends the module's list and has no row: the code before it is the last unit.
    const next = to < olds.length && !Assembly.is(olds[to]!) ? olds[to]! : undefined;
    // Text beside a JSX child can share its line, or carry a space that a line break would drop.
    if (
      kind === "jsx" &&
      [previous, next, ...olds.slice(from, to), ...news.slice(newFrom, newTo)].some(
        (node) =>
          node !== undefined &&
          JsxText.is(node) &&
          (jsxTextGlue(JsxText.text(node)).start || jsxTextGlue(JsxText.text(node)).end),
      )
    )
      return failed("jsx-text");
    // `export default <name>;` is a statement of its own in the text, away from its declaration.
    if (top && [...olds.slice(from, to), ...news.slice(newFrom, newTo)].some(printsDefaultAlias))
      return failed("default-alias");
    const previousRow =
      previous === undefined ? undefined : rows.get(key([...holderPath, base + from - 1]));
    const nextRow = next === undefined ? undefined : rows.get(key([...holderPath, base + to]));
    if (
      (previous !== undefined && previousRow === undefined) ||
      (next !== undefined && nextRow === undefined)
    )
      return failed("neighbour-row");
    const holderRow = top ? { start: 0, end: source.length } : rows.get(key(holderPath));
    if (holderRow === undefined) return failed("holder-row");
    let start: number;
    let end: number;
    let pad: string;
    // An insert after a last element or member that has no comma writes the comma first.
    let comma = false;
    // Text around the units of an element that was empty: the end of its opening tag, its closing tag.
    let lead = "";
    let tail = "";
    /** The closing tag name `tail` writes, at its offset in `tail`. */
    let tailName: PrintedNameSpan | undefined;
    if (removed.length === 0 && previous === undefined && next === undefined) {
      const holder = nodeAtPath(observed.nf, holderPath);
      if (kind !== "jsx" || holder === undefined || (!Element.is(holder) && !Fragment.is(holder)))
        return failed("empty-holder");
      const closing = `</${Element.is(holder) ? Element.tag(holder) : ""}>`;
      const holderText = source.slice(holderRow.start, holderRow.end);
      const closed = holderText.endsWith(closing);
      if (!closed && !(Element.is(holder) && holderText.endsWith("/>")))
        return failed("empty-holder");
      end = holderRow.end - (closed ? closing.length : 2);
      start = source.slice(0, end).trimEnd().length;
      if (closed ? source[start - 1] !== ">" : start <= holderRow.start)
        return failed("empty-holder");
      const holderPad = /^[ \t]*/u.exec(
        source.slice(lineStart(holderRow.start), holderRow.start),
      )![0];
      pad = holderPad + (holderPad.includes("\t") ? "\t" : "  ");
      // `<div />` becomes `<div>` and `</div>`; its last `>` stays, so the element's row keeps its end.
      // A renamed element's closing tag takes the new name, as its opening tag's name edit does.
      if (!closed) end = holderRow.end - 1;
      lead = closed ? "" : ">";
      tail = `${eol}${holderPad}`;
      const finalHolder = nodeAtPath(final.nf, finalHolderPath);
      if (!closed && finalHolder !== undefined && Element.is(finalHolder)) {
        tailName = {
          occurrencePath: `root${finalHolderPath.map((step) => `.${step}`).join("")}`,
          atom: 0,
          role: "closing",
          start: tail.length + 2,
          end: tail.length + 2 + Element.tag(finalHolder).length,
        };
        tail += `</${Element.tag(finalHolder)}`;
      }
    } else if (removed.length > 0) {
      start = removed[0]!.start;
      end = removed.at(-1)!.end;
      pad = removed[0]!.pad;
      for (let index = 1; index < removed.length; index += 1) {
        if (source.slice(removed[index - 1]!.end, removed[index]!.start).trim() !== "")
          return failed("gap");
      }
    } else {
      // An insert follows the lines of the unit before it, else leads the lines of the unit after it.
      const anchor =
        previous !== undefined
          ? extent(previous, [...holderPath, base + from - 1], kind, true, next === undefined)
          : next !== undefined
            ? extent(next, [...holderPath, base + to], kind, false, to === olds.length - 1)
            : undefined;
      if (anchor === undefined) return undefined;
      start = end = previous !== undefined ? anchor.end : anchor.start;
      pad = anchor.pad;
      if (previous !== undefined && anchor.bare) {
        comma = true;
        start = anchor.row.end;
      }
    }
    if (top && pad !== "") return failed("top-indent");
    // A comment between the kept neighbours would attach to another unit after the edit.
    const regionStart = previousRow?.end ?? holderRow.start;
    const regionEnd = nextRow?.start ?? holderRow.end;
    if (observedComments.some((row) => row.start < regionEnd && row.end > regionStart))
      return failed("comment");
    let printed: UnitText[];
    try {
      printed = news.slice(newFrom, newTo).map((node, offset) => {
        const path = [...finalHolderPath, base + newFrom + offset];
        const kept = keptText(node, path, pad);
        if (kept !== undefined) return kept;
        const unit = withEol(printModuleUnit(final.nf, path, pad, specifiers));
        return { text: unit.text, spans: unit.occurrenceSpans, names: unit.nameSpans };
      });
    } catch (error) {
      // The printer refuses the unit; the whole-module print reports why. A fault of this code is not one.
      if (
        error instanceof TypeError ||
        error instanceof RangeError ||
        error instanceof ReferenceError
      )
        throw error;
      return failed("print-refused");
    }
    if (kind === "statement" && previousRow !== undefined) {
      // A statement without a terminator continues into a following line that opens with these.
      const right =
        printed.length > 0
          ? printed[0]!.text.trimStart()[0]
          : nextRow === undefined
            ? undefined
            : source[nextRow.start];
      if (!terminated(previousRow) && right !== undefined && "([`+-/*<.,?:=&|".includes(right))
        return failed("statement-join");
    }
    const suffix = closer(kind) === undefined ? "" : ",";
    // A list that ends without a comma still ends without one: its new last element or member takes none.
    const open = suffix !== "" && (comma || removed.at(-1)?.bare === true);
    // Removing a last member would leave the comma of the member before it at the end. An array keeps that comma (backlog #1141 f).
    if (open && kind === "object" && printed.length === 0) return failed("object-comma");
    // Only an insert at the end of a text without a final line break starts inside a line.
    const inLine = !comma && start > 0 && source[start - 1] !== "\n";
    let text = lead + (comma ? `,${eol}` : inLine && printed.length > 0 ? eol : "");
    const units: Edit["units"][number][] = [];
    printed.forEach((unit, index) => {
      if (index > 0) text += eol;
      units.push({
        at: text.length,
        spans: unit.spans,
        names: unit.names,
        ...(unit.kept === undefined ? {} : { kept: unit.kept }),
      });
      text += unit.text + (open && index === printed.length - 1 ? "" : suffix);
    });
    if (printed.length > 0 && !inLine) text += eol;
    if (tailName !== undefined) units.push({ at: text.length, spans: [], names: [tailName] });
    // Removed statements leave at most the blank lines that separated their neighbours: none at the
    // start or the end of their list, one between statements a blank line separated.
    if (kind === "statement" && printed.length === 0) {
      const blanksBefore =
        /(?:^|\n)((?:[ \t]*\r?\n)+)$/u.exec(source.slice(0, start))?.[1]!.length ?? 0;
      if (next === undefined && /^\s*\}?\s*$/u.test(source.slice(end, holderRow.end)))
        start -= blanksBefore;
      else if (previous === undefined || blanksBefore > 0)
        end += /^(?:[ \t]*\r?\n)+/u.exec(source.slice(end))?.[0].length ?? 0;
    }
    return { start, end, text: text + tail, units };
  };

  /** The observed comments by start and by end offset, built on first use. */
  let commentEdges: { readonly starts: Map<number, number>; readonly ends: Map<number, number> };
  /**
   * The braces of the JSX expression child spanned `row`, with the white space, comments and
   * parentheses between them and it, or undefined when it stands in none.
   */
  const braced = (row: Extent): Extent | undefined => {
    commentEdges ??= {
      starts: new Map(observedComments.map((comment) => [comment.start, comment.end])),
      ends: new Map(observedComments.map((comment) => [comment.end, comment.start])),
    };
    let start = row.start;
    let end = row.end;
    let parens = 0;
    for (;;) {
      const before = source[start - 1] ?? "";
      if (before === "(") parens += 1;
      else if (commentEdges.ends.has(start)) {
        start = commentEdges.ends.get(start)!;
        continue;
      } else if (!/\s/u.test(before)) break;
      start -= 1;
    }
    for (;;) {
      const after = source[end] ?? "";
      if (after === ")") parens -= 1;
      else if (commentEdges.starts.has(end)) {
        end = commentEdges.starts.get(end)!;
        continue;
      } else if (!/\s/u.test(after)) break;
      end += 1;
    }
    return parens === 0 && source[start - 1] === "{" && source[end] === "}"
      ? { start: start - 1, end: end + 1 }
      : undefined;
  };

  /**
   * The content children of the observed JSX element or fragment at `holderPath`, read from their
   * spans, and where its opening tag ends and its closing tag starts. A child in braces spans with
   * them, and a text with the white space around it up to its neighbours. Undefined for a holder
   * without children, a child without a span, a text that does not cook to its atom, or anything
   * but white space between two children or a child and a tag: a comment, an empty or spread
   * expression. Solid's children are then not these.
   */
  const jsxLayout = (holderPath: Path): JsxLayout | undefined => {
    const holder = nodeAtPath(observed.nf, holderPath);
    if (holder === undefined || (!Element.is(holder) && !Fragment.is(holder))) return undefined;
    const content = Element.is(holder) ? Element.content(holder) : Fragment.content(holder);
    if (content.length === 0) return undefined;
    const base = listBase(holder)!.base;
    const extents: Extent[] = [];
    for (const [index, child] of content.entries()) {
      const row = rows.get(key([...holderPath, base + index]));
      if (row === undefined) return undefined;
      // An element stands in braces or not; an expression in them.
      const extent = JsxText.is(child)
        ? row
        : (braced(row) ?? (Element.is(child) || Fragment.is(child) ? row : undefined));
      if (extent === undefined) return undefined;
      extents.push(extent);
    }
    let openEnd = extents[0]!.start;
    while (/\s/u.test(source[openEnd - 1] ?? "")) openEnd -= 1;
    let closeStart = extents.at(-1)!.end;
    while (/\s/u.test(source[closeStart] ?? "")) closeStart += 1;
    if (source[openEnd - 1] !== ">" || !source.startsWith("</", closeStart)) return undefined;
    const spans: JsxChildSpan[] = [];
    const isText = (index: number): boolean => {
      const child = content[index];
      return child !== undefined && JsxText.is(child);
    };
    for (const [index, child] of content.entries()) {
      const start = index === 0 ? openEnd : extents[index - 1]!.end;
      if (!JsxText.is(child)) {
        // Between two other children stands only white space: a layout text, which Solid drops.
        if (index > 0 && !isText(index - 1) && source.slice(start, extents[index]!.start).trim())
          return undefined;
        spans.push({ ...extents[index]!, raw: "" });
        continue;
      }
      // A text runs from the child before to the child after: two texts would be one.
      if (isText(index - 1) || isText(index + 1)) return undefined;
      const end = index === content.length - 1 ? closeStart : extents[index + 1]!.start;
      const raw = source.slice(start, end);
      const cooked = cookJsxText(raw);
      if (/[{<]/u.test(raw) || !cooked.ok || !cooked.text || cooked.text !== JsxText.text(child))
        return undefined;
      spans.push({ start, end, raw, text: cooked.text });
    }
    return { openEnd, closeStart, spans };
  };

  /**
   * The text edit of one hunk of the JSX holder at `holderPath`, read from its children's spans
   * (`jsxLayout`). It keeps every other byte.
   *
   * New units go directly after the child before, else directly before the child after, so the
   * text of a neighbour keeps its characters, else after the opening tag or before the closing tag.
   * When that neighbour stands alone on its lines, or is a text with a layout line break on the side
   * of the insert, each moved unit takes a line of its own beside it instead.
   *
   * Old units `[from, to)` give up their characters, or their whole lines when they stand alone on
   * them, and new units stand in their place. Without new units, what stays between the neighbours
   * must read back as their text.
   *
   * Undefined, without naming a guard, when the children are not the old units, when an old or a new
   * unit is a text (a new one would read the white space beside it), when a comment stands between
   * the neighbours, when a removal does not read back or would join two texts, when a unit `jsx.move`
   * did not place would take a line of its own, or when a holder written `<div></div>` would take a
   * unit printed on several lines; the line hunk, or the enclosing unit, is then the edit.
   */
  const inlineHunk = (
    holderPath: Path,
    finalHolderPath: Path,
    base: number,
    olds: readonly NormNode[],
    news: readonly NormNode[],
    from: number,
    to: number,
    newFrom: number,
    newTo: number,
  ): Edit | undefined => {
    if ([...olds.slice(from, to), ...news.slice(newFrom, newTo)].some((node) => JsxText.is(node)))
      return undefined;
    let layout: JsxLayout | undefined;
    if (olds.length === 0) {
      // An empty holder with nothing between its tags ends in its opening tag's `>` and its closing tag.
      const holderRow = rows.get(key(holderPath));
      const holder = nodeAtPath(observed.nf, holderPath);
      if (holderRow === undefined || holder === undefined) return undefined;
      if (!Element.is(holder) && !Fragment.is(holder)) return undefined;
      const closing = `</${Element.is(holder) ? Element.tag(holder) : ""}>`;
      if (!source.slice(holderRow.start, holderRow.end).endsWith(`>${closing}`)) return undefined;
      const inside = holderRow.end - closing.length;
      layout = { openEnd: inside, closeStart: inside, spans: [] };
    } else layout = jsxLayout(holderPath);
    if (layout === undefined) return undefined;
    const { openEnd, closeStart, spans: children } = layout;
    const previous = children[from - 1];
    const next = children[to];
    // Characters alone on their lines (`{` and `}` on lines of their own) have no line to share.
    const alone = (start: number, end: number): boolean =>
      source.slice(lineStart(start), start).trim() === "" &&
      source.slice(end, lineEnd(end)).trim() === "";
    let start: number;
    let end: number;
    // Each new unit takes a line of its own at `start`, indented as the line at `indentAt`.
    let own = false;
    let indentAt: number | undefined;
    if (from < to) {
      start = children[from]!.start;
      end = children[to - 1]!.end;
      if (newFrom === newTo) {
        if (previous?.text !== undefined && next?.text !== undefined) return undefined;
        if (alone(start, end)) {
          start = lineStart(start);
          end = lineEnd(end);
        }
        // What stays between the neighbours reads as one text, whose value must not change.
        const textStart =
          previous === undefined
            ? openEnd
            : previous.text === undefined
              ? previous.end
              : previous.start;
        const textEnd =
          next === undefined ? closeStart : next.text === undefined ? next.start : next.end;
        const stays = source.slice(textStart, start) + source.slice(end, textEnd);
        const cooked = stays === "" ? { ok: true as const, text: "" } : cookJsxText(stays);
        if (!cooked.ok || cooked.text !== (previous?.text ?? next?.text ?? "")) return undefined;
      }
    } else {
      if (previous !== undefined && previous.text === undefined) {
        own = alone(previous.start, previous.end);
        start = own ? lineEnd(previous.end) : previous.end;
        indentAt = previous.start;
      } else if (next !== undefined && next.text === undefined) {
        own = alone(next.start, next.end);
        start = own ? lineStart(next.start) : next.start;
      } else if (previous !== undefined) {
        const trail = /\s*$/u.exec(previous.raw)![0];
        own = trail.includes("\n");
        start = own ? lineEnd(previous.end - trail.length) : closeStart;
        indentAt = previous.end - trail.length;
      } else if (next !== undefined) {
        const lead = /^\s*/u.exec(next.raw)![0];
        own = lead.includes("\n");
        start = own ? lineStart(next.start + lead.length) : openEnd;
      } else if (openEnd === closeStart) start = openEnd;
      else return undefined;
      end = start;
      if (own && !onlyMoved(finalHolderPath, base, newFrom, newTo)) return undefined;
    }
    // A comment between the kept neighbours would attach to another unit after the edit.
    const gapStart = previous?.end ?? openEnd;
    const gapEnd = next?.start ?? closeStart;
    if (observedComments.some((row) => row.start < gapEnd && row.end > gapStart)) return undefined;
    // A unit printed on several lines indents from the line it starts on.
    const pad = /^[ \t]*/u.exec(source.slice(lineStart(own ? (indentAt ?? start) : start)))![0];
    let printed: UnitText[];
    try {
      printed = news.slice(newFrom, newTo).map((node, offset) => {
        const path = [...finalHolderPath, base + newFrom + offset];
        const kept = keptText(node, path, pad);
        if (kept !== undefined) return kept;
        const unit = withEol(printModuleUnit(final.nf, path, pad, specifiers));
        return { text: unit.text, spans: unit.occurrenceSpans, names: unit.nameSpans };
      });
    } catch (error) {
      if (
        error instanceof TypeError ||
        error instanceof RangeError ||
        error instanceof ReferenceError
      )
        throw error;
      return undefined;
    }
    let text = "";
    const units: Edit["units"][number][] = [];
    for (const unit of printed) {
      // On a shared line the unit's first line is written without its indent; its spans and rows keep their offsets.
      const lead = !own && pad !== "" && unit.text.startsWith(pad) ? pad.length : 0;
      const written = unit.text.slice(lead);
      if (!own && (/^\s/u.test(written) || (olds.length === 0 && written.includes("\n"))))
        return undefined;
      units.push({
        at: text.length - lead,
        spans: unit.spans,
        names: unit.names,
        ...(unit.kept === undefined ? {} : { kept: unit.kept }),
      });
      text += written + (own ? eol : "");
    }
    return { start, end, text, units };
  };

  /**
   * The text edit of one hunk of a unit list, or undefined when a guard fails. A JSX insert, or a
   * hunk only of units `jsx.move` took out and placed, is a line hunk when its neighbours stand on
   * their lines, else `inlineHunk`; into an empty holder it goes on the holder's line first.
   */
  const hunk = (
    holderPath: Path,
    finalHolderPath: Path,
    list: { base: number; kind: ListKind },
    olds: readonly NormNode[],
    news: readonly NormNode[],
    from: number,
    to: number,
    newFrom: number,
    newTo: number,
  ): Edit | undefined => {
    const lines = () =>
      lineHunk(holderPath, finalHolderPath, list, olds, news, from, to, newFrom, newTo);
    if (
      list.kind !== "jsx" ||
      (from !== to &&
        !(
          onlyMoved(finalHolderPath, list.base, newFrom, newTo) &&
          olds
            .slice(from, to)
            .every((_, offset) => leftBehind.has(key([...holderPath, list.base + from + offset])))
        ))
    )
      return lines();
    const inline = () =>
      inlineHunk(holderPath, finalHolderPath, list.base, olds, news, from, to, newFrom, newTo);
    return olds.length === 0 ? (inline() ?? lines()) : (lines() ?? inline());
  };

  const empty = (): Diff => ({ edits: [], alignments: [] });
  const merge = (into: Diff, from: Diff): void => {
    into.edits.push(...from.edits);
    into.alignments.push(...from.alignments);
  };

  /**
   * The name edits that turn `old`'s atoms into `next`'s, or
   * undefined when an atom that differs has no row spelling it, or a row no longer spells the old
   * atom: the enclosing unit is then replaced.
   */
  const nameEdits = (old: NormNode, next: NormNode, oldPath: Path): Edit[] | undefined => {
    if (!sameForm(old, next)) return undefined;
    const edits: Edit[] = [];
    const rowsAt = (atom: number): readonly NameRowV1[] =>
      nameRows.get(`${key(oldPath)}#${atom}`) ?? [];
    // An import binding's imported and local atoms, by atom index. `sameForm` keeps the atom count,
    // so `next` has the same type-only flag and binding atoms at the same indexes.
    const importParts = new Map<
      number,
      { readonly binding: number; readonly part: "imported" | "local" }
    >();
    if (ImportDecl.is(old) && ImportDecl.is(next)) {
      // Bindings print sorted by name: a rename that moves a binding changes the bindings it passes,
      // and their tokens are not theirs to rename.
      let changed: number | undefined;
      for (let binding = 0; binding < ImportDecl.bindingCount(old); binding += 1) {
        importParts.set(ImportDecl.bindingImportedAtom(old, binding), {
          binding,
          part: "imported",
        });
        importParts.set(ImportDecl.bindingLocalAtom(old, binding), { binding, part: "local" });
        if (
          ImportDecl.bindingMode(old, binding) === ImportDecl.bindingMode(next, binding) &&
          ImportDecl.bindingImported(old, binding) === ImportDecl.bindingImported(next, binding) &&
          ImportDecl.bindingLocal(old, binding) === ImportDecl.bindingLocal(next, binding)
        )
          continue;
        if (changed !== undefined) return undefined;
        changed = binding;
      }
    }
    // A declaration exported by a separate `export { X }` or `export default X` statement is
    // renamed only with that statement's token (its `export` row).
    const exportedApart = (atom: number): boolean => {
      const top = oldPath.length === 0 ? undefined : childAt(observed.nf, oldPath[0]!);
      if (top === undefined || (top.exported !== true && top.defaultExport !== true)) return false;
      const declarationName =
        oldPath.length === 1
          ? atom === declarationNameAtomV1(old)
          : VarDecl.is(top) && oldPath[1] === VarDecl.slots.target && Ident.is(old);
      if (!declarationName) return false;
      const statement = rows.get(key(oldPath.slice(0, 1)));
      return statement === undefined || !source.startsWith("export", statement.start);
    };
    for (let atom = 0; atom < atomCount(old); atom += 1) {
      const before = atomAt(old, atom)!;
      const after = atomAt(next, atom)!;
      if (before === after) continue;
      const imported = importParts.get(atom);
      if (imported !== undefined && ImportDecl.is(old) && ImportDecl.is(next)) {
        // A binding written once (`{ Card }`) has one row, on its local atom: the token spells both
        // atoms, so they change together or the statement is replaced.
        const { binding, part } = imported;
        const once =
          rowsAt(ImportDecl.bindingImportedAtom(old, binding)).length === 0 &&
          ImportDecl.bindingImported(old, binding) === ImportDecl.bindingLocal(old, binding);
        if (part === "imported" && once) {
          if (
            ImportDecl.bindingLocal(next, binding) !== after ||
            rowsAt(ImportDecl.bindingLocalAtom(old, binding)).length === 0
          )
            return undefined;
          continue;
        }
        if (part === "local" && once && ImportDecl.bindingImported(next, binding) !== after)
          return undefined;
      }
      const named = rowsAt(atom);
      let spelled: readonly { readonly start: number; readonly end: number }[] = named;
      if (spelled.length === 0 && Ident.is(old) && atom === Ident.nameAtom(old)) {
        const use = valueUses.get(key(oldPath));
        if (use === undefined) return undefined;
        // A shorthand `{ count }` spells the key with the same token: it becomes `{ count: total }`.
        const holder = rows.get(key(oldPath.slice(0, -1)));
        const parent = nodeAtPath(observed.nf, oldPath.slice(0, -1));
        if (
          parent !== undefined &&
          Prop.is(parent) &&
          (holder === undefined || (holder.start === use.start && holder.end === use.end))
        ) {
          return undefined;
        }
        spelled = [use];
      } else if (!named.some((row) => row.role === undefined)) {
        // Only a second token (`export { a }` of a shorthand `const { a } = obj`): the first is not a name row.
        return undefined;
      }
      if (spelled.length === 0) return undefined;
      if (exportedApart(atom) && !named.some((row) => row.role === "export")) return undefined;
      // A props local is also spelled by every prop-path read of its component, which holds no atom for it.
      const local =
        (ComponentPropsParam.is(old) && atom === ComponentPropsParam.localAtom(old)) ||
        (ComponentParams.is(old) &&
          Array.from({ length: ComponentParams.bindingCount(old) }, (_, binding) =>
            ComponentParams.bindingLocalAtom(old, binding),
          ).includes(atom));
      if (local) {
        const component = nodeAtPath(observed.nf, oldPath.slice(0, -1));
        if (component === undefined || holdsPropRead(component)) return undefined;
      }
      for (const row of spelled) {
        if (source.slice(row.start, row.end) !== before) return undefined;
        edits.push({ start: row.start, end: row.end, text: after, units: [], token: true });
      }
    }
    return edits;
  };

  /**
   * The token edit that writes `next`'s JSX text over `old`'s characters, keeping the line breaks
   * and indents around them. The text must be its element's only child (`jsxLayout`). Undefined
   * when it is not, when the written text would not read as `next`'s, or when it would end in a
   * space before a layout line break: the enclosing unit is then replaced. The written text is a
   * unit, so `next` spans it trimmed, as normalization spans a text.
   */
  const textEdit = (
    next: NormNodeOf<"JsxText">,
    oldPath: Path,
    finalPath: Path,
  ): Edit | undefined => {
    const layout = jsxLayout(oldPath.slice(0, -1));
    if (layout === undefined || layout.spans.length !== 1) return undefined;
    const { start: at, raw } = layout.spans[0]!;
    // White space with a line break around the text is layout, which Solid drops.
    const lead = /^\s*/u.exec(raw)![0];
    const trail = /\s*$/u.exec(raw.slice(lead.length))![0];
    const from = lead.includes("\n") ? lead.length : 0;
    const to = raw.length - (trail.includes("\n") ? trail.length : 0);
    const text = escapeJsxText(JsxText.text(next));
    const now = cookJsxText(raw.slice(0, from) + text + raw.slice(to));
    if (!now.ok || now.text !== JsxText.text(next)) return undefined;
    // A trailing space before a layout line break reads back, but sits at a line end editors strip.
    if (jsxTextGlue(JsxText.text(next)).end && to < raw.length) return undefined;
    // A blank text spans its start, as normalization spans it; the printer's trim would move it
    // to its end.
    const span = {
      occurrencePath: `root${finalPath.map((step) => `.${step}`).join("")}`,
      startOffset: 0,
      endOffset: /^\s*$/u.test(text) ? 0 : text.length,
      id: next.id,
    };
    return {
      start: at + from,
      end: at + to,
      text,
      units: [{ at: 0, spans: [span], names: [] }],
      token: true,
    };
  };

  /** The edits that turn `old` into `next`, or undefined when its enclosing unit must be replaced. */
  const diff = (
    old: NormNode,
    next: NormNode,
    oldPath: Path,
    finalPath: Path,
  ): Diff | undefined => {
    if (JsxText.is(old) && JsxText.is(next)) {
      const edit = textEdit(next, oldPath, finalPath);
      return edit === undefined ? undefined : { edits: [edit], alignments: [] };
    }
    const renamed = nameEdits(old, next, oldPath);
    if (renamed === undefined) return undefined;
    const out = diffBelow(old, next, oldPath, finalPath);
    out?.edits.push(...renamed);
    return out;
  };

  /** `diff` below two nodes that differ at most in atoms the name edits change. */
  const diffBelow = (
    old: NormNode,
    next: NormNode,
    oldPath: Path,
    finalPath: Path,
  ): Diff | undefined => {
    const list = listBase(old);
    if (list === undefined) {
      if (childCount(old) !== childCount(next)) return undefined;
      const out = empty();
      for (let index = 0; index < childCount(old); index += 1) {
        if (childAt(old, index).id === childAt(next, index).id) continue;
        const below = diff(
          childAt(old, index),
          childAt(next, index),
          [...oldPath, index],
          [...finalPath, index],
        );
        if (below === undefined) return undefined;
        merge(out, below);
      }
      return out;
    }
    if (listBase(next)?.base !== list.base) return undefined;
    const out = empty();
    // A child before the list (an element's attributes) holds no unit of this list, but may hold lists.
    for (let index = 0; index < list.base; index += 1) {
      if (childAt(old, index).id === childAt(next, index).id) continue;
      const below = diff(
        childAt(old, index),
        childAt(next, index),
        [...oldPath, index],
        [...finalPath, index],
      );
      if (below === undefined) return undefined;
      merge(out, below);
    }
    const olds: NormNode[] = [];
    for (let index = list.base; index < childCount(old); index += 1) olds.push(childAt(old, index));
    const news: NormNode[] = [];
    for (let index = list.base; index < childCount(next); index += 1)
      news.push(childAt(next, index));
    // A moved unit is never the unit at its old place, so the alignment keeps its siblings instead.
    const map = align(
      olds.map((node) => node.id),
      news.map((node, offset) =>
        moved.has(key([...finalPath, list.base + offset])) ? `moved:${node.id}` : node.id,
      ),
    );
    let at = 0;
    let newAt = 0;
    while (at < olds.length || newAt < news.length) {
      if (at < olds.length && map[at] === newAt) {
        at += 1;
        newAt += 1;
        continue;
      }
      const from = at;
      const newFrom = newAt;
      while (at < olds.length && map[at]! < 0) at += 1;
      newAt = at < olds.length ? map[at]! : news.length;
      // Inside a changed run, an old and a new unit with the same shell are one unit changed
      // below: a new import above a component leaves the component's own lines to its diff.
      let low = from;
      let newLow = newFrom;
      const flush = (to: number, newTo: number): boolean => {
        if (to === low && newTo === newLow) return true;
        const edit = hunk(oldPath, finalPath, list, olds, news, low, to, newLow, newTo);
        if (edit !== undefined) out.edits.push(edit);
        return edit !== undefined;
      };
      // A unit whose atoms changed (a rename) is the same unit only at its own place in a run of
      // as many units; elsewhere it is a removal and an insertion, so a move keeps its text.
      const paired = at - from === newAt - newFrom;
      for (let index = from; index < at; index += 1) {
        for (let candidate = newLow; candidate < newAt; candidate += 1) {
          if (!sameForm(olds[index]!, news[candidate]!)) continue;
          if (
            !sameAtoms(olds[index]!, news[candidate]!) &&
            (!paired ||
              candidate - newFrom !== index - from ||
              moved.has(key([...finalPath, list.base + candidate])))
          )
            continue;
          const below = diff(
            olds[index]!,
            news[candidate]!,
            [...oldPath, list.base + index],
            [...finalPath, list.base + candidate],
          );
          if (below === undefined) continue;
          if (!flush(index, candidate)) return undefined;
          map[index] = candidate;
          merge(out, below);
          low = index + 1;
          newLow = candidate + 1;
          break;
        }
      }
      if (!flush(at, newAt)) return undefined;
    }
    out.alignments.push({ holder: key(oldPath), base: list.base, map });
    return out;
  };

  const found = observed.nf.id === final.nf.id ? empty() : diff(observed.nf, final.nf, [], []);
  if (found === undefined) return reprint(`guard:${guard}`);
  const edits = found.edits.sort((left, right) => left.start - right.start || left.end - right.end);
  const alignments = new Map(found.alignments.map((entry) => [entry.holder, entry]));

  /** The final path of an observed path, or undefined below a unit the final tree does not keep. */
  const finalPathOf = (path: Path): number[] | undefined => {
    const out: number[] = [];
    let holder = "";
    for (let depth = 0; depth < path.length; depth += 1) {
      const alignment = alignments.get(holder);
      let step = path[depth]!;
      if (alignment !== undefined && step >= alignment.base) {
        const kept = alignment.map[step - alignment.base]!;
        if (kept < 0) return undefined;
        step = alignment.base + kept;
      }
      out.push(step);
      holder = depth === 0 ? `${path[0]}` : `${holder}.${path[depth]}`;
    }
    return out;
  };

  let text = "";
  let cursor = 0;
  const newSpans: PrintedOccurrenceSpan[] = [];
  const newNames: PrintedNameSpan[] = [];
  const moveRows: { spans: Row[]; inline: Row[]; names: NameRowV1[] } = {
    spans: [],
    inline: [],
    names: [],
  };
  for (const edit of edits) {
    if (edit.start < cursor) return reprint("overlap");
    text += source.slice(cursor, edit.start);
    for (const unit of edit.units) {
      const at = text.length + unit.at;
      for (const span of unit.spans)
        newSpans.push({
          ...span,
          startOffset: span.startOffset + at,
          endOffset: span.endOffset + at,
        });
      for (const name of unit.names)
        newNames.push({ ...name, start: name.start + at, end: name.end + at });
      const moveTo = <R extends { readonly start: number; readonly end: number }>(row: R): R => ({
        ...row,
        start: row.start + at,
        end: row.end + at,
      });
      moveRows.spans.push(...(unit.kept?.spans.map(moveTo) ?? []));
      moveRows.inline.push(...(unit.kept?.inline.map(moveTo) ?? []));
      moveRows.names.push(...(unit.kept?.names.map(moveTo) ?? []));
    }
    text += edit.text;
    cursor = edit.end;
  }
  text += source.slice(cursor);
  /**
   * An observed offset outside every edit, in the spliced text. A span that starts where an edit
   * ends follows the edit; a span that ends where an insert lands precedes it.
   */
  const shifted = (offset: number, spanEnd = false): number => {
    let delta = 0;
    for (const edit of edits) {
      if (edit.token === true) {
        // Both ends of a row move alike around a token: a row that ends
        // on the name (`typeof Card`, the name row itself) moves its end with it.
        if (edit.end <= offset) delta += edit.text.length - (edit.end - edit.start);
        else if (edit.start < offset) throw new Reprint("row-in-edit");
        continue;
      }
      if (spanEnd && edit.start === edit.end ? edit.end < offset : edit.end <= offset) {
        if (spanEnd && edit.end === offset) throw new Reprint("row-in-edit");
        delta += edit.text.length - (edit.end - edit.start);
      } else if (edit.start < offset) throw new Reprint("row-in-edit");
    }
    return offset + delta;
  };

  try {
    const kept = <Row extends { readonly start: number; readonly end: number }>(
      row: Row,
      path: Path,
    ) => {
      const finalPath = finalPathOf(path);
      return finalPath === undefined
        ? undefined
        : { finalPath, start: shifted(row.start), end: shifted(row.end, true) };
    };
    const issued = printedOccurrenceRowsV1(final, text, newSpans, newNames);
    // The module's own span is the whole text; every other kept row moves with its node.
    const spans = [
      ...sidecar.spans.flatMap((row) => {
        const at = row.occurrencePath.length === 0 ? undefined : kept(row, row.occurrencePath);
        return at === undefined
          ? []
          : [{ start: at.start, end: at.end, occurrencePath: at.finalPath }];
      }),
      ...issued.spans,
      ...moveRows.spans,
    ].sort((left, right) => compareOccurrencePaths(left.occurrencePath, right.occurrencePath));
    const inlineRows = new Map<string, { readonly start: number; readonly end: number }>();
    for (const row of sidecar.inlineServerFunctionOffsets) {
      const at = kept({ start: row.startOffset, end: row.endOffset }, row.nodePath);
      if (at !== undefined) inlineRows.set(key(at.finalPath), at);
    }
    for (const row of [...issued.spans, ...moveRows.inline])
      inlineRows.set(key(row.occurrencePath), row);
    const inlineServerFunctionOffsets = collectInlineServerFunctionSites(final.nf, final.path).map(
      (site) => {
        const row = inlineRows.get(key(site.nodePath));
        if (row === undefined) throw new Reprint("inline-server-row");
        return { nodePath: site.nodePath, startOffset: row.start, endOffset: row.end };
      },
    );
    const file = restoreNormalizedFileV1(
      final.nf,
      text,
      {
        path: final.path,
        ...(final.unresolvedProjectImports === undefined
          ? {}
          : { unresolvedProjectImports: final.unresolvedProjectImports }),
        spans,
        sourceComments: Object.freeze({
          path: final.path,
          sourceFingerprint: sourceCommentFingerprintV1(text),
          rows: Object.freeze(
            commentRows.map((row) =>
              sourceCommentRowV1({
                ...row,
                start: shifted(row.start),
                end: shifted(row.end, true),
                noteStart: shifted(row.noteStart),
              }),
            ),
          ),
        }),
        inlineServerFunctionOffsets,
        nameRows: [
          ...sidecar.nameRows.flatMap((row) => {
            const at = kept(row, row.occurrencePath);
            return at === undefined
              ? []
              : [{ ...row, start: at.start, end: at.end, occurrencePath: at.finalPath }];
          }),
          ...issued.names,
          ...moveRows.names,
        ].sort(compareNameRowsV1),
      },
      final.imports,
    );
    return {
      kind: "spliced",
      text,
      file,
      hunks: edits.map(({ start, end, text: written }) => ({ start, end, text: written })),
    };
  } catch (error) {
    if (error instanceof Reprint) return reprint(error.message);
    throw error;
  }
}

const directoryOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);

/** A range of the observed text. */
interface Extent {
  readonly start: number;
  readonly end: number;
}

/** A content child of a JSX holder's text: its extent, and for a text its characters and cooked value. */
interface JsxChildSpan extends Extent {
  readonly raw: string;
  readonly text?: string;
}

/** A JSX holder's content children, and where its opening tag ends and its closing tag starts. */
interface JsxLayout {
  readonly openEnd: number;
  readonly closeStart: number;
  readonly spans: readonly JsxChildSpan[];
}

/** Whether `node` holds an import type of a project module, which prints a specifier relative to its module. */
function namesProjectType(node: NormNode): boolean {
  return (
    (ImportType.is(node) && ImportType.targetKind(node) === "project") ||
    someChild(node, namesProjectType)
  );
}

/**
 * Whether a string or template literal of the node at `path` of `file` spans lines in `text`: a
 * new indent would change its value. A template counts whole, its substitutions too.
 */
function literalSpansLines(file: NormFile, path: Path, text: string): boolean {
  const spans = issuedSpansOfV1(file)!;
  const visit = (node: NormNode, at: Path): boolean => {
    if (StrLit.is(node) || TemplateLit.is(node) || LiteralType.is(node) || TemplateType.is(node)) {
      const row = spans.get(key(at));
      return row === undefined || text.slice(row.start, row.end).includes("\n");
    }
    return someChild(node, (child, index) => visit(child, [...at, index]));
  };
  return visit(nodeAtPath(file.nf, path)!, path);
}
