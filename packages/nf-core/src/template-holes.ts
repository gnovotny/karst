import { ArrayLit, BoolLit, Call, Ident, ObjectLit, Prop, StrLit } from "./generated/nodes.gen";
import type { NormNode } from "./node";

const TEMPLATES_SPECIFIER = "karst/templates";
const HOLE_EXPORT = "hole";

/**
 * Locals bound to the `karst/templates` markers in one module, aliases included.
 * Namespace and default imports of `karst/templates` refuse at admission, so
 * only named imports exist here.
 */
export interface HoleImportFacts {
  readonly holeLocals: ReadonlySet<string>;
  readonly optionalMemberLocals: ReadonlySet<string>;
  /** `instanceKey`: filling replaces each call with the instance's Router key literal. */
  readonly instanceKeyLocals: ReadonlySet<string>;
}

/** Exact marker import facts from a file's import manifest, or undefined when it imports none. */
export function holeImportFacts(
  imports: ReadonlyArray<{
    readonly local: string;
    readonly imported: string;
    readonly specifier?: string;
  }>,
): HoleImportFacts | undefined {
  const holeLocals = new Set<string>();
  const optionalMemberLocals = new Set<string>();
  const instanceKeyLocals = new Set<string>();
  for (const binding of imports) {
    if (binding.specifier === TEMPLATES_SPECIFIER && binding.imported === HOLE_EXPORT) {
      holeLocals.add(binding.local);
    }
    if (binding.specifier === TEMPLATES_SPECIFIER && binding.imported === "optionalMember") {
      optionalMemberLocals.add(binding.local);
    }
    if (binding.specifier === TEMPLATES_SPECIFIER && binding.imported === "instanceKey") {
      instanceKeyLocals.add(binding.local);
    }
  }
  return holeLocals.size + optionalMemberLocals.size + instanceKeyLocals.size === 0
    ? undefined
    : Object.freeze({ holeLocals, optionalMemberLocals, instanceKeyLocals });
}

/** The template slot kinds. */
export type TemplateSlotKind =
  | "external-reference"
  | "literal"
  | "field-path"
  | "child-template"
  | "child-list"
  | "scope-binding"
  | "expression";

/** Which schema fields a `field-path` slot offers; candidates come from the accepted schema. */
export type TemplateFieldFilter =
  | "any"
  | "writable"
  | "editable-scalar"
  | "relationship"
  | "relationship-to"
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "enum"
  | "enum-or-boolean"
  | "groupable"
  | "comparable"
  | "sortable"
  | "blob";

const SLOT_KINDS: ReadonlySet<string> = new Set<TemplateSlotKind>([
  "external-reference",
  "literal",
  "field-path",
  "child-template",
  "child-list",
  "scope-binding",
  "expression",
]);
const FIELD_FILTERS: ReadonlySet<string> = new Set<TemplateFieldFilter>([
  "any",
  "writable",
  "editable-scalar",
  "relationship",
  "relationship-to",
  "text",
  "number",
  "boolean",
  "date",
  "enum",
  "enum-or-boolean",
  "groupable",
  "comparable",
  "sortable",
  "blob",
]);

/**
 * The optional second argument of `hole<T>(name, spec?)`, read statically from NF.
 *
 * The spec must be an object literal whose members are plain `key: literal` properties (`templates`
 * takes a literal string array) with
 * distinct keys from this set; anything else (spread, computed or shorthand member, identifier
 * value, unknown key, value outside its domain) refuses. Absent members are omitted, not
 * defaulted, so preparation decides the defaults:
 * - `kind`: one of the slot kinds; inferred by preparation when absent.
 * - `of`: the id of the upstream slot this slot depends on (field `of` collection, value `of`
 *   field, column field paths `of` collection).
 * - `filter`: for `field-path` slots, which schema fields are offered.
 * - `required`: false lets the fill omit the slot; preparation defaults it to true.
 * - `provides`: a child-template or child-list slot passes the named parent slot fill to matching child slots.
 * - `rows`: the canonical row accessor for the provided collection, present in the child slot's scope.
 * - `templates`: library-only exact child template exports generated from catalog family source.
 * - `from`: a library-only named schema source supplies or validates this slot; it is optional except `row-keys` and `collection-fields`, which have no default.
 * - `doc`: a non-empty description of the slot for authors choosing a fill. It does not change the
 *   slot; several occurrences of one name may each state it, but only one text.
 * - `pointer`: `true` marks a slot a hand edit of the instance's code most often rebuilds; a write
 *   result that changes such code names it with its `doc`'s first sentence. It does not change the
 *   slot, as `doc` does not.
 * - `when`: `"<slot>=<value>"`, the slot applies only while the named slot's literal fill is that
 *   value (a member of its literal union, or `true`/`false`); a fill of this slot under another
 *   value refuses. Both sides are non-empty; the name ends at the first `=`.
 */
export interface HoleSpec {
  readonly kind?: TemplateSlotKind;
  readonly of?: string;
  readonly provides?: string;
  /** The canonical row accessor associated with the provided collection. */
  readonly rows?: string;
  /** Library-only exact child template exports, owned by generated family source. */
  readonly templates?: readonly string[];
  readonly from?: string;
  readonly filter?: TemplateFieldFilter;
  readonly required?: boolean;
  readonly doc?: string;
  readonly pointer?: true;
  readonly when?: string;
}

