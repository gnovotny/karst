import type { DeclNode } from "./decl-index";
import { Call, RouterServerQueryDecl } from "./generated/nodes.gen";
import type { NativeDataCall } from "./native-data-declarations";

/** Managed server-backed Router query declaration species. */
export const SERVER_QUERY_DECLARATION_KINDS = Object.freeze(["RouterServerQueryDecl"] as const);

export type ServerQueryDeclarationKind = (typeof SERVER_QUERY_DECLARATION_KINDS)[number];

export interface QueryDeclarationParts {
  readonly name: string;
  readonly call: NativeDataCall;
}

/** Structural projection over an already validated RouterServerQueryDecl. */
export function queryDeclarationParts(node: DeclNode): QueryDeclarationParts | null {
  if (!RouterServerQueryDecl.is(node)) return null;
  const name: string | undefined = RouterServerQueryDecl.name(node);
  const call: DeclNode | undefined = RouterServerQueryDecl.call(node);
  // Split kind: CollectionDecl cannot be a Router declaration's call (module-level declarations only).
  if (name === undefined || call === undefined || !Call.is(call)) return null;
  return Object.freeze({ name, call });
}
