/**
 * The closed roster of authored declaration kinds.
 *
 * The client handler has no member here. It is an ordinary `FuncDecl`, and at module scope nothing
 * in the NF separates a handler from a producer: `declarationKind` over a `FuncDecl` can only answer
 * `fn`. A second authored value for the same node would be an op whose declared kind no diagnostic
 * could verify.
 */
export const AUTHORED_DECLARATION_KINDS = Object.freeze([
  "component",
  "signal",
  "createMemo",
  "effect",
  "entity",
  "fn",
  "class",
  "bind",
  "server-operation",
  "server-query",
  "enum",
] as const);

export type AuthoredDeclarationKind = (typeof AUTHORED_DECLARATION_KINDS)[number];
