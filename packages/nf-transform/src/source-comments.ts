import { sourceCommentScanV1 } from "./comment-ranges";
import { isLiftedCatalogMarkerV1 } from "./instance-markers";
import ts from "@typescript/typescript6";
import { EXPR_KINDS, forEachChild, STMT_KINDS, TYPE_KINDS, type NormNode } from "@karst/nf-core";
import {
  FunctionLike,
  MethodProp,
  ObjectLit,
  ObjectPattern,
  ObjectType,
  Param,
  ParamList,
  PatternParam,
  Prop,
  VarDecl,
} from "@karst/nf-core/nodes";
import type { AuthenticatedAuthoredSourceOccurrence } from "./project";
import { canonicalClassAttributeName } from "./class-attribute-alias";
import { NormalizeError } from "./proto";

/** One token of the authored AST, as comment anchors read it. */
interface AuthoredCommentTokenV1 {
  readonly kind: ts.SyntaxKind;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly node: ts.Node;
}

const tokensBySourceFile = new WeakMap<ts.SourceFile, readonly AuthoredCommentTokenV1[]>();

/** Original AST tokens shared by all normalization-owned comment anchors. */
function authoredCommentTokensV1(sf: ts.SourceFile): readonly AuthoredCommentTokenV1[] {
  const retained = tokensBySourceFile.get(sf);
  if (retained !== undefined) return retained;
  const tokens: AuthoredCommentTokenV1[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) return;
    const children = node.getChildren(sf);
    if (children.length > 0) {
      for (const child of children) walk(child);
      return;
    }
    const start = node.getStart(sf);
    if (node.kind === ts.SyntaxKind.EndOfFileToken || start === node.end) return;
    tokens.push({
      kind: node.kind,
      text: sf.text.slice(start, node.end),
      start,
      end: node.end,
      node,
    });
  };
  walk(sf);
  tokensBySourceFile.set(sf, tokens);
  return tokens;
}

/**
 * Literals own no comments: a comment beside one is an inline comment of the code around it,
 * anchored `before` or `after` the literal.
 */
export const LITERAL_KINDS: ReadonlySet<string> = new Set([
  "NumLit",
  "StrLit",
  "BoolLit",
  "NullLit",
]);

/**
 * Object literal members. Each has a source-map row for its whole text, which makes it a splice
 * unit of NF operations. Comment anchors do not read these rows: a comment
 * at a member is anchored by its key and value, as it was before the rows existed.
 */
export const OBJECT_MEMBER_KINDS: ReadonlySet<string> = new Set([
  "Prop",
  "MethodProp",
  "ComputedProp",
  "ComputedMethodProp",
]);

const isCommentDirectiveV1 = (text: string): boolean =>
  /@(?:ts-ignore|ts-expect-error|ts-nocheck|ts-check|jsxImportSource|jsx|reference)\b|\b(?:eslint-(?:disable|enable)|prettier-ignore|biome-ignore)\b/.test(
    text,
  ) || text.startsWith("///");

/**
 * Occurrence kinds of an import statement. Occurrence rows carry only a kind, so
 * the split kind `NamespaceImportDecl` (today an `ImportDecl` with the `*` form)
 * is listed by name.
 */
const IMPORT_OCCURRENCE_KINDS: ReadonlySet<string> = new Set([
  "ImportDecl",
  "NamespaceImportDecl",
  "SideEffectImport",
]);

/** Where a comment sits relative to a named JSX attribute of its owner element. */
type SourceCommentAttributeSide = "before" | "after" | "value-before" | "value-after";

type SourceCommentPlacement = "leading" | "trailing" | "inline" | "jsx" | "directive" | "scoped";

/** Exact source trivia paired with an admitted module, outside executable NF. */
export interface SourceCommentRowV1 {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Snapshot-local start of this note's contiguous line-comment group. */
  readonly noteStart: number;
  readonly style: "line" | "block";
  readonly placement: SourceCommentPlacement;
  readonly association: "direct" | "scoped";
  /** The side that a directive must retain relative to its attached source unit. */
  readonly directiveSide?: "before" | "after";
  readonly ownerOccurrencePath: string;
  readonly ownerKind: NormNode["kind"];
  readonly ownerContentId: string;
  /** Printed insertion anchor for notes whose subject is the enclosing scope. */
  readonly printAnchorOccurrencePath?: string;
  /** `inside` places the note within its own statement-free block. */
  readonly printAnchorSide?: "before" | "after" | "inside";
  /** Canonical attribute name of the owner element that the comment belongs to. */
  readonly jsxAttribute?: string;
  readonly jsxAttributeSide?: SourceCommentAttributeSide;
  /** Normalization-owned printer anchors; never discovered from printed source. */
  readonly printHeader?: boolean;
  readonly printRefusalReason?: string;
  readonly printInsideMultiline?: boolean;
  /** Whether the authored import directive targets the immediately following line. */
  readonly printImportCollapseGap?: boolean;
  readonly printJsxSide?: "before" | "after";
  readonly printInlineAnchor?: string;
  /**
   * An `import-binding` inline anchor names the binding by its local and the
   * slot by the binding token before the note: 0 before the binding, 1 after
   * its `type` keyword, 2 after the imported name, 3 after `as`, 4 after it.
   */
  readonly printImportBinding?: string;
  readonly printImportSlot?: number;
  readonly printSupport: "supported" | "unsupported";
}

/** Serialization order of a comment row; every issuer writes rows through `sourceCommentRowV1`. */
const SOURCE_COMMENT_ROW_KEYS = [
  "start",
  "end",
  "text",
  "style",
  "placement",
  "association",
  "noteStart",
  "ownerOccurrencePath",
  "directiveSide",
  "ownerKind",
  "ownerContentId",
  "printAnchorOccurrencePath",
  "printAnchorSide",
  "jsxAttribute",
  "jsxAttributeSide",
  "printSupport",
  "printImportCollapseGap",
  "printHeader",
  "printInsideMultiline",
  "printJsxSide",
  "printInlineAnchor",
  "printImportBinding",
  "printImportSlot",
  "printRefusalReason",
] as const satisfies readonly (keyof SourceCommentRowV1)[];
const everyRowKeyListed: [
  Exclude<keyof SourceCommentRowV1, (typeof SOURCE_COMMENT_ROW_KEYS)[number]>,
] extends [never]
  ? true
  : never = true;
void everyRowKeyListed;

/** One frozen row with the fixed key order, so equal tables serialize to equal bytes. */
export function sourceCommentRowV1(row: SourceCommentRowV1): SourceCommentRowV1 {
  const ordered: Record<string, unknown> = {};
  for (const key of SOURCE_COMMENT_ROW_KEYS) if (row[key] !== undefined) ordered[key] = row[key];
  return Object.freeze(ordered) as unknown as SourceCommentRowV1;
}

export interface SourceCommentTableV1 {
  readonly path: string;
  readonly sourceFingerprint: string;
  readonly rows: readonly SourceCommentRowV1[];
}

const pathOf = (row: AuthenticatedAuthoredSourceOccurrence): string =>
  `root${row.occurrencePath.map((index) => `.${index}`).join("")}`;

const lineStart = (source: string, offset: number): number =>
  Math.max(source.lastIndexOf("\n", offset - 1), source.lastIndexOf("\r", offset - 1)) + 1;

const sameLine = (source: string, left: number, right: number): boolean =>
  !/[\r\n]/.test(source.slice(left, right));

const blankLine = (source: string, left: number, right: number): boolean =>
  /(?:\r?\n)[ \t]*(?:\r?\n)/.test(source.slice(left, right));

function commentsOf(source: string, sf: ts.SourceFile): readonly ts.CommentRange[] {
  // Comment ranges are scanned at syntax boundaries. JSX text is literal text,
  // even when its first characters look like a comment delimiter.
  const scan = sourceCommentScanV1(sf, source);
  const jsxTextSpans = [...scan.jsxText].sort((left, right) => left.start - right.start);
  return [...scan.ranges.values()]
    .filter((range) => {
      const index = firstAtOrAfter(jsxTextSpans, range.pos + 1, (span) => span.start) - 1;
      const jsxText = jsxTextSpans[index];
      return jsxText === undefined || range.pos >= jsxText.end;
    })
    .sort((left, right) => left.pos - right.pos);
}

