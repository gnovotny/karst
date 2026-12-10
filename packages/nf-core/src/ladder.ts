/** Retained streaming-ladder value vocabulary: statement shapes, prop values and reference markers. */
import type { JsonValue } from "./json-value";
import type { EnumColorHue } from "./collection-roster";
export type RefMarker = { readonly $ref: string };
/** The inline-position segment of a `children` prop: `$child` names the element child whose
 *  rendered node sits at this position in the parent's inline flow. */
type ChildSegment = { readonly $child: string };

export type PropValue =
  | null
  | boolean
  | number
  | string
  | RefMarker
  | ChildSegment
  | readonly PropValue[]
  | { readonly [key: string]: PropValue };

/**
 * Checkpoint-only prop-path marker: a component's
 * prop value that is a fine-grained reactive read of a prop (or destructured
 * alias) member path — `props.task.title` / `{ task } … task.title`. `$prop`
 * names the root prop/alias, `path` the member chain (possibly empty for a bare
 * prop read). This is the wire vocabulary only; the JSX lowering that mints these
 * markers lives in graph normalize.
 */
export type PropPathMarker = { readonly $prop: string; readonly path: readonly string[] };

/**
 * A component prop value: `PropValue` widened with `PropPathMarker`,
 * recursing through arrays and records. Deliberately a SEPARATE type — `PropValue`
 * (the streaming-ladder wire prop) is NOT widened, so a `$prop` marker can never
 * leak onto the checkpoint/streaming-view prop surface.
 * Catalog and streaming projections consume this; it is not a compiled
 * component props type model.
 */
export type ComponentPropValue =
  | null
  | boolean
  | number
  | string
  | RefMarker
  | ChildSegment
  | PropPathMarker
  | readonly ComponentPropValue[]
  | { readonly [key: string]: ComponentPropValue };

/** Internal physical field vocabulary derived from collection descriptors. */
export type FieldType =
  | { readonly kind: "string" }
  /** `decimals` are the digits catalog views show after the decimal point, display metadata only. */
  | { readonly kind: "number"; readonly decimals?: number }
  | { readonly kind: "boolean" }
  | { readonly kind: "date" }
  | { readonly kind: "json" }
  | { readonly kind: "blob" }
  /** `colors` are the declared value colors, display metadata only; `enumValueColorsV1` resolves every value's. */
  | {
      readonly kind: "enum";
      readonly values: readonly string[];
      readonly colors?: Readonly<Record<string, EnumColorHue>>;
    }
  /**
   * A set of an enum's `values`, authored `type: "enum", multiple: true`: a JSON array stored in
   * the `json` column, in `values` order, and null when empty.
   */
  | {
      readonly kind: "enum-set";
      readonly values: readonly string[];
      readonly colors?: Readonly<Record<string, EnumColorHue>>;
    }
  | { readonly kind: "reference"; readonly entity: string };

/** Logical field constraints and creation default over an internal physical type. */
export interface FieldSpec {
  readonly type: FieldType;
  readonly optional?: true;
  readonly default?: JsonValue;
  readonly unique?: true;
  /**
   * A date field's stamp rule: `"create"` sets it to the insert's time unless the insert gives one;
   * `{ field, value }` holds when `field` reached `value` while it holds it, else empties it. Writes
   * keep it (`collection-runtime.ts`); it has no physical effect.
   */
  readonly stampWhen?: { readonly field: string; readonly value: string | boolean } | "create";
}

/** Logical relationship facts resolved from a collection descriptor. A join has
 * no stored field; its target field is the source collection's stored ID field. */
export type CollectionRelation =
  | {
      readonly kind: "relationship";
      readonly target: string;
      readonly sourceField: string;
      readonly targetField: "id";
      readonly required: boolean;
      readonly unique: boolean;
    }
  | {
      readonly kind: "join";
      readonly target: string;
      readonly on: string;
      readonly sourceField: "id";
      readonly targetField: string;
      readonly hasMany: boolean;
    };

/** `{ role }`: the caller holds a listed role. */
export interface AccessRoleRule {
  readonly role: string | readonly string[];
}

/** One rule of a collection's `access`; admission checks it (`collectionAccessRefusalV1`). */
export type AccessRule =
  | "public"
  | "authenticated"
  | "none"
  | "owner"
  | AccessRoleRule
  /** `equals` is `"$userId"`, the caller, or a literal of the field's type (a date is epoch ms). */
  | { readonly field: string; readonly equals: JsonValue }
  /** Dotted relationships and joins ending on a text field; `contains` as `equals`. */
  | { readonly path: string; readonly contains: string }
  | { readonly any: readonly AccessRule[] }
  | { readonly all: readonly AccessRule[] };

/** A field rule looks at the caller only. */
export type AccessFieldRule =
  | "authenticated"
  | "none"
  | AccessRoleRule
  | { readonly any: readonly AccessFieldRule[] }
  | { readonly all: readonly AccessFieldRule[] };

/** A collection's `access`: `write` covers whichever of `create`, `update` and `remove` it does not name. */
export interface CollectionAccess {
  readonly read?: AccessRule;
  readonly create?: AccessRule;
  readonly update?: AccessRule;
  readonly remove?: AccessRule;
  readonly write?: AccessRule;
  /** An optional text field: the row's owner. */
  readonly ownerField?: string;
  /** Per stored field, as on a collection; a missing key leaves that operation unrestricted. */
  readonly fields?: Readonly<
    Record<
      string,
      {
        readonly create?: AccessFieldRule;
        readonly update?: AccessFieldRule;
        readonly write?: AccessFieldRule;
      }
    >
  >;
}

/**
 * Internal collection schema projection. The retained `entity` tag identifies
 * structured data; authored source uses `collection(name, descriptors)`.
 */
export interface EntityStatement {
  readonly stmt: "entity";
  /** Exact collection literal; independent of the declaration's local binding. */
  readonly name: string;
  readonly fields: Readonly<Record<string, FieldSpec>>;
  /** Authored logical names. Present on descriptor-based collection statements. */
  readonly relations?: Readonly<Record<string, CollectionRelation>>;
  /**
   * The declared title field (`collection(name, fields, { title })`): one authored scalar
   * field. Display metadata only; it has no physical effect. Absent without a title.
   */
  readonly title?: string;
  /** The declared `access` option. It has no physical effect. Absent without one. */
  readonly access?: CollectionAccess;
}
