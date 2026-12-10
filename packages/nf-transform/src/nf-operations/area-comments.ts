/**
 * Area tag and record comments.
 *
 * The edits change comment text only, so they apply to a module's text, not to its NF: the
 * observed text (or a created module's print) with only the edited comment bytes rewritten. The
 * issued sidecar is the module's own with its offsets moved past each edit. An edit stays within
 * one module-level gap (the trivia before, between or after top-level statements), and a block
 * written or removed there can change what the comments around it attach to: `// note` above a
 * declaration detaches when a tag block goes between them. So the comments of each gap an edit
 * touched are attached again by the normalization rule (`attachSourceCommentsV1`), and every
 * written block is checked to read back as attached or detached, as it was meant.
 */
import { nodeAtPath, type NormNode } from "@karst/nf-core";
import { Assembly, Instance, InstanceMember, VarDecl } from "@karst/nf-core/nodes";

import type { InlineServerFunctionOffsetsV1 } from "../normalize-source";
import {
  authenticatedAuthoredSourceOccurrencesOf,
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceCommentsOf,
  issuedNormalizationOfV1,
  restoreNormalizedFileV1,
  sourceCommentFingerprintV1,
  spanRolesV1,
  type NameRowV1,
  type NormFile,
} from "../project";
import { fileHeaderEnd } from "../project-rewrites";
import {
  attachSourceCommentsV1,
  sourceCommentRowV1,
  type SourceCommentRowV1,
} from "../source-comments";
import { isImportNode } from "./imports";
import { refuseApply, refuseNf } from "./refusal";
import { declaredNames } from "./scope";
import { statementsOf } from "./tree";
import type { NfAreaRecordV1, NfSpliceHunkV1 } from "./types";

/** The slug grammar of area tags and records. */
export const AREA_SLUG = /^[a-z][a-z0-9-]*$/u;

/**
 * Whether a module statement declares no node: anything but a declaration that declares names (an
 * import or re-export, an expression, `if`, a loop, `try`, a block, a catalog statement). An
 * `@area` block attached to it is a module default, and it is no tag target.
 */
export function areaDefaultStatementV1(node: Parameters<typeof isImportNode>[0]): boolean {
  return isImportNode(node) || Assembly.is(node) || declaredNames(node).length === 0;
}

/**
 * Whether the trivia between sorted statement rows `gap - 1` and `gap` lies inside one statement:
 * NF reads `const a = 1, b = 2` as one statement per declarator, joined by a comma.
 */
function betweenDeclarators(
  text: string,
  statements: readonly Row[],
  comments: readonly SourceCommentRowV1[],
  gap: number,
): boolean {
  if (gap <= 0 || gap >= statements.length) return false;
  const start = statements[gap - 1]!.end;
  const end = statements[gap]!.start;
  let trivia = "";
  let cursor = start;
  for (const row of comments) {
    if (row.start < start || row.end > end) continue;
    trivia += text.slice(cursor, row.start);
    cursor = row.end;
  }
  return `${trivia}${text.slice(cursor, end)}`.trim() === ",";
}

/** One area edit of a module, with the batch index of its operation. `statement` undefined: the module default. */
export type NfAreaEditV1 =
  | {
      readonly kind: "jsdoc.tag.set";
      readonly index: number;
      readonly statement: number | undefined;
      readonly value: string;
    }
  | {
      readonly kind: "jsdoc.tag.remove";
      readonly index: number;
      readonly statement: number | undefined;
    }
  | {
      readonly kind: "area.record.set";
      readonly index: number;
      readonly record: NfAreaRecordV1;
      readonly replaces?: string;
    }
  | { readonly kind: "area.record.remove"; readonly index: number; readonly slug: string };

export interface NfAreaEditedV1 {
  readonly file: NormFile;
  readonly text: string;
  /** Replaced ranges of the module's text before the edits. */
  readonly hunks: readonly NfSpliceHunkV1[];
  readonly statuses: readonly ("created" | "changed" | "unchanged")[];
}

/**
 * Applies `edits`, in order, to `file`'s text. `at` is told the index of each edit before it
 * applies, so a refusal names its operation. Refuses KST_EDIT_OPERATION_REFUSED `comment-placement` for a file
 * without its authenticated source.
 */
export function applyAreaEditsV1(
  file: NormFile,
  edits: readonly NfAreaEditV1[],
  at: (index: number) => void,
): NfAreaEditedV1 {
  const text = new AreaText(file);
  const statuses = edits.map((edit) => {
    at(edit.index);
    return text.apply(edit);
  });
  return { ...text.issue(), statuses };
}

interface Row {
  start: number;
  end: number;
  readonly occurrencePath: readonly number[];
}
interface Scanned {
  readonly start: number;
  readonly end: number;
  readonly style: "line" | "block";
  readonly lifted: boolean;
}

/** The start of the line holding `offset`; the first line starts after a BOM. */
const lineStart = (text: string, offset: number): number =>
  text.lastIndexOf("\n", offset - 1) + 1 || (text.startsWith("\ufeff") && offset > 0 ? 1 : 0);
const isJsdoc = (text: string): boolean => text.startsWith("/**") && !text.startsWith("/**/");
const DECLARATION_KEYWORD = /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\b/u;

/** The gap of `statements` (sorted top-level statement rows) holding `offset`, or -1 inside a statement. */
function gapIndex(
  statements: readonly { readonly start: number; readonly end: number }[],
  offset: number,
): number {
  let low = 0;
  let high = statements.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (statements[middle]!.end <= offset) low = middle + 1;
    else high = middle;
  }
  return low < statements.length && statements[low]!.start < offset ? -1 : low;
}