function narrowest(
  rows: readonly AuthenticatedAuthoredSourceOccurrence[],
): AuthenticatedAuthoredSourceOccurrence | undefined {
  return [...rows].sort(
    (left, right) =>
      left.end - left.start - (right.end - right.start) ||
      right.occurrencePath.length - left.occurrencePath.length,
  )[0];
}

function firstAtOrAfter<T>(rows: readonly T[], value: number, key: (row: T) => number): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (key(rows[middle]!) < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Whether the token at `offset` is a template's `}…` continuation. */
function continuesTemplate(sf: ts.SourceFile, offset: number): boolean {
  const tokens = authoredCommentTokensV1(sf);
  const kind = tokens[firstAtOrAfter(tokens, offset, (token) => token.start)]?.kind;
  return kind === ts.SyntaxKind.TemplateMiddle || kind === ts.SyntaxKind.TemplateTail;
}

const isNextLineDirective = (text: string): boolean =>
  /@ts-(?:ignore|expect-error)\b|\b(?:eslint-disable-next-line|prettier-ignore|biome-ignore)\b/.test(
    text,
  );

const isHeaderDirective = (text: string): boolean =>
  /@(?:ts-nocheck|ts-check|jsxImportSource|jsx)\b/.test(text) || text.startsWith("///");

type JsxContainer = ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment;

interface JsxOpeningRegion {
  readonly elementStart: number;
  readonly start: number;
  readonly end: number;
  readonly attributes: ReadonlyArray<{
    /** Undefined for a spread attribute. */
    readonly name: string | undefined;
    readonly start: number;
    readonly end: number;
    /** Value trivia bounds (inside braces, or after `=` for a quoted value). */
    readonly valueStart?: number;
    readonly valueEnd?: number;
    readonly expressionStart?: number;
    readonly expressionEnd?: number;
    readonly quotedValueSafe?: boolean;
  }>;
}

/**
 * The named attribute a comment in a JSX opening tag belongs to, `unsupported`
 * for a position in the tag that print cannot keep, or undefined when the
 * comment is not in an attribute list (or sits inside a value expression,
 * whose own occurrences own it).
 */
function jsxAttributeSlot(
  source: string,
  openings: readonly JsxOpeningRegion[],
  containing: AuthenticatedAuthoredSourceOccurrence | undefined,
  start: number,
  end: number,
  groupEnd: number,
):
  | { readonly name: string; readonly side: SourceCommentAttributeSide }
  | "unsupported"
  | undefined {
  let region: JsxOpeningRegion | undefined;
  for (const opening of openings) {
    if (
      opening.start <= start &&
      end <= opening.end &&
      (region === undefined || opening.end - opening.start < region.end - region.start)
    ) {
      region = opening;
    }
  }
  if (region === undefined) return undefined;
  const inside = region.attributes.find(
    (attribute) => attribute.start <= start && end <= attribute.end,
  );
  if (
    inside?.expressionStart !== undefined &&
    inside.expressionStart <= start &&
    end <= inside.expressionEnd!
  ) {
    return undefined;
  }
  if (containing?.kind !== "Element" || containing.start !== region.elementStart)
    return "unsupported";
  if (inside !== undefined) {
    if (inside.name === undefined || inside.valueStart === undefined) return "unsupported";
    if (inside.quotedValueSafe === false) return "unsupported";
    if (inside.valueStart <= start && end <= inside.expressionStart!) {
      return { name: inside.name, side: "value-before" };
    }
    if (inside.expressionEnd! <= start && end <= inside.valueEnd!) {
      return { name: inside.name, side: "value-after" };
    }
    return "unsupported";
  }
  const previous = [...region.attributes].reverse().find((attribute) => attribute.end <= start);
  if (
    previous?.name !== undefined &&
    sameLine(source, previous.end, start) &&
    source.slice(previous.end, start).trim() === ""
  ) {
    return { name: previous.name, side: "after" };
  }
  const next = region.attributes.find((attribute) => attribute.start >= groupEnd);
  if (
    next?.name !== undefined &&
    !blankLine(source, groupEnd, next.start) &&
    source.slice(groupEnd, next.start).trim() === ""
  ) {
    return { name: next.name, side: "before" };
  }
  return "unsupported";
}

/**
 * The text facts comment attachment reads. Normalization reads them from the parsed source;
 * the NF operation executor from its printer's record of the text it printed, without parsing
 * it. One attachment rule (`attachSourceCommentsV1`) serves both, so an edit's comment table is
 * the table normalization of its printed text issues.
 */
export interface SourceCommentLayoutV1 {
  readonly source: string;
  /** The module; a comment without an occurrence owner belongs to it. */
  readonly root: NormNode;
  /** The comments of `source`, in order. */
  readonly comments: readonly {
    readonly start: number;
    readonly end: number;
    readonly style: "line" | "block";
  }[];
  /**
   * Comments lifted into NF (instance markers and the module's assembly record). They are no
   * comment rows, and attachment reads them as white space: a declaration keeps the comments
   * around its marker, and around a record that stands beside it.
   */
  readonly lifted?: readonly { readonly start: number; readonly end: number }[];
  /** Comment owners: authored statement, use and type occurrences. */
  readonly occurrences: readonly AuthenticatedAuthoredSourceOccurrence[];
  /** Source-map and type occurrences, which a scoped note inside a block reads. */
  readonly anchors: readonly AuthenticatedAuthoredSourceOccurrence[];
  /** Whether the `}` at `offset` continues a template literal (`${a /* c *\/}b`). */
  continuesTemplate(offset: number): boolean;
  /**
   * The named attribute a comment in a JSX opening tag belongs to, `unsupported` for a position
   * in the tag that print cannot keep, or undefined outside an attribute list.
   */
  jsxAttributeSlot(
    start: number,
    end: number,
    groupEnd: number,
    containing: AuthenticatedAuthoredSourceOccurrence | undefined,
  ): SourceCommentJsxAttributeSlotV1;
}

type SourceCommentJsxAttributeSlotV1 =
  | { readonly name: string; readonly side: SourceCommentAttributeSide }
  | "unsupported"
  | undefined;

/**
 * `source` with each lifted comment blanked. A lifted comment that stands alone on its lines takes
 * its line break with it, so the lines around it stay adjacent. Offsets do not move.
 */
function withoutLiftedComments(source: string, lifted: SourceCommentLayoutV1["lifted"]): string {
  if (lifted === undefined || lifted.length === 0) return source;
  let text = "";
  let cursor = 0;
  for (const range of [...lifted].sort((left, right) => left.start - right.start)) {
    let end = range.end;
    if (source.slice(lineStart(source, range.start), range.start).trim() === "") {
      const rest = /^[ \t]*(?:\r\n|\r|\n)/u.exec(source.slice(end));
      if (rest !== null) end += rest[0].length;
    }
    text += source.slice(cursor, range.start) + " ".repeat(end - range.start);
    cursor = end;
  }
  return text + source.slice(cursor);
}

/** Extract once from the same parsed source used to lower the admitted NF. */
export function extractSourceCommentsV1(
  path: string,
  source: string,
  sf: ts.SourceFile,
  nf: NormNode,
  sourceFingerprint: string,
  occurrences: readonly AuthenticatedAuthoredSourceOccurrence[],
  sourceMapOccurrences: readonly AuthenticatedAuthoredSourceOccurrence[] = occurrences,
): SourceCommentTableV1 {
  if (!source.includes("//") && !source.includes("/*")) {
    return Object.freeze({ path, sourceFingerprint, rows: Object.freeze([]) });
  }
  // `/// <reference path|lib>` directives are Module atoms, not comments.
  const references = [...sf.referencedFiles, ...sf.libReferenceDirectives].map(
    (reference) => reference.pos,
  );
  const jsxOpenings = jsxOpeningRegions(sf);
  const ranges = commentsOf(source, sf).filter(
    (range) => !references.some((at) => range.pos <= at && at < range.end),
  );
  const rows = attachSourceCommentsV1({
    source,
    root: nf,
    comments: ranges
      .filter((range) => !isLiftedCatalogMarkerV1(sf, range.pos))
      .map((range) => ({
        start: range.pos,
        end: range.end,
        style:
          range.kind === ts.SyntaxKind.SingleLineCommentTrivia
            ? ("line" as const)
            : ("block" as const),
      })),
    lifted: ranges
      .filter((range) => isLiftedCatalogMarkerV1(sf, range.pos))
      .map((range) => ({ start: range.pos, end: range.end })),
    occurrences,
    anchors: sourceMapOccurrences,
    continuesTemplate: (offset) => continuesTemplate(sf, offset),
    jsxAttributeSlot: (start, end, groupEnd, containing) =>
      jsxAttributeSlot(source, jsxOpenings, containing, start, end, groupEnd),
  });
  return Object.freeze({
    path,
    sourceFingerprint,
    rows: Object.freeze(
      preparePrintAnchors(sf, nf, rows, sourceMapOccurrences).map(sourceCommentRowV1),
    ),
  });
}

/** The attribute list of each JSX opening tag, between its name and `>` or `/>`. */
function jsxOpeningRegions(sf: ts.SourceFile): readonly JsxOpeningRegion[] {
  const jsxOpenings: JsxOpeningRegion[] = [];
  const scanJsxOpenings = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      jsxOpenings.push({
        elementStart: (ts.isJsxOpeningElement(node) ? node.parent : node).getStart(sf),
        start: node.typeArguments?.end ?? node.tagName.end,
        end: node.end - (ts.isJsxSelfClosingElement(node) ? 2 : 1),
        attributes: node.attributes.properties.map((attribute) => {
          const initializer = ts.isJsxAttribute(attribute) ? attribute.initializer : undefined;
          const value =
            initializer !== undefined &&
            ts.isJsxExpression(initializer) &&
            initializer.expression !== undefined
              ? initializer
              : undefined;
          return {
            name: ts.isJsxAttribute(attribute)
              ? canonicalClassAttributeName(attribute.name.getText(sf))
              : undefined,
            start: attribute.getStart(sf),
            end: attribute.end,
            ...(ts.isJsxSpreadAttribute(attribute)
              ? {
                  valueStart: attribute.getStart(sf) + 4,
                  valueEnd: attribute.end - 1,
                  expressionStart: attribute.expression.getStart(sf),
                  expressionEnd: attribute.expression.end,
                }
              : {}),
            ...(value === undefined
              ? {}
              : {
                  valueStart: value.getStart(sf) + 1,
                  valueEnd: value.end - 1,
                  expressionStart: value.expression!.getStart(sf),
                  expressionEnd: value.expression!.end,
                }),
            ...(initializer !== undefined && ts.isStringLiteral(initializer)
              ? {
                  quotedValueSafe: !/[\\&]/.test(initializer.getText(sf)),
                  valueStart: initializer.pos,
                  valueEnd: initializer.end,
                  expressionStart: initializer.getStart(sf),
                  expressionEnd: initializer.end,
                }
              : {}),
          };
        }),
      });
    }
    ts.forEachChild(node, scanJsxOpenings);
  };
  scanJsxOpenings(sf);
  return jsxOpenings;
}

