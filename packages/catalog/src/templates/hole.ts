import type { Component } from "solid-js";

/**
 * An icon component from `@lucide/solid`. A hole whose type, or a member of whose type, is
 * `LucideIcon` takes a Lucide icon name such as `"house"`; filling writes a default import of the
 * icon's own module (`@lucide/solid/icons/house`) as `HouseIcon`, and `HouseIcon` in the name's
 * place.
 */
export type LucideIcon = Component<{ class?: string }>;

/**
 * The optional second argument of `hole`, read statically by template preparation. Write it as an
 * object literal of literal members. Identical to `HoleSpec` in `@karst/nf-core`
 * (`template-holes.ts`), which owns its meaning.
 */
export interface HoleSpec {
  /** Slot kind; inferred from the type and placement when omitted. */
  readonly kind?:
    | "external-reference"
    | "literal"
    | "field-path"
    | "child-template"
    | "child-list"
    | "scope-binding"
    | "expression";
  /** The upstream slot this slot depends on, e.g. a field `of` a collection. */
  readonly of?: string;
  /** A child-template or child-list slot passes this parent slot fill to matching child slots. */
  readonly provides?: string;
  /** Canonical row accessor belonging to the provided collection. */
  readonly rows?: string;
  /** Library-only exact child template exports allowed in this family slot. */
  readonly templates?: readonly string[];
  /** Library-only named schema source supplying or validating this slot. */
  readonly from?: string;
  /** For `field-path` slots: which schema fields are offered. */
  readonly filter?:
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
  /** False omits a JSX attribute/child, or substitutes undefined in an expression. */
  readonly required?: boolean;
  /** What the slot means, shown to authors choosing a fill. */
  readonly doc?: string;
  /** Names the slot, with its `doc`'s first sentence, on a write result that hand-edits the instance's code. */
  readonly pointer?: true;
  /** `"<slot>=<value>"`: the slot applies only while that slot's literal fill is that value. */
  readonly when?: string;
}

/**
 * Template hole marker. A template is authoring material that the host prepares and fills; it is
 * never executed. Recognition is by resolved binding to this export (`holeImportFacts`), so the
 * body only exists to refuse a template that reaches execution unfilled.
 */
// oxlint-disable-next-line eslint/no-unused-vars -- the parameters are the published declaration; the body only refuses execution
export function hole<T>(name: string, spec?: HoleSpec): T {
  throw new Error(
    `template hole "${name}" must be filled before the program runs; templates never execute`,
  );
}

/**
 * Authoring-only object member value, array element or JSX attribute value: the filler keeps value
 * for true and removes the member, element or attribute for false.
 */
// oxlint-disable-next-line eslint/no-unused-vars -- the parameters are the published declaration; the body only refuses execution
export function optionalMember<const T>(enabled: boolean, value: T): T {
  throw new Error(
    "optional template members must be filled before the program runs; templates never execute",
  );
}

/**
 * Authoring-only Router key of this template instance. Filling replaces each call with a string
 * literal unique per instance and member address (for example `"RecordList i:k7f3a/root/0;"`), so
 * two instances of one template never share a Router `query` cache entry. Not a slot.
 */
export function instanceKey(): string {
  throw new Error(
    "template instance keys must be filled before the program runs; templates never execute",
  );
}
