/**
 * Names ordered by how close they are to a name a request gave, for refusals that list the valid
 * choices (guidance sections, template slots, filter operators). Computed only when refusing.
 */

/** `name`'s lower-case words: split at case changes and at anything not a letter or digit. */
function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

/** Same word, or one a prefix of the other of at least 4 letters (`collection`, `collections`). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

const NO_WORDS: ReadonlySet<string> = new Set();

/**
 * Every name of `names` with the number of its words it shares with `request` (`ignored` words
 * aside), ordered by that number, then the fewest other words, then the longest common prefix;
 * ties keep `names`' order. `notEquals` puts `not_equals` first, then `equals`.
 */
export function closestFirstV1(
  request: string,
  names: readonly string[],
  ignored: ReadonlySet<string> = NO_WORDS,
): readonly { readonly name: string; readonly shared: number }[] {
  const wanted = words(request);
  const lowered = request.toLowerCase();
  return names
    .map((name, index) => {
      const own = words(name);
      const shared = own.filter(
        (word) => !ignored.has(word) && wanted.some((w) => sameWord(w, word)),
      ).length;
      let prefix = 0;
      const lower = name.toLowerCase();
      while (prefix < lower.length && lower[prefix] === lowered[prefix]) prefix++;
      return { name, shared, extra: own.length - shared, prefix, index };
    })
    .sort(
      (a, b) =>
        b.shared - a.shared || a.extra - b.extra || b.prefix - a.prefix || a.index - b.index,
    )
    .map(({ name, shared }) => ({ name, shared }));
}
