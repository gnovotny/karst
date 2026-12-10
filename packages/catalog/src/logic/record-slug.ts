/**
 * The URL form of a record's text value, which a record page addressed by that field reads:
 * accents dropped, lowercase, each run of characters other than letters and digits one `-`, none
 * at either end. "Crème brûlée" is `creme-brulee`, "Banana bread!" `banana-bread`; a value with no
 * letter or digit is "".
 */
export function recordSlug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}