/**
 * A module-level JSDoc block's area role: attached to declaration statement `attached`, or the
 * module default, which a detached block is, and so is a block attached to a statement that
 * declares no node (`areaDefaultStatementV1`).
 */
export type AreaBlockRoleV1 = { readonly attached: number } | { readonly default: true };

interface ModuleJsdocBlock {
  readonly row: SourceCommentRowV1;
  readonly role: AreaBlockRoleV1;
}

/**
 * The JSDoc blocks in the trivia before, between and after a module's top-level statements, with
 * their roles. A leading block belongs to the statement after its gap; one inside a statement (a
 * function body, a callback) is none of the module's.
 */
function moduleJsdocBlocks(
  nf: NormNode,
  text: string,
  statements: readonly Row[],
  comments: readonly SourceCommentRowV1[],
): ModuleJsdocBlock[] {
  const nodes = statementsOf(nf);
  return comments
    .flatMap((row) => {
      if (row.style !== "block" || !isJsdoc(row.text)) return [];
      const gap = gapIndex(statements, row.start);
      if (gap < 0 || betweenDeclarators(text, statements, comments, gap)) return [];
      if (row.placement === "scoped" && row.ownerOccurrencePath === "root")
        return [{ row, role: { default: true } as const }];
      if (row.placement !== "leading" || gap === statements.length) return [];
      const index = statements[gap]!.occurrencePath[0]!;
      if (
        row.ownerOccurrencePath !== `root.${index}` &&
        !row.ownerOccurrencePath.startsWith(`root.${index}.`)
      )
        return [];
      return [
        {
          row,
          role: areaDefaultStatementV1(nodes[index]!)
            ? ({ default: true } as const)
            : { attached: index },
        },
      ];
    })
    .sort((left, right) => left.row.start - right.row.start);
}

/** One module-level JSDoc block holding an `@area`, `@area-record` or `@internal` line. */
export interface AreaBlockV1 {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly role: AreaBlockRoleV1;
  readonly lines: AreaJsdocLinesV1;
  readonly internal: boolean;
}

/**
 * The area blocks of a normalized module, in source order: the one classification the area reader
 * (the application projection) and the area tag operations share. Throws for a file without its
 * normalization sidecar.
 */
export function areaBlocksOfV1(file: NormFile): readonly AreaBlockV1[] {
  const authored = authenticatedAuthoredSourceOccurrencesOf(file);
  const comments = authenticatedSourceCommentsOf(file);
  if (authored === null || comments === null)
    throw new TypeError(
      `${file.path} carries no normalization sidecar to read its area comments from`,
    );
  const statements = authored
    .filter((row) => row.occurrencePath.length === 1)
    .map((row) => ({ start: row.start, end: row.end, occurrencePath: row.occurrencePath }))
    .sort((left, right) => left.start - right.start);
  const text = authenticatedAuthoredSourceTextOf(file);
  if (text === null)
    throw new TypeError(
      `${file.path} carries no authenticated source to read its area comments from`,
    );
  return moduleJsdocBlocks(file.nf, text, statements, comments.rows).flatMap(({ row, role }) => {
    const lines = areaJsdocLinesV1(row.text);
    const internal = jsdocLines(row.text).some((line) => INTERNAL_TAG.test(line.bare));
    return lines.tags.length > 0 || lines.records.length > 0 || internal
      ? [Object.freeze({ start: row.start, end: row.end, text: row.text, role, lines, internal })]
      : [];
  });
}

class AreaText {
  readonly path: string;
  readonly nf: NormNode;
  readonly base: string;
  readonly eol: string;
  text: string;
  /** Replaced ranges of `base`, sorted and disjoint. */
  hunks: NfSpliceHunkV1[] = [];
  /** The span table but the module's own span, which stays the whole text. */
  readonly spans: Row[];
  readonly inline: {
    -readonly [K in keyof InlineServerFunctionOffsetsV1]: InlineServerFunctionOffsetsV1[K];
  }[];
  readonly names: { -readonly [K in keyof NameRowV1]: NameRowV1[K] }[];
  comments: SourceCommentRowV1[];
  /** The blocks written since their gap was last attached, which have no row yet. */
  written: { start: number; end: number }[] = [];
  /** The spans of the top-level catalog markers and the assembly record, comments NF lifted. */
  readonly lifted: Row[];
  /** Top-level statement rows in source order; each gap lies before one, or after the last. */
  readonly statements: Row[];
  /** The kind of the edit being applied, and its index, for refusals. */
  edit: NfAreaEditV1 | undefined;
  /**
   * The area and record blocks an edit does not write, with how they attach before it; `replace`
   * moves them and drops the ones it rewrites. Each must attach as before once the edit is done.
   */
  watched: {
    start: number;
    readonly text: string;
    readonly placement: string;
    readonly owner: string;
  }[] = [];

