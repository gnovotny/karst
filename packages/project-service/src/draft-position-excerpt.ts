import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";

/** Characters of the line shown on each side of a refused position. */
const EXCERPT_SIDE = 80;

/** Excerpted rows per result, bounding its size as a template fill's `candidateExcerpt` does. */
const EXCERPT_ROWS = 3;

/** The codes whose refused position gets an excerpt: their messages name a line and column only. */
const EXCERPTED = new Set(["KST_PARSE_ERROR", "KST_TYPE_ERROR"]);

/**
 * Each KST_PARSE_ERROR and KST_TYPE_ERROR row of `diagnostics` that names a position in one of
 * `files` (`candidateFile`, `candidateStart`, a UTF-16 offset), with that file's text around it
 * appended to its message: the position's line, without its indentation and cut to
 * `EXCERPT_SIDE` characters on each side (an ellipsis marks a cut), then a caret under the
 * position. A minified line puts thousands of characters before a column such as `:2:1325`.
 * Only the first `EXCERPT_ROWS` such rows are excerpted; other rows, and rows whose position no
 * file holds, are returned as they are.
 */
export function withPositionExcerptsV1(
  diagnostics: readonly GateDiagnostic[],
  files: readonly { readonly path: string; readonly source: string }[],
): readonly GateDiagnostic[] {
  if (!diagnostics.some((row) => EXCERPTED.has(row.code))) return diagnostics;
  const texts = new Map(files.map((file) => [file.path, file.source]));
  let excerpted = 0;
  return diagnostics.map((row) => {
    if (!EXCERPTED.has(row.code) || excerpted === EXCERPT_ROWS) return row;
    const { candidateFile, candidateStart } = row.repair?.params ?? {};
    const text = typeof candidateFile === "string" ? texts.get(candidateFile) : undefined;
    if (
      text === undefined ||
      typeof candidateStart !== "number" ||
      !Number.isSafeInteger(candidateStart) ||
      candidateStart < 0 ||
      candidateStart > text.length
    )
      return row;
    const lineStart = text.lastIndexOf("\n", candidateStart - 1) + 1;
    let lineEnd = text.indexOf("\n", candidateStart);
    if (lineEnd === -1) lineEnd = text.length;
    if (lineEnd > candidateStart && text[lineEnd - 1] === "\r") lineEnd -= 1;
    let contentStart = lineStart;
    while (
      contentStart < candidateStart &&
      (text[contentStart] === " " || text[contentStart] === "\t")
    )
      contentStart += 1;
    const from = Math.max(contentStart, candidateStart - EXCERPT_SIDE);
    const to = Math.min(lineEnd, candidateStart + EXCERPT_SIDE);
    const before = (from > contentStart ? "…" : "") + text.slice(from, candidateStart);
    const after = text.slice(candidateStart, to) + (to < lineEnd ? "…" : "");
    if ((before + after).trim() === "") return row;
    const line = (before + after).replaceAll("\t", " ");
    excerpted += 1;
    return Object.freeze({
      ...row,
      message: `${row.message}\n${line}\n${" ".repeat(before.length)}^`,
    });
  });
}
