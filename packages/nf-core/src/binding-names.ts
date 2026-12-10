/**
 * Binding-target name extraction. One walk, every consumer.
 *
 * Kind dispatch is by name so the ObjectPattern / PatternProp / RestElement
 * share this function the day they land. An unknown kind is a programming error
 * and must not silently look unbound.
 */

import type { NormKind } from "./generated/kinds.gen";
import {
  ArrayPattern,
  AssignArrayPattern,
  AssignDefault,
  AssignObjectPattern,
  AssignPatternProp,
  AssignRest,
  ComputedPatternProp,
  Ident,
  Missing,
  ObjectPattern,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  RestElement,
} from "./generated/nodes.gen";

/** Structural node — NormNode, ProtoNode, and DeclNode all satisfy this. */
export interface BindingNameNode {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly BindingNameNode[];
}

/**
 * Total form for hostile structural input. `undefined` means the node is not a
 * binding-target kind; callers that are still validating may defer to their
 * coded structural refusal instead of leaking an internal exception.
 */
export function bindingNamesOrUndefined(target: BindingNameNode): readonly string[] | undefined {
  // An object-pattern property (`PatternProp`, or `ComputedPatternProp` in a signature) and an
  // array-pattern default (`PatternDefault`) bind their target.
  if (PatternProp.is(target) || PatternDefault.is(target) || ComputedPatternProp.is(target)) {
    const bound: BindingNameNode | undefined = PatternProp.is(target)
      ? PatternProp.target(target)
      : PatternDefault.is(target)
        ? PatternDefault.target(target)
        : ComputedPatternProp.target(target);
    return bound === undefined ? [] : bindingNamesOrUndefined(bound);
  }
  if (Ident.is(target)) {
    const name: string | undefined = Ident.name(target);
    return name === undefined ? [] : [name];
  }
  if (Missing.is(target)) return [];
  if (ArrayPattern.is(target) || ObjectPattern.is(target) || RestElement.is(target)) {
    const items: readonly (BindingNameNode | undefined)[] = ArrayPattern.is(target)
      ? ArrayPattern.elements(target)
      : ObjectPattern.is(target)
        ? ObjectPattern.properties(target)
        : [RestElement.target(target)];
    const names: string[] = [];
    for (const child of items) {
      if (child === undefined) continue;
      const childNames = bindingNamesOrUndefined(child);
      if (childNames === undefined) return undefined;
      names.push(...childNames);
    }
    return names;
  }
  return undefined;
}

/**
 * Names a binding target introduces, in source order. `Ident` contributes its
 * atom; `Missing` (a hole) contributes nothing; composite pattern kinds recurse
 * into their children.
 */
export function bindingNames(target: BindingNameNode): readonly string[] {
  const names = bindingNamesOrUndefined(target);
  if (names !== undefined) return names;
  throw new Error(`bindingNames: unknown binding-target kind ${target.kind}`);
}

/**
 * TypeScript's `this` parameter (`function f(this: HTMLElement)`): a `Param` named `this`, first
 * in its `ParamList`. It annotates the receiver's type, binds no name and takes no argument.
 */
export const isThisParam = (param: BindingNameNode): boolean =>
  Param.is(param) && Param.name(param) === "this";

/**
 * The parameters a call's arguments bind, in order: a `ParamList`'s parameters without its `this`
 * parameter. Argument positions, arity and binding read these; print and types read them all.
 */
export function callParams<N extends BindingNameNode & { readonly kind: "ParamList" }>(
  paramList: N,
): ReturnType<typeof ParamList.params<N>> {
  const params = ParamList.params(paramList);
  return params.length > 0 && isThisParam(params[0]!) ? params.slice(1) : params;
}

/**
 * Names a ParamList binds, in source order: a named `Param`'s name, or the names
 * of a `PatternParam`'s pattern or rest target. A `this` parameter binds none.
 */