  constructor(readonly file: NormFile) {
    this.path = file.path;
    const source = authenticatedAuthoredSourceTextOf(file);
    const sidecar = issuedNormalizationOfV1(file);
    const authored = authenticatedAuthoredSourceOccurrencesOf(file);
    if (source === null || sidecar === undefined || authored === null) {
      refuseNf(
        "comment-placement",
        file.path,
        `${file.path} carries no authenticated source; normalize its source first`,
      );
    }
    this.nf = file.nf;
    this.base = this.text = source;
    this.eol = source.includes("\r\n") ? "\r\n" : "\n";
    this.spans = sidecar.spans
      .filter((row) => row.occurrencePath.length > 0)
      .map((row) => ({ start: row.start, end: row.end, occurrencePath: row.occurrencePath }));
    this.inline = sidecar.inlineServerFunctionOffsets.map((row) => ({ ...row }));
    this.names = sidecar.nameRows.map((row) => ({ ...row }));
    this.comments = [...sidecar.sourceComments.rows];
    const statements = new Set(
      authored.flatMap((row) => (row.occurrencePath.length === 1 ? [row.occurrencePath[0]] : [])),
    );
    this.statements = this.spans
      .filter((row) => row.occurrencePath.length === 1 && statements.has(row.occurrencePath[0]))
      .sort((left, right) => left.start - right.start);
    this.lifted = this.spans.filter((row) => {
      if (row.occurrencePath.length > 2) return false;
      const node = nodeAtPath(this.nf, row.occurrencePath);
      return (
        node !== undefined && (Assembly.is(node) || Instance.is(node) || InstanceMember.is(node))
      );
    });
  }

  apply(edit: NfAreaEditV1): "created" | "changed" | "unchanged" {
    this.edit = edit;
    const before = this.text;
    this.watched = this.moduleRows()
      .filter((row) => holdsAreaLinesV1(row.text))
      .map((row) => ({
        start: row.start,
        text: row.text,
        placement: row.placement,
        owner: row.ownerOccurrencePath,
      }));
    let created = false;
    if (edit.kind === "area.record.set") created = this.setRecord(edit.record, edit.replaces);
    else if (edit.kind === "area.record.remove") this.removeRecord(edit.slug);
    else if (edit.statement === undefined)
      this.setDefault(edit.kind === "jsdoc.tag.set" ? edit.value : undefined);
    else this.setAttached(edit.statement, edit.kind === "jsdoc.tag.set" ? edit.value : undefined);
    for (const block of this.watched) {
      const row = this.comments.find((entry) => entry.start === block.start);
      if (row?.placement !== block.placement || row.ownerOccurrencePath !== block.owner) {
        refuseNf(
          "comment-placement",
          this.path,
          `the edit would change what the area block ${JSON.stringify(block.text)} of ${this.path} ` +
            "attaches to; edit it by hand",
        );
      }
    }
    return this.text === before ? "unchanged" : created ? "created" : "changed";
  }

  issue(): Omit<NfAreaEditedV1, "statuses"> {
    const file = restoreNormalizedFileV1(
      this.nf,
      this.text,
      {
        path: this.path,
        ...(this.file.unresolvedProjectImports === undefined
          ? {}
          : { unresolvedProjectImports: this.file.unresolvedProjectImports }),
        spans: Object.freeze(this.spans.map((row) => Object.freeze({ ...row }))),
        sourceComments: Object.freeze({
          path: this.path,
          sourceFingerprint: sourceCommentFingerprintV1(this.text),
          rows: Object.freeze(this.comments.map(sourceCommentRowV1)),
        }),
        inlineServerFunctionOffsets: Object.freeze(
          this.inline.map((row) => Object.freeze({ ...row })),
        ),
        nameRows: Object.freeze(this.names.map((row) => Object.freeze({ ...row }))),
      },
      this.file.imports,
    );
    // A hunk that writes back what it replaces (a tag set and removed again) is no change.
    const hunks = this.hunks.filter((hunk) => this.base.slice(hunk.start, hunk.end) !== hunk.text);
    return {
      file,
      text: this.text,
      hunks: Object.freeze(hunks.map((hunk) => Object.freeze({ ...hunk }))),
    };
  }

  // ---- the four edits ------------------------------------------------------------

  /**
   * The attached tag of top-level statement `statement`: its attached JSDoc block gains the tag or
   * loses its `@area` lines; without one, a new block goes directly above the declaration, or
   * above the catalog marker directly above it, which must hold only its marker.
   */
  setAttached(statement: number, value: string | undefined): void {
    const position = this.statements.findIndex((row) => row.occurrencePath[0] === statement);
    if (position < 0)
      this.fail("target", `module declaration ${statement} of ${this.path} has no source row`);
    const row = this.statements[position]!;
    this.refuseDeclarator(statement, position);
    const owner = `root.${statement}`;
    const own = this.rowsIn(position).filter(
      (entry) =>
        (entry.placement === "leading" || entry.placement === "directive") &&
        (entry.ownerOccurrencePath === owner || entry.ownerOccurrencePath.startsWith(`${owner}.`)),
    );
    const directive = own.find((entry) => entry.placement === "directive");
    if (directive !== undefined) {
      refuseNf(
        "comment-placement",
        this.path,
        `the declaration's attached comment ${JSON.stringify(directive.text)} is a directive, ` +
          "which a tag block would part from its declaration; move the directive or tag by hand",
      );
    }
    // A record block is no declaration's JSDoc: a new tag block goes below it (and the check of watched blocks refuses).
    const attached = this.blocks().find(
      (block) => "attached" in block.role && block.role.attached === statement,
    )?.row;
    const holdsRecord = attached !== undefined && recordLines(attached.text).length > 0;
    if (holdsRecord && areaJsdocLinesV1(attached.text).tags.length > 0) {
      refuseNf(
        "comment-placement",
        this.path,
        `the declaration's attached block holds both an area record and @area lines; edit it by hand`,
      );
    }
    if (attached !== undefined && !holdsRecord) {
      const next = rewriteAreaJsdoc(attached.text, value, this.padOf(attached.start), this.eol);
      if (next === attached.text) return;
      if (next === null) this.removeComment(attached, this.aboveIsAreaBlock(position, attached));
      else this.writeBlock(attached.start, attached.end, next);
      this.attachGap(position);
      if (value !== undefined) this.expect(attached.start, "attached", owner);
      return;
    }
    if (value === undefined) return;
    // The declaration's catalog marker directly above it stays directly above it (its splice unit reads it there).
    const marker = this.lifted.find(
      (lifted) =>
        lifted.occurrencePath.length === 2 &&
        lifted.occurrencePath[0] === statement &&
        /^[ \t]*(?:\r?\n)?[ \t]*$/u.test(this.text.slice(lifted.end, row.start)),
    );
    const above = marker?.start ?? row.start;
    const at = lineStart(this.text, above);
    const pad = this.text.slice(at, above);
    if (!/^[ \t]*$/u.test(pad)) {
      refuseNf(
        "comment-placement",
        this.path,
        `the declaration at ${owner} does not start its line, so a tag block above it would not attach to it`,
      );
    }
    this.writeBlock(at, at, `/** @area ${value} */`, pad, this.eol);
    this.attachGap(position);
    this.expect(at + pad.length, "attached", owner);
  }