/**
 * The comment rows of a module's text: each comment's owner, placement and print anchor, by
 * position alone. Inline comments (other than in imports and JSX attributes) and JSX child
 * comments still need their printed slot: normalization reads it from the parsed source
 * (`preparePrintAnchors`), the NF operation executor from where its printer wrote the comment.
 */
export function attachSourceCommentsV1(
  layout: SourceCommentLayoutV1,
): readonly SourceCommentRowV1[] {
  const { root: nf, occurrences } = layout;
  const source = withoutLiftedComments(layout.source, layout.lifted);
  const byStart = [...occurrences].sort((a, b) => a.start - b.start || b.end - a.end);
  const byEnd = [...occurrences].sort((a, b) => a.end - b.end || b.start - a.start);
  const statementsByStart = byStart.filter((row) => STMT_KINDS.has(row.kind));
  const statementsByEnd = byEnd.filter((row) => STMT_KINDS.has(row.kind));
  const active: AuthenticatedAuthoredSourceOccurrence[] = [];
  let entered = 0;
  const comments = layout.comments;
  const groups: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < comments.length; index += 1) {
    const comment = comments[index]!;
    const previous = comments[index - 1];
    if (
      previous !== undefined &&
      previous.style === "line" &&
      comment.style === "line" &&
      source.slice(lineStart(source, previous.start), previous.start).trim() === "" &&
      /^[ \t]*\r?\n[ \t]*$/.test(source.slice(previous.end, comment.start))
    ) {
      groups.push(groups[index - 1]!);
      groups[index - 1]!.end = comment.end;
    } else {
      groups.push({ start: comment.start, end: comment.end });
    }
  }
  const rows = comments.map((comment, commentIndex): SourceCommentRowV1 => {
    const { start, end, style } = comment;
    const attachStart = groups[commentIndex]!.start;
    const attachEnd = groups[commentIndex]!.end;
    const text = source.slice(start, end);
    // A `}` that continues a template (`${a /* c */}b`) closes a substitution, not a JSX expression.
    const jsx =
      source.slice(lineStart(source, start), start).lastIndexOf("{") >
        source.slice(lineStart(source, start), start).lastIndexOf("}") &&
      source[end] === "}" &&
      !layout.continuesTemplate(end);
    const directive = isCommentDirectiveV1(text);
    while (entered < byStart.length && byStart[entered]!.start < attachStart) {
      active.push(byStart[entered]!);
      entered += 1;
    }
    for (let index = active.length - 1; index >= 0; index -= 1) {
      if (active[index]!.end <= attachStart) active.splice(index, 1);
    }
    const precedingCandidates: AuthenticatedAuthoredSourceOccurrence[] = [];
    for (
      let index = firstAtOrAfter(byEnd, attachStart + 1, (row) => row.end) - 1;
      index >= 0 && byEnd[index]!.end >= lineStart(source, attachStart);
      index -= 1
    ) {
      const row = byEnd[index]!;
      if (
        sameLine(source, row.end, attachStart) &&
        source.slice(row.end, attachStart).trim() === ""
      ) {
        precedingCandidates.push(row);
      }
    }
    const nearestEnd = Math.max(-1, ...precedingCandidates.map((row) => row.end));
    const preceding = narrowest(precedingCandidates.filter((row) => row.end === nearestEnd));
    const followingCandidates: AuthenticatedAuthoredSourceOccurrence[] = [];
    for (
      let index = firstAtOrAfter(byStart, attachEnd, (row) => row.start);
      index < byStart.length;
      index += 1
    ) {
      const row = byStart[index]!;
      if (
        blankLine(source, attachEnd, row.start) ||
        source.slice(attachEnd, row.start).trim() !== ""
      )
        break;
      followingCandidates.push(row);
      if (index + 1 < byStart.length && byStart[index + 1]!.start !== row.start) break;
    }
    const following = narrowest(followingCandidates);
    const containing = narrowest(active.filter((row) => row.end > attachEnd));

    let owner: AuthenticatedAuthoredSourceOccurrence | undefined;
    let printAnchor: AuthenticatedAuthoredSourceOccurrence | undefined;
    let printAnchorSide: "before" | "after" | "inside" | undefined;
    let placement: SourceCommentPlacement;
    let association: "direct" | "scoped";
    let directiveSide: "before" | "after" | undefined;
    const attributeSlot = layout.jsxAttributeSlot(start, end, attachEnd, containing);
    let attributeRefused = false;
    if (attributeSlot !== undefined) {
      owner = containing;
      association = "direct";
      if (attributeSlot === "unsupported") {
        placement = "inline";
        attributeRefused = true;
      } else if (attributeSlot.side === "before" || attributeSlot.side === "after") {
        placement = directive
          ? "directive"
          : attributeSlot.side === "before"
            ? "leading"
            : "trailing";
        if (directive) directiveSide = attributeSlot.side;
      } else {
        placement = "inline";
        attributeRefused = directive;
      }
    } else if (jsx && containing !== undefined) {
      owner = containing;
      placement = "jsx";
      association = "direct";
    } else if (preceding !== undefined) {
      owner = preceding;
      placement = directive ? "directive" : "trailing";
      association = "direct";
      if (directive) directiveSide = "after";
    } else if (following !== undefined) {
      owner = following;
      placement = directive ? "directive" : "leading";
      association = "direct";
      if (directive) directiveSide = "before";
    } else if (containing !== undefined && containing.kind !== "Block") {
      owner = containing;
      placement = "inline";
      association = "direct";
    } else {
      owner = narrowest(
        active.filter(
          (row) =>
            row.start <= attachStart &&
            row.end >= attachEnd &&
            (row.kind === "Block" || row.kind === "FuncDecl" || row.kind === "ComponentDecl"),
        ),
      );
      placement = "scoped";
      association = "scoped";
      const scopePath = owner === undefined ? "root" : pathOf(owner);
      const inScope = (row: AuthenticatedAuthoredSourceOccurrence): boolean =>
        pathOf(row).startsWith(`${scopePath}.`);
      for (
        let index = firstAtOrAfter(statementsByEnd, attachStart + 1, (row) => row.end) - 1;
        index >= 0;
        index -= 1
      ) {
        if (inScope(statementsByEnd[index]!)) {
          printAnchor = statementsByEnd[index];
          break;
        }
      }
      if (printAnchor !== undefined) {
        printAnchorSide = "after";
      } else {
        for (
          let index = firstAtOrAfter(statementsByStart, attachEnd, (row) => row.start);
          index < statementsByStart.length;
          index += 1
        ) {
          if (inScope(statementsByStart[index]!)) {
            printAnchor = statementsByStart[index];
            break;
          }
        }
        if (printAnchor !== undefined) printAnchorSide = "before";
      }
      if (printAnchor === undefined && owner?.kind === "Block") {
        printAnchor = owner;
        printAnchorSide = "inside";
      }
    }
    // Current canonical insertion supports whole statement boundaries. Other
    // placements remain visible in the table but cannot be silently printed.
    const headerDirective =
      directive && isHeaderDirective(text) && source.slice(0, start).trim() === "";
    const printSupport =
      !attributeRefused &&
      (owner !== undefined ||
        printAnchor !== undefined ||
        headerDirective ||
        (placement === "scoped" && owner === undefined)) &&
      (placement === "leading" ||
        placement === "trailing" ||
        placement === "inline" ||
        (placement === "jsx" &&
          style === "block" &&
          (owner?.kind === "Element" || owner?.kind === "Fragment")) ||
        (placement === "scoped" && (printAnchor !== undefined || owner === undefined)) ||
        (placement === "directive" && style === "line"))
        ? "supported"
        : "unsupported";
    const ownerOccurrencePath = owner === undefined ? "root" : pathOf(owner);
    const noteStart = groups[commentIndex]!.start;
    const row = Object.freeze({
      start,
      end,
      text,
      style,
      placement,
      association,
      noteStart,
      ownerOccurrencePath,
      ...(directiveSide === undefined ? {} : { directiveSide }),
      ownerKind: owner?.kind ?? nf.kind,
      ownerContentId: owner?.contentId ?? nf.id,
      ...(printAnchor === undefined
        ? {}
        : {
            printAnchorOccurrencePath: pathOf(printAnchor),
            printAnchorSide,
          }),
      ...(attributeSlot === undefined || attributeSlot === "unsupported"
        ? {}
        : {
            jsxAttribute: attributeSlot.name,
            jsxAttributeSide: attributeSlot.side,
          }),
      printSupport,
    });
    return row;
  });
  // A group attaches as one, but a note keeps one placement: where a group passes between a
  // directive and an ordinary comment (`// why` above `// @ts-ignore`), the next note starts.
  for (let index = 1; index < rows.length; index += 1) {
    if (groups[index] !== groups[index - 1]) continue;
    const previous = rows[index - 1]!;
    const row = rows[index]!;
    const noteStart =
      (row.placement === "directive") !== (previous.placement === "directive")
        ? row.start
        : previous.noteStart;
    if (noteStart !== row.noteStart) rows[index] = Object.freeze({ ...row, noteStart });
  }
  const anchors = new Map<string, AuthenticatedAuthoredSourceOccurrence>();
  for (const occurrence of layout.anchors)
    if (!anchors.has(pathOf(occurrence))) anchors.set(pathOf(occurrence), occurrence);
  return rows.map((row) => {
    // A next-line directive trailing an import statement must stay on the line before the code
    // it targets, so print writes no blank line after that import.
    if (
      IMPORT_OCCURRENCE_KINDS.has(row.ownerKind) &&
      row.placement === "directive" &&
      row.directiveSide === "after" &&
      isNextLineDirective(row.text)
    ) {
      return Object.freeze({
        ...row,
        printImportCollapseGap: /^\r?\n[ \t]*\S/u.test(source.slice(row.end)),
      });
    }
    // A header directive at the top prints in the header. So does one whose next text is a lifted
    // comment: the print writes the record under the header and an empty line after it, which
    // parts the directive from the code, and the printed text must read as the source did.
    if (
      isHeaderDirective(row.text) &&
      source.slice(0, row.start).trim() === "" &&
      (row.placement === "directive" ||
        (row.placement === "scoped" &&
          layout.lifted?.some(
            (range) =>
              range.start >= row.end && layout.source.slice(row.end, range.start).trim() === "",
          ) === true))
    ) {
      return Object.freeze({ ...row, printHeader: true });
    }
    if (row.placement === "scoped" && row.printAnchorSide === "inside") {
      const owner =
        row.printAnchorOccurrencePath === undefined
          ? undefined
          : anchors.get(row.printAnchorOccurrencePath);
      return Object.freeze({
        ...row,
        printInsideMultiline:
          row.style === "line" ||
          (owner !== undefined && /[\r\n]/.test(source.slice(owner.start, owner.end))),
      });
    }
    return row;
  });
}

