/** Lower a new operand AST using destination NF context, without printing the destination. */
import {
  ASYNC_ATOM,
  ASYNC_GENERATOR_ATOM,
  GENERATOR_ATOM,
  childAt,
  lexicalBindingsForChild,
  paramListBindingNames,
  isServerModule,
  type CatalogRecordResolverV1,
  type NormNode,
  type ProjectPathLookup,
  nodeAtPath,
} from "@karst/nf-core";
import {
  Arrow,
  ComponentDecl,
  Element,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  InlineServerCallableDecl,
  InlineServerFunction,
} from "@karst/nf-core/nodes";
import {
  moduleImportTargetResolver,
  parseOperandToProtoFromSourceFile,
  type ImportBinding,
  MODULE_CALLABLE_PLACEMENT_V1,
  type OperandCallablePlacementV1,
} from "../normalize";
import { NormalizeError } from "../proto";
import type { ProtoNode } from "../proto";
import { refuseNf } from "./refusal";
import { issue, type Path, type Plain } from "./tree";
import type { ParsedOperand } from "./source";

export interface Slot {
  readonly parent: Path;
  readonly index: number;
  readonly replace: boolean;
}
export type OperandForm = "statement" | "jsx" | "expression";
export interface LoweringContext {
  readonly path: string;
  readonly root: Plain;
  readonly imports: readonly ImportBinding[];
  /** The project module path set the operand's import targets resolve against. */
  readonly knownPaths: ProjectPathLookup;
  readonly catalogRecords: CatalogRecordResolverV1;
}
export class OperandLoweringError extends Error {
  constructor(readonly cause: NormalizeError) {
    super(cause.message);
  }
}

/** A function's flavor decides suspension; server compilation also covers its closures. */
function operandCallablePlacementV1(
  node: Plain,
  inherited: OperandCallablePlacementV1,
): OperandCallablePlacementV1 {
  if (InlineServerCallableDecl.is(node))
    return { body: true, async: true, generator: false, serverModule: true };
  if (InlineServerFunction.is(node))
    return {
      body: true,
      async: InlineServerFunction.async(node),
      generator: false,
      serverModule: true,
    };
  if (ComponentDecl.is(node))
    return { body: true, async: false, generator: false, serverModule: inherited.serverModule };
  if (Arrow.is(node))
    return {
      body: true,
      async: Arrow.async(node),
      generator: false,
      serverModule: inherited.serverModule,
    };
  const flavor = FunctionExpr.is(node)
    ? FunctionExpr.flavor(node)
    : FuncDecl.is(node)
      ? (FuncDecl.flavor(node) ?? "ordinary")
      : undefined;
  if (flavor === undefined) return inherited;
  return {
    body: true,
    async: flavor === ASYNC_ATOM || flavor === ASYNC_GENERATOR_ATOM,
    generator: flavor === GENERATOR_ATOM || flavor === ASYNC_GENERATOR_ATOM,
    serverModule: inherited.serverModule || (FuncDecl.is(node) && FuncDecl.serverTier(node)),
  };
}

/**
 * Server placement belongs to the body, never parameter defaults or type slots; the function's
 * flavor holds in all its slots, as normalization reads it from the nearest enclosing function.
 */
export function operandCallableChildPlacementV1(
  node: Plain,
  index: number,
  inherited: OperandCallablePlacementV1,
): OperandCallablePlacementV1 {
  const own = operandCallablePlacementV1(node, inherited);
  if (own === inherited) return inherited;
  const bodyIndex = ComponentDecl.is(node)
    ? ComponentDecl.bodySlot(node)
    : InlineServerFunction.is(node)
      ? InlineServerFunction.slots.body
      : FunctionLike.slots.body;
  return index === bodyIndex ? own : { ...own, serverModule: inherited.serverModule };
}

export function lowerOperand(
  context: LoweringContext,
  slot: Slot,
  operand: ParsedOperand,
): readonly NormNode[] {
  const parent = nodeAtPath(context.root, slot.parent);
  if (parent === undefined)
    return refuseNf("unsupported-construct", context.path, "the operand slot is absent");
  let component = false;
  let componentValues = false;
  let componentParams: Plain | undefined;
  const shadowedLocals = new Set<string>();
  const templateBinders: string[][] = [];
  let current = context.root;
  let previous: Plain | undefined;
  let callable = MODULE_CALLABLE_PLACEMENT_V1;
  for (let depth = 0; depth <= slot.parent.length; depth += 1) {
    const childIndex = depth === slot.parent.length ? slot.index : slot.parent[depth]!;
    callable = operandCallableChildPlacementV1(current, childIndex, callable);
    if (ComponentDecl.is(current)) {
      component = true;
      componentValues = true;
      componentParams = ComponentDecl.params(current);
      shadowedLocals.clear();
      templateBinders.length = 0;
    } else if (
      InlineServerFunction.is(current) ||
      (FuncDecl.is(current) && FuncDecl.serverTier(current))
    ) {
      component = false;
      componentValues = false;
      componentParams = undefined;
      shadowedLocals.clear();
      templateBinders.length = 0;
    } else {
      if (FuncDecl.is(current) || Arrow.is(current) || FunctionExpr.is(current))
        componentValues = true;
      const template =
        Arrow.is(current) &&
        previous !== undefined &&
        Element.is(previous) &&
        Element.tag(previous) === "For"
          ? Arrow.params(current)
          : undefined;
      const bindings = lexicalBindingsForChild(current as NormNode, childIndex);
      if (template !== undefined) {
        const names = paramListBindingNames(template as NormNode);
        templateBinders.push([...names]);
        for (const name of names) shadowedLocals.delete(name);
      } else for (const name of bindings) shadowedLocals.add(name);
    }
    if (depth === slot.parent.length) break;
    previous = current;
    current = childAt(current, childIndex);
  }
  try {
    const nodes = parseOperandToProtoFromSourceFile(operand.file, {
      roots: operand.roots,
      form: operand.form,
      imports: context.imports,
      component,
      componentValues,
      callable,
      ...(componentParams === undefined ? {} : { componentParams: componentParams as ProtoNode }),
      shadowedLocals,
      templateBinders,
      moduleStatement: slot.parent.length === 0,
      serverModuleStatement: slot.parent.length === 0 && isServerModule(context.root),
      directComponentStatement: current.kind === "Block" && previous?.kind === "ComponentDecl",
      importTargets: moduleImportTargetResolver(context.path, context.knownPaths),
      catalogRecords: context.catalogRecords,
    });
    return nodes.map((node) => issue(node));
  } catch (error) {
    if (error instanceof NormalizeError) throw new OperandLoweringError(error);
    throw error;
  }
}