  /**
   * The module default: the first detached `@area` block is rewritten, and the others lose their
   * `@area` lines. Without one, a new block goes after the file header.
   */
  setDefault(value: string | undefined): void {
    const blocks = this.blocks()
      .filter(
        (block) => "default" in block.role && areaJsdocLinesV1(block.row.text).tags.length > 0,
      )
      .map((block) => block.row);
    if (blocks.length === 0) {
      if (value === undefined) return;
      this.insertAfterHeader(`/** @area ${value} */`);
      return;
    }
    const gaps = [...new Set(blocks.map((block) => this.gapOf(block.start)))];
    // From the last block, so the offsets of the earlier ones stay valid.
    for (const [at, block] of [...blocks.entries()].reverse()) {
      const next = rewriteAreaJsdoc(
        block.text,
        at === 0 ? value : undefined,
        this.padOf(block.start),
        this.eol,
      );
      if (next === block.text) continue;
      if (next === null)
        this.removeComment(
          block,
          block.placement === "leading" && this.aboveIsAreaBlock(this.gapOf(block.start), block),
        );
      else this.writeBlock(block.start, block.end, next);
    }
    for (const gap of gaps) this.attachGap(gap);
    const first = blocks[0]!;
    if (value !== undefined && first.placement === "scoped") this.expect(first.start, "detached");
    else if (value !== undefined) this.expect(first.start, "attached", first.ownerOccurrencePath);
  }

  /**
   * The record whose slug is `replaces ?? record.slug` gets the record's JSON, the rest of its block
   * as written; without one, a new record block goes after the file header. Returns whether it is new.
   */
  setRecord(record: NfAreaRecordV1, replaces: string | undefined): boolean {
    // The records the reader reads: those of attached and detached module-level JSDoc blocks.
    const records = this.blocks().flatMap(({ row }) =>
      recordLines(row.text).map((record) => ({ row, ...record })),
    );
    const wanted = replaces ?? record.slug;
    const matches = records.filter((entry) => entry.slug === wanted);
    if (matches.length > 1)
      this.fail(
        "target",
        `${matches.length} area records of ${this.path} hold the slug ${wanted}; keep one by hand`,
      );
    if (wanted !== record.slug && records.some((entry) => entry.slug === record.slug)) {
      this.fail("target", `${this.path} already holds a record of ${record.slug}`);
    }
    const json = areaRecordJson(record);
    const old = matches[0];
    if (old === undefined) {
      if (replaces !== undefined)
        this.fail("target", `${this.path} holds no area record of ${replaces}`);
      this.insertAfterHeader(`/** @area-record ${json} */`);
      return true;
    }
    const text = replaceRecordJson(old.row.text, old.line, json);
    if (old.row.text === text) return false;
    const gap = this.gapOf(old.row.start);
    const placement = old.row.placement;
    this.writeBlock(old.row.start, old.row.end, text);
    this.attachGap(gap);
    if (this.comments.find((row) => row.start === old.row.start)?.placement !== placement) {
      refuseNf(
        "comment-placement",
        this.path,
        "the rewritten area record would attach differently; edit it by hand",
      );
    }
    return false;
  }

  /** The record whose slug is `slug` leaves its block, the rest of the block as written; a block left empty goes. */
  removeRecord(slug: string): void {
    const matches = this.blocks().flatMap(({ row }) =>
      recordLines(row.text)
        .filter((record) => record.slug === slug)
        .map(() => row),
    );
    if (matches.length !== 1) {
      this.fail(
        "target",
        matches.length === 0
          ? `${this.path} holds no area record of ${slug}`
          : `${matches.length} area records of ${this.path} hold the slug ${slug}; keep one by hand`,
      );
    }
    const row = matches[0]!;
    const gap = this.gapOf(row.start);
    const next = withoutAreaRecordsV1(row.text, new Set([slug]), this.padOf(row.start));
    if (next === null) {
      this.removeComment(row, row.placement === "leading" && this.aboveIsAreaBlock(gap, row));
      this.attachGap(gap);
      return;
    }
    this.writeBlock(row.start, row.end, next);
    this.attachGap(gap);
    if (this.comments.find((entry) => entry.start === row.start)?.placement !== row.placement) {
      refuseNf(
        "comment-placement",
        this.path,
        "the area block left after the record would attach differently; edit it by hand",
      );
    }
  }

  // ---- text edits ----------------------------------------------------------------

