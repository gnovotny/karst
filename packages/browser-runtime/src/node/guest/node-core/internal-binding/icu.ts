// `internalBinding('icu')`: only `getStringWidth`, which `internal/util/inspect` uses when
// `config.hasIntl` is true: East Asian wide ranges plus the Unicode emoji and zero-width properties V8's regexps expose.

function isFullWidthCodePoint(code: number): boolean {
  return (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0x3247 && code !== 0x303f) ||
      (code >= 0x3250 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0xa4c6) ||
      (code >= 0xa960 && code <= 0xa97c) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6b) ||
      (code >= 0xff01 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1b000 && code <= 0x1b001) ||
      (code >= 0x1f200 && code <= 0x1f251) ||
      (code >= 0x1f300 && code <= 0x1f64f) ||
      (code >= 0x20000 && code <= 0x3fffd))
  );
}

const emojiPresentation = /\p{Emoji_Presentation}/u;
const emojiModifier = /\p{Emoji_Modifier}/u;
const zeroWidthCategory = /[\p{Cc}\p{Cf}\p{Me}\p{Mn}]/u;

function columnWidth(codePoint: number): number {
  const char = String.fromCodePoint(codePoint);
  if (isFullWidthCodePoint(codePoint)) return 2;
  if (emojiPresentation.test(char)) return 2;
  // U+00AD SOFT HYPHEN is a format character but displays as a column.
  if (codePoint !== 0x00ad && (zeroWidthCategory.test(char) || emojiModifier.test(char))) return 0;
  return 1;
}

/** Columns to display `str`; inspect calls it with the defaults only. */
function getStringWidth(str: string): number {
  let width = 0;
  for (const char of str) width += columnWidth(char.codePointAt(0)!);
  return width;
}

export default { getStringWidth };
