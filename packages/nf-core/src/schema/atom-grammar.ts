/**
 * Atom grammars of the kind schema: identifier, binding
 * name and qualified name. Free of node imports, so the schema generator can load them before
 * the generated code exists.
 */

/**
 * Identifier grammar for PropRead path segments (print concatenates them into
 * TSX). Unicode-aware — matches TypeScript identifier acceptance at normalize
 * and the JSX identifier pattern in `@karst/graph` print (`ID_Start` /
 * `ID_Continue`). Injection-shaped atoms (`title} onTap=…`) still fail.
 * Single authority: graph print imports this predicate (no package cycle —
 * graph depends on ir).
 */
// oxlint-disable-next-line eslint/no-misleading-character-class -- U+200C and U+200D are separate identifier parts, not a joined sequence
const IDENT_ATOM_RE = /^[$_\p{ID_Start}][$\u200c\u200d_\p{ID_Continue}]*$/u;

/** True when `s` is a single Unicode-aware identifier atom (TS ID_Start/Continue). */
export const isIdentAtom = (s: string): boolean => IDENT_ATOM_RE.test(s);

/**
 * Words that pass {@link isIdentAtom} but cannot be a `const` BINDING name in
 * module (strict) code — a wire NAME atom carrying one would print as invalid
 * source (`const true = …`), breaking wire/print identity. Data-position atoms
 * (dynamic map keys) legitimately carry these. Binding and strict module
 * reference validation share this roster; eval/arguments remain valid references.
 */
/**
 * ECMA-262 ReservedWord without the contextual `await` and `yield`: TypeScript's reserved range
 * (`break` … `with`), which its parser never reads as an identifier.
 */
const RESERVED_WORDS: ReadonlySet<string> = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
]);

const RESERVED_BINDING_WORDS: ReadonlySet<string> = new Set([
  // ECMA-262 ReservedWord
  ...RESERVED_WORDS,
  "await",
  "yield",
  // strict-mode restricted binding names (modules are strict)
  "arguments",
  "eval",
  "implements",
  "interface",
  "let",
  "package",
  "private",
  "protected",
  "public",
  "static",
]);

/**
 * Derived-inline / unforgeable identity prefixes:
 * template `__t_` · lift `__h_`/`__m_` · prop-capture handles `__pc_`
 * · historical compatibility reservation `__pm_`.
 * Authored declarations must never claim these namespaces — they collide with
 * content-hash identities / generated private handles (#136 ②).
 */
const DERIVED_IDENTITY_PREFIX_RE = /^__(?:h|m|t|pc|pm)_/;

/** True when `s` is reserved to a derived-inline / capture-handle namespace. */
export const isReservedDerivedIdentityName = (s: string): boolean =>
  DERIVED_IDENTITY_PREFIX_RE.test(s);

/** An identifier atom that is also a legal strict-mode `const` binding name. */
export const isBindingNameAtom = (s: string): boolean =>
  isIdentAtom(s) && !RESERVED_BINDING_WORDS.has(s) && !isReservedDerivedIdentityName(s);

/**
 * A name a type binds or labels (type parameter, `infer`, mapped key, tuple label): any identifier
 * TypeScript parses there. Unlike a binding name, it may carry a reserved derived prefix (`__h_`)
 * or a strict-mode word, which bind no runtime name below the type edge.
 */
export const isTypeBinderAtom = (s: string): boolean => isIdentAtom(s) && !RESERVED_WORDS.has(s);

/** A parameter name or type predicate subject: a type binder, or `this`. */
export const isParamNameAtom = (s: string): boolean => s === "this" || isTypeBinderAtom(s);

/** Strict ES-module references permit eval/arguments, but never reserved words. */
export const isStrictModuleReferenceName = (s: string): boolean =>
  isIdentAtom(s) && (!RESERVED_BINDING_WORDS.has(s) || s === "eval" || s === "arguments");