  /**
   * `block` after the file header (a BOM, a shebang, pragmas and detached comments) and the empty
   * line that ends it, followed by an empty line, so it stays detached.
   */
  insertAfterHeader(block: string): void {
    const blank = /^[ \t]*\r?\n/u;
    let at = fileHeaderEnd(this.text);
    const header = this.text.slice(0, at).replace(/^\ufeff/u, "") !== "";
    if (header) at += blank.exec(this.text.slice(at))?.[0].length ?? 0;
    const gap = this.gapOf(at);
    if (gap < 0)
      refuseNf(
        "comment-placement",
        this.path,
        `the file header of ${this.path} ends inside a statement`,
      );
    this.writeBlock(
      at,
      at,
      block,
      "",
      `${this.eol}${blank.test(this.text.slice(at)) ? "" : this.eol}`,
    );
    this.attachGap(gap);
    this.expect(at, "detached");
  }

  /**
   * Whether the comment directly above attached comment `row` (on the line before, no empty line
   * between) is an area or record block, which removing `row` would attach to the declaration.
   */
  aboveIsAreaBlock(gap: number, row: SourceCommentRowV1): boolean {
    const above = this.scan(gap)
      .filter((comment) => comment.end <= row.start)
      .at(-1);
    return (
      above !== undefined &&
      !above.lifted &&
      /^[ \t]*\r?\n[ \t]*$/u.test(this.text.slice(above.end, row.start)) &&
      holdsAreaLinesV1(this.text.slice(above.start, above.end))
    );
  }

  /**
   * Removes a comment. One that stands alone on its lines takes them along, and the one empty line
   * after it when an empty line or only the file header is before it, so a block written after a
   * header or between statements leaves the text it was written into. `keepLine` leaves an empty
   * line in its place, so the comment above it stays detached.
   */
  removeComment(row: SourceCommentRowV1, keepLine = false): void {
    const text = this.text;
    const from = lineStart(text, row.start);
    const feed = text.indexOf("\n", row.end);
    const to = feed < 0 ? text.length : feed + 1;
    if (text.slice(from, row.start).trim() !== "" || text.slice(row.end, to).trim() !== "") {
      this.replace(row.start, row.end + /^[ \t]*/u.exec(text.slice(row.end))![0].length, "");
      return;
    }
    // Inverse of `insertAfterHeader`: an empty line, or only the file header, before it.
    if (keepLine) {
      this.replace(from, to, this.eol);
      return;
    }
    const blankBefore =
      /^\ufeff?$/u.test(text.slice(0, from)) ||
      /(?:^|\n)[ \t]*\r?\n$/u.test(text.slice(0, from)) ||
      fileHeaderEnd(text.slice(0, from)) === from;
    // One empty line only: of several, the block added none.
    const blankAfter = blankBefore
      ? /^[ \t]*\r?\n(?![ \t]*(?:\r?\n|$))/u.exec(text.slice(to))
      : null;
    this.replace(from, to + (blankAfter?.[0].length ?? 0), "");
  }

  /** Replaces `[start, end)` with the comment `block` between `before` and `after`. */
  writeBlock(start: number, end: number, block: string, before = "", after = ""): void {
    this.replace(start, end, `${before}${block}${after}`);
    const at = start + before.length;
    this.written.push({ start: at, end: at + block.length });
  }

  /** Replaces `[start, end)` of the current text, which lies in one gap, moving every row past it. */
  replace(start: number, end: number, written: string): void {
    this.recordHunk(start, end, written);
    const delta = written.length - (end - start);
    const inside = (offset: number, isEnd: boolean): boolean =>
      start < end && (isEnd ? offset > start && offset < end : offset >= start && offset < end);
    const moved = (offset: number, isEnd: boolean): number => {
      if (inside(offset, isEnd))
        refuseNf("comment-placement", this.path, "an area comment edit overlaps code");
      return (start === end ? (isEnd ? offset > start : offset >= start) : offset >= end)
        ? offset + delta
        : offset;
    };
    for (const row of [...this.spans, ...this.names]) {
      row.start = moved(row.start, false);
      row.end = moved(row.end, true);
    }
    for (const row of this.inline) {
      row.startOffset = moved(row.startOffset, false);
      row.endOffset = moved(row.endOffset, true);
    }
    this.watched = this.watched.filter((block) => !inside(block.start, false));
    for (const block of this.watched) block.start = moved(block.start, false);
    this.written = this.written.flatMap((block) =>
      inside(block.start, false)
        ? []
        : [{ start: moved(block.start, false), end: moved(block.end, true) }],
    );
    // A comment in the replaced range is the one rewritten or removed; its gap is attached again.
    this.comments = this.comments.flatMap((row) =>
      inside(row.start, false)
        ? []
        : [
            sourceCommentRowV1({
              ...row,
              start: moved(row.start, false),
              end: moved(row.end, true),
              noteStart: inside(row.noteStart, false) ? row.noteStart : moved(row.noteStart, false),
            }),
          ],
    );
    this.text = this.text.slice(0, start) + written + this.text.slice(end);
  }

  /** Adds a replacement in current offsets to the hunks, in base offsets, merging the hunks it touches. */
  recordHunk(start: number, end: number, written: string): void {
    let delta = 0;
    const placed = this.hunks.map((hunk) => {
      const from = hunk.start + delta;
      delta += hunk.text.length - (hunk.end - hunk.start);
      return { hunk, from, to: from + hunk.text.length };
    });
    const touched = placed.filter((entry) => entry.from <= end && entry.to >= start);
    const shift = (entries: typeof placed) =>
      entries.reduce(
        (sum, entry) => sum + entry.hunk.text.length - (entry.hunk.end - entry.hunk.start),
        0,
      );
    const before = shift(placed.filter((entry) => entry.to < start));
    const first = touched[0];
    const last = touched.at(-1);
    const from = Math.min(start, first?.from ?? start);
    const to = Math.max(end, last?.to ?? end);
    const merged = {
      start: first !== undefined && first.from <= start ? first.hunk.start : start - before,
      end: last !== undefined && last.to >= end ? last.hunk.end : end - before - shift(touched),
      text: this.text.slice(from, start) + written + this.text.slice(end, to),
    };
    this.hunks = [
      ...this.hunks.filter((hunk) => !touched.some((entry) => entry.hunk === hunk)),
      merged,
    ].sort((left, right) => left.start - right.start);
  }

