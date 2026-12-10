import postcss, { type AtRule, type Container } from "postcss";
import type { ColdStyleDiagnostic } from "./cold-style-provider.js";
import { compareStyleRuleKeys, type StyleRuleKey } from "./style-rule-key.js";
function warning(reasons: readonly string[]): readonly ColdStyleDiagnostic[] {
  return reasons.length === 0
    ? []
    : [
        Object.freeze({
          code: "KST_PREBUILT_CATALOG_CSS_STALE",
          fault: "user",
          message: "Prebuilt catalog CSS cannot follow these project customizations",
          repair: Object.freeze({
            id: "set-catalog-css-compiled",
            params: Object.freeze({ reasons: Object.freeze([...reasons].sort()) }),
          }),
        }),
      ];
}
/**
 * Inspect the frozen physical catalog order once against this epoch's comparator labels.
 * `utilityOrder` is the contract's generated owner order of the catalog stylesheet's rules.
 */
export function catalogRuleOrderWarnings(
  utilityOrder: readonly string[],
  keys: ReadonlyMap<string, StyleRuleKey>,
): readonly ColdStyleDiagnostic[] {
  let prior: StyleRuleKey | undefined;
  let inversion = false;
  for (const name of utilityOrder) {
    const key = keys.get(name);
    if (key === undefined)
      throw new Error("KST_STYLE_COMPILER_PIN_MISMATCH: generated rule owner is unavailable");
    if (prior !== undefined && compareStyleRuleKeys(prior, key) > 0) inversion = true;
    prior = key;
  }
  return warning(inversion ? ["catalog-rule-order"] : []);
}
/**
 * Tailwind 4.3.2 defines a variant with root `@custom-variant`, or with a root `@variant` that has
 * no body or whose body contains `@slot`. Any other `@variant` applies a variant and is not a definition.
 */
function variantDefinitionName(rule: AtRule): string | undefined {
  if (rule.parent?.type !== "root") return undefined;
  if (rule.name === "variant") {
    let slot = false;
    rule.walkAtRules("slot", () => {
      slot = true;
      return false;
    });
    if (rule.nodes !== undefined && rule.nodes.length !== 0 && !slot) return undefined;
  } else if (rule.name !== "custom-variant") return undefined;
  return rule.params.trim().split(/\s/u, 1)[0]!;
}
function variantDefinitionNames(root: Container): string[] {
  const out: string[] = [];
  root.walkAtRules((rule) => {
    const name = variantDefinitionName(rule);
    if (name !== undefined) out.push(name);
  });
  return out;
}
/** Split on top-level `sep` (outside brackets and parentheses). */
function splitTopLevel(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "[" || char === "(") depth += 1;
    else if ((char === "]" || char === ")") && depth > 0) depth -= 1;
    else if (char === sep && depth === 0) {
      out.push(text.slice(start, index));
      start = index + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}
/** Every dash-boundary prefix and suffix of `name`, including `name`. */
function dashAffixes(name: string): string[] {
  const parts = name.split("-");
  const out: string[] = [];
  for (let index = 1; index <= parts.length; index += 1) {
    out.push(parts.slice(0, index).join("-"), parts.slice(parts.length - index).join("-"));
  }
  return out;
}
interface CatalogCandidateShape {
  /** Utility parts without variants or important markers; a leading `-` stays part of the root. */
  readonly bases: readonly string[];
  /** Names a variant definition must have to change how a catalog variant segment parses. */
  readonly variantNames: ReadonlySet<string>;
}
const shapes = new WeakMap<readonly string[], CatalogCandidateShape>();
/**
 * Tailwind 4.3.2 resolves a utility through every registered dash-boundary prefix of its base
 * (`findRoots`), and a variant segment through its exact static name, a functional root prefix, or
 * a compound root followed by a nested variant. A static variant definition therefore reaches a
 * segment only through one of its dash-boundary affixes; arbitrary `[...]` segments use none.
 */
function catalogShape(candidates: readonly string[]): CatalogCandidateShape {
  let shape = shapes.get(candidates);
  if (shape !== undefined) return shape;
  const bases: string[] = [];
  const variantNames = new Set<string>();
  for (const name of candidates) {
    const segments = splitTopLevel(name, ":");
    bases.push(segments.at(-1)!.replace(/^!|!$/gu, ""));
    for (const segment of segments.slice(0, -1)) {
      if (segment.startsWith("[")) continue;
      for (const affix of dashAffixes(splitTopLevel(segment, "/")[0]!)) variantNames.add(affix);
    }
  }
  shape = Object.freeze({ bases: Object.freeze(bases), variantNames });
  shapes.set(candidates, shape);
  return shape;
}
/**
 * Report project CSS the prebuilt catalog stylesheet cannot follow: breakpoint or container theme
 * keys, a variant definition whose name a catalog class can resolve through, or an `@utility` whose
 * root a catalog class resolves through. Callers pass project CSS only: the catalog theme file
 * (recognized by its pinned graph identity) is the catalog's own generation input.
 */
export function catalogCustomizationWarnings(
  css: readonly string[],
  catalogCandidates: readonly string[],
): readonly ColdStyleDiagnostic[] {
  const reasons = new Set<string>();
  const shape = catalogShape(catalogCandidates);
  for (const source of css) {
    const root = postcss.parse(source);
    root.walkAtRules("theme", (theme) => {
      theme.walkDecls((decl) => {
        if (/^--(?:breakpoint|container)(?:-|$)/u.test(decl.prop)) reasons.add("range-theme");
      });
    });
    for (const name of variantDefinitionNames(root)) {
      if (shape.variantNames.has(name)) reasons.add("custom-variant");
    }
    root.walkAtRules("utility", (rule) => {
      const utilityRoot = rule.params.trim().replace(/-\*$/u, "");
      if (shape.bases.some((base) => base === utilityRoot || base.startsWith(`${utilityRoot}-`)))
        reasons.add("catalog-utility");
    });
  }
  return warning([...reasons]);
}
