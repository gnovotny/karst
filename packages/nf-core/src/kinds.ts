/**
 * Normal-form kinds and their containment class, generated from the kind schema
 * (`./schema/kind-schema.ts`). A kind's class is declared there with its fields, so a new kind
 * cannot be added without one.
 */
import { KIND_CLASS, KINDS, type NormKind } from "./generated/kinds.gen";

export { KIND_CLASS, KINDS, type NormKind };

export const KIND_SET: ReadonlySet<string> = /* @__PURE__ */ new Set(KINDS);

/**
 * Closed expression-kind set — **derived** from `KIND_CLASS`. Do not
 * hand-edit and do not invent parallel kind lists; declare the kind's class in the
 * kind schema and it appears here.
 */
export const EXPR_KINDS: ReadonlySet<NormKind> = /* @__PURE__ */ new Set(
  /* @__PURE__ */ KINDS.filter((kind) => KIND_CLASS[kind] === "expr"),
);

/** Closed statement-kind set — derived from `KIND_CLASS`. See `EXPR_KINDS`. */
export const STMT_KINDS: ReadonlySet<NormKind> = /* @__PURE__ */ new Set(
  /* @__PURE__ */ KINDS.filter((kind) => KIND_CLASS[kind] === "stmt"),
);

/** Type kinds: type nodes, occurring only below a type edge — derived from `KIND_CLASS`. */
export const TYPE_KINDS: ReadonlySet<NormKind> = /* @__PURE__ */ new Set(
  /* @__PURE__ */ KINDS.filter((kind) => KIND_CLASS[kind] === "type"),
);

/** TypeScript's keyword types; `null` folds here from a literal type. */
export const TYPE_KEYWORDS = [
  "any",
  "unknown",
  "never",
  "void",
  "undefined",
  "null",
  "string",
  "number",
  "bigint",
  "boolean",
  "symbol",
  "object",
] as const;

export const UNARY_OPS: ReadonlySet<string> = new Set(["-", "+", "!", "typeof", "void", "~"]);
export const BINARY_OPS: ReadonlySet<string> = new Set([
  ",",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  "<=",
  ">",
  ">=",
  "==",
  "!=",
  "===",
  "!==",
  "in",
  "instanceof",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  ">>>",
  "**",
]);
export const LOGICAL_OPS: ReadonlySet<string> = new Set(["&&", "||", "??"]);
export const ASSIGN_OPS: ReadonlySet<string> = new Set([
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "<<=",
  ">>=",
  ">>>=",
  "**=",
]);
export const UPDATE_OPS: ReadonlySet<string> = new Set(["++", "--"]);
export const UPDATE_FIXES: ReadonlySet<string> = new Set(["prefix", "postfix"]);
export const DECL_KINDS: ReadonlySet<string> = new Set(["const", "let"]);