/** What a print wrote of a module's comments: each row at its printed offsets, and the text facts attachment reads. */
export interface PrintedCommentRecordV1 {
  /** The rows as the print placed them, at their printed offsets. */
  readonly rows: readonly SourceCommentRowV1[];
  readonly templateContinuations: readonly number[];
  /** The marker comments the print wrote from NF metadata (`SourceCommentLayoutV1.lifted`). */
  readonly markers: readonly { readonly start: number; readonly end: number }[];
}

/** A print's comment record for one module text, with the table its rows came from. */
export interface PrintedSourceCommentsV1 extends PrintedCommentRecordV1 {
  readonly path: string;
  readonly sourceFingerprint: string;
}

/**
 * The table normalization of a printed module's text issues, from the print's record of it
 * rather than a parse: rows attach by `attachSourceCommentsV1` at their printed offsets, and an
 * inline or JSX child comment keeps the slot the print wrote it at, which normalization of the
 * printed text reads again. `occurrences` and `anchors` are the printed text's, as
 * `SourceCommentLayoutV1` names them. A comment printed where normalization of the printed text
 * could not print it again refuses (KST_COMMENT_PLACEMENT_UNSUPPORTED); nothing is dropped.
 */
export function issuePrintedSourceCommentsV1(
  printed: PrintedSourceCommentsV1,
  source: string,
  root: NormNode,
  occurrences: readonly AuthenticatedAuthoredSourceOccurrence[],
  anchors: readonly AuthenticatedAuthoredSourceOccurrence[],
): SourceCommentTableV1 {
  const table = (rows: readonly SourceCommentRowV1[]): SourceCommentTableV1 =>
    Object.freeze({
      path: printed.path,
      sourceFingerprint: printed.sourceFingerprint,
      rows: Object.freeze(rows.map(sourceCommentRowV1)),
    });
  if (printed.rows.length === 0) return table([]);
  const refuse = (row: SourceCommentRowV1, reason: string): never => {
    throw new NormalizeError(
      "KST_COMMENT_PLACEMENT_UNSUPPORTED",
      `cannot print comments in ${printed.path}: ${reason}`,
      {
        id: "edit-comment-placement",
        params: { path: printed.path, start: row.start, end: row.end, reason },
      },
    );
  };
  const sorted = [...printed.rows].sort((left, right) => left.start - right.start);
  const continuations = new Set(printed.templateContinuations);
  const attributes = new Map(
    sorted.flatMap((row) =>
      row.jsxAttribute === undefined || row.jsxAttributeSide === undefined
        ? []
        : [[row.start, { name: row.jsxAttribute, side: row.jsxAttributeSide }] as const],
    ),
  );
  const typeOwners = new Map(
    anchors.filter((entry) => TYPE_KINDS.has(entry.kind)).map((entry) => [pathOf(entry), entry]),
  );
  const rows = attachSourceCommentsV1({
    source,
    root,
    occurrences,
    anchors,
    lifted: printed.markers,
    comments: sorted.map((row) => ({ start: row.start, end: row.end, style: row.style })),
    continuesTemplate: (offset) => continuations.has(offset),
    // The print writes a comment in an opening tag only at an attribute's slot.
    jsxAttributeSlot: (start) => attributes.get(start),
  });
  return table(
    rows.map((row, index): SourceCommentRowV1 => {
      const at = sorted[index]!;
      if (row.printSupport !== "supported") return refuse(row, "unsupported-placement");
      if (row.placement === "jsx") {
        return at.placement === "jsx" && at.printJsxSide !== undefined
          ? { ...row, printJsxSide: at.printJsxSide }
          : refuse(row, "attachment-mismatch");
      }
      if (row.placement !== "inline" || row.jsxAttribute !== undefined) return row;
      if (IMPORT_OCCURRENCE_KINDS.has(row.ownerKind)) {
        if (at.placement !== "inline" || at.printInlineAnchor?.startsWith("import-") !== true)
          return refuse(row, "attachment-mismatch");
        return {
          ...row,
          printInlineAnchor: at.printInlineAnchor,
          ...(at.printImportBinding === undefined
            ? {}
            : { printImportBinding: at.printImportBinding, printImportSlot: at.printImportSlot }),
        };
      }
      if (
        at.placement === "inline" &&
        at.printInlineAnchor !== undefined &&
        at.printAnchorOccurrencePath !== undefined
      ) {
        return {
          ...row,
          printAnchorOccurrencePath: at.printAnchorOccurrencePath,
          printInlineAnchor: at.printInlineAnchor,
        };
      }
      // A comment at a token gap of a type leads or trails the nearest type node (`typeCommentAnchor`).
      const owner =
        at.association === "direct" && (at.placement === "leading" || at.placement === "trailing")
          ? typeOwners.get(at.ownerOccurrencePath)
          : undefined;
      if (owner === undefined) return refuse(row, "attachment-mismatch");
      return {
        ...row,
        placement: at.placement,
        ownerOccurrencePath: at.ownerOccurrencePath,
        ownerKind: owner.kind,
        ownerContentId: owner.contentId,
      };
    }),
  );
}

