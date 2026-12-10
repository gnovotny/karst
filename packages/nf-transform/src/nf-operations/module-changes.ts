/**
 * How an applied batch wrote each module, as a tool result reports it: a spliced module's hunks, a
 * reprinted module's line diff against the text the batch started from, and a created module's
 * text, bounded.
 *
 * Hunks use the `apply_patch` spelling and carry no line numbers, so a hunk copied into a Patch
 * applies: a hunk inside a top-level declaration opens with `@@ <first line of the declaration>`,
 * which `apply_patch` searches for before matching the hunk's context; any other hunk opens with a
 * bare `@@`. Line numbers live beside the diff, in `lineCount` and `changedLines`.
 */
import { moduleStatements } from "@karst/nf-core";

import { nfOccurrenceV1 } from "../native-facts";
import { authenticatedAuthoredSourceTextOf, type NormFile } from "../project";
import { nfBoundedTextV1, nfPatchLinesV1, nfSourceLinesV1 } from "../source-lines";
import { align } from "./splice";
import type { NfChangedModuleV1, NfSpliceHunkV1 } from "./types";

export { NF_MODULE_TEXT_BOUND_V1 } from "../source-lines";

/**
 * Lines of the new text one change wrote, 1-based and inclusive. A change that only removes lines
 * is `[k, k - 1]`: the removed lines stood before line `k`.
 */
export type NfChangedLinesV1 = readonly (readonly [first: number, last: number])[];

/** A module shown as a diff: its new line count, the new lines each change wrote, and the hunks. */
export interface NfModuleDiffV1 {
  readonly lineCount: number;
  readonly changedLines: NfChangedLinesV1;
  readonly diff: string;
}

/**
 * A module shown whole: its line count and UTF-8 size, and its text, cut after the last whole line
 * within `NF_MODULE_TEXT_BOUND_V1` when `continues`. `shownLines` is how many of the module's lines
 * the text covers.
 */
export interface NfModuleTextV1 {
  readonly lineCount: number;
  readonly utf8Bytes: number;
  readonly text: string;
  readonly shownLines: number;
  readonly continues: boolean;
}

/** How an applied batch wrote one module. */
export type NfModuleChangeV1 =
  /** Every changed line of the module, against the text the batch started from. */
  | ({ readonly path: string; readonly change: "spliced" } & NfModuleDiffV1)
  /**
   * Printed whole; `reason` names the guard that kept it from being spliced. A line diff against
   * the text the batch started from, or the text when the module had no authored text to diff.
   */
  | ({ readonly path: string; readonly change: "reprinted"; readonly reason: string } & (
      | NfModuleDiffV1
      | NfModuleTextV1
    ))
  | ({ readonly path: string; readonly change: "created" } & NfModuleTextV1)
  /** A module the batch removed and created again at its path, such as a page over a placeholder. */
  | ({ readonly path: string; readonly change: "replaced" } & NfModuleTextV1)
  /** A module the batch removed. */
  | { readonly path: string; readonly change: "removed" };

/** A module's text as a result shows it, bounded. */
export function nfModuleTextV1(text: string): NfModuleTextV1 {
  const shown = nfBoundedTextV1(text);
  return {
    lineCount: nfSourceLinesV1(text).length,
    utf8Bytes: shown.utf8Bytes,
    text: shown.text,
    shownLines: nfSourceLinesV1(shown.text).length,
    continues: shown.continues,
  };
}

/** Top-level statements by their first and last line (0-based), the lines hunks anchor at. */
export type NfStatementLinesV1 = readonly (readonly [first: number, last: number])[];

/**
 * Each top-level statement of a normalization-issued `file` by its first and last line (0-based),
 * from the statement spans normalization issued. Empty for a file without its source; a statement
 * without a span is left out, and a hunk inside it opens bare.
 */
