import {
  childAt,
  childCount,
  elementAttributeFacts,
  isRuntimeChild,
  type GenerationTier,
  type NormNode,
  type PatchOrigin,
} from "@karst/nf-core";
import {
  ArrayLit,
  Binary,
  BoolLit,
  Call,
  ComputedMethodProp,
  ComputedProp,
  Cond,
  Ident,
  Logical,
  MethodProp,
  NumLit,
  ObjectLit,
  Prop,
  StrLit,
  TemplateLit,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";

import type { CandidateSite } from "./class-candidates";
import { degradeDynamicClass, type StyleDiagnostic } from "./class-degrade";
import type { NormFile } from "./project";

export type NodeOccurrencePath = string;

/** Durable accepted-source attribution supplied by the admission owner. */
export interface CandidateProvenance {
  readonly origin: PatchOrigin;
  readonly generationTier: GenerationTier;
}

/** Partial-credit KST_CLASS_STRING_NOT_STATIC attached only when a class value has an unknown tail. */
export interface DynamicClassDegradation {
  readonly path: string;
  readonly modulePath: string;
  readonly nodeId: string;
  readonly occurrencePath: NodeOccurrencePath;
  readonly attribute: "className" | "class";
  readonly origin: PatchOrigin;
  readonly generationTier: GenerationTier;
  readonly diagnostic: StyleDiagnostic;
}

export interface CandidateHarvest {
  readonly sites: readonly CandidateSite[];
  readonly degradations: readonly DynamicClassDegradation[];
}

type SymbolicPart = string | null;

interface SymbolicStrings {
  readonly values: readonly (readonly SymbolicPart[])[];
  readonly complete: boolean;
}

function appendSymbolic(
  left: readonly SymbolicPart[],
  right: readonly SymbolicPart[],
): SymbolicPart[] {
  const output = [...left];
  for (const part of right) {
    const previous = output[output.length - 1];
    if (typeof previous === "string" && typeof part === "string") {
      output[output.length - 1] = previous + part;
    } else if (previous !== null || part !== null) {
      output.push(part);
    }
  }
  return output;
}

/**
 * The callee name of the class helper the harvest reads through: `cn`, which authored code
 * imports from `karst/catalog`. Matching is by name, so a local `cn` is read the same way.
 */
const CLASS_HELPER_NAME = "cn";

/** A class helper call; a CollectionDecl never is one (`Call.is` excludes it). */
function isClassHelperCall(node: NormNode): node is SplitNodeOf<"Call"> {
  if (!Call.is(node)) return false;
  const callee = Call.callee(node);
  return Ident.is(callee) && Ident.name(callee) === CLASS_HELPER_NAME;
}

interface ClassHelperAlgebra<Result> {
  readonly literal: (value: string, path: readonly number[]) => Result;
  readonly computedKey: (key: NormNode, path: readonly number[]) => Result;
  readonly expression: (node: NormNode, path: readonly number[]) => Result;
  readonly unknown: (path: readonly number[]) => Result;
  readonly sequence: (values: readonly Result[]) => Result;
}

/**
 * One shared runtime-helper shape walk, interpreted for sites or symbolic strings. Paths are
 * child-index paths; `ArrayLit` elements and `ObjectLit` properties start at child 0, so a list
 * index is its child index.
 */
function foldClassHelperArgument<Result>(
  node: NormNode,
  path: readonly number[],
  algebra: ClassHelperAlgebra<Result>,
): Result {
  if (StrLit.is(node)) return algebra.literal(StrLit.value(node) ?? "", path);
  if (ArrayLit.is(node)) {
    return algebra.sequence(
      ArrayLit.elements(node).map((child, index) =>
        foldClassHelperArgument(child, [...path, index], algebra),
      ),
    );
  }
  if (ObjectLit.is(node)) {
    const values: Result[] = [];
    for (let index = 0; index < ObjectLit.propertyCount(node); index++) {
      const property = ObjectLit.property(node, index);
      // A method value is a function, so a method's key is always enabled.
      if (MethodProp.is(property)) {
        if (canBeTruthy(MethodProp.method(property))) {
          values.push(algebra.literal(MethodProp.key(property) ?? "", [...path, index]));
        }
        continue;
      }
      if (Prop.is(property)) {
        if (canBeTruthy(Prop.value(property))) {
          values.push(algebra.literal(Prop.key(property) ?? "", [...path, index]));
        }
        continue;
      }
      if (ComputedMethodProp.is(property) && canBeTruthy(ComputedMethodProp.method(property))) {
        values.push(
          algebra.computedKey(ComputedMethodProp.key(property), [
            ...path,
            index,
            ComputedMethodProp.slots.key,
          ]),
        );
      } else if (ComputedProp.is(property) && canBeTruthy(ComputedProp.value(property))) {
        values.push(
          algebra.computedKey(ComputedProp.key(property), [...path, index, ComputedProp.slots.key]),
        );
      }
    }
    return algebra.sequence(values);
  }
  if (isClassHelperCall(node)) return foldClassHelperCall(node, path, algebra);
  return algebra.expression(node, path);
}

function foldClassHelperCall<Result>(
  call: SplitNodeOf<"Call">,
  path: readonly number[],
  algebra: ClassHelperAlgebra<Result>,
): Result {
  const values: Result[] = [];
  Call.args(call).forEach((argument, offset) => {
    values.push(foldClassHelperArgument(argument, [...path, Call.argSlot(call, offset)], algebra));
  });
  return algebra.sequence(values);
}

function joinHelperParts(
  left: readonly SymbolicPart[],
  right: readonly SymbolicPart[],
): SymbolicPart[] {
  if (left.length === 1 && left[0] === "") return [...right];
  if (right.length === 1 && right[0] === "") return [...left];
  return appendSymbolic(appendSymbolic(left, [" "]), right);
}

function sequenceHelperStrings(values: readonly SymbolicStrings[]): SymbolicStrings {
  let alternatives: SymbolicPart[][] = [[""]];
  let complete = true;
  for (const value of values) {
    complete &&= value.complete;
    const next: SymbolicPart[][] = [];
    for (const prefix of alternatives) {
      for (const suffix of value.values) next.push(joinHelperParts(prefix, suffix));
    }
    alternatives = next;
  }
  return { values: alternatives, complete };
}

function symbolicClassHelper(call: SplitNodeOf<"Call">): SymbolicStrings {
  return foldClassHelperCall(call, [], {
    literal: (value) => ({ values: [[value]], complete: true }),
    computedKey: (key) => symbolicStrings(key),
    expression: (node) => {
      if (
        (Binary.is(node) && Binary.op(node) !== "+") ||
        node.kind === "BoolLit" ||
        node.kind === "NullLit" ||
        node.kind === "NumLit"
      ) {
        return { values: [[""]], complete: true };
      }
      return symbolicStrings(node);
    },
    unknown: () => ({ values: [[null]], complete: false }),
    sequence: sequenceHelperStrings,
  });
}

function symbolicStrings(node: NormNode): SymbolicStrings {
  if (StrLit.is(node)) {
    return { values: [[StrLit.value(node) ?? ""]], complete: true };
  }
  if (Cond.is(node)) {
    const left = symbolicStrings(Cond.consequent(node));
    const right = symbolicStrings(Cond.alternate(node));
    return {
      values: [...left.values, ...right.values],
      complete: left.complete && right.complete,
    };
  }
  if (Logical.is(node)) {
    const operator = Logical.op(node);
    const left = Logical.left(node);
    const right = Logical.right(node);
    if (operator === "&&") return symbolicStrings(right);
    if (operator === "||" || operator === "??") {
      const leftStrings = symbolicStrings(left);
      const rightStrings = symbolicStrings(right);
      return {
        values: [...leftStrings.values, ...rightStrings.values],
        complete: leftStrings.complete && rightStrings.complete,
      };
    }
    return { values: [[null]], complete: false };
  }
  if (Binary.is(node) && Binary.op(node) === "+") {
    const leftStrings = symbolicStrings(Binary.left(node));
    const rightStrings = symbolicStrings(Binary.right(node));
    const values: SymbolicPart[][] = [];
    for (const a of leftStrings.values) {
      for (const b of rightStrings.values) values.push(appendSymbolic(a, b));
    }
    return { values, complete: leftStrings.complete && rightStrings.complete };
  }
  if (TemplateLit.is(node)) {
    let values: SymbolicPart[][] = [[TemplateLit.quasi(node, 0) ?? ""]];
    let complete = true;
    for (let index = 0; index < TemplateLit.substitutionCount(node); index++) {
      const expression = symbolicStrings(TemplateLit.substitution(node, index));
      complete &&= expression.complete;
      const quasi = TemplateLit.quasi(node, index + 1) ?? "";
      const next: SymbolicPart[][] = [];
      for (const prefix of values) {
        for (const value of expression.values) {
          next.push(appendSymbolic(appendSymbolic(prefix, value), [quasi]));
        }
      }
      values = next;
    }
    return { values, complete };
  }
  if (isClassHelperCall(node)) return symbolicClassHelper(node);
  return { values: [[null]], complete: false };
}

function canBeTruthy(node: NormNode | undefined): boolean {
  if (node === undefined || node.kind === "Missing" || node.kind === "NullLit") return false;
  if (BoolLit.is(node)) return BoolLit.value(node) === "true";
  if (StrLit.is(node)) return (StrLit.value(node) ?? "") !== "";
  if (NumLit.is(node)) {
    const value = Number(NumLit.value(node));
    return value !== 0 && !Number.isNaN(value);
  }
  return true;
}

function classTokens(value: string): string[] {
  return value.split(/\s+/u).filter((token) => token.length > 0);
}

/** Keep only tokens whose edges are delimited from adjacent unknown residue. */
function completeTokens(parts: readonly SymbolicPart[]): string[] {
  const output: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part === null || part === "") continue;
    const tokens = classTokens(part);
    if (tokens.length === 0) continue;
    const precededByUnknown = parts[index - 1] === null;
    const followedByUnknown = parts[index + 1] === null;
    const first = precededByUnknown && !/^\s/u.test(part) ? 1 : 0;
    const last = followedByUnknown && !/\s$/u.test(part) ? tokens.length - 1 : tokens.length;
    output.push(...tokens.slice(first, Math.max(first, last)));
  }
  return output;
}