export type HoleCallName =
  /** A recognized `hole("name")` or `hole("name", { ...spec })` call. */
  | { readonly kind: "hole"; readonly name: string; readonly spec: HoleSpec }
  /** Not a hole call: a different callee, or a callee not bound to the import. */
  | { readonly kind: "not-hole" }
  /** The callee is the hole import's local name, but a local binding shadows it. */
  | { readonly kind: "refused"; readonly reason: "shadowed" }
  /** A hole call whose name argument is not exactly one string literal. */
  | { readonly kind: "refused"; readonly reason: "name-not-literal" }
  /**
   * The name is a literal but the second argument is not a spec object literal of literal
   * members (or the call has more than two arguments).
   */
  | { readonly kind: "refused"; readonly reason: "spec-not-literal"; readonly name: string }
  /** A literal spec with an unknown or repeated key, or a value outside its key's domain. */
  | { readonly kind: "refused"; readonly reason: "spec-invalid"; readonly name: string };

type SpecRead =
  | { readonly ok: true; readonly spec: HoleSpec }
  | { readonly ok: false; readonly reason: "spec-not-literal" | "spec-invalid" };

const EMPTY_SPEC: HoleSpec = Object.freeze({});

function readHoleSpec(node: NormNode | undefined): SpecRead {
  if (node === undefined) return { ok: true, spec: EMPTY_SPEC };
  if (!ObjectLit.is(node)) return { ok: false, reason: "spec-not-literal" };
  const spec: {
    kind?: TemplateSlotKind;
    of?: string;
    provides?: string;
    rows?: string;
    templates?: readonly string[];
    from?: string;
    filter?: TemplateFieldFilter;
    required?: boolean;
    doc?: string;
    pointer?: true;
    when?: string;
  } = {};
  const seen = new Set<string>();
  let invalid = false;
  for (const member of ObjectLit.properties(node)) {
    // Methods, computed members and spreads are not `key: literal` properties.
    if (!Prop.is(member)) return { ok: false, reason: "spec-not-literal" };
    const key = Prop.key(member);
    const value = Prop.value(member);
    if (key === "templates" && ArrayLit.is(value)) {
      const items = ArrayLit.elements(value);
      if (seen.has(key) || items.some((item) => !StrLit.is(item) || !StrLit.value(item).trim()))
        invalid = true;
      seen.add(key);
      spec.templates = Object.freeze(
        items.map((item) => (StrLit.is(item) ? StrLit.value(item) : "")),
      );
      if (new Set(spec.templates).size !== spec.templates.length) invalid = true;
      continue;
    }
    if (!StrLit.is(value) && !BoolLit.is(value)) return { ok: false, reason: "spec-not-literal" };
    const text: string = StrLit.is(value) ? StrLit.value(value) : BoolLit.value(value);
    if (seen.has(key)) invalid = true;
    seen.add(key);
    if (key === "kind" && value.kind === "StrLit" && SLOT_KINDS.has(text)) {
      spec.kind = text as TemplateSlotKind;
    } else if (key === "of" && value.kind === "StrLit" && text !== "") {
      spec.of = text;
    } else if (
      (key === "provides" || key === "rows" || key === "from") &&
      value.kind === "StrLit" &&
      text.trim() !== ""
    ) {
      spec[key] = text;
    } else if (key === "filter" && value.kind === "StrLit" && FIELD_FILTERS.has(text)) {
      spec.filter = text as TemplateFieldFilter;
    } else if (key === "required" && value.kind === "BoolLit") {
      spec.required = text === "true";
    } else if (key === "doc" && value.kind === "StrLit" && text.trim() !== "") {
      spec.doc = text;
    } else if (key === "pointer" && value.kind === "BoolLit" && text === "true") {
      spec.pointer = true;
    } else if (key === "when" && value.kind === "StrLit" && /^[^=]+=.+$/su.test(text)) {
      spec.when = text;
    } else {
      invalid = true;
    }
  }
  return invalid ? { ok: false, reason: "spec-invalid" } : { ok: true, spec: Object.freeze(spec) };
}

/**
 * Classify one Call node. `bound` answers whether a name is bound by an enclosing
 * lexical scope at the call (the `bound` callback of `walkLexicalScopes`); a bound
 * callee name is a local binding, never the import.
 */
export function holeCallName(
  call: NormNode,
  facts: HoleImportFacts | undefined,
  bound: (name: string) => boolean,
): HoleCallName {
  const NOT: HoleCallName = { kind: "not-hole" };
  // A collection declaration (`CollectionDecl`) is not a `Call` and has no callee, so it is not a hole call.
  if (facts === undefined || !Call.is(call)) return NOT;
  const callee = Call.callee(call);
  if (!Ident.is(callee)) return NOT;
  const head = Ident.name(callee);
  if (!facts.holeLocals.has(head)) return NOT;
  if (bound(head)) return { kind: "refused", reason: "shadowed" };
  const [nameNode, specNode, ...rest] = Call.args(call);
  const name = nameNode !== undefined && StrLit.is(nameNode) ? StrLit.value(nameNode) : undefined;
  if (name === undefined) return { kind: "refused", reason: "name-not-literal" };
  if (rest.length !== 0) return { kind: "refused", reason: "spec-not-literal", name };
  const spec = readHoleSpec(specNode);
  return spec.ok
    ? { kind: "hole", name, spec: spec.spec }
    : { kind: "refused", reason: spec.reason, name };
}