type ImportCommentSlot = Pick<
  SourceCommentRowV1,
  "printInlineAnchor" | "printImportBinding" | "printImportSlot"
>;

/**
 * The printed slot of a comment inside an import or re-export statement. The
 * printer writes named bindings in canonical order, so a slot names the binding
 * it touches by its local; other slots are statement punctuation. A comment
 * after a binding belongs to that binding, before one to the next binding, as
 * cold normalization of the printed statement reads it again.
 */
function importCommentSlot(
  statement: ts.ImportDeclaration | ts.ExportDeclaration,
  sf: ts.SourceFile,
  row: SourceCommentRowV1,
  before: AuthoredCommentTokenV1,
  after: AuthoredCommentTokenV1,
): ImportCommentSlot | undefined {
  const slot = (event: string): ImportCommentSlot => ({ printInlineAnchor: event });
  let elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>;
  let typeOnly: boolean;
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    const named = clause?.namedBindings;
    const specifierEnd = statement.moduleSpecifier.end;
    if (
      clause === undefined ||
      (clause.name === undefined &&
        !clause.isTypeOnly &&
        named !== undefined &&
        ts.isNamedImports(named) &&
        named.elements.length === 0)
    ) {
      // `import "./m"` and its spelling `import {} from "./m"` print `import "./m";`: a comment
      // before the specifier follows the keyword, in source order.
      if (before.end === specifierEnd) return slot("import-specifier");
      return row.end <= statement.moduleSpecifier.getStart(sf) ? slot("import-keyword") : undefined;
    }
    if (clause.name !== undefined || named === undefined) return undefined;
    if (ts.isNamespaceImport(named)) {
      // `import type * as S from "x"`: each token slot is its own event.
      if (before.start === statement.getStart(sf)) return slot("import-keyword");
      if (clause.isTypeOnly && before.kind === ts.SyntaxKind.TypeKeyword)
        return slot("import-type");
      if (before.kind === ts.SyntaxKind.AsteriskToken) return slot("import-star");
      if (before.kind === ts.SyntaxKind.AsKeyword) return slot("import-as");
      if (before.end === named.name.end) return slot("import-local");
      if (before.kind === ts.SyntaxKind.FromKeyword) return slot("import-from");
      return before.end === specifierEnd ? slot("import-specifier") : undefined;
    }
    elements = named.elements;
    typeOnly = clause.isTypeOnly;
  } else {
    if (statement.exportClause === undefined || !ts.isNamedExports(statement.exportClause))
      return undefined;
    elements = statement.exportClause.elements;
    typeOnly = statement.isTypeOnly;
  }
  const binding = (
    element: ts.ImportSpecifier | ts.ExportSpecifier,
    slot: number,
  ): ImportCommentSlot => ({
    printInlineAnchor: "import-binding",
    printImportBinding: element.name.text,
    printImportSlot: slot,
  });
  for (const element of elements) {
    if (before.end === element.end) return binding(element, 4);
    if (after.start === element.getStart(sf)) return binding(element, 0);
    if (element.getStart(sf) < row.start && row.end <= element.end) {
      if (
        element.isTypeOnly &&
        before.kind === ts.SyntaxKind.TypeKeyword &&
        before.start === element.getStart(sf)
      ) {
        return binding(element, 1);
      }
      if (element.propertyName !== undefined && before.end === element.propertyName.end)
        return binding(element, 2);
      if (element.propertyName !== undefined && before.kind === ts.SyntaxKind.AsKeyword)
        return binding(element, 3);
      return undefined;
    }
  }
  // Canonical print drops a trailing comma; the note stays after the last binding.
  if (
    before.kind === ts.SyntaxKind.CommaToken &&
    after.kind === ts.SyntaxKind.CloseBraceToken &&
    elements.length > 0
  ) {
    return binding(elements.at(-1)!, 4);
  }
  if (before.start === statement.getStart(sf)) return slot("import-keyword");
  if (typeOnly && before.kind === ts.SyntaxKind.TypeKeyword && before.end <= elements.pos)
    return slot("import-type");
  if (before.kind === ts.SyntaxKind.OpenBraceToken && after.kind === ts.SyntaxKind.CloseBraceToken)
    return slot("import-open");
  if (before.kind === ts.SyntaxKind.CloseBraceToken) return slot("import-close");
  if (before.kind === ts.SyntaxKind.FromKeyword) return slot("import-from");
  if (statement.moduleSpecifier !== undefined && before.end === statement.moduleSpecifier.end)
    return slot("import-specifier");
  return undefined;
}

