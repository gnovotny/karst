/**
 * Generic final-expression callable effect analysis.
 * Neutral: no client-runtime types. A module whose final expression is an inline
 * Arrow or a top-level named Arrow/FuncDecl is analyzed under injected ambient
 * binding effects. Composition helpers (`unionSignatures`) are pure on
 * {@link Signature} values.
 */

import type { NormNode } from "@karst/nf-core";

import { analyzeCallableEntry } from "./analyze";
import type { EffectEdge, ForeignImport, GrantDecl, Signature, Tier } from "./model";
import { renderEffect, strongestTier } from "./model";

/**
 * Declared ambient effect for a free binding name (tier defaults to exact).
 * Public contract — keep fields exact; analyzer uses a structural twin to avoid cycles.
 */
export interface CallableBindingEffect {
  readonly kind: "reads" | "writes" | "calls";
  readonly subject: string;
  readonly tier?: Tier;
}

export interface AnalyzeCallableOptions {
  readonly name: string;
  readonly bindings: Readonly<Record<string, CallableBindingEffect>>;
  /** The owning file's directly imported package bindings. */
  readonly foreignImports?: readonly ForeignImport[];
  /** The execution context's grants, charged wherever a foreign import is reached. */
  readonly grants?: readonly GrantDecl[];
}

/**
 * Analyze a final-expression callable module under `options.name`.
 *
 * @throws {EffectsRejectError} KST_UNSUPPORTED_SOURCE_FORM when the final expression is not an
 *   inline Arrow or Ident naming a top-level Arrow/FuncDecl.
 * @throws {EffectsRejectError} KST_AMBIENT_AUTHORITY_FORBIDDEN when a free undeclared Ident is called
 *   (never silently plain).
 */
export function analyzeCallableModule(root: NormNode, options: AnalyzeCallableOptions): Signature {
  return analyzeCallableEntry(root, {
    name: options.name,
    bindings: options.bindings,
    ...(options.foreignImports === undefined ? {} : { foreignImports: options.foreignImports }),
    ...(options.grants === undefined ? {} : { grants: options.grants }),
  });
}

/**
 * Union multiple signatures under a supplied name.
 *
 * - Edges dedupe by `(kind, subject)`; strongest tier wins.
 * - Output ordering is deterministic; inputs are not mutated.
 */
export function unionSignatures(name: string, signatures: readonly Signature[]): Signature {
  const simple = new Map<string, Tier>(); // kind|subject → tier

  for (const sig of signatures) {
    for (const e of sig.effects) {
      const key = `${e.kind}|${e.subject}`;
      const prev = simple.get(key);
      simple.set(key, prev ? strongestTier(prev, e.tier) : e.tier);
    }
  }

  const effects: EffectEdge[] = [];
  for (const [key, tier] of simple) {
    const sep = key.indexOf("|");
    effects.push({
      kind: key.slice(0, sep) as EffectEdge["kind"],
      subject: key.slice(sep + 1),
      tier,
    });
  }

  effects.sort((a, b) => {
    const ra = renderEffect(a);
    const rb = renderEffect(b);
    return ra < rb ? -1 : ra > rb ? 1 : 0;
  });

  return { name, effects };
}
