import { METADATA_CHILD_MASK, type NormKind } from "@karst/nf-core";

/** Normal-form tree before content ids are assigned (internal to graph). */
export interface ProtoNode {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly ProtoNode[];
  /**
   * Identity-bearing export flag on top-level declaration nodes.
   * Present iff the source had a named `export` keyword — hashed into the
   * merkle id. Applies generically to every
   * top-level decl kind that carries a binding name (FuncDecl, VarDecl,
   * app-state decls, ComponentDecl, …). Never set on
   * non-decl nodes; never stored for imports (parse artifact).
   */
  readonly exported?: true;
  /** Present iff this declaration is the module's default export binding. */
  readonly defaultExport?: true;
  /**
   * Non-semantic span of the source syntax this node was lowered from: an entry of the issued
   * file's span table, never in identity, print or the node table. `authored` marks a statement,
   * block, element or import span, which a later expression span of the same node does not replace.
   */
  readonly span?: ProtoSpan;
  /**
   * Non-semantic spans of the tokens that spell this node's name atoms: issued as the sidecar's name rows, never in identity, print or the node table.
   */
  readonly nameSpans?: readonly ProtoNameSpan[];
}

export interface AuthoredSourceSpan {
  readonly start: number;
  readonly end: number;
}

/** The token at `[start, end)` spells atom `atom` of its node; `role` marks a second token of that atom. */
export interface ProtoNameSpan {
  readonly atom: number;
  readonly start: number;
  readonly end: number;
  readonly role?: "closing" | "export";
}

/** `node` with the name tokens `names` added, without changing hashed fields; `node` itself when there are none. */
export function withNameSpans(node: ProtoNode, names: readonly ProtoNameSpan[]): ProtoNode {
  if (names.length === 0) return node;
  return {
    ...node,
    nameSpans: node.nameSpans === undefined ? names : [...node.nameSpans, ...names],
  };
}

/** `node` without the name spans of its own atoms. */
export function withoutNameSpans(node: ProtoNode): ProtoNode {
  if (node.nameSpans === undefined) return node;
  const { nameSpans: _dropped, ...rest } = node;
  return rest;
}

export interface ProtoSpan extends AuthoredSourceSpan {
  readonly authored?: true;
}

/** `node` spanning `[start, end)`, unless it already holds an authored span. */
export function withSpan(node: ProtoNode, start: number, end: number): ProtoNode {
  if (
    node.span !== undefined &&
    (node.span.authored === true || (node.span.start === start && node.span.end === end))
  )
    return node;
  return { ...node, span: { start, end } };
}

/** A list node of `members`, spanning its first through last member when both have a span. */
export function protoList(kind: NormKind, members: readonly ProtoNode[]): ProtoNode {
  const node = proto(kind, [], members);
  const first = members[0]?.span;
  const last = members.at(-1)?.span;
  return first === undefined || last === undefined ? node : withSpan(node, first.start, last.end);
}

/** `node` with the authored span `span`, which replaces an expression span. */
export function withAuthoredSourceSpan(
  node: ProtoNode,
  span: { readonly start: number; readonly end: number },
): ProtoNode {
  return { ...node, span: { start: span.start, end: span.end, authored: true } };
}

export interface DeclarationExportFlags {
  readonly exported?: true;
  readonly defaultExport?: true;
}

export const proto = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly ProtoNode[] = [],
  flags?: DeclarationExportFlags,
  /** The tokens that spell the node's name atoms. */
  names?: readonly ProtoNameSpan[],
): ProtoNode => {
  const mask = METADATA_CHILD_MASK[kind];
  if (mask !== 0 && children.length === 31 - Math.clz32(mask))
    children = [...children, { kind: "Missing", atoms: [], children: [] }];
  const spans = names === undefined || names.length === 0 ? undefined : names;
  if (flags?.exported !== true && flags?.defaultExport !== true) {
    return spans === undefined
      ? { kind, atoms, children }
      : { kind, atoms, children, nameSpans: spans };
  }
  return {
    kind,
    atoms,
    children,
    ...(flags.exported === true ? { exported: true as const } : {}),
    ...(flags.defaultExport === true ? { defaultExport: true as const } : {}),
    ...(spans === undefined ? {} : { nameSpans: spans }),
  };
};

