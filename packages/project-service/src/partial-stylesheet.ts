/**
 * A stylesheet still being written, as a preview shows it. A whole-file write of a `.css` file
 * streams its source; the preview takes the complete top-level statements written so far (each
 * ends at a `;` or at the `}` that closes its block, read outside strings, comments and `url(`)
 * and places them after the saved file's rules, so every rule the new text has not reached yet
 * still styles the page and a rule it has reached wins by coming later. The head goes first, as
 * CSS requires: `@import` and `@charset` statements and the block-less `@layer` orders before the
 * first rule, the saved file's, then any the new text adds that names something new (an import
 * by the file it names). The saved imports (Tailwind, the theme, the catalog's) are therefore
 * always present.
 *
 * Example: saved `@import "tailwindcss";\n.a { color: red; }` and the prefix
 * `@import "tailwindcss";\n.b { color: blue; }\n.a { col` give
 * `@import "tailwindcss";\n.a { color: red; }\n.b { color: blue; }\n`.
 *
 * A rule the new text drops keeps applying until the save. Only the save's own source is admitted
 * as the file; this text only ever previews.
 */

/** The complete top-level statements of `text`, each with any comment or space before it. */
function statementsOf(text: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let depth = 0;
  let index = 0;
  const length = text.length;
  while (index < length) {
    const char = text[index]!;
    if (char === "/" && text[index + 1] === "*") {
      const close = text.indexOf("*/", index + 2);
      if (close < 0) break;
      index = close + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      let at = index + 1;
      while (at < length && text[at] !== char) at += text[at] === "\\" ? 2 : 1;
      if (at >= length) break;
      index = at + 1;
      continue;
    }
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (
      (char === "u" || char === "U") &&
      /^url\(\s*[^\s"']/iu.test(text.slice(index, index + 64))
    ) {
      // An unquoted URL may hold `;`, `{` and `}` (a data URL); a quoted one reads as a string.
      let at = text.indexOf("(", index) + 1;
      while (at < length && text[at] !== ")") at += text[at] === "\\" ? 2 : 1;
      if (at >= length) break;
      index = at + 1;
      continue;
    }
    index += 1;
    if (char === "{") depth += 1;
    else if (char === "}") {
      // A stray closing brace: nothing after it reads as written.
      if (depth === 0) break;
      depth -= 1;
      if (depth === 0) {
        statements.push(text.slice(start, index));
        start = index;
      }
    } else if (char === ";" && depth === 0) {
      statements.push(text.slice(start, index));
      start = index;
    }
  }
  return statements;
}

const LEADING = /^(?:\s|\/\*[\s\S]*?\*\/)*/u;
const statementText = (statement: string) => statement.replace(LEADING, "");
const IMPORT = /^@import\s*(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^"')\s;]+))/iu;
/** The file an `@import` names, read past comments, quotes and spacing; undefined for another statement. */
function importedFile(statement: string): string | undefined {
  const imported = IMPORT.exec(statementText(statement).replace(/\/\*[\s\S]*?\*\//gu, " "));
  return imported === null ? undefined : (imported[1] ?? imported[2] ?? imported[3]);
}
const isImport = (statement: string) => /^@(?:import|charset)\b/iu.test(statementText(statement));
/** A block-less `@layer a, b;`, which orders layers only where it stands before every rule. */
const isLayerOrder = (statement: string) => /^@layer\b[^{]*;\s*$/iu.test(statementText(statement));
/**
 * What a head statement names: an import's file (its quotes, spacing and modifiers aside), else
 * its text with spacing normalized.
 */
function headKey(statement: string): string {
  const imported = importedFile(statement);
  if (imported !== undefined) return `@import ${imported}`;
  return statementText(statement)
    .replace(/'/gu, '"')
    .replace(/\s+/gu, " ")
    .replace(/\s*;\s*$/u, "")
    .trim()
    .toLowerCase();
}

/** A stylesheet's head (its imports, and the layer orders before its first rule) and its rules. */
function split(statements: readonly string[]): { head: string[]; rules: string[] } {
  const head: string[] = [];
  const rules: string[] = [];
  for (const statement of statements)
    if (isImport(statement) || (rules.length === 0 && isLayerOrder(statement)))
      head.push(statement);
    else rules.push(statement);
  return { head, rules };
}

/**
 * The stylesheet a preview shows for `prefix`, the streamed source of a write over `saved`.
 * `importable(specifier)` says whether a relative import a written statement adds names a file
 * that exists (in the working files or the call's closed writes): one naming a file not yet
 * written is left out until it is, since its preparation would refuse the missing dependency.
 */
export function partialStylesheetSourceV1(
  saved: string,
  prefix: string,
  importable: (specifier: string) => boolean = () => true,
): string {
  const before = split(statementsOf(saved));
  const written = split(statementsOf(prefix));
  const head = [...before.head];
  const seen = new Set(head.map(headKey));
  for (const statement of written.head) {
    const key = headKey(statement);
    if (seen.has(key)) continue;
    const specifier = importedFile(statement);
    if (specifier !== undefined && /^\.{1,2}\//u.test(specifier) && !importable(specifier))
      continue;
    seen.add(key);
    head.push(statement);
  }
  return [...head, ...before.rules, ...written.rules]
    .map((statement) => `${statement.trim()}\n`)
    .join("");
}
