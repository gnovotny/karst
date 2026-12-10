/**
 * A bounded normalization's answers for its outside imports (`resolveOutsideImports`), read from a
 * full normalization of the same project as the daemon reads them from accepted NF: a named import
 * is routed through unnormalized re-exports to its declaring module, and every module outside the
 * bound is support.
 */
import {
  declarationLocalNames,
  moduleStatements,
  routeImportBindingV1,
  type NormNode,
} from "@karst/nf-core";
import { ImportDecl, InterfaceDecl, TypeAliasDecl } from "@karst/nf-core/nodes";

import type {
  DeferredProjectImportResolutionV1,
  NormalizeProjectOptions,
  NormProject,
} from "../src/project";

const declares = (node: NormNode, name: string): boolean =>
  node.exported === true &&
  !ImportDecl.is(node) &&
  (TypeAliasDecl.is(node)
    ? TypeAliasDecl.name(node) === name
    : InterfaceDecl.is(node)
      ? InterfaceDecl.name(node) === name
      : declarationLocalNames(node).includes(name));

export function answerOutsideImportsFrom(
  full: NormProject,
  bounded: readonly string[],
): NonNullable<NormalizeProjectOptions["resolveOutsideImports"]> {
  const inside = new Set(bounded);
  const fileAt = (path: string) =>
    inside.has(path) ? undefined : full.files.find((file) => file.path === path);
  return (path, imports) => {
    const rows = imports.flatMap(({ target, imported }): DeferredProjectImportResolutionV1[] => {
      const declaring =
        imported === null ? target : routeImportBindingV1(target, imported, (at) => fileAt(at)?.nf);
      const file = declaring === null ? undefined : fileAt(declaring);
      if (file === undefined) return [];
      if (imported === null)
        return [{ path, imported, target: file, targetLocalName: null, declaration: null }];
      const declaration = moduleStatements(file.nf).find((node) => declares(node, imported));
      return declaration === undefined
        ? []
        : [{ path, imported, target: file, targetLocalName: imported, declaration }];
    });
    return { rows, support: full.files.filter((file) => !inside.has(file.path)) };
  };
}
