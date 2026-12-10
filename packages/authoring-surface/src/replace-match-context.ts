/** Bounded surroundings from the literal matcher's exact input; never repeat oldText. */
export interface ReplacementMatchExcerpt {
  readonly match: number;
  readonly contextLines: number;
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

const UTF8 = new TextEncoder();
export function replacementLocation(
  source: string,
  index: number,
): { line: number; column: number } {
  const prefix = source.slice(0, index);
  return { line: prefix.split("\n").length, column: index - prefix.lastIndexOf("\n") };
}

export function replacementMatchContext(
  source: string,
  indexes: readonly number[],
  oldLength: number,
  baseParams: Readonly<Record<string, unknown>>,
) {
  const sourceLines = source.split("\n");
  const retained = indexes.slice(0, 4).map((index) => ({
    start: replacementLocation(source, index),
    end: replacementLocation(source, index + oldLength),
  }));
  function excerpt(match: number, radius: number, width: number) {
    const { start, end } = retained[match]!;
    const lines: string[] = [];
    const signature: string[] = [];
    let truncated = false;
    function line(number: number, from: number, to: number, column: number) {
      const full = sourceLines[number - 1]!;
      // Preserve columns near the match; every ellipsis denotes omitted source.
      let begin = Math.max(from, Math.min(column - 1 - Math.floor(width / 2), to - width));
      let stop = Math.min(to, begin + width);
      // A cropped boundary must not split a scalar into an unpaired surrogate.
      if (begin > from && /[\uDC00-\uDFFF]/u.test(full[begin] ?? "")) begin++;
      if (stop < to && /[\uDC00-\uDFFF]/u.test(full[stop] ?? "")) stop--;
      const text = `${begin > from ? "…" : ""}${full.slice(begin, stop)}${stop < to ? "…" : ""}`;
      truncated ||= begin > from || stop < to;
      signature.push(text);
      lines.push(`${number}:${begin + 1} ${text}`);
    }
    for (let n = Math.max(1, start.line - radius); n < start.line; n++) {
      line(n, 0, sourceLines[n - 1]!.length, start.column);
    }
    line(start.line, 0, start.column - 1, start.column);
    lines.push(
      `[match begins ${start.line}:${start.column}; oldText omitted; match ends ${end.line}:${end.column}]`,
    );
    signature.push("[match]");
    line(end.line, end.column - 1, sourceLines[end.line - 1]!.length, end.column);
    for (let n = end.line + 1; n <= Math.min(sourceLines.length, end.line + radius); n++) {
      line(n, 0, sourceLines[n - 1]!.length, end.column);
    }
    return {
      excerpt: { match, contextLines: radius, lines, truncated },
      signature: JSON.stringify(signature),
    };
  }
  // Same radius for all displayed matches: line numbers never distinguish otherwise equal context.
  let width = 96;
  let count = retained.length;
  for (;;) {
    let radius = 2;
    let rows = retained.slice(0, count).map((_, i) => excerpt(i, radius, width));
    const ambiguous = () => new Set(rows.map((row) => row.signature)).size !== rows.length;
    while (ambiguous() && radius < 8) {
      radius++;
      rows = retained.slice(0, count).map((_, i) => excerpt(i, radius, width));
    }
    const context = {
      excerpts: rows.map((row) => row.excerpt),
      omittedExcerpts: indexes.length - count,
      indistinguishable: ambiguous(),
    };
    const fits =
      rows.every(
        (row) =>
          row.excerpt.lines.join("\n").length <= 1_000 &&
          row.excerpt.lines.every((line) => UTF8.encode(line).length <= 512),
      ) &&
      rows.reduce((sum, row) => sum + row.excerpt.lines.join("\n").length, 0) <= 4_000 &&
      UTF8.encode(JSON.stringify({ ...baseParams, ...context })).length <= 4_096;
    if (fits) return context;
    if (width > 8) width = Math.max(8, Math.floor(width / 2));
    else count--;
  }
}