export function nfStatementLinesV1(file: NormFile): NfStatementLinesV1 {
  const source = authenticatedAuthoredSourceTextOf(file);
  if (source === null) return [];
  const feeds: number[] = [];
  for (let at = source.indexOf("\n"); at >= 0; at = source.indexOf("\n", at + 1)) feeds.push(at);
  /** The 0-based line of `offset`: the line feeds before it. */
  const lineOf = (offset: number): number => {
    let low = 0;
    let high = feeds.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (feeds[middle]! < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return moduleStatements(file.nf)
    .flatMap((statement, index) => nfOccurrenceV1(file, [index], statement)?.span ?? [])
    .sort((left, right) => left.start - right.start)
    .map((span) => [lineOf(span.start), lineOf(span.end)] as const);
}

/**
 * Whether `pattern` occurs in `lines` exactly once at or after `from`, and that once at `at`. An
 * empty pattern is where `apply_patch` puts a hunk without old lines: the end of the file.
 */
function onlyAt(
  lines: readonly string[],
  pattern: readonly string[],
  at: number,
  from: number,
): boolean {
  if (pattern.length === 0) return at === lines.length;
  let found = -1;
  for (let start = from; start <= lines.length - pattern.length; start += 1) {
    if (!pattern.every((line, offset) => lines[start + offset] === line)) continue;
    if (found >= 0) return false;
    found = start;
  }
  return found === at;
}

/** The 1-based `source_read` line of each patch line of `text`, and one past the last. */
function readLineStarts(text: string): readonly number[] {
  const starts = [1];
  let line = 1;
  for (const piece of text.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
    const body = piece.replace(/\r?\n$/u, "");
    line += 1 + (body.match(/\r/gu)?.length ?? 0);
    starts.push(line);
  }
  return starts;
}

/**
 * Hunks of `source` as `@@` blocks in the `+`/`-` spelling `apply_patch` accepts, and the new lines
 * each change wrote. Every changed line is in the result; lines are shown without their ending.
 *
 * A block opens with `@@ <line>` when its lines and changes lie inside one top-level statement,
 * after the statement's first line, that line is unique in both texts, and no earlier block reaches
 * it; otherwise with a bare `@@`. Each block has at least `context` unchanged lines around each
 * change, more where needed so its old side occurs exactly once after its anchor (or in the whole
 * text, when bare) in `source`, and its new side likewise in the written text. So the whole diff
 * applies in order, in either Patch mode, to `source`, and each block, copied into a Patch, applies
 * to the written text in the one place it was written.
 */
export function renderNfModuleHunksV1(
  source: string,
  hunks: readonly NfSpliceHunkV1[],
  statementLines: NfStatementLinesV1,
  context = 2,
): { readonly diff: string; readonly changedLines: NfChangedLinesV1 } {
  const lines = nfPatchLinesV1(source);
  // A hunk that starts or ends inside a line is shown as a change of that whole line; hunks that
  // share a line are shown as one change, so each line shows every edit made to it.
  const groups: { from: number; to: number; members: NfSpliceHunkV1[] }[] = [];
  for (const hunk of hunks) {
    const from = source.lastIndexOf("\n", hunk.start - 1) + 1;
    let to = hunk.end;
    if (to > from && source[to - 1] !== "\n") {
      const feed = source.indexOf("\n", to);
      to = feed < 0 ? source.length : feed + 1;
    }
    const last = groups.at(-1);
    if (last !== undefined && from < last.to) {
      last.to = Math.max(last.to, to);
      last.members.push(hunk);
    } else {
      groups.push({ from, to, members: [hunk] });
    }
  }
  // A group's lines are diffed line by line, so a rewritten declaration shows only the lines that
  // changed, such as its marker's revision and a new field, not its whole old and new text.
  const changes = groups.flatMap(({ from, to, members }) => {
    const first = nfPatchLinesV1(source.slice(0, from)).length;
    const removed = nfPatchLinesV1(source.slice(from, to));
    let text = "";
    let at = from;
    for (const hunk of members) {
      text += source.slice(at, hunk.start) + hunk.text;
      at = hunk.end;
    }
    const added = nfPatchLinesV1(text + source.slice(at, to));
    const map = align(removed, added);
    const runs: { first: number; removed: string[]; added: string[] }[] = [];
    let oldAt = 0;
    let newAt = 0;
    const flush = (oldEnd: number, newEnd: number) => {
      if (oldEnd > oldAt || newEnd > newAt)
        runs.push({
          first: first + oldAt,
          removed: removed.slice(oldAt, oldEnd),
          added: added.slice(newAt, newEnd),
        });
    };
    for (const [index, kept] of map.entries()) {
      if (kept < 0) continue;
      flush(index, kept);
      oldAt = index + 1;
      newAt = kept + 1;
    }
    flush(removed.length, added.length);
    return runs;
  });
  let next = "";
  let cursor = 0;
  for (const hunk of hunks) {
    next += source.slice(cursor, hunk.start) + hunk.text;
    cursor = hunk.end;
  }
  next += source.slice(cursor);
  const nextLines = nfPatchLinesV1(next);
  // Statement lines count line feeds; a lone CR or U+2028/U+2029 would break a line they do not.
  const statements =
    changes.length === 0 || /\r(?!\n)|[\u2028\u2029]/u.test(source) ? [] : statementLines;
  const widths = changes.map(() => context);
  for (;;) {
    // Blocks: changes whose context windows touch share one block.
    const blocks: { from: number; to: number; members: number[] }[] = [];
    for (const [index, change] of changes.entries()) {
      const from = Math.max(change.first - widths[index]!, 0);
      const following = changes[index + 1];
      const end = change.first + change.removed.length;
      const to = Math.min(
        end + widths[index]!,
        lines.length,
        following === undefined ? Infinity : following.first,
      );
      const last = blocks.at(-1);
      if (last !== undefined && from <= last.to) {
        last.to = to;
        last.members.push(index);
      } else blocks.push({ from, to, members: [index] });
    }
    const out: string[] = [];
    const changedLines: [number, number][] = [];
    const ambiguous: number[] = [];
    let delta = 0;
    let reached = 0;
    for (const block of blocks) {
      const blockDelta = delta;
      const body: string[] = [];
      const newSide: string[] = [];
      let shown = block.from;
      for (const index of block.members) {
        const change = changes[index]!;
        for (; shown < change.first; shown += 1) {
          body.push(` ${lines[shown]}`);
          newSide.push(lines[shown]!);
        }
        for (const line of change.removed) body.push(`-${line}`);
        for (const line of change.added) {
          body.push(`+${line}`);
          newSide.push(line);
        }
        const first = change.first + delta + 1;
        changedLines.push([first, first + change.added.length - 1]);
        delta += change.added.length - change.removed.length;
        shown = change.first + change.removed.length;
      }
      for (; shown < block.to; shown += 1) {
        body.push(` ${lines[shown]}`);
        newSide.push(lines[shown]!);
      }
      const oldSide = lines.slice(block.from, block.to);
      const newAt = block.from + blockDelta;
      const placed = (oldFrom: number, newFrom: number) =>
        onlyAt(lines, oldSide, block.from, oldFrom) && onlyAt(nextLines, newSide, newAt, newFrom);
      const enclosing = statements.find(
        ([first, last]) =>
          first >= reached &&
          first < block.from &&
          block.to - 1 <= last &&
          block.members.every((index) => changes[index]!.first <= last),
      );
      const anchor = enclosing === undefined ? undefined : lines[enclosing[0]]!;
      const anchored =
        anchor !== undefined &&
        anchor.trim().length > 0 &&
        onlyAt(lines, [anchor], enclosing![0], 0) &&
        onlyAt(nextLines, [anchor], enclosing![0] + blockDelta, 0) &&
        placed(enclosing![0] + 1, enclosing![0] + blockDelta + 1);
      if (!anchored && !placed(0, 0)) ambiguous.push(...block.members);
      out.push(anchored ? `@@ ${anchor}` : "@@", ...body);
      reached = block.to;
    }
    // A block that covers both whole texts occurs once in each, so widening ends.
    const widen = ambiguous.filter((index) => widths[index]! < lines.length + nextLines.length);
    if (widen.length === 0) {
      const starts = readLineStarts(next);
      const read = (line: number) => starts[Math.min(line, starts.length) - 1]!;
      return {
        diff: out.join("\n"),
        changedLines: changedLines.map(([first, last]) =>
          last < first ? [read(first), read(first) - 1] : [read(first), read(last + 1) - 1],
        ),
      };
    }
    for (const index of widen) widths[index] = Math.max(1, widths[index]! * 2);
  }
}

/** `renderNfModuleHunksV1`'s diff alone. */
export function renderNfSpliceHunksV1(
  source: string,
  hunks: readonly NfSpliceHunkV1[],
  statementLines: NfStatementLinesV1,
  context = 2,
): string {
  return renderNfModuleHunksV1(source, hunks, statementLines, context).diff;
}

/** The line diff of `next` against `source`, as hunks of `source`: each changed run of lines is one hunk. */
export function nfLineDiffHunksV1(source: string, next: string): readonly NfSpliceHunkV1[] {
  const pieces = (text: string) => text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const olds = pieces(source);
  const news = pieces(next);
  const bare = (line: string) => line.replace(/\r?\n$/u, "");
  const map = align(olds.map(bare), news.map(bare));
  const offsets = [0];
  for (const line of olds) offsets.push(offsets.at(-1)! + line.length);
  const hunks: NfSpliceHunkV1[] = [];
  let oldAt = 0;
  let newAt = 0;
  const flush = (oldEnd: number, newEnd: number) => {
    if (oldEnd > oldAt || newEnd > newAt)
      hunks.push({
        start: offsets[oldAt]!,
        end: offsets[oldEnd]!,
        text: news.slice(newAt, newEnd).join(""),
      });
  };
  for (let index = 0; index < olds.length; index += 1) {
    const to = map[index]!;
    if (to < 0) continue;
    flush(index, to);
    oldAt = index + 1;
    newAt = to + 1;
  }
  flush(olds.length, news.length);
  return hunks;
}

/** A module's diff against `source`, the observed `file`'s text, from its hunks. */
function moduleDiff(
  file: NormFile,
  source: string,
  text: string,
  hunks: readonly NfSpliceHunkV1[],
): NfModuleDiffV1 {
  return {
    lineCount: nfSourceLinesV1(text).length,
    ...renderNfModuleHunksV1(source, hunks, nfStatementLinesV1(file)),
  };
}

/**
 * The module changes of an applied batch; `observed` are the files the batch was applied to and
 * `removed` the paths it removed (`NfOperationsOutcomeV1.removed`), listed after the changed ones.
 */
export function nfModuleChangesV1(
  observed: readonly NormFile[],
  changed: readonly NfChangedModuleV1[],
  removed: readonly string[] = [],
): readonly NfModuleChangeV1[] {
  const rows = changed.map((entry): NfModuleChangeV1 => {
    const file = observed.find((row) => row.path === entry.path);
    if (entry.created)
      return {
        path: entry.path,
        change: file === undefined ? "created" : "replaced",
        ...nfModuleTextV1(entry.text),
      };
    const source = file === undefined ? null : authenticatedAuthoredSourceTextOf(file);
    if (file !== undefined && source !== null && entry.hunks !== undefined)
      return {
        path: entry.path,
        change: "spliced",
        ...moduleDiff(file, source, entry.text, entry.hunks),
      };
    const reason = entry.reprinted ?? "no-source";
    return {
      path: entry.path,
      change: "reprinted",
      reason,
      ...(file === undefined || source === null
        ? nfModuleTextV1(entry.text)
        : moduleDiff(file, source, entry.text, nfLineDiffHunksV1(source, entry.text))),
    };
  });
  return [...rows, ...removed.map((path) => ({ path, change: "removed" as const }))];
}
