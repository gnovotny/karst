/**
 * Test readers over the generated accessors, in the shape of the deleted decoders
 * (`componentDeclarationParts`, `callParts`), so assertions keep reading one record per node.
 */
import type { NormNode } from "@karst/nf-core";
import { Call, ChainCall, ComponentDecl, New } from "@karst/nf-core/nodes";

export interface ComponentParts {
  readonly params: NormNode | null;
  readonly returnType: NormNode | null;
  readonly block: NormNode;
  readonly typeParams: NormNode | null;
}

export function componentParts(node: NormNode): ComponentParts {
  if (!ComponentDecl.is(node)) throw new Error(`expected a ComponentDecl, got ${node.kind}`);
  return {
    params: ComponentDecl.params(node) ?? null,
    returnType: ComponentDecl.returnType(node) ?? null,
    block: ComponentDecl.body(node),
    typeParams: ComponentDecl.typeParams(node) ?? null,
  };
}

export interface CallParts {
  readonly callee: NormNode | undefined;
  readonly runtimeArguments: readonly NormNode[];
  readonly typeArguments: readonly NormNode[];
}

/** Callee, runtime arguments and type arguments of a Call, New or ChainCall; undefined otherwise. */
export function callParts(node: NormNode): CallParts | undefined {
  if (Call.is(node))
    return {
      callee: Call.callee(node),
      runtimeArguments: Call.args(node),
      typeArguments: Call.typeArgs(node),
    };
  if (New.is(node))
    return {
      callee: New.callee(node),
      runtimeArguments: New.args(node),
      typeArguments: New.typeArgs(node),
    };
  if (ChainCall.is(node)) {
    return {
      callee: undefined,
      runtimeArguments: ChainCall.args(node),
      typeArguments: ChainCall.typeArgs(node),
    };
  }
  return undefined;
}