export function paramListBindingNames(paramList: BindingNameNode | undefined): readonly string[] {
  if (paramList === undefined || !ParamList.is(paramList)) return [];
  return callParams(paramList).flatMap((param) => {
    if (Param.is(param)) return [Param.name(param)];
    if (PatternParam.is(param)) {
      const target: BindingNameNode | undefined = PatternParam.pattern(param);
      return target === undefined ? [] : bindingNames(target);
    }
    throw new Error(
      `paramListBindingNames: unknown parameter form ${(param as { readonly kind: string }).kind}`,
    );
  });
}

/**
 * Walk an assignment target in JavaScript's evaluation order: `write` each reference it writes (the
 * target itself, `Ident`, `Member`, `Index` or `PropRead`, or each leaf of a destructuring pattern
 * such as `[a, o.b = 1] = …`), and `fallback` each pattern default. A leaf reference precedes its
 * default (`o.b` before `1`); a nested pattern's leaves follow it (`[[o.b] = d] = …` visits `d`
 * first). A pattern's leaves are writes, never binders.
 */
export function walkAssignmentTarget<N extends BindingNameNode>(
  target: N,
  write: (node: N) => void,
  fallback: (node: N) => void,
): void {
  if (AssignArrayPattern.is(target) || AssignObjectPattern.is(target)) {
    for (const child of assignPatternItems(target)) walkAssignmentTarget(child, write, fallback);
  } else if (AssignPatternProp.is(target)) {
    walkLeafWithDefault(
      AssignPatternProp.target(target) as N,
      AssignPatternProp.default(target) as N | undefined,
      write,
      fallback,
    );
  } else if (AssignDefault.is(target)) {
    walkLeafWithDefault(
      AssignDefault.target(target) as N,
      AssignDefault.default(target) as N,
      write,
      fallback,
    );
  } else if (AssignRest.is(target)) {
    walkAssignmentTarget(AssignRest.target(target) as N, write, fallback);
  } else if (!Missing.is(target)) {
    write(target);
  }
}

/**
 * A pattern property's or default's leaf, then its default; a nested pattern's leaves follow it.
 */
function walkLeafWithDefault<N extends BindingNameNode>(
  leaf: N,
  def: N | undefined,
  write: (node: N) => void,
  fallback: (node: N) => void,
): void {
  const nested = isAssignPattern(leaf);
  if (!nested) walkAssignmentTarget(leaf, write, fallback);
  if (def !== undefined && !Missing.is(def)) fallback(def);
  if (nested) walkAssignmentTarget(leaf, write, fallback);
}

/**
 * A destructuring assignment pattern's items, in order: an array pattern's elements or an object
 * pattern's properties; any other node has none.
 */
export function assignPatternItems<N extends BindingNameNode>(pattern: N): readonly N[] {
  if (AssignArrayPattern.is(pattern)) return AssignArrayPattern.elements(pattern) as readonly N[];
  if (AssignObjectPattern.is(pattern))
    return AssignObjectPattern.properties(pattern) as readonly N[];
  return [];
}

/** The references an assignment target writes, in order ({@link walkAssignmentTarget}). */
export function assignmentWrites<N extends BindingNameNode>(target: N): N[] {
  const out: N[] = [];
  walkAssignmentTarget(
    target,
    (node) => out.push(node),
    () => {},
  );
  return out;
}

/** The default expressions of a destructuring assignment pattern, in order. */
export function assignPatternDefaults<N extends BindingNameNode>(target: N): N[] {
  const out: N[] = [];
  walkAssignmentTarget(
    target,
    () => {},
    (node) => out.push(node),
  );
  return out;
}

/** Whether `target` is a destructuring assignment pattern. */
export const isAssignPattern = (target: BindingNameNode): boolean =>
  AssignArrayPattern.is(target) || AssignObjectPattern.is(target);

/**
 * Whether child `slot` of `parent` is a reference an assignment writes: an assignment's or update's
 * target, an array assignment pattern's element, or a pattern property's, default's or rest's target.
 */
export function isAssignmentWriteSlot(parent: BindingNameNode, slot: number | undefined): boolean {
  switch (parent.kind) {
    case "AssignArrayPattern":
      return true;
    case "Assign":
    case "Update":
    case "AssignPatternProp":
    case "AssignDefault":
    case "AssignRest":
      return slot === 0;
    default:
      return false;
  }
}