/**
 * Deterministic structural-depth bound for the normal form (
 * docs/specs/diagnostics.md KST_SOURCE_NESTING_DEPTH_EXCEEDED). The TS→NF parse walk (normalize.ts) and
 * the NF printer (print.ts) both recurse on the host native stack; without a
 * host-independent bound, deeply nested source overflows with a raw RangeError
 * at a host-dependent depth, so identical input could normalize on one machine
 * and throw on another — a `parse(print(g)) ≅ g` / determinism hazard.
 * This is the same defect class fixed for the interpreter (finding #7,
 * MAX_EVAL_DEPTH → KST_EVALUATION_DEPTH_EXCEEDED).
 *
 * The constant is chosen against measured overflow levels (vitest ambient
 * stack): it sits **above** the interpreter's 1200-deep conformance fixture
 * (`packages/nf-interpreter` finding #7 normalizes through this walk) and **below** the
 * shallowest of graph's own recursive walks (~2400-level parse-walk / assignIds
 * overflow), giving host-margin on both sides. Deeper structures where the
 * *delegated* TS parser or the printer overflow first (parens ~725, arrays /
 * nested blocks ~1374 — both below this bound) are re-coded to KST_SOURCE_NESTING_DEPTH_EXCEEDED rather
 * than surfacing raw (see the RangeError guards in normalize.ts / print.ts).
 */
export const MAX_NF_DEPTH = 1500;

/**
 * What a typed repair may carry: a scalar, or an array of scalars — never a
 * nested structure (docs/specs/product-invariants.md#diagnostics).
 *
 * The bound is deliberately below "any JSON value". A `NormNode` is a plain
 * object (`{kind, id, atoms, children}`), so a recursive JSON type would admit
 * one, and a repair param is the one place a content id could ride out of the
 * normalizer into a report about source that was **never admitted**. Scalars
 * and arrays of scalars cannot express a node, so no honestly typed raise site
 * can carry one. A caller that CASTS still can — this is a type-level bound, not
 * a runtime one, which is why the surface keeps its structural test. Every repair param in this
 * package already fits (names, paths, codes, arities, grammar tags).
 */
export type RepairParamValue =
  | string
  | number
  | boolean
  | null
  | readonly (string | number | boolean | null)[];

/** Typed repair metadata carried by a coded diagnostic. */
export type Repair = {
  readonly id: string;
  readonly params?: Readonly<Record<string, RepairParamValue>>;
};

/** Stable-coded normalization failure (registry: docs/specs/diagnostics.md). */
export class NormalizeError extends Error {
  readonly fault: "user" | "system";
  readonly repair: Repair;

  constructor(
    readonly code:
      | "KST_PARSE_ERROR"
      | "KST_UNSUPPORTED_SOURCE_FORM"
      | "KST_MALFORMED_WIRE_INPUT"
      | "KST_SOURCE_NESTING_DEPTH_EXCEEDED"
      | "KST_JSX_IN_SERVER_CODE"
      | "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD"
      | "KST_UNRESOLVED_IDENTIFIER"
      | "KST_MODULE_PATH_INVALID"
      | "KST_IMPORT_EXPORT_FORM_UNSUPPORTED"
      | "KST_UNRESOLVED_IMPORT"
      | "KST_GENERATED_NAME_COLLISION"
      | "KST_RESERVED_BINDING_NAME"
      | "KST_NORMALIZATION_INVARIANT_BROKEN"
      | "KST_COMPONENT_DECLARATION_FORM_INVALID"
      | "KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION"
      | "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED"
      | "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED"
      | "KST_PROJECT_TOO_LARGE"
      | "KST_SOURCE_ADMISSION_CRASHED"
      | "KST_SERVER_FUNCTION_INVALID"
      | "KST_DUPLICATE_IMPORT_LOCAL"
      | "KST_CSS_MODULES_UNSUPPORTED"
      | "KST_COMMENT_PLACEMENT_UNSUPPORTED"
      | "KST_NODE_BUILTIN_IMPORT"
      | "KST_COMPUTED_TYPE_KEY_UNSUPPORTED"
      | "KST_HTTP_METHOD_NAME_RESERVED"
      | "KST_ROUTE_EXPORTS_INVALID"
      | "KST_LOWERCASE_EVENT_ATTRIBUTE"
      | "KST_IMPORT_META_ENV_ACCESS_INVALID"
      | "KST_CLASS_FORM_UNSUPPORTED"
      | "KST_SQL_ON_SQLITE_PROJECT"
      | "KST_COMMIT_DIRECTIVE_INVALID"
      | "KST_COLLECTION_NAME_RESERVED"
      | "KST_INTERNAL_FAULT"
      | "KST_JSX_TEXT_NOT_PRINTABLE"
      | "KST_RESERVED_WORD_REFERENCE"
      | "KST_DUPLICATE_TYPE_NAME"
      | "KST_COLLECTION_DECLARATIONS_INVALID"
      | "KST_COLLECTION_ACCESS_INVALID"
      | "KST_TEMPLATE_INSTANCE_MARKER_INVALID"
      | "KST_ASSEMBLY_RECORD_INVALID"
      | "KST_CDN_URL_IMPORT"
      | "KST_URL_IMPORT_NOT_VENDORED"
      | "KST_URL_IMPORT_UNSUPPORTED"
      | "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE"
      | "KST_DUPLICATE_DECLARATION",
    readonly detail: string,
    repair?: Repair,
    /**
     * Per-instance fault override. KST_NORMALIZATION_INVARIANT_BROKEN/KST_SOURCE_ADMISSION_CRASHED/KST_INTERNAL_FAULT are always system.
     * Default without override: user except those three.
     */
    options?: { readonly fault?: "user" | "system" },
  ) {
    super(`${code}: ${detail}`);
    this.name = "NormalizeError";
    if (options?.fault !== undefined) {
      this.fault = options.fault;
    } else {
      this.fault =
        code === "KST_NORMALIZATION_INVARIANT_BROKEN" ||
        code === "KST_SOURCE_ADMISSION_CRASHED" ||
        code === "KST_INTERNAL_FAULT"
          ? "system"
          : "user";
    }
    this.repair = repair ?? Object.freeze({ id: NORMALIZATION_REPAIR_IDS[code] });
  }
}

