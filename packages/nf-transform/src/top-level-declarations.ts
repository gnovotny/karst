/** The top-level declarations of a module and the value names it exports, read from its NF. */
import type { NodeLike, NormKind } from "@karst/nf-core";
import {
  ClassDecl,
  EnumDecl,
  ComponentDecl,
  CoreActionDecl,
  FuncDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  RouterDeclaration,
} from "@karst/nf-core/nodes";
import { declarationLocalNames, moduleStatements } from "@karst/nf-core";
import { ATOM0_NAMED_DECL_KINDS } from "./decl-shape";
import type { ProtoNode } from "./proto";

type TopDecl = { readonly name: string; readonly exported: boolean; readonly kind: NormKind };

/** The `name` field of a declaration kind in `ATOM0_NAMED_DECL_KINDS`; undefined for any other kind. */
export function namedDeclarationName(node: NodeLike): string | undefined {
  if (FuncDecl.is(node)) return FuncDecl.name(node);
  if (InlineServerCallableDecl.is(node)) return InlineServerCallableDecl.name(node);
  if (CoreActionDecl.is(node)) return CoreActionDecl.name(node);
  if (RouterDeclaration.is(node)) return RouterDeclaration.name(node);
  if (ComponentDecl.is(node)) return ComponentDecl.name(node);
  if (ClassDecl.is(node)) return ClassDecl.name(node);
  if (EnumDecl.is(node)) return EnumDecl.name(node);
  return undefined;
}

/** The value names a module exports. */
export function exportedValueNamesV1(module: ProtoNode): readonly string[] {
  return topLevelDecls(module).flatMap((declaration) =>
    declaration.exported ? [declaration.name] : [],
  );
}

export function topLevelDecls(module: ProtoNode): TopDecl[] {
  const out: TopDecl[] = [];
  for (const stmt of moduleStatements(module)) {
    // FuncDecl / app-state / ComponentDecl carry their name as
    // atom[0]; VarDecl holds it in the Ident child. See ATOM0_NAMED_DECL_KINDS.
    // Every declaration is identified as path#name.
    if (InlineServerFunction.is(stmt)) continue;
    if (ATOM0_NAMED_DECL_KINDS.has(stmt.kind)) {
      const name = namedDeclarationName(stmt);
      if (name === undefined) continue;
      out.push({
        name,
        exported: stmt.exported === true,
        kind: stmt.kind,
      });
    } else if (stmt.kind === "VarDecl") {
      for (const name of declarationLocalNames(stmt)) {
        out.push({
          name,
          exported: stmt.exported === true,
          kind: stmt.kind,
        });
      }
    }
  }
  return out;
}