  // ---- gaps and attachment -------------------------------------------------------

  /** The gap before statement row `index`, or after the last for `index === statements.length`. */
  gap(index: number): { readonly start: number; readonly end: number } {
    return {
      start: index === 0 ? 0 : this.statements[index - 1]!.end,
      end: index === this.statements.length ? this.text.length : this.statements[index]!.start,
    };
  }

  /** The gap holding `offset`, or -1 inside a statement. */
  gapOf(offset: number): number {
    return gapIndex(this.statements, offset);
  }

  /** The module's JSDoc blocks, classified as the area reader classifies them. */
  blocks(): ModuleJsdocBlock[] {
    return moduleJsdocBlocks(this.nf, this.text, this.statements, this.comments);
  }

  rowsIn(gap: number): SourceCommentRowV1[] {
    return this.comments.filter((row) => this.gapOf(row.start) === gap);
  }

  /** Comment rows outside every statement: notes, tags and records of the module. */
  moduleRows(): SourceCommentRowV1[] {
    return this.comments.filter((row) => this.gapOf(row.start) >= 0);
  }

  /**
   * The comments of a gap in text order: its rows, the blocks written there, and the catalog
   * markers and assembly record, lifted into NF.
   */
  scan(gap: number): Scanned[] {
    const here = (row: { readonly start: number }) => this.gapOf(row.start) === gap;
    const scanned =
      (lifted: boolean) =>
      ({ start, end, style = "block" }: Pick<Scanned, "start" | "end"> & Partial<Scanned>) => ({
        start,
        end,
        style,
        lifted,
      });
    return [
      ...this.comments.filter(here).map(scanned(false)),
      ...this.written.filter(here).map(scanned(false)),
      ...this.lifted.filter(here).map(scanned(true)),
    ].sort((left, right) => left.start - right.start);
  }

  /**
   * Attaches the gap's comments again from the current text. A comment that trails code keeps its
   * row: what it trails is on its own line, which no area edit changes, and its owner may be a type
   * node, which the sidecar does not hold.
   */
  attachGap(gap: number): void {
    const trailing = new Set(
      this.rowsIn(gap)
        .filter((row) => row.placement === "trailing")
        .map((row) => row.start),
    );
    const scanned = this.scan(gap);
    const roles = spanRolesV1(
      this.path,
      this.nf,
      new Map(this.spans.map((row) => [row.occurrencePath.join("."), row])),
    );
    const uses = roles.sourceUse.map((row) => {
      const occurrencePath = row.occurrencePath.slice(5).split(".").map(Number);
      const node = nodeAtPath(this.nf, occurrencePath) as NormNode;
      return { ...row, kind: node.kind, occurrencePath, contentId: node.id };
    });
    const rows = attachSourceCommentsV1({
      source: this.text,
      root: this.nf,
      comments: scanned
        .filter((comment) => !comment.lifted && !trailing.has(comment.start))
        .map(({ start, end, style }) => ({ start, end, style })),
      lifted: scanned.filter((comment) => comment.lifted).map(({ start, end }) => ({ start, end })),
      occurrences: [...roles.authored, ...uses],
      anchors: roles.sourceMap,
      // Module-level trivia holds no template continuation and no JSX attribute.
      continuesTemplate: () => false,
      jsxAttributeSlot: () => undefined,
    });
    if (rows.some((row) => row.placement === "inline" || row.placement === "jsx")) {
      refuseNf(
        "comment-placement",
        this.path,
        `a module-level comment of ${this.path} would attach inside code`,
      );
    }
    this.comments = [
      ...this.comments.filter((row) => this.gapOf(row.start) !== gap || trailing.has(row.start)),
      ...rows.map(sourceCommentRowV1),
    ].sort((left, right) => left.start - right.start);
    this.written = this.written.filter((block) => this.gapOf(block.start) !== gap);
  }

  /** The block written at `start` must read back attached to `owner`, or detached as a module note. */
  expect(start: number, as: "attached" | "detached", owner?: string): void {
    const row = this.comments.find((entry) => entry.start === start);
    const ok =
      row !== undefined &&
      (as === "detached"
        ? row.placement === "scoped" && row.ownerOccurrencePath === "root"
        : row.placement === "leading" &&
          (row.ownerOccurrencePath === owner || row.ownerOccurrencePath.startsWith(`${owner}.`)));
    if (!ok) {
      refuseNf(
        "comment-placement",
        this.path,
        `the area block written in ${this.path} would not read back ${
          as === "attached" ? `attached to its declaration` : "detached"
        }${row === undefined ? "" : ` (it reads as ${row.placement})`}; tag by hand`,
      );
    }
  }

  // ---- checks --------------------------------------------------------------------

