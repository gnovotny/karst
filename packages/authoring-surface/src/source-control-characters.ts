import { replacementLocation } from "./replace-match-context.js";

/** A control character no source text an agent writes holds: below U+0020 but tab, LF and CR, and U+007F. */
function isSourceControlCharacter(code: number): boolean {
  return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
}

export interface SourceControlCharacterV1 {
  readonly line: number;
  readonly column: number;
  /** Its code point as `U+0000`. */
  readonly character: string;
}

/**
 * The first control character in `text` that source text may not hold, at its one-based line and
 * UTF-16 column; undefined when there is none. A model that meant a backslash can send one (sweep8
 * hand-written.tool-library.1: `\d` arrived as U+0000 then `d` and saved without a diagnostic).
 */
export function sourceControlCharacterV1(text: string): SourceControlCharacterV1 | undefined {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (!isSourceControlCharacter(code)) continue;
    const { line, column } = replacementLocation(text, index);
    return Object.freeze({
      line,
      column,
      character: `U+${code.toString(16).toUpperCase().padStart(4, "0")}`,
    });
  }
  return undefined;
}

/**
 * The refusal of `what` (such as `The 1st replacement for src/a.ts: newText`) holding `found`, at
 * a line:column `of` names when it is not in `what` itself.
 */
export function sourceControlCharacterMessageV1(
  what: string,
  found: SourceControlCharacterV1,
  of = "",
): string {
  return `${what} holds ${found.character} at line:column ${found.line}:${found.column}${of}; only tab, line feed and carriage return are allowed. A backslash is \\\\ in JSON.`;
}
