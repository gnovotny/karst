/**
 * Closed type language for template slots.
 *
 * Facts come from the accepted collection schema and from hole types spelled out in this
 * language. Any other type is `opaque`: its slot is checked by the checker, never by the grammar
 * checker. The language is deliberately small so the grammar checker and its differential
 * against the checker stay finite.
 */
import type { NodeLike } from "./schema/node-family";

export type TypeFact =
  | { readonly kind: "string" }
  | { readonly kind: "number" }
  | { readonly kind: "boolean" }
  | { readonly kind: "date" }
  /** Non-empty, duplicate-free union of string or number literals, e.g. `"active" | "archived"`. */
  | { readonly kind: "literal-union"; readonly values: readonly (string | number)[] }
  /** `T | null`. */
  | { readonly kind: "nullable"; readonly inner: TypeFact }
  /** An optional member or parameter: `T | undefined`. */
  | { readonly kind: "optional"; readonly inner: TypeFact }
  /** Object with exactly these members; nested objects are allowed. */
  | { readonly kind: "object"; readonly members: Readonly<Record<string, TypeFact>> }
  /**
   * A type outside the language, kept as printed text for the checker and diagnostics. `type` is the type
   * node a template annotation's fact was read from (template fill declares props with it); a fact
   * built from schema facts has none.
   */
  | { readonly kind: "opaque"; readonly text: string; readonly type?: NodeLike };

/** A name visible at a slot, with its fact. */
export interface ScopeBindingFact {
  readonly name: string;
  readonly type: TypeFact;
}

/**
 * An expression slot's required shape. A fill is an arrow function whose parameters match
 * `params` by position and whose body has type `result`; with no params the fill is a bare
 * expression of type `result`.
 */
export interface ExpressionSlotFact {
  readonly params: readonly ScopeBindingFact[];
  readonly result: TypeFact;
}

/** True when the fact, or anything nested in it, is opaque. Such a slot is checker-only. */
export function typeFactIsOpaque(fact: TypeFact): boolean {
  switch (fact.kind) {
    case "opaque":
      return true;
    case "nullable":
    case "optional":
      return typeFactIsOpaque(fact.inner);
    case "object":
      return Object.values(fact.members).some(typeFactIsOpaque);
    default:
      return false;
  }
}
