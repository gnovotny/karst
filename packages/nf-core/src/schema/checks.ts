/**
 * Checks over the kind schema itself: the encoding rules per kind
 * (docs/specs/nf-ir.md#node-model), and the whole-schema check.
 */
import type { NormKind } from "../kinds";
import { isBindingNameAtom, isIdentAtom, isParamNameAtom, isTypeBinderAtom } from "./atom-grammar";
import { KIND_SCHEMA, type AtomGrammar } from "./kind-schema";

const KIND_NAMES = Object.keys(KIND_SCHEMA) as NormKind[];

const NAMED_GRAMMARS: Readonly<Record<string, (atom: string) => boolean>> = {
  any: () => true,
  nonEmpty: (atom) => atom.length > 0,
  ident: isIdentAtom,
  bindingName: isBindingNameAtom,
  typeBinder: isTypeBinderAtom,
  paramName: isParamNameAtom,
};

/** Does `grammar` admit `atom`? */
export function grammarAccepts(grammar: AtomGrammar, atom: string): boolean {
  if (typeof grammar === "string") return NAMED_GRAMMARS[grammar]!(atom);
  if (Array.isArray(grammar))
    return (grammar as readonly AtomGrammar[]).some((g) => grammarAccepts(g, atom));
  return (grammar as { readonly oneOf: readonly string[] }).oneOf.includes(atom);
}

/** Encoding-rule violations of a declaration's child fields: at most one list, and it is last. */
export function d1ChildViolations(kind: NormKind): readonly string[] {
  const fields = KIND_SCHEMA[kind].childFields;
  const out: string[] = [];
  const lists = fields.filter((f) => f.card === "list");
  if (lists.length > 1) out.push("more than one unwrapped list");
  if (lists.length === 1 && fields.at(-1)!.card !== "list") out.push("list is not last");
  return out;
}

/**
 * Encoding-rule violations of a declaration's atom fields: an atom list is last; an optional
 * atom is a flag that its successor cannot read, a single group, or a free-form atom in last
 * position.
 */
export function d1AtomViolations(kind: NormKind): readonly string[] {
  const fields = KIND_SCHEMA[kind].atomFields;
  const out: string[] = [];
  fields.forEach((f, i) => {
    if (f.card === "list" && i !== fields.length - 1) out.push(`atom list ${f.name} is not last`);
    if (f.card !== "optional" || f.tuple !== undefined) return;
    const literal =
      typeof f.grammar === "object" && !Array.isArray(f.grammar) && "oneOf" in f.grammar;
    const next = fields[i + 1];
    if (!literal) {
      if (next !== undefined) out.push(`free-form optional atom ${f.name} is not last`);
      return;
    }
    if (next === undefined) return;
    const reads = next.tuple !== undefined ? next.tuple[0]!.grammar : next.grammar!;
    const values = (f.grammar as { readonly oneOf: readonly string[] }).oneOf;
    if (values.some((value) => grammarAccepts(reads, value)))
      out.push(`optional flag ${f.name} is readable by ${next.name}`);
  });
  return out;
}

/** Encoding-rule violations of a declaration. */
export const d1Violations = (kind: NormKind): readonly string[] => [
  ...d1ChildViolations(kind),
  ...d1AtomViolations(kind),
];

/** The whole-schema check: every kind satisfies the encoding rules. Empty for a valid schema. */
export function s03ExitViolations(): readonly string[] {
  return KIND_NAMES.flatMap((kind) => d1Violations(kind).map((v) => `${kind}: ${v}`));
}