/**
 * Harvest statically enumerable class tokens from Solid `class` and legacy
 * `className` values.
 * Conditions are control inputs, never class-bearing operands; helper arrays,
 * object keys, and nested helpers mirror `cn`'s clsx dispatch.
 *
 * Runtime-analysis walker: class values are rendered JSX, so the tree
 * walk stops at type edges.
 */
export function harvestClassCandidates(
  files: readonly NormFile[],
  provenance: CandidateProvenance,
): CandidateHarvest {
  const sites: CandidateSite[] = [];
  const degradations: DynamicClassDegradation[] = [];

  for (const file of files) {
    const pending: Array<{
      readonly node: NormNode;
      readonly path: readonly number[];
      readonly classValue?: { readonly attribute: "class" | "className"; readonly value: NormNode };
    }> = [{ node: file.nf, path: [] }];
    while (pending.length > 0) {
      const current = pending.pop()!;
      const node = current.node;
      if (current.classValue === undefined) {
        for (let index = childCount(node) - 1; index >= 0; index--) {
          if (!isRuntimeChild(node, index)) continue;
          pending.push({ node: childAt(node, index), path: [...current.path, index] });
        }
      }
      if (node.kind === "Element" && current.classValue === undefined) {
        const facts = elementAttributeFacts(node);
        for (const attribute of ["class", "className"] as const) {
          const fact = facts.known.get(attribute);
          if (fact === undefined) continue;
          const parentPath = fact.occurrencePath.slice(0, -1);
          let site: NormNode = node;
          for (const index of parentPath) site = childAt(site, index);
          pending.push({
            node: site,
            path: [...current.path, ...parentPath],
            classValue: { attribute, value: fact.value },
          });
        }
        if (facts.unknown && !facts.known.has("class")) {
          degradations.push({
            path: file.path,
            modulePath: file.path,
            nodeId: node.id,
            occurrencePath: `${current.path.join(".")}/spread/dynamic`,
            attribute: "class",
            origin: provenance.origin,
            generationTier: provenance.generationTier,
            diagnostic: degradeDynamicClass("<spread>"),
          });
        }
      }
      if (current.classValue !== undefined) {
        const { attribute, value } = current.classValue;
        if (value !== undefined) {
          let ordinal = 0;
          let unknown = false;
          const emit = (text: string, expressionPath: readonly number[]): void => {
            for (const candidate of classTokens(text)) {
              sites.push({
                candidate,
                modulePath: file.path,
                nodeId: node.id,
                occurrencePath: `${current.path.join(".")}/value/${expressionPath.join(".")}/token/${ordinal++}`,
                attribute,
                origin: provenance.origin,
                generationTier: provenance.generationTier,
              });
            }
          };
          const emitSymbolic = (
            strings: SymbolicStrings,
            expressionPath: readonly number[],
          ): void => {
            if (strings.complete) {
              for (const parts of strings.values) emit(parts.join(""), expressionPath);
              return;
            }
            for (const parts of strings.values) {
              for (const token of completeTokens(parts)) emit(token, expressionPath);
            }
            unknown = true;
          };
          const visit = (expression: NormNode, expressionPath: readonly number[]): void => {
            if (StrLit.is(expression)) {
              emit(StrLit.value(expression) ?? "", expressionPath);
              return;
            }
            if (ArrayLit.is(expression)) {
              for (let index = 0; index < ArrayLit.elementCount(expression); index++) {
                visit(ArrayLit.element(expression, index), [...expressionPath, index]);
              }
              return;
            }
            if (ObjectLit.is(expression)) {
              // Solid's direct class object and an explicit class helper both
              // contribute their possibly enabled keys, never the conditions.
              visitHelperArgument(expression, expressionPath);
              return;
            }
            // A CollectionDecl falls through to `unknown`, as any other non-helper call.
            if (Call.is(expression)) {
              if (isClassHelperCall(expression)) {
                foldClassHelperCall(expression, expressionPath, helperSiteAlgebra);
              } else {
                unknown = true;
              }
              return;
            }
            if (Cond.is(expression)) {
              visit(Cond.consequent(expression), [...expressionPath, Cond.slots.consequent]);
              visit(Cond.alternate(expression), [...expressionPath, Cond.slots.alternate]);
              return;
            }
            if (Logical.is(expression)) {
              const operator = Logical.op(expression);
              if (operator === "&&") {
                visit(Logical.right(expression), [...expressionPath, Logical.slots.right]);
                return;
              }
              if (operator === "||" || operator === "??") {
                visit(Logical.left(expression), [...expressionPath, Logical.slots.left]);
                visit(Logical.right(expression), [...expressionPath, Logical.slots.right]);
                return;
              }
              unknown = true;
              return;
            }
            if (
              TemplateLit.is(expression) ||
              (Binary.is(expression) && Binary.op(expression) === "+")
            ) {
              emitSymbolic(symbolicStrings(expression), expressionPath);
              return;
            }
            if (
              expression.kind === "Binary" ||
              expression.kind === "BoolLit" ||
              expression.kind === "NullLit" ||
              expression.kind === "NumLit"
            ) {
              return;
            }
            unknown = true;
          };
          const helperSiteAlgebra: ClassHelperAlgebra<void> = {
            literal: (text, expressionPath) => emit(text, expressionPath),
            computedKey: (key, expressionPath) => {
              emitSymbolic(symbolicStrings(key), expressionPath);
            },
            expression: (expression, expressionPath) => {
              visit(expression, expressionPath);
            },
            unknown: () => {
              unknown = true;
            },
            sequence: () => undefined,
          };
          const visitHelperArgument = (
            expression: NormNode,
            expressionPath: readonly number[],
          ): void => {
            foldClassHelperArgument(expression, expressionPath, helperSiteAlgebra);
          };

          visit(value, []);
          if (unknown) {
            const occurrencePath = `${current.path.join(".")}/value/dynamic`;
            degradations.push({
              path: file.path,
              modulePath: file.path,
              nodeId: node.id,
              occurrencePath,
              attribute,
              origin: provenance.origin,
              generationTier: provenance.generationTier,
              diagnostic: degradeDynamicClass(`<${value.kind}>`),
            });
          }
        }
      }
    }
  }

  return {
    sites: Object.freeze(sites),
    degradations: Object.freeze(degradations),
  };
}
