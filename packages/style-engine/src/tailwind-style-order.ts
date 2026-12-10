/** Adapter to pinned Tailwind internals. No Tailwind object or type escapes this module. */
import { __unstable__loadDesignSystem } from "tailwindcss";
import {
  compareStyleRuleKeys,
  compareStyleVariantLabels,
  type StyleRuleKey,
  type StyleVariantLabel,
} from "./style-rule-key.js";
type TailwindDesignSystem = Awaited<ReturnType<typeof __unstable__loadDesignSystem>>;
type Variant = NonNullable<ReturnType<TailwindDesignSystem["parseVariant"]>>;

declare const LOADED: unique symbol;
/** The theme members Karst reads; options are Tailwind's `ThemeOptions` bit flags. */
interface StyleDesignTheme {
  get(keys: `--${string}`[]): string | null;
  add(key: string, value: string, options?: number): void;
  entries(): Iterable<[string, { readonly value: string; readonly options: number }]>;
  prefixKey(key: string): string;
  getKeyframes(): readonly unknown[];
}
/**
 * A pinned Tailwind design system from `loadStyleDesignSystem`. It names only the members Karst
 * reads outside this adapter, so no Tailwind type reaches a declaration.
 */
export interface StyleDesignSystem {
  readonly [LOADED]: true;
  candidatesToCss(classes: string[]): (string | null)[];
  readonly theme: StyleDesignTheme;
}
/** Frozen stylesheet loading only: there is no module loader, so `@plugin`/`@config` cannot load code. */
export interface StyleDesignSystemOptions {
  readonly base: string;
  loadStylesheet(
    id: string,
    base: string,
  ): Promise<{ path: string; base: string; content: string }>;
}
export async function loadStyleDesignSystem(
  css: string,
  options: StyleDesignSystemOptions,
): Promise<StyleDesignSystem> {
  const view: Omit<StyleDesignSystem, typeof LOADED> = await __unstable__loadDesignSystem(
    css,
    options,
  );
  return view as StyleDesignSystem;
}
/** Sound: a `StyleDesignSystem` exists only as the object `loadStyleDesignSystem` loaded. */
const tailwind = (ds: StyleDesignSystem) => ds as unknown as TailwindDesignSystem;

function variantLabel(ds: TailwindDesignSystem, variant: Variant): StyleVariantLabel {
  if (variant.kind === "arbitrary")
    return Object.freeze({ order: -1, kind: "arbitrary", selector: variant.selector });
  const order = ds.variants.get(variant.root)!.order;
  if (variant.kind === "compound")
    return Object.freeze({
      order,
      kind: "compound",
      root: variant.root,
      variant: variantLabel(ds, variant.variant),
      ...(variant.modifier === null ? {} : { modifier: variant.modifier.value }),
    });
  if (ds.variants.compareFns.has(order)) {
    // The CSS-first surface admits only Tailwind's four range comparator groups. @config/@plugin refuse.
    const container = variant.root.startsWith("@");
    const namespace = container ? "--container" : "--breakpoint";
    let value =
      variant.kind === "static"
        ? ds.theme.resolveValue(variant.root, [namespace])
        : variant.value === null
          ? null
          : variant.value.kind === "arbitrary"
            ? variant.value.value
            : ds.theme.resolveValue(variant.value.value, [namespace]);
    if (
      value?.includes("var(") ||
      (!container && variant.kind === "functional" && variant.modifier)
    )
      value = null;
    return Object.freeze({
      order,
      kind: "range",
      root: variant.root,
      value: value ?? null,
      direction: variant.root === "max" || variant.root === "@max" ? "desc" : "asc",
    });
  }
  return Object.freeze({
    order,
    kind: "value",
    root: variant.root,
    value: variant.kind === "static" ? null : (variant.value?.value ?? null),
    arbitrary: variant.kind !== "static" && variant.value?.kind === "arbitrary",
  });
}
export function styleRuleKeys(
  system: StyleDesignSystem,
  candidates: readonly string[],
): ReadonlyMap<string, StyleRuleKey> {
  const ds = tailwind(system);
  const result = new Map<string, StyleRuleKey>();
  for (const raw of candidates) {
    for (const candidate of ds.parseCandidate(raw)) {
      const labels = candidate.variants
        .map((variant) => variantLabel(ds, variant))
        .sort((a, b) => -compareStyleVariantLabels(a, b));
      const distinct = labels.filter(
        (label, i) => i === 0 || compareStyleVariantLabels(labels[i - 1]!, label) !== 0,
      );
      for (const node of ds.compileAstNodes(candidate)) {
        const key: StyleRuleKey = Object.freeze([
          Object.freeze(distinct),
          Object.freeze([...node.propertySort.order]),
          -node.propertySort.count,
          raw,
        ]);
        const existing = result.get(raw);
        if (existing === undefined || compareStyleRuleKeys(key, existing) < 0) result.set(raw, key);
      }
    }
  }
  return result;
}
