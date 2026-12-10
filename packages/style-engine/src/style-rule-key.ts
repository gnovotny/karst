/** Browser-safe serialization of the pinned Tailwind candidate comparator. */
export interface StyleVariantLabel {
  readonly order: number;
  readonly kind: "arbitrary" | "compound" | "range" | "value";
  readonly root?: string;
  readonly selector?: string;
  readonly variant?: StyleVariantLabel;
  readonly modifier?: string;
  readonly value?: string | null;
  readonly arbitrary?: boolean;
  readonly direction?: "asc" | "desc";
}
export type StyleRuleKey = readonly [
  variants: readonly StyleVariantLabel[],
  propertyOrder: readonly number[],
  negativePropertyCount: number,
  candidate: string,
];
export interface StyleRuleEntry {
  readonly class: string;
  readonly key: StyleRuleKey;
  readonly css: string;
}
export interface StyleSupportEntry {
  readonly id: string;
  readonly css: string;
}
export interface StyleRuleIndex {
  readonly epochId: string;
  readonly utilityInsertionIndex: number;
  readonly rules: readonly {
    readonly class: string;
    readonly key: StyleRuleKey;
    readonly cssRuleIndex: number;
  }[];
}
const lexical = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/** Tailwind 4.3.2 compare-breakpoints: units first, integer magnitude, then expressions. */
function compareRanges(a: string | null, b: string | null, direction: "asc" | "desc"): number {
  if (a === b) return 0;
  if (a === null) return direction === "asc" ? -1 : 1;
  if (b === null) return direction === "asc" ? 1 : -1;
  const unit = (value: string) =>
    value.includes("(") ? value.slice(0, value.indexOf("(")) : value.replace(/[\d.]+/g, "");
  const result =
    lexical(unit(a), unit(b)) ||
    (direction === "asc" ? parseInt(a) - parseInt(b) : parseInt(b) - parseInt(a));
  return Number.isNaN(result) ? lexical(a, b) : result;
}
export function compareStyleVariantLabels(a: StyleVariantLabel, b: StyleVariantLabel): number {
  if (a.kind === "arbitrary" && b.kind === "arbitrary") return lexical(a.selector!, b.selector!);
  if (a.kind === "arbitrary") return 1;
  if (b.kind === "arbitrary") return -1;
  const order = a.order - b.order;
  if (order !== 0) return order;
  if (a.kind === "compound" && b.kind === "compound") {
    return (
      compareStyleVariantLabels(a.variant!, b.variant!) ||
      lexical(a.modifier ?? "", b.modifier ?? "")
    );
  }
  if (a.kind === "range" && b.kind === "range")
    return compareRanges(a.value ?? null, b.value ?? null, a.direction!);
  return (
    lexical(a.root!, b.root!) ||
    (a.value === b.value && a.arbitrary === b.arbitrary
      ? 0
      : a.value == null
        ? -1
        : b.value == null
          ? 1
          : Number(a.arbitrary ?? false) - Number(b.arbitrary ?? false) ||
            lexical(a.value, b.value))
  );
}

/** Tailwind's natural candidate comparison, including its equal numeric spelling tie-break. */
function compareCandidates(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  const digit = (code: number) => code >= 48 && code <= 57;
  for (let i = 0; i < length; i += 1) {
    const ac = a.charCodeAt(i),
      bc = b.charCodeAt(i);
    if (digit(ac) && digit(bc)) {
      let ae = i + 1,
        be = i + 1;
      while (digit(a.charCodeAt(ae))) ae += 1;
      while (digit(b.charCodeAt(be))) be += 1;
      const an = a.slice(i, ae),
        bn = b.slice(i, be);
      const compared = Number(an) - Number(bn) || lexical(an, bn);
      if (compared !== 0) return compared;
      continue;
    }
    if (ac !== bc) return ac - bc;
  }
  return a.length - b.length;
}
export function compareStyleRuleKeys(a: StyleRuleKey, b: StyleRuleKey): number {
  // Descending distinct variant labels compare like Tailwind's bigint bitset, without dense ranks.
  for (let i = 0; i < Math.min(a[0].length, b[0].length); i += 1) {
    const compared = compareStyleVariantLabels(a[0][i]!, b[0][i]!);
    if (compared !== 0) return compared;
  }
  const variants = a[0].length - b[0].length;
  if (variants !== 0) return variants;
  let i = 0;
  while (i < a[1].length && i < b[1].length && a[1][i] === b[1][i]) i += 1;
  return (
    (a[1][i] ?? Infinity) - (b[1][i] ?? Infinity) || a[2] - b[2] || compareCandidates(a[3], b[3])
  );
}