/** The printed slot of each inline and JSX child comment, read from the admitted authored AST. */
function preparePrintAnchors(
  sf: ts.SourceFile,
  nf: NormNode,
  rows: readonly SourceCommentRowV1[],
  anchors: readonly AuthenticatedAuthoredSourceOccurrence[],
): readonly SourceCommentRowV1[] {
  if (rows.length === 0) return rows;
  const occurrences = anchors.filter((entry) => !OBJECT_MEMBER_KINDS.has(entry.kind));
  const tokens = authoredCommentTokensV1(sf);
  const rangeKey = (start: number, end: number): string => `${start}:${end}`;
  const occurrenceByPath = new Map<string, AuthenticatedAuthoredSourceOccurrence>();
  const occurrencesByRange = new Map<string, AuthenticatedAuthoredSourceOccurrence[]>();
  const occurrencesByStart = new Map<number, AuthenticatedAuthoredSourceOccurrence[]>();
  const expressionsByEnd = new Map<number, AuthenticatedAuthoredSourceOccurrence[]>();
  for (const occurrence of occurrences) {
    const path = pathOf(occurrence);
    if (!occurrenceByPath.has(path)) occurrenceByPath.set(path, occurrence);
    const key = rangeKey(occurrence.start, occurrence.end);
    const atRange = occurrencesByRange.get(key) ?? [];
    atRange.push(occurrence);
    occurrencesByRange.set(key, atRange);
    const atStart = occurrencesByStart.get(occurrence.start) ?? [];
    atStart.push(occurrence);
    occurrencesByStart.set(occurrence.start, atStart);
    if (EXPR_KINDS.has(occurrence.kind)) {
      const atEnd = expressionsByEnd.get(occurrence.end) ?? [];
      atEnd.push(occurrence);
      expressionsByEnd.set(occurrence.end, atEnd);
    }
  }
  for (const atStart of occurrencesByStart.values()) {
    atStart.sort((a, b) => b.occurrencePath.length - a.occurrencePath.length);
  }
  const nfByPath = new Map<string, NormNode>();
  // Structural walk: every occurrence path, type edges included.
  const indexNf = (node: NormNode, path: string): void => {
    nfByPath.set(path, node);
    forEachChild(node, (child, index) => indexNf(child, `${path}.${index}`));
  };
  indexNf(nf, "root");
  const nodeAt = (path: string): NormNode | undefined => {
    return nfByPath.get(path);
  };
  const declarationsByRange = new Map<string, ts.Node>();
  const binaryByOperatorStart = new Map<number, ts.BinaryExpression>();
  const importStatementsByStart = new Map<number, ts.ImportDeclaration | ts.ExportDeclaration>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableStatement(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node)
    ) {
      const key = rangeKey(node.getStart(sf), node.end);
      if (!declarationsByRange.has(key)) declarationsByRange.set(key, node);
    }
    if (ts.isBinaryExpression(node))
      binaryByOperatorStart.set(node.operatorToken.getStart(sf), node);
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.parent === sf) {
      importStatementsByStart.set(node.getStart(sf), node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const occurrenceAt = (
    node: ts.Node,
    kinds?: readonly string[],
  ): AuthenticatedAuthoredSourceOccurrence | undefined => {
    let preferred: AuthenticatedAuthoredSourceOccurrence | undefined;
    for (const row of occurrencesByRange.get(rangeKey(node.getStart(sf), node.end)) ?? []) {
      if (
        (kinds === undefined || kinds.includes(row.kind)) &&
        (preferred === undefined || row.occurrencePath.length > preferred.occurrencePath.length)
      )
        preferred = row;
    }
    return preferred;
  };
  // Canonicalization erases some collection options (`required: false`, an empty options object),
  // so print omits their tokens and the commas that separated them. A comment beside them anchors
  // by the nearest tokens print keeps, where normalization of the printed text reads it again.
  const omitted: { readonly start: number; readonly end: number }[] = [];
  const collections = occurrences.filter((entry) => entry.kind === "CollectionDecl");
  if (collections.length > 0) {
    const starts = occurrences.map((entry) => entry.start).sort((left, right) => left - right);
    const kept = (node: ts.Node): boolean => {
      const start = node.getStart(sf);
      return (starts[firstAtOrAfter(starts, start, (value) => value)] ?? Infinity) < node.end;
    };
    const omitFrom = (elements: readonly ts.Node[]): void => {
      const keeps = elements.map(kept);
      const lastKept = keeps.lastIndexOf(true);
      const erases = keeps.includes(false);
      elements.forEach((element, index) => {
        if (!keeps[index]) omitted.push({ start: element.getStart(sf), end: element.end });
        else {
          const value = ts.isPropertyAssignment(element) ? element.initializer : element;
          if (ts.isObjectLiteralExpression(value)) omitFrom(value.properties);
        }
        if (!erases) return;
        // The printed list keeps one comma after each kept element that another kept one follows.
        const comma = tokens[firstAtOrAfter(tokens, element.end, (token) => token.start)];
        if (comma?.kind === ts.SyntaxKind.CommaToken && !(keeps[index] && index < lastKept)) {
          omitted.push({ start: comma.start, end: comma.end });
        }
      });
    };
    for (const collection of collections) {
      let node: ts.Node | undefined =
        tokens[firstAtOrAfter(tokens, collection.start, (token) => token.start)]?.node;
      while (
        node !== undefined &&
        !(
          ts.isCallExpression(node) &&
          node.getStart(sf) === collection.start &&
          node.end === collection.end
        )
      ) {
        node = node.parent;
      }
      if (node !== undefined) omitFrom(node.arguments);
    }
  }
  /** The token at `index`, or the nearest one print keeps in `direction`. */
  const keptToken = (index: number, direction: 1 | -1): AuthoredCommentTokenV1 | undefined => {
    let token = tokens[index];
    while (
      token !== undefined &&
      omitted.some((range) => range.start <= token!.start && token!.end <= range.end)
    ) {
      index += direction;
      token = tokens[index];
    }
    return token;
  };
  // A callable containing trivia must be an ancestor of its following token.
  // Walking that ancestry preserves the former narrowest-range preference.
  const enclosingCallable = (
    token: ts.Node,
    row: SourceCommentRowV1,
    afterParameters = false,
  ): ts.SignatureDeclaration | undefined => {
    for (let node: ts.Node | undefined = token; node !== undefined; node = node.parent) {
      if (
        ts.isFunctionLike(node) &&
        node.getStart(sf) <= row.start &&
        node.end >= row.end &&
        (!afterParameters || node.parameters.end <= row.start)
      )
        return node;
    }
    return undefined;
  };
  // Occurrence rows carry only a kind, so the inline `InlineServerFunction` is listed beside
  // the named `InlineServerCallableDecl`.
  const callableKinds: readonly string[] = [
    "FuncDecl",
    "FunctionExpr",
    "Arrow",
    "InlineServerCallableDecl",
    "InlineServerFunction",
    "ComponentDecl",
  ];
  /** The callable's ParamList when it is a function-like node (a ComponentDecl has none). */
  const callableParams = (owner: AuthenticatedAuthoredSourceOccurrence): NormNode | undefined => {
    const node = nodeAt(pathOf(owner));
    return node !== undefined && FunctionLike.is(node) ? FunctionLike.params(node) : undefined;
  };
  /**
   * A comment inside a type at a token gap where no node starts (after `a` in `{ a: T }`, inside
   * `[]`, after `infer`) becomes a direct comment of the nearest type node, where print writes it
   * and normalization of the printed text attaches it again. A block comment leads the next type
   * node, else trails the previous one, else leads the enclosing type node; a line comment trails
   * the previous one, else leads the enclosing type node.
   * The owner is the occurrence that cold attachment picks at that position.
   */
  const typeOccurrences = occurrences.filter((entry) => TYPE_KINDS.has(entry.kind));
  const isTypeSyntax = (token: AuthoredCommentTokenV1): boolean => {
    for (
      let node: ts.Node | undefined = token.node.parent;
      node !== undefined && !ts.isSourceFile(node);
      node = node.parent
    ) {
      if (ts.isTypeNode(node) || ts.isTypeElement(node)) return true;
    }
    return false;
  };
  const typeCommentAnchor = (
    row: SourceCommentRowV1,
    before: AuthoredCommentTokenV1,
    after: AuthoredCommentTokenV1,
  ): SourceCommentRowV1 | undefined => {
    if (!isTypeSyntax(before) && !isTypeSyntax(after)) return undefined;
    let region: AuthenticatedAuthoredSourceOccurrence | undefined;
    for (const entry of typeOccurrences) {
      if (
        entry.start <= row.start &&
        entry.end >= row.end &&
        (region === undefined || entry.end - entry.start < region.end - region.start)
      )
        region = entry;
    }
    const within = region ?? occurrenceByPath.get(row.ownerOccurrencePath);
    if (within === undefined) return undefined;
    let next: AuthenticatedAuthoredSourceOccurrence | undefined;
    let previous: AuthenticatedAuthoredSourceOccurrence | undefined;
    for (const entry of typeOccurrences) {
      if (entry.start < within.start || entry.end > within.end) continue;
      if (entry.start >= row.end && (next === undefined || entry.start < next.start)) next = entry;
      if (entry.end <= row.start && (previous === undefined || entry.end > previous.end))
        previous = entry;
    }
    const direct = (
      owner: AuthenticatedAuthoredSourceOccurrence,
      placement: "leading" | "trailing",
    ) =>
      Object.freeze({
        ...row,
        placement,
        association: "direct" as const,
        ownerOccurrencePath: pathOf(owner),
        ownerKind: owner.kind,
        ownerContentId: owner.contentId,
      });
    const leading = (start: number): SourceCommentRowV1 =>
      direct(occurrencesByStart.get(start)![0]!, "leading");
    const trailing = (end: number): SourceCommentRowV1 =>
      direct(narrowest(occurrences.filter((entry) => entry.end === end))!, "trailing");
    if (row.style === "line") {
      // Inside `T[]` or `T[K]`, `T` prints on the line of its `[`, so no line comment may trail it.
      const postfix = region?.kind === "ArrayType" || region?.kind === "IndexedAccessType";
      if (previous !== undefined && !postfix) return trailing(previous.end);
      // A line comment leads a node in the middle of its enclosing type's syntax only when it must.
      if (region !== undefined && !(postfix && next !== undefined)) return leading(region.start);
      return next === undefined ? undefined : leading(next.start);
    }
    if (next !== undefined) return leading(next.start);
    if (previous !== undefined) return trailing(previous.end);
    return region === undefined ? undefined : leading(region.start);
  };
  const callableOccurrenceAt = (
    callable: ts.SignatureDeclaration | undefined,
    row: SourceCommentRowV1,
  ) => {
    if (callable === undefined) return undefined;
    const exact = occurrenceAt(callable, callableKinds);
    if (exact !== undefined) return exact;
    const owner = occurrenceByPath.get(row.ownerOccurrencePath);
    return owner !== undefined &&
      callableKinds.includes(owner.kind) &&
      owner.start <= callable.getStart(sf) &&
      owner.end >= callable.end
      ? owner
      : undefined;
  };
  return rows.map((row) => {
    if (row.placement === "jsx") {
      const after = tokens[firstAtOrAfter(tokens, row.end, (token) => token.start)];
      let container: JsxContainer | undefined;
      for (let node: ts.Node | undefined = after?.node; node !== undefined; node = node.parent) {
        if (
          (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) &&
          node.getStart(sf) <= row.start &&
          node.end >= row.end
        ) {
          container = node;
          break;
        }
      }
      if (container === undefined)
        return Object.freeze({ ...row, printSupport: "unsupported" as const });
      const children = ts.isJsxSelfClosingElement(container)
        ? []
        : container.children.filter(
            (child) =>
              !(ts.isJsxExpression(child) && child.expression === undefined) &&
              !(ts.isJsxText(child) && child.getText(sf).trim() === ""),
          );
      const side =
        children.length === 0 || row.end <= children[0]!.getStart(sf)
          ? "before"
          : row.start >= children.at(-1)!.end
            ? "after"
            : undefined;
      return Object.freeze({
        ...row,
        ...(side === undefined ? { printSupport: "unsupported" as const } : { printJsxSide: side }),
      });
    }
    if (row.placement !== "inline" || row.jsxAttribute !== undefined) return row;
    if (IMPORT_OCCURRENCE_KINDS.has(row.ownerKind)) {
      const owner = occurrenceByPath.get(row.ownerOccurrencePath);
      const statement = owner === undefined ? undefined : importStatementsByStart.get(owner.start);
      const before = tokens[firstAtOrAfter(tokens, row.start + 1, (token) => token.end) - 1];
      const after = tokens[firstAtOrAfter(tokens, row.end, (token) => token.start)];
      const slot =
        statement === undefined || before === undefined || after === undefined
          ? undefined
          : importCommentSlot(statement, sf, row, before, after);
      return Object.freeze(
        slot === undefined
          ? {
              ...row,
              printSupport: "unsupported" as const,
              printRefusalReason: "attachment-mismatch",
            }
          : { ...row, ...slot },
      );
    }
    const before = keptToken(firstAtOrAfter(tokens, row.start + 1, (token) => token.end) - 1, -1);
    const after = keptToken(
      firstAtOrAfter(tokens, row.end, (token) => token.start),
      1,
    );
    if (before === undefined || after === undefined)
      return Object.freeze({ ...row, printSupport: "unsupported" as const });
    const declarationNode = nodeAt(row.ownerOccurrencePath);
    const declarationAnchor = (event: string): SourceCommentRowV1 =>
      Object.freeze({
        ...row,
        printAnchorOccurrencePath: row.ownerOccurrencePath,
        printInlineAnchor: event,
      });
    const declarationOccurrence = occurrenceByPath.get(row.ownerOccurrencePath);
    const sourceDeclaration =
      declarationOccurrence === undefined
        ? undefined
        : declarationsByRange.get(rangeKey(declarationOccurrence.start, declarationOccurrence.end));
    // Only declaration spellings retained by this NF kind own these events.
    // An arrow-const `ComponentDecl` is neither spelling here, so its const/name notes stay unsupported.
    const declarationKind =
      sourceDeclaration !== undefined &&
      declarationNode !== undefined &&
      (ts.isVariableStatement(sourceDeclaration) && VarDecl.is(declarationNode)
        ? VarDecl.declKind(declarationNode)
        : ts.isFunctionDeclaration(sourceDeclaration) &&
            (declarationNode.kind === "FuncDecl" || declarationNode.kind === "ComponentDecl")
          ? sourceDeclaration.modifiers?.some(
              (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
            )
            ? "async"
            : "function"
          : ts.isTypeAliasDeclaration(sourceDeclaration) && declarationNode.kind === "TypeAliasDecl"
            ? "type"
            : ts.isInterfaceDeclaration(sourceDeclaration) &&
                declarationNode.kind === "InterfaceDecl"
              ? "interface"
              : undefined);
    if (
      declarationKind !== undefined &&
      before.kind === ts.SyntaxKind.ExportKeyword &&
      after.text === declarationKind
    ) {
      return declarationAnchor("export-end");
    }
    if (
      sourceDeclaration !== undefined &&
      ts.isFunctionDeclaration(sourceDeclaration) &&
      (declarationNode?.kind === "FuncDecl" || declarationNode?.kind === "ComponentDecl")
    ) {
      if (after.kind === ts.SyntaxKind.FunctionKeyword) {
        if (before.kind === ts.SyntaxKind.DefaultKeyword) return declarationAnchor("export-end");
        if (before.kind === ts.SyntaxKind.AsyncKeyword) return declarationAnchor("async-end");
      }
      if (
        after.kind === ts.SyntaxKind.AsteriskToken &&
        after.start === sourceDeclaration.asteriskToken?.getStart(sf)
      ) {
        return declarationAnchor("function-end");
      }
      if (
        before.kind === ts.SyntaxKind.AsteriskToken &&
        after.start === sourceDeclaration.name?.getStart(sf)
      ) {
        return declarationAnchor("declaration-name");
      }
      if (after.kind === ts.SyntaxKind.OpenParenToken && after.node.parent === sourceDeclaration) {
        return declarationAnchor("parameters-open");
      }
    }
    const afterDeclaration = after.node.parent;
    if (
      declarationKind !== undefined &&
      ((ts.isVariableDeclaration(afterDeclaration) &&
        declarationNode?.kind === "VarDecl" &&
        after.start === afterDeclaration.name.getStart(sf) &&
        before.text === declarationKind) ||
        (ts.isFunctionDeclaration(afterDeclaration) &&
          (declarationNode?.kind === "FuncDecl" || declarationNode?.kind === "ComponentDecl") &&
          after.start === afterDeclaration.name?.getStart(sf) &&
          before.kind === ts.SyntaxKind.FunctionKeyword))
    ) {
      return declarationAnchor("declaration-name");
    }
    if (
      after.kind === ts.SyntaxKind.EqualsToken &&
      ((ts.isVariableDeclaration(afterDeclaration) && declarationNode?.kind === "VarDecl") ||
        (ts.isTypeAliasDeclaration(afterDeclaration) && declarationNode?.kind === "TypeAliasDecl"))
    ) {
      return declarationAnchor("initializer");
    }
    // Declaration punctuation lies outside the retained type atom. Bind its
    // authored AST boundary directly instead of asking the type emitter to
    // find a semicolon or an interface opening brace it never writes.
    const declarationBoundary = after.node.parent;
    const boundaryEvent =
      ts.isTypeAliasDeclaration(declarationBoundary) &&
      after.kind === ts.SyntaxKind.SemicolonToken &&
      before.end === declarationBoundary.type.end
        ? "type-end"
        : ts.isInterfaceDeclaration(declarationBoundary) &&
            after.kind === ts.SyntaxKind.OpenBraceToken &&
            before.end ===
              (declarationBoundary.heritageClauses?.at(-1)?.types.at(-1)?.end ??
                declarationBoundary.name.end)
          ? "members-open"
          : undefined;
    if (boundaryEvent !== undefined) {
      const declarationOwner = occurrenceAt(declarationBoundary, [
        "TypeAliasDecl",
        "InterfaceDecl",
      ]);
      if (declarationOwner !== undefined)
        return Object.freeze({
          ...row,
          printAnchorOccurrencePath: pathOf(declarationOwner),
          printInlineAnchor: boundaryEvent,
        });
    }
    const binary = binaryByOperatorStart.get(after.start);
    const binaryOccurrence =
      binary === undefined ? undefined : occurrenceAt(binary, ["Binary", "Logical", "Assign"]);
    if (binaryOccurrence !== undefined)
      return Object.freeze({
        ...row,
        printAnchorOccurrencePath: pathOf(binaryOccurrence),
        printInlineAnchor: "operator",
      });
    const isEmptyObject = (node: NormNode | undefined): boolean =>
      node !== undefined &&
      (ObjectLit.is(node)
        ? ObjectLit.propertyCount(node) === 0
        : ObjectPattern.is(node)
          ? ObjectPattern.propertyCount(node) === 0
          : ObjectType.is(node) && ObjectType.memberCount(node) === 0);
    const empty = occurrencesByRange
      .get(rangeKey(before.start, after.end))
      ?.find(
        (entry) =>
          (entry.kind === "ObjectLit" ||
            entry.kind === "ObjectPattern" ||
            entry.kind === "ObjectType") &&
          isEmptyObject(nodeAt(pathOf(entry))),
      );
    if (before.text === "{" && after.text === "}" && empty !== undefined) {
      return Object.freeze({
        ...row,
        printAnchorOccurrencePath: pathOf(empty),
        printInlineAnchor: "inside",
      });
    }
    if (after.kind === ts.SyntaxKind.CloseParenToken && ts.isFunctionLike(after.node.parent)) {
      const callable = enclosingCallable(after.node, row, true);
      const owner = callableOccurrenceAt(callable, row);
      if (owner !== undefined && callableParams(owner) !== undefined) {
        return Object.freeze({
          ...row,
          printAnchorOccurrencePath: `${pathOf(owner)}.${FunctionLike.slots.params}`,
          printInlineAnchor: "parameters-end",
        });
      }
    }
    const following = occurrencesByStart.get(after.start)?.[0];
    if (following !== undefined)
      return Object.freeze({
        ...row,
        printAnchorOccurrencePath: pathOf(following),
        printInlineAnchor: "before",
      });
    const anchor = (path: string, event: string): SourceCommentRowV1 =>
      Object.freeze({ ...row, printAnchorOccurrencePath: path, printInlineAnchor: event });
    const afterParent = after.node.parent;
    const callable = enclosingCallable(after.node, row);
    const callableOccurrence = callableOccurrenceAt(callable, row);
    if (after.kind === ts.SyntaxKind.EqualsGreaterThanToken && callableOccurrence !== undefined)
      return anchor(pathOf(callableOccurrence), "arrow");
    if (
      after.kind === ts.SyntaxKind.ColonToken &&
      callableOccurrence !== undefined &&
      (ts.isFunctionDeclaration(afterParent) ||
        ts.isArrowFunction(afterParent) ||
        ts.isFunctionExpression(afterParent))
    ) {
      // A ComponentDecl's return type takes the same slot now that absent params store `Missing`.
      return anchor(`${pathOf(callableOccurrence)}.${FunctionLike.slots.returnType}`, "before");
    }
    if (callable !== undefined && ts.isFunctionLike(callable) && callableOccurrence !== undefined) {
      const parameter = callable.parameters.find(
        (param) => param.getStart(sf) <= after.start && param.end >= after.end,
      );
      if (parameter !== undefined) {
        const index = callable.parameters.indexOf(parameter);
        const parameters = callableParams(callableOccurrence);
        if (parameters !== undefined && ParamList.is(parameters)) {
          const paramsPath = `${pathOf(callableOccurrence)}.${FunctionLike.slots.params}`;
          if (after.start === parameter.name.getStart(sf))
            return anchor(`${paramsPath}.${index}`, "parameter-name");
          // The parameter's own colon; a colon inside its type (`{ a: T }`) belongs to the type.
          if (after.kind === ts.SyntaxKind.ColonToken && after.node.parent === parameter) {
            const param =
              index < ParamList.paramCount(parameters)
                ? ParamList.param(parameters, index)
                : undefined;
            const typeSlot =
              param !== undefined && PatternParam.is(param)
                ? PatternParam.slots.type
                : Param.slots.type;
            return anchor(`${paramsPath}.${index}.${typeSlot}`, "before");
          }
        }
      }
    }
    if (after.kind === ts.SyntaxKind.ColonToken && ts.isVariableDeclaration(afterParent)) {
      const owner = occurrenceByPath.get(row.ownerOccurrencePath);
      if (owner?.kind === "VarDecl")
        return anchor(`${pathOf(owner)}.${VarDecl.slots.type}`, "before");
    }
    // A comment between an optional chain's segments prints before the next segment's first token.
    if (
      (ts.isPropertyAccessExpression(afterParent) ||
        ts.isElementAccessExpression(afterParent) ||
        ts.isCallExpression(afterParent)) &&
      before.end === afterParent.expression.end
    ) {
      const segment = ts.isPropertyAccessExpression(afterParent)
        ? occurrencesByRange
            .get(rangeKey(afterParent.name.getStart(sf), afterParent.name.end))
            ?.find((entry) => entry.kind === "ChainMember")
        : occurrenceAt(afterParent, ["ChainIndex", "ChainCall"]);
      if (segment !== undefined) return anchor(pathOf(segment), "chain-segment");
    }
    const parentOccurrence = occurrenceAt(afterParent);
    if (parentOccurrence !== undefined) {
      const path = pathOf(parentOccurrence);
      if (ts.isConditionalExpression(afterParent)) {
        if (after.kind === ts.SyntaxKind.QuestionToken) return anchor(path, "question");
        if (after.kind === ts.SyntaxKind.ColonToken) return anchor(path, "colon");
      }
      if (ts.isCallExpression(afterParent) || ts.isNewExpression(afterParent)) {
        if (after.kind === ts.SyntaxKind.OpenParenToken) return anchor(path, "arguments-open");
        if (after.kind === ts.SyntaxKind.CloseParenToken) return anchor(path, "arguments-close");
      }
      if (ts.isPropertyAccessExpression(afterParent))
        return anchor(path, after.kind === ts.SyntaxKind.DotToken ? "member-dot" : "member-name");
      if (ts.isElementAccessExpression(afterParent))
        return anchor(
          path,
          after.kind === ts.SyntaxKind.OpenBracketToken ? "index-open" : "index-close",
        );
    }
    // Preserve the former preorder preference: the outermost containing
    // property owns this fallback, unlike the nearest callable/JSX container.
    let property: ts.PropertyAssignment | ts.ShorthandPropertyAssignment | undefined;
    for (let node: ts.Node | undefined = after.node; node !== undefined; node = node.parent) {
      if (
        (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
        node.getStart(sf) <= after.start &&
        node.end >= after.end
      )
        property = node;
    }
    if (
      property !== undefined &&
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
      ts.isObjectLiteralExpression(property.parent)
    ) {
      const object = occurrenceAt(property.parent, ["ObjectLit"]);
      const name =
        ts.isIdentifier(property.name) ||
        ts.isStringLiteral(property.name) ||
        ts.isNumericLiteral(property.name)
          ? property.name.text
          : undefined;
      const objectNode = object === undefined ? undefined : nodeAt(pathOf(object));
      // An `ObjectLit` property's list index is its child index.
      const fields =
        objectNode !== undefined && ObjectLit.is(objectNode)
          ? ObjectLit.properties(objectNode)
          : undefined;
      // Keyed properties and methods; computed and spread properties have no key atom.
      const fieldKey = (field: NormNode): string | undefined =>
        MethodProp.is(field) ? MethodProp.key(field) : Prop.is(field) ? Prop.key(field) : undefined;
      const candidates =
        fields?.flatMap((field, index) => (fieldKey(field) === name ? [index] : [])) ?? [];
      if (object !== undefined && candidates.length === 1) {
        const path = `${pathOf(object)}.${candidates[0]}`;
        if (after.kind === ts.SyntaxKind.ColonToken) return anchor(path, "colon");
        if (after.start === property.name.getStart(sf)) return anchor(path, "before");
      }
    }
    const previous = occurrencesByRange
      .get(rangeKey(before.start, before.end))
      ?.find((entry) => LITERAL_KINDS.has(entry.kind));
    if (previous !== undefined) return anchor(pathOf(previous), "after");
    const typed = typeCommentAnchor(row, before, after);
    if (typed !== undefined) return typed;
    // A comment after an expression that owns none (`x.a /* c */;`, `x?.[0] /* c */;`) prints after it.
    const ended = narrowest(expressionsByEnd.get(before.end) ?? []);
    return ended === undefined ? row : anchor(pathOf(ended), "after");
  });
}
