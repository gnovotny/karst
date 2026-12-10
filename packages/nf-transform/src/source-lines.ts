/**
 * The two line splittings a tool result uses. `source_read` numbers lines ending at LF, CRLF or a
 * lone CR; line counts and changed lines in a result use that numbering. `apply_patch` reads lines
 * ending at LF, so hunk and Add File lines use that one. They differ only in text with a lone CR.
 */

/** Lines of `text` as `source_read` numbers them, without their endings. */
export function nfSourceLinesV1(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Lines of `text` as `apply_patch` reads them: a line ends at LF, a CR before it dropped. */
export function nfPatchLinesV1(text: string): string[] {
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The UTF-8 bytes of a module's text or diff a result shows; longer text is cut at a line. */
export const NF_MODULE_TEXT_BOUND_V1 = 4096;

const ENCODER = new TextEncoder();

/** `text` cut after its last whole line within `bound` UTF-8 bytes, with its whole size. */
export function nfBoundedTextV1(
  text: string,
  bound: number = NF_MODULE_TEXT_BOUND_V1,
): {
  readonly text: string;
  readonly utf8Bytes: number;
  readonly shownBytes: number;
  readonly continues: boolean;
} {
  const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  let bytes = 0;
  let next = 0;
  while (next < lines.length) {
    const size = ENCODER.encode(lines[next]!).byteLength;
    if (bytes + size > bound) break;
    bytes += size;
    next += 1;
  }
  return {
    text: lines.slice(0, next).join(""),
    utf8Bytes: ENCODER.encode(text).byteLength,
    shownBytes: bytes,
    continues: next < lines.length,
  };
}
