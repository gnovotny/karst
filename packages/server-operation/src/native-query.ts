import { CODEC_DOMAIN_TUPLE, decodeTransportTuple, encodeTransportTuple } from "./canonical-codec";
import { systemFault4724 } from "./failure";

type Query<A extends readonly unknown[], R> = ((...args: A) => R) & {
  readonly key: string;
  readonly keyFor: (...args: A) => string;
};

function requiresCanonicalQueryKey(encoded: string): boolean {
  // Router's ordinary JSON key builder assigns into {}, erasing own __proto__
  // fields. Canonical JSON spells an actual key exactly this way; quotes inside
  // string values are escaped, so authored text cannot select this branch.
  return !encoded.startsWith(`${CODEC_DOMAIN_TUPLE}\n`) || encoded.includes('"__proto__":');
}

/** Native Router owns caching; tuples it cannot distinguish use exact canonical bytes. */
export function createTransportQuery<A extends readonly unknown[], R>(
  factory: (source: (...args: A) => R, name: string) => Query<never[], unknown>,
  source: (...args: A) => R,
  name: string,
): Query<A, R> {
  // Authored managed names exclude this separator at admission. Ordinary JSON
  // cache suffixes begin with `[`, so neither side can impersonate this branch.
  if (name.includes("~karst~")) throw systemFault4724({ phase: "pre-accept" });
  const ordinary = factory(source, name);
  const typedName = (encoded: string): string => `${name}~karst~${encodeURIComponent(encoded)}`;
  const wrapped = function (this: unknown, ...args: A): R {
    const encoded = encodeTransportTuple(args);
    // Invalid values must reach the existing source argument gate, never reuse
    // a JSON cache entry that erased the invalid value.
    if (!encoded.ok) return Reflect.apply(source, this, args) as R;
    if (!requiresCanonicalQueryKey(encoded.encoded)) {
      return Reflect.apply(ordinary, this, args) as R;
    }
    const bytes = encoded.encoded;
    return factory(() => {
      const decoded = decodeTransportTuple(bytes);
      if (!decoded.ok || !Array.isArray(decoded.value))
        throw systemFault4724({ phase: "pre-accept" });
      return Reflect.apply(source, this, decoded.value) as R;
    }, typedName(bytes))() as R;
  };
  return Object.assign(wrapped, {
    key: ordinary.key,
    keyFor(...args: A): string {
      const encoded = encodeTransportTuple(args);
      return encoded.ok && requiresCanonicalQueryKey(encoded.encoded)
        ? `${typedName(encoded.encoded)}[]`
        : (Reflect.apply(ordinary.keyFor, ordinary, args) as string);
    },
  });
}

/** The pinned Router's spelling of "every query" in a revalidation selection. */
const REVALIDATE_ALL = "*";

/**
 * Which public query cache keys an action's committed `X-Revalidate` selection
 * names, by the pinned Solid Router's client rule (`readRevalidateKeys` plus
 * `matchKey`, which Router does not export). An absent selection is the
 * default: every key. A selection is split on commas; a `*` piece means every
 * key; otherwise a key is selected when it starts with a non-empty piece, so
 * `""` selects none and `orders` also selects `ordersByCustomer[...]`. A key
 * whose own text contains a comma reaches the matcher split, and so selects a
 * superset that always includes its own instance.
 *
 * Stock server collection differs only for `*` (it collects nothing); Karst
 * hosts collect what the client revalidates, so `*` selects every key here.
 */
export function revalidateSelectionMatcher(
  selection: string | undefined,
): (cacheKey: string) => boolean {
  if (selection === undefined) return () => true;
  const pieces = selection.split(",");
  if (pieces.includes(REVALIDATE_ALL)) return () => true;
  const prefixes = pieces.filter((piece) => piece.length > 0);
  return (cacheKey) => prefixes.some((prefix) => cacheKey.startsWith(prefix));
}
