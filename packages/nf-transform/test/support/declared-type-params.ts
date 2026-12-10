import type { NormNode } from "@karst/nf-core";
import { InterfaceDecl, TypeAliasDecl, TypeParam, TypeParams } from "@karst/nf-core/nodes";

/**
 * The type parameters a TypeAliasDecl or InterfaceDecl declares: their names, and how many leading
 * ones have no default and so must be supplied.
 */
export function declaredTypeParams(node: NormNode): {
  readonly names: readonly string[];
  readonly required: number;
} {
  const list = TypeAliasDecl.is(node)
    ? TypeAliasDecl.typeParams(node)
    : InterfaceDecl.is(node)
      ? InterfaceDecl.typeParams(node)
      : undefined;
  if (list === undefined) return { names: [], required: 0 };
  const params = TypeParams.params(list);
  return {
    names: params.map((param) => TypeParam.name(param)),
    required: params.filter((param) => TypeParam.default(param) === undefined).length,
  };
}
