import { isImmutableNfNode } from "./content-address";
import type { DeclNode } from "./decl-index";
import {
  Binary,
  DynamicImport,
  Ident,
  StrLit,
  TemplateLit,
  Try,
  VarDecl,
} from "./generated/nodes.gen";
import { collectScopeBindings, opensScope, sharedLexicalBindingsForChild } from "./lexical-scope";
import { unwrapAsExpr, type NormNode } from "./node";
import { forEachRuntimeChild } from "./schema/walk";

type AnyNode = DeclNode | NormNode;

/**
 * The compile-time string value of `n` when it is a string constant:
 * - a `StrLit`;
 * - a `Binary("+")` whose both operands are string constants (recursively);
 * - a `TemplateLit` whose every substitution is a string constant (the quasi
 *   parts are the quasis, interleaved with the resolved substitutions —
 *   `` `se${""}t` `` folds to "set").
 * `undefined` when any part is non-constant.
 */
export function staticStringValue(n: AnyNode): string | undefined {
  if (StrLit.is(n)) return StrLit.value(n) ?? "";
  if (Binary.is(n) && Binary.op(n) === "+") {
    const l = staticStringValue(Binary.left(n));
    const r = staticStringValue(Binary.right(n));
    if (l === undefined || r === undefined) return undefined;
    return l + r;
  }
  if (TemplateLit.is(n)) {
    // Quasis are the cooked parts; substitutions are expressions.
    // A well-formed template has one more quasi than substitution.
    const substitutions = TemplateLit.substitutionCount(n);
    if (TemplateLit.quasiCount(n) !== substitutions + 1) return undefined;
    let out = TemplateLit.quasi(n, 0);
    for (let i = 0; i < substitutions; i++) {
      const s = staticStringValue(TemplateLit.substitution(n, i));
      if (s === undefined) return undefined;
      out += s + TemplateLit.quasi(n, i + 1);
    }
    return out;
  }
  return undefined;
}

/**
 * The specifier an `import()` loads when its argument is a string constant: a
 * {@link staticStringValue}, or an identifier `module` binds to a `const` initialized with one
 * ({@link moduleStringConstantV1}). Undefined for any other argument, which only the running code
 * knows, and for a node that is no `import()`. Every reader of `import()` specifiers reads this, so
 * a constant argument is admitted, refused, placed and loaded exactly as the literal is. A literal
 * costs what reading it did; only `import(name)` walks the module, once per name.
 */
export function constantImportSpecifierV1(module: AnyNode, node: AnyNode): string | undefined {
  if (!DynamicImport.is(node)) return undefined;
  const specifier: AnyNode = DynamicImport.specifier(node);
  if (StrLit.is(specifier)) return StrLit.value(specifier);
  if (Ident.is(specifier)) return moduleStringConstantV1(module, Ident.name(specifier));
  return staticStringValue(specifier);
}

const MODULE_STRING_CONSTANTS = new WeakMap<object, Map<string, string | undefined>>();

/**
 * The value every `import(name)` in `module` reads, when `module` binds `name` exactly once, to a
 * `const` initialized with a {@link staticStringValue}, and every `import(name)` lies in that
 * binding's scope: no other binding can shadow it and a `const` is never reassigned. Undefined
 * otherwise; an `import(name)` outside the scope (`{ const origin = "./a" } import(origin)`) reads
 * a global. Walks the module once per name, only for an `import(name)`.
 */
export function moduleStringConstantV1(module: AnyNode, name: string): string | undefined {
  const known = MODULE_STRING_CONSTANTS.get(module);
  if (known?.has(name) === true) return known.get(name);
  let binders = 0;
  let value: string | undefined;
  let outside = false;
  const walk = (node: AnyNode, inScope: boolean): void => {
    if (binders > 1 || outside) return;
    let binds = false;
    if (
      (node === module || opensScope(node) || Try.is(node)) &&
      collectScopeBindings(node).has(name)
    ) {
      binders += 1;
      binds = true;
    }
    if (VarDecl.is(node) && VarDecl.declKind(node) === "const") {
      const target: AnyNode = VarDecl.target(node);
      const init: AnyNode | undefined = VarDecl.init(node);
      if (Ident.is(target) && Ident.name(target) === name && init !== undefined)
        value = staticStringValue(unwrapAsExpr(init as NormNode));
    } else if (!inScope && DynamicImport.is(node)) {
      const specifier: AnyNode = DynamicImport.specifier(node);
      if (Ident.is(specifier) && Ident.name(specifier) === name) outside = true;
    }
    // The scope a node opens covers only the children that see it: not a switch's discriminant,
    // nor a try block beside its catch binder.
    forEachRuntimeChild(node, (child: AnyNode, index: number) =>
      walk(
        child,
        inScope ||
          (binds &&
            (node === module || sharedLexicalBindingsForChild(node as DeclNode, index).has(name))),
      ),
    );
  };
  walk(module, false);
  const result = binders === 1 && !outside ? value : undefined;
  if (isImmutableNfNode(module)) {
    const byName = known ?? new Map<string, string | undefined>();
    byName.set(name, result);
    MODULE_STRING_CONSTANTS.set(module, byName);
  }
  return result;
}
