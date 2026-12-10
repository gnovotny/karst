/**
 * Whether a canonical JSX tag name selects TypeScript's IntrinsicElements path.
 * Dotted member expressions are value components. A non-identifier custom
 * element spelling (a hyphenated tag) is intrinsic even when its first ASCII
 * character is uppercase. Colons are not a compatibility namespace: the
 * retired `html:` storage prefix and JSX namespaced tags stay outside this key.
 */
export function isNativeIntrinsicTagName(tag: string): boolean {
  if (tag.length === 0 || tag.includes(".") || tag.includes(":")) return false;
  return /^[a-z]/.test(tag) || tag.includes("-");
}