  /**
   * Several declarators of one statement (`const a = 1, b = 2`) are module statements in NF but
   * share one comment in the text, so one of them cannot take its own tag.
   */
  refuseDeclarator(statement: number, position: number): void {
    const statements = statementsOf(this.nf);
    const declarator = (at: number): boolean => {
      const row = this.statements[at];
      return (
        row !== undefined &&
        VarDecl.is(statements[row.occurrencePath[0]!]!) &&
        !DECLARATION_KEYWORD.test(this.text.slice(row.start, row.end))
      );
    };
    if (!declarator(position)) return;
    const joined = (left: number) =>
      betweenDeclarators(this.text, this.statements, this.comments, left + 1);
    let first = position;
    while (first > 0 && declarator(first - 1) && joined(first - 1)) first -= 1;
    let last = position;
    while (last + 1 < this.statements.length && declarator(last + 1) && joined(last)) last += 1;
    const names = (at: number) =>
      declaredNames(statements[this.statements[at]!.occurrencePath[0]!]!);
    const siblings = Array.from({ length: last - first + 1 }, (_, offset) => first + offset)
      .filter((at) => at !== position)
      .flatMap(names);
    this.fail(
      "target",
      `${names(position).join(", ")} is declared in one statement with ${siblings.join(", ")}, which share its comments; ` +
        "split the statement to tag one declarator",
    );
  }

  padOf(offset: number): string {
    const pad = this.text.slice(lineStart(this.text, offset), offset);
    return /^[ \t]*$/u.test(pad) ? pad : "";
  }

  fail(reason: "target", detail: string): never {
    return refuseApply(this.edit!.index, this.edit!.kind, reason, detail);
  }
}

// ---- JSDoc text ----------------------------------------------------------------

/** The tags at the start of a JSDoc line, alone or before white space, as the area reader reads them. */
const AREA_TAG = /^@area(?=\s|$)/u;
const RECORD_TAG = /^@area-record(?=\s|$)/u;
const TAG_LINE = /^@[A-Za-z]/u;
const INTERNAL_TAG = /^@internal(?=\s|$)/u;

interface JsdocLine {
  /** The line without its line ending. */
  readonly raw: string;
  readonly eol: string;
  /** The line as the area reader reads it: without the comment delimiters, the line's `*` and surrounding white space. */
  readonly bare: string;
}

function jsdocLines(text: string): JsdocLine[] {
  const parts = text.split(/(\r?\n)/u);
  const count = (parts.length + 1) / 2;
  return Array.from({ length: count }, (_, at) => {
    const raw = parts[at * 2]!;
    let body = at === 0 ? raw.slice(3) : raw;
    if (at === count - 1) body = body.slice(0, -2);
    return { raw, eol: parts[at * 2 + 1] ?? "", bare: body.replace(/^\s*\*?\s*/u, "").trimEnd() };
  });
}

/** The `@area` and `@area-record` lines of a comment, for the area reader and writer alike. */
export interface AreaJsdocLinesV1 {
  /**
   * Each `@area` line: its index among the block's lines, its text without the line's `*` and
   * white space, and the tokens after the tag. Exactly one token, a slug, makes a valid tag.
   */
  readonly tags: readonly {
    readonly line: number;
    readonly text: string;
    readonly slugs: readonly string[];
  }[];
  /** Each `@area-record` line: its index, and its JSON text, which runs to the next tag line or the block's end. */
  readonly records: readonly { readonly line: number; readonly json: string }[];
}

/**
 * The area lines of `text`, a comment's source text; none unless it is a JSDoc block. Without the
 * opener and the closer, a line without its leading white space and `*` and its trailing white
 * space is an `@area` tag line when it matches `^@area(?=\s|$)`, so `/**@area*\/` is one with
 * no slug, and an `@area-record` line when it matches `^@area-record(?=\s|$)`.
 */
export function areaJsdocLinesV1(text: string): AreaJsdocLinesV1 {
  if (!isJsdoc(text) || !text.endsWith("*/")) return { tags: [], records: [] };
  const lines = jsdocLines(text);
  const tags: { line: number; text: string; slugs: string[] }[] = [];
  const records: { line: number; json: string }[] = [];
  lines.forEach((line, at) => {
    if (AREA_TAG.test(line.bare)) {
      tags.push({
        line: at,
        text: line.bare,
        slugs: line.bare
          .slice("@area".length)
          .trim()
          .split(/\s+/u)
          .filter((token) => token !== ""),
      });
    } else if (RECORD_TAG.test(line.bare)) {
      const rest = lines.slice(at + 1);
      const end = rest.findIndex((next) => TAG_LINE.test(next.bare));
      records.push({
        line: at,
        json: [
          line.bare.slice("@area-record".length),
          ...rest.slice(0, end < 0 ? rest.length : end).map((next) => next.bare),
        ]
          .join("\n")
          .trim(),
      });
    }
  });
  return { tags, records };
}

/** Whether `text` is a JSDoc block with an `@area` or `@area-record` line. */
export function holdsAreaLinesV1(text: string): boolean {
  const lines = areaJsdocLinesV1(text);
  return lines.tags.length > 0 || lines.records.length > 0;
}

/** The records of a JSDoc block: the line of each `@area-record` tag and the slug its JSON names, undefined when it names none. */
function recordLines(text: string): { readonly line: number; readonly slug: string | undefined }[] {
  return areaJsdocLinesV1(text).records.map(({ line, json }) => {
    let slug: string | undefined;
    try {
      const parsed: unknown = JSON.parse(json);
      const named =
        parsed !== null && typeof parsed === "object"
          ? (parsed as { readonly slug?: unknown }).slug
          : undefined;
      slug = typeof named === "string" ? named : undefined;
    } catch {
      slug = undefined;
    }
    return { line, slug };
  });
}

