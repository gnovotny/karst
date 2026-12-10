/**
 * Authored-site roster role vocabulary. A roster
 * path step `{parentKind, role, index}` and an edit-witness region role are encoded by array index
 * into the kind order (`KINDS`, the kind schema's key order) and this list, so their order is a
 * wire tag. `scripts/gen-nf-schema.mts` writes both, with each kind's roles from its child fields,
 * to `packages/atlas/src/authored-nf-vocabulary.gen.ts` (`atlas` cannot import this package).
 *
 * Append only: a removed or reordered entry changes tags, which is allowed only at a format merge
 * that bumps the roster domain (`AUTHORED_SITE_ROSTER_DOMAIN` in `atlas`) and the
 * edit-witness encoding.
 */

/** Child roles in roster tag order. Every role is declared by some child field. */
export const CHILD_ROLES = [
  "statement",
  "binding-target",
  "type-annotation",
  "initializer",
  "expression",
  "value",
  "test",
  "consequent",
  "alternate",
  "body",
  "iterable",
  "discriminant",
  "clause",
  "case-test",
  "params",
  "return-type",
  "call",
  "options",
  "substitution",
  "tag",
  "template",
  "operand",
  "left",
  "right",
  "assignment-target",
  "callee",
  "argument",
  "type-argument",
  "specifier",
  "object",
  "index",
  "base",
  "chain-segment",
  "parameter",
  "default",
  "property",
  "spread",
  "key",
  "element",
  "attribute",
  "ref",
  "content",
  "binding",
  "rest",
  "try-block",
  "catch-binding",
  "catch-block",
  "finally-block",
  "type-parameters",
  "type-parameter",
  "constraint",
  "update",
  "interface-members",
  "interface-heritage",
  "interface-member",
  // Wrapper lists and split kinds.
  "type-arguments",
  "attributes",
  "interface-heritage-list",
  "declarator",
  "method",
  "collection-name",
  "collection-fields",
  // Type nodes.
  "type",
  "constituent",
  "member",
  "check",
  "extends",
  "instance",
  // Class declarations.
  "heritage",
  "class-member",
  // Enum declarations.
  "enum-member",
  // `declare global` blocks.
  "global-declaration",
  // Bodiless overload signatures.
  "overload-signature",
] as const;

export type ChildRole = (typeof CHILD_ROLES)[number];