/** Registry defaults belong to the normalizer, including callers outside a Session. */
const NORMALIZATION_REPAIR_IDS: Readonly<Record<NormalizeError["code"], string>> = Object.freeze({
  KST_PARSE_ERROR: "fix-parse-error",
  KST_UNSUPPORTED_SOURCE_FORM: "fix-parse-error",
  KST_MALFORMED_WIRE_INPUT: "refuse-wire",
  KST_SOURCE_NESTING_DEPTH_EXCEEDED: "bound-recursion-depth",
  KST_JSX_IN_SERVER_CODE: "fix-element-placement",
  KST_INVALID_JSX_ATTRIBUTE_OR_CHILD: "use-propvalue-attr",
  KST_UNRESOLVED_IDENTIFIER: "declare-element-reference",
  KST_MODULE_PATH_INVALID: "fix-path",
  KST_IMPORT_EXPORT_FORM_UNSUPPORTED: "use-named",
  KST_UNRESOLVED_IMPORT: "fix-import",
  KST_GENERATED_NAME_COLLISION: "rename-declaration",
  KST_RESERVED_BINDING_NAME: "rename-declaration",
  KST_NORMALIZATION_INVARIANT_BROKEN: "report-system-fault",
  KST_COMPONENT_DECLARATION_FORM_INVALID: "use-component-body",
  KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION: "move-ctx-to-server",
  KST_SIDE_EFFECT_IMPORT_UNSUPPORTED: "remove-import",
  KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED: "name-this-handler",
  KST_PROJECT_TOO_LARGE: "reduce-or-split-project",
  KST_SOURCE_ADMISSION_CRASHED: "report-system-fault",
  KST_SERVER_FUNCTION_INVALID: "fix-server-operation",
  KST_DUPLICATE_IMPORT_LOCAL: "resolve-import-collision",
  KST_CSS_MODULES_UNSUPPORTED: "use-global-css",
  KST_COMMENT_PLACEMENT_UNSUPPORTED: "edit-comment-placement",
  KST_NODE_BUILTIN_IMPORT: "replace-node-builtin-import",
  KST_COMPUTED_TYPE_KEY_UNSUPPORTED: "name-computed-type-key",
  KST_HTTP_METHOD_NAME_RESERVED: "rename-declaration",
  KST_ROUTE_EXPORTS_INVALID: "route-export-invalid",
  KST_LOWERCASE_EVENT_ATTRIBUTE: "rename-event-attribute",
  KST_IMPORT_META_ENV_ACCESS_INVALID: "use-public-env-name",
  KST_CLASS_FORM_UNSUPPORTED: "rewrite-class-form",
  KST_SQL_ON_SQLITE_PROJECT: "rewrite-sql-to-collections",
  KST_COMMIT_DIRECTIVE_INVALID: "fix-commit-directive",
  KST_COLLECTION_NAME_RESERVED: "rename-reserved-collection",
  KST_INTERNAL_FAULT: "report-system-fault",
  KST_JSX_TEXT_NOT_PRINTABLE: "rewrite-jsx-text",
  KST_RESERVED_WORD_REFERENCE: "fix-parse-error",
  KST_DUPLICATE_TYPE_NAME: "rename-declaration",
  KST_COLLECTION_DECLARATIONS_INVALID: "fix-collection-decl",
  KST_COLLECTION_ACCESS_INVALID: "fix-collection-access",
  KST_TEMPLATE_INSTANCE_MARKER_INVALID: "fix-instance-marker",
  KST_ASSEMBLY_RECORD_INVALID: "fix-assembly-record",
  KST_CDN_URL_IMPORT: "install-cdn-package",
  KST_URL_IMPORT_NOT_VENDORED: "vendor-url-import",
  KST_URL_IMPORT_UNSUPPORTED: "replace-url-import",
  KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE: "restructure-for-statement-lane",
  KST_DUPLICATE_DECLARATION: "rename-declaration",
});