/** The last line of the record at line `at`: before the next tag line, and before a closer that stands alone. */
function recordEnd(lines: readonly JsdocLine[], at: number): number {
  let end = at;
  while (
    end + 1 < lines.length &&
    !TAG_LINE.test(lines[end + 1]!.bare) &&
    !(end + 1 === lines.length - 1 && lines[end + 1]!.bare === "")
  )
    end += 1;
  return end;
}

/** `text` with the JSON of its record at line `at` replaced by `json`; every other line as written. */
function replaceRecordJson(text: string, at: number, json: string): string {
  const lines = jsdocLines(text);
  const end = recordEnd(lines, at);
  const line = lines[at]!;
  const closes = end === lines.length - 1;
  const raw = `${line.raw.slice(0, line.raw.indexOf("@area-record"))}@area-record ${json}${closes ? " */" : ""}`;
  return [
    ...lines.slice(0, at).map((kept) => `${kept.raw}${kept.eol}`),
    `${raw}${lines[end]!.eol}`,
    ...lines.slice(end + 1).map((kept) => `${kept.raw}${kept.eol}`),
  ].join("");
}

/**
 * `text`, a JSDoc block, without the records whose slug is in `slugs`, every other line as written;
 * null when nothing is left in it. A removed record on the opener's line leaves the opener, and one
 * on the closer's line leaves the closer, on its own line indented by `pad`.
 */
export function withoutAreaRecordsV1(
  text: string,
  slugs: ReadonlySet<string>,
  pad = "",
): string | null {
  const removed = recordLines(text).filter(
    (record) => record.slug !== undefined && slugs.has(record.slug),
  );
  if (removed.length === 0) return text;
  const lines = jsdocLines(text);
  if (lines.length === 1) return null;
  const last = lines.length - 1;
  const out: ({ raw: string; eol: string } | undefined)[] = lines.map((line) => ({
    raw: line.raw,
    eol: line.eol,
  }));
  for (const record of removed) {
    for (let at = record.line; at <= recordEnd(lines, record.line); at += 1) {
      if (at === 0)
        out[at] = {
          raw: lines[0]!.raw.slice(0, lines[0]!.raw.indexOf("@area-record")).trimEnd(),
          eol: lines[0]!.eol,
        };
      else if (at === last) out[at] = { raw: `${pad} */`, eol: "" };
      else out[at] = undefined;
    }
  }
  const written = out
    .filter((line) => line !== undefined)
    .map((line) => `${line.raw}${line.eol}`)
    .join("");
  return jsdocLines(written).some((line) => line.bare !== "") ? written : null;
}

/**
 * `text`, a JSDoc block, with one `@area <value>` line in place of its `@area` lines, or with none
 * when `value` is undefined; null when nothing is left in it. Every other line keeps its bytes; a
 * removed tag on the opener's or the closer's line leaves that delimiter, and a new tag line goes
 * before the closer, which a line of text gives up for it.
 */
function rewriteAreaJsdoc(
  text: string,
  value: string | undefined,
  pad: string,
  eol: string,
): string | null {
  const lines = jsdocLines(text);
  const tags = lines.flatMap((line, at) => (AREA_TAG.test(line.bare) ? [at] : []));
  if (value === undefined && tags.length === 0) return text;
  let written: string;
  if (lines.length === 1) {
    if (tags.length > 0) return value === undefined ? null : `/** @area ${value} */`;
    written = `/**${eol}${pad} * ${lines[0]!.bare}${eol}${pad} * @area ${value}${eol}${pad} */`;
  } else {
    const last = lines.length - 1;
    const out: ({ raw: string; eol: string } | undefined)[] = lines.map((line) => ({
      raw: line.raw,
      eol: line.eol,
    }));
    tags.forEach((at, index) => {
      const raw = lines[at]!.raw;
      const before = raw.slice(0, raw.indexOf("@area"));
      if (value !== undefined && index === 0)
        out[at] = {
          raw: `${before}@area ${value}${at === last ? " */" : ""}`,
          eol: lines[at]!.eol,
        };
      else if (at === 0) out[at] = { raw: before.trimEnd(), eol: lines[at]!.eol };
      else if (at === last) out[at] = { raw: `${pad} */`, eol: "" };
      else out[at] = undefined;
    });
    if (value !== undefined && tags.length === 0) {
      // A closer after text moves to its own line, below the new tag line.
      const closer = lines[last]!;
      if (closer.bare !== "")
        out.splice(
          last,
          1,
          { raw: closer.raw.slice(0, closer.raw.lastIndexOf("*/")).trimEnd(), eol },
          { raw: `${pad} */`, eol: "" },
        );
      const previous = out.at(-2)!;
      // The new line takes the `*` prefix of the line before it, unless that is the opener's line.
      const star = out.length > 2 ? /^[ \t]*\*/u.exec(previous.raw)?.[0] : undefined;
      out.splice(out.length - 1, 0, {
        raw: `${star === undefined ? `${pad} *` : star} @area ${value}`,
        eol: previous.eol || eol,
      });
    }
    written = out
      .filter((line) => line !== undefined)
      .map((line) => `${line.raw}${line.eol}`)
      .join("");
  }
  return jsdocLines(written).some((line) => line.bare !== "") ? written : null;
}

/** A record's JSON: one line in the fixed field order, which cannot close the comment early. */
function areaRecordJson(record: NfAreaRecordV1): string {
  return JSON.stringify({
    slug: record.slug,
    ...(record.name === undefined ? {} : { name: record.name }),
    ...(record.parent === undefined ? {} : { parent: record.parent }),
    ...(record.description === undefined ? {} : { description: record.description }),
  })
    .replaceAll("*/", "*\\/")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}
