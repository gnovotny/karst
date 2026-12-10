// CodeBlock's rows: the shown text split into lines, a patch's prefixes turned into marks, and
// highlighted HTML split back into the same lines.

/** A patch line's change. */
export type CodeMark = "add" | "remove";

export interface CodeRow {
  /** The line as shown; in a patch, without its `+`, `-` or space prefix. */
  readonly text: string;
  readonly mark?: CodeMark;
  /** A patch line that is not code, such as `@@` or `*** Update File:`: shown plain, never highlighted. */
  readonly meta?: true;
}

export interface CodeRows {
  readonly rows: readonly CodeRow[];
  /** The number of characters shown when the code was longer than the cap; otherwise `undefined`. */
  readonly cut: number | undefined;
}

/**
 * `code` cut to `maxChars`, then split into rows. A trailing newline adds no row. With `diff`, each
 * line's `+`, `-` or space prefix is stripped and kept as its mark; any other line is `meta`.
 * Without `diff`, `mark` marks every row. The cap is rounded down and at least 0; a non-finite one
 * is no cap.
 */
export function codeRows(
  code: string,
  diff: boolean,
  maxChars: number | undefined,
  mark?: CodeMark,
): CodeRows {
  const cap =
    maxChars !== undefined && Number.isFinite(maxChars)
      ? Math.max(0, Math.floor(maxChars))
      : undefined;
  const cut = cap !== undefined && code.length > cap ? cap : undefined;
  const shown = cut === undefined ? code : code.slice(0, cut);
  const lines = shown.replace(/\n$/u, "").split("\n");
  return {
    rows: diff
      ? lines.map(patchRow)
      : lines.map((text) => (mark === undefined ? { text } : { text, mark })),
    cut,
  };
}

function patchRow(line: string): CodeRow {
  switch (line[0]) {
    case "+":
      return { text: line.slice(1), mark: "add" };
    case "-":
      return { text: line.slice(1), mark: "remove" };
    case " ":
      return { text: line.slice(1) };
    case undefined:
      return { text: "" };
    default:
      return { text: line, meta: true };
  }
}

/**
 * The rows to highlight together, as row indices. Plain code is one source. A patch is two: its new
 * side (context and added lines) and, when it removes any, its old side (context and removed lines),
 * so a string or comment opened on one side does not colour the other. `meta` rows are in neither.
 */
export function highlightSources(rows: readonly CodeRow[]): readonly (readonly number[])[] {
  const after: number[] = [];
  const before: number[] = [];
  rows.forEach((row, index) => {
    if (row.meta) return;
    if (row.mark !== "remove") after.push(index);
    if (row.mark !== "add") before.push(index);
  });
  const sources = after.length > 0 ? [after] : [];
  if (rows.some((row) => row.mark === "remove")) sources.push(before);
  return sources;
}

/** Highlighted rows: each row's HTML (or `undefined` to show it plain), and the `<pre>` style that carries the colors. */
export interface HighlightedRows {
  readonly pre: string;
  readonly lines: readonly (string | undefined)[];
}

/** The `<pre>` style and per-line inner HTML of one highlighter result, one entry per Shiki `span.line`. */
export function highlightedLines(html: string): { readonly pre: string; readonly lines: string[] } {
  const template = document.createElement("template");
  template.innerHTML = html;
  const pre = template.content.querySelector("pre");
  const code = pre?.querySelector("code");
  if (pre == null || code == null) return { pre: "", lines: [] };
  return {
    pre: pre.getAttribute("style") ?? "",
    lines: [...code.querySelectorAll(":scope > span.line")].map((line) => line.innerHTML),
  };
}

/**
 * Each source's highlighted lines placed back on its rows. A row takes the first source that covers
 * it, so a patch's context lines take the new side.
 */
export function placeHighlightedLines(
  rowCount: number,
  sources: readonly (readonly number[])[],
  htmls: readonly string[],
): HighlightedRows {
  const lines: (string | undefined)[] = Array.from({ length: rowCount }, () => undefined);
  let pre = "";
  sources.forEach((source, index) => {
    const parts = highlightedLines(htmls[index] ?? "");
    if (pre === "") pre = parts.pre;
    source.forEach((row, line) => {
      lines[row] ??= parts.lines[line];
    });
  });
  return { pre, lines };
}
