/**
 * Apply a spliced module's `diff` (`SourceTargetModuleChangeV1`) to the text it was made against.
 * A block has no line numbers: its unchanged and removed lines are found, in order, as one run of
 * the text. Throws when a block's lines are not in the text.
 */
export function applyModuleDiff(source: string, diff: string): string {
  const lines = source.split("\n");
  const out: string[] = [];
  let at = 0;
  // `@@ <line>` blocks first find that line, then their context after it, as `apply_patch` does.
  const parts = diff.split(/^@@(?: (.*))?$/mu);
  for (let index = 1; index < parts.length; index += 2) {
    const anchor = parts[index];
    const block = parts[index + 1]!;
    const rows = block.replace(/^\n/u, "").replace(/\n$/u, "").split("\n");
    const old = rows.filter((row) => !row.startsWith("+")).map((row) => row.slice(1));
    let found = at;
    if (anchor !== undefined) {
      while (found < lines.length && lines[found] !== anchor) found += 1;
      if (found === lines.length) throw new Error(`diff anchor does not match the text: ${anchor}`);
      found += 1;
    }
    while (
      found + old.length <= lines.length &&
      !old.every((text, index) => lines[found + index] === text)
    )
      found += 1;
    if (found + old.length > lines.length)
      throw new Error(`diff block does not match the text:\n${block}`);
    out.push(...lines.slice(at, found));
    at = found;
    for (const row of rows) {
      if (row.startsWith("+")) {
        out.push(row.slice(1));
        continue;
      }
      if (row.startsWith(" ")) out.push(lines[at]!);
      at += 1;
    }
  }
  return [...out, ...lines.slice(at)].join("\n");
}
