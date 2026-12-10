import { recordCollectionDeclaration } from "./collection-collector";
import {
  runInstalledCollectionOperation,
  runInstalledCollectionTransaction,
} from "./collection-runtime";
import type { PgColumn, PgTableWithColumns } from "drizzle-orm/pg-core";
import type { PgRemoteDatabase } from "drizzle-orm/pg-proxy";

/**
 * Generated project declarations merge resolved, source-independent facts here.
 *
 * The installed checker re-checks, after a collection change, only modules that name an affected
 * collection (`affectedCollectionsV1`, `collectionTypingsUsesV1` in `@karst/authoring`): the
 * changed collections and those whose relationship or join fields reach them. A type here that
 * reads collection N's facts must read only N's registry and title entries and those of its
 * relationship and join targets; a type that reads another collection (a reverse relation, a union
 * over `CollectionName`) needs that rule widened first, as it is for `find`'s `rollups`, whose
 * literal `from`s it records.
 */
declare global {
  interface KarstCollectionRegistry {}
  interface KarstCollectionCapabilities {}
  /** Collection name → declared title field; titleless collections are absent. */
  interface KarstCollectionTitles {}
}

export type CollectionName = Extract<keyof KarstCollectionRegistry, string>;
export type BlobRef = { readonly ref: string; readonly name?: string };
/** Structural authoring type; the write validator owns lossless JSONB validation. */
type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

type ScalarType = "text" | "number" | "boolean" | "date";
type ScalarValue<T extends ScalarType> = T extends "text"
  ? string
  : T extends "number"
    ? number
    : T extends "boolean"
      ? boolean
      : Date;

type ScalarDescriptor<T extends ScalarType = ScalarType> = T extends ScalarType
  ? {
      readonly type: T;
      readonly required?: boolean;
      readonly unique?: boolean;
      readonly default?: T extends "date" ? number : ScalarValue<T>;
      /**
       * A date only: `"create"` stamps the time a record is created and no update changes it.
       * `{ status: "Resolved" }` stamps the time `status` reaches `"Resolved"` and empties the date
       * when it leaves; one other enum, boolean or text field and its value. Writes keep it: a
       * write that names the date while the value holds sets it.
       */
      readonly stampWhen?: T extends "date"
        ? Readonly<Record<string, string | boolean>> | "create"
        : never;
      /**
       * A number only: the digits catalog views and forms show after the decimal point, a whole
       * number from 0 to 10. `price: { type: "number", decimals: 2 }` shows 5.2 as 5.20.
       */
      readonly decimals?: T extends "number" ? number : never;
    }
  : never;

/**
 * A tag palette hue (`TAG_HUES`, `@karst/catalog/tag-palette`). This module's declarations are
 * emitted standalone for projects, so the union is spelled here; a type test keeps it equal.
 */
type TagHue = "blue" | "green" | "amber" | "purple" | "teal" | "orange" | "pink" | "red" | "gray";

type EnumDescriptor<V extends readonly [string, ...string[]] = readonly [string, ...string[]]> = {
  readonly type: "enum";
  readonly values: V;
  /** Colors of some values. Every other value takes a palette hue by its position in `values`. */
  readonly colors?: { readonly [K in V[number]]?: TagHue };
  /**
   * `true`: the field holds a set of `values`, an array such as `["Ana", "Ben"]`, and `where`
   * filters it with `includes`, `includes_any` and `exists`. It is not unique, and it cannot sort
   * or group.
   */
  readonly multiple?: true;
  readonly required?: boolean;
  readonly unique?: boolean;
  /** One value, or for a multiple enum a non-empty array of values. */
  readonly default?: V[number] | readonly [V[number], ...V[number][]];
};

type RelationshipDescriptor = {
  readonly type: "relationship";
  readonly collection: CollectionName;
  readonly required?: boolean;
  readonly unique?: boolean;
};

type JoinDescriptor = {
  readonly type: "join";
  readonly collection: CollectionName;
  readonly on: string;
  readonly hasMany?: boolean;
};

type BlobDescriptor = {
  readonly type: "blob";
  readonly required?: boolean;
  readonly unique?: boolean;
};

type JsonDescriptor = {
  readonly type: "json";
  readonly required?: boolean;
  readonly unique?: boolean;
  readonly default?: JsonValue;
};

/** Blob is present only when the generated project capability is enabled. */
export type CollectionField =
  | ScalarDescriptor
  | EnumDescriptor
  | RelationshipDescriptor
  | JoinDescriptor
  | JsonDescriptor
  // oxlint-disable-next-line typescript/no-redundant-type-constituents -- blob descriptors exist only when the project enables blob storage
  | (KarstCollectionCapabilities extends { readonly blob: true } ? BlobDescriptor : never);

type Facts<N extends CollectionName> = KarstCollectionRegistry[N];
type AuthoredKey<N extends CollectionName> = Extract<keyof Facts<N>, string>;
type Field<N extends CollectionName, K extends AuthoredKey<N>> = Facts<N>[K];
type RelationKey<N extends CollectionName> = {
  [K in AuthoredKey<N>]: Field<N, K> extends { readonly type: "relationship" | "join" } ? K : never;
}[AuthoredKey<N>];
type Target<D> = D extends { readonly collection: infer N extends CollectionName } ? N : never;
type RelationshipKey<N extends CollectionName> = {
  [K in AuthoredKey<N>]: Field<N, K> extends { readonly type: "relationship" } ? K : never;
}[AuthoredKey<N>];
type JoinOn<
  Source extends CollectionName,
  Owner extends CollectionName,
  Unique extends boolean = false,
> = {
  [K in RelationshipKey<Source>]: Field<Source, K> extends { readonly collection: Owner }
    ? Unique extends true
      ? Field<Source, K> extends { readonly unique: true }
        ? K
        : never
      : K
    : never;
}[RelationshipKey<Source>];

type NoExtra<D, Allowed> = D & Record<Exclude<keyof D, keyof Allowed>, never>;
type ValidField<Owner extends CollectionName, D> = D extends {
  readonly type: infer T extends ScalarType;
}
  ? NoExtra<D, ScalarDescriptor<T>>
  : D extends {
        readonly type: "enum";
        readonly values: infer V extends readonly [string, ...string[]];
      }
    ? NoExtra<D, EnumDescriptor<V>> &
        // A descriptor whose `multiple` is not a literal (the declared union) is checked at runtime.
        ("multiple" extends keyof D
          ? D extends { readonly multiple: true }
            ? { readonly default?: readonly [V[number], ...V[number][]]; readonly unique?: false }
            : unknown
          : { readonly default?: V[number] }) &
        (D extends {
          readonly colors: infer C;
        }
          ? { readonly colors: NoExtra<C, Record<V[number], unknown>> }
          : unknown)
    : D extends { readonly type: "relationship" }
      ? NoExtra<D, RelationshipDescriptor>
      : D extends {
            readonly type: "join";
            readonly collection: infer Source extends CollectionName;
          }
        ? NoExtra<D, JoinDescriptor> & {
            readonly on: JoinOn<
              Source,
              Owner,
              D extends { readonly hasMany: false } ? true : false
            >;
          }
        : D extends { readonly type: "blob" }
          ? NoExtra<D, BlobDescriptor>
          : D extends { readonly type: "json" }
            ? NoExtra<D, JsonDescriptor> & {
                readonly default?: D extends { readonly required: true }
                  ? Exclude<JsonValue, null>
                  : JsonValue;
              }
            : never;
type ValidFields<Owner extends CollectionName, F> = {
  readonly [K in keyof F]: F[K] extends CollectionField ? ValidField<Owner, F[K]> : never;
};

/**
 * Authored fields a collection title may name: text, number, boolean, date and enum fields. Fields
 * whose names are not known statically (a `Record<string, CollectionField>`, as the Collection
 * preset declares them) admit any name; normalization checks it (KST_COLLECTION_DECLARATIONS_INVALID).
 */
type TitleField<F> = string extends keyof F
  ? string
  : Extract<
      {
        [K in keyof F]: F[K] extends { readonly multiple: true }
          ? never
          : F[K] extends {
                readonly type: "text" | "number" | "boolean" | "date" | "enum";
              }
            ? K
            : never;
      }[keyof F],
      string
    >;

/** Fields whose names are not known statically (see `TitleField`) admit any name in a rule; admission checks it (KST_COLLECTION_ACCESS_INVALID). */
type AccessName<F, Known extends string> = string extends keyof F ? string : Known;
type AccessFieldNames<F> = Extract<keyof F, string>;
type AccessTextField<F> = {
  [K in AccessFieldNames<F>]: F[K] extends { readonly type: "text" } ? K : never;
}[AccessFieldNames<F>];
type AccessRelation<F> = {
  [K in AccessFieldNames<F>]: F[K] extends { readonly type: "relationship" | "join" } ? K : never;
}[AccessFieldNames<F>];
/** The stored keys a rule's `fields` names: a relationship's `<name>Id`, no join. */
type AccessStoredField<F> = {
  [K in AccessFieldNames<F>]: F[K] extends { readonly type: "relationship" }
    ? `${K}Id`
    : F[K] extends { readonly type: "join" }
      ? never
      : K;
}[AccessFieldNames<F>];
/** A field a literal can compare: a date as epoch ms, a null only on an optional field. */
type AccessLiteral<D> =
  | (D extends { readonly type: "text" | "relationship" }
      ? string
      : D extends { readonly type: "number" | "date" }
        ? number
        : D extends { readonly type: "boolean" }
          ? boolean
          : D extends { readonly type: "enum"; readonly values: infer V extends readonly string[] }
            ? V[number]
            : D extends { readonly type: "json" }
              ? JsonValue
              : never)
  | (D extends { readonly required: true } ? never : null);
type AccessFieldForm<F> = string extends keyof F
  ? { readonly field: string; readonly equals: JsonValue }
  :
      | { readonly field: "id"; readonly equals: string }
      | {
          [K in AccessFieldNames<F>]: F[K] extends
            | { readonly type: "join" | "blob" }
            | { readonly multiple: true }
            ? never
            : {
                readonly field: F[K] extends { readonly type: "relationship" } ? `${K}Id` : K;
                readonly equals: AccessLiteral<F[K]>;
              };
        }[AccessFieldNames<F>];
type AccessRoleRule = { readonly role: string | readonly string[] };
/**
 * One rule. `equals` and `contains` take `"$userId"`, the caller, or a literal. A path follows
 * relationships and joins, at most 3, to a text field of the last collection.
 */
export type CollectionAccessRule<F> =
  | "public"
  | "authenticated"
  | "none"
  | "owner"
  | AccessRoleRule
  | AccessFieldForm<F>
  | {
      readonly path: AccessName<F, `${AccessRelation<F>}.${string}` | AccessTextField<F>>;
      readonly contains: string;
    }
  | { readonly any: readonly CollectionAccessRule<F>[] }
  | { readonly all: readonly CollectionAccessRule<F>[] };
/** A field rule looks at the caller only. */
export type CollectionAccessFieldRule =
  | "authenticated"
  | "none"
  | AccessRoleRule
  | { readonly any: readonly CollectionAccessFieldRule[] }
  | { readonly all: readonly CollectionAccessFieldRule[] };
/**
 * Who may read and write this collection's rows. `write` covers whichever of `create`, `update` and
 * `remove` the rule does not name. `ownerField` names an optional text field with no default, which `"owner"` compares.
 */
export interface CollectionAccess<F> {
  readonly read?: CollectionAccessRule<F>;
  readonly create?: CollectionAccessRule<F>;
  readonly update?: CollectionAccessRule<F>;
  readonly remove?: CollectionAccessRule<F>;
  readonly write?: CollectionAccessRule<F>;
  readonly ownerField?: AccessName<
    F,
    {
      [K in AccessTextField<F>]: F[K] extends
        | { readonly required: true }
        | { readonly default: unknown }
        ? never
        : K;
    }[AccessTextField<F>]
  >;
  readonly fields?: {
    readonly [K in AccessName<F, AccessStoredField<F>>]?: {
      readonly create?: CollectionAccessFieldRule;
      readonly update?: CollectionAccessFieldRule;
      readonly write?: CollectionAccessFieldRule;
    };
  };
}

/** Collection options. `title` names the field that labels a record; `access` is plain literal data. */
export interface CollectionOptions<F> {
  readonly title?: TitleField<F>;
  readonly access?: CollectionAccess<F>;
}

/** A declaration marker. It has no database methods or runtime authority. */
const declarationMarker: unique symbol = Symbol("karst.collection");
export interface CollectionDeclaration<Name extends string, Fields> {
  readonly name: Name;
  readonly fields: Fields;
  readonly title?: string;
  readonly access?: unknown;
  readonly __karstCollectionDeclaration: typeof declarationMarker;
}

export function collection<
  const N extends CollectionName,
  const F extends Record<string, CollectionField>,
>(
  name: N,
  fields: F & ValidFields<N, F>,
  options?: CollectionOptions<F>,
): CollectionDeclaration<N, F> {
  const declaration = Object.freeze<CollectionDeclaration<N, F>>({
    name,
    fields,
    ...(options?.title === undefined ? {} : { title: options.title }),
    ...(options?.access === undefined ? {} : { access: options.access }),
    __karstCollectionDeclaration: declarationMarker,
  });
  recordCollectionDeclaration(declaration);
  return declaration;
}

type FieldValue<D> = D extends { readonly type: "text" }
  ? string
  : D extends { readonly type: "number" }
    ? number
    : D extends { readonly type: "boolean" }
      ? boolean
      : D extends { readonly type: "date" }
        ? Date
        : D extends {
              readonly type: "enum";
              readonly multiple: true;
              readonly values: infer V extends readonly string[];
            }
          ? readonly V[number][]
          : D extends { readonly type: "enum"; readonly values: infer V extends readonly string[] }
            ? V[number]
            : D extends { readonly type: "blob" }
              ? BlobRef
              : D extends { readonly type: "json" }
                ? Exclude<JsonValue, null>
                : D extends { readonly type: "relationship" }
                  ? string
                  : never;

type AppStored<N extends CollectionName> = {
  [
    K in AuthoredKey<N> as Field<N, K> extends { readonly type: "relationship" }
      ? `${K}Id`
      : Field<N, K> extends { readonly type: "join" }
        ? never
        : K
  ]: FieldValue<Field<N, K>>;
};
type Stored<N extends CollectionName> = { id: string } & AppStored<N>;
type Writable<N extends CollectionName> = AppStored<N>;
type StoredKey<N extends CollectionName> = Extract<keyof Stored<N>, string>;
type WritableKey<N extends CollectionName> = Extract<keyof Writable<N>, string>;
type AuthoredOfStored<N extends CollectionName, K extends WritableKey<N>> = {
  [A in AuthoredKey<N>]: Field<N, A> extends { readonly type: "relationship" }
    ? K extends `${A}Id`
      ? Field<N, A>
      : never
    : K extends A
      ? Field<N, A>
      : never;
}[AuthoredKey<N>];
type RequiredKey<N extends CollectionName> = {
  [K in WritableKey<N>]: AuthoredOfStored<N, K> extends { readonly required: true }
    ? AuthoredOfStored<N, K> extends { readonly default: unknown }
      ? never
      : K
    : never;
}[WritableKey<N>];
type OptionalKey<N extends CollectionName> = Exclude<WritableKey<N>, RequiredKey<N>>;
type AllowsNull<N extends CollectionName, K extends WritableKey<N>> =
  AuthoredOfStored<N, K> extends { readonly required: true } ? never : null;

/** Logical create input; resolve each selected collection before mapping its fields. */
export type CreateData<N extends CollectionName> = N extends CollectionName
  ? {
      [K in RequiredKey<N>]: Writable<N>[K];
    } & {
      [K in OptionalKey<N>]?: Writable<N>[K] | AllowsNull<N, K>;
    }
  : never;

/** Logical patch input; no identity or loaded relation is writable. */
export type PatchData<N extends CollectionName> = {
  [K in WritableKey<N>]?: Writable<N>[K] | AllowsNull<N, K>;
};

/** `update` and `updateMany` input: a patch, and `{ $inc: n }` on a number field. */
export type UpdateData<N extends CollectionName> = {
  [K in WritableKey<N>]?:
    | Writable<N>[K]
    | AllowsNull<N, K>
    | (AuthoredOfStored<N, K> extends { readonly type: "number" } ? { $inc: number } : never);
};

type PhysicalValue<N extends CollectionName, K extends StoredKey<N>> = K extends "id"
  ? Stored<N>[K]
  : Stored<N>[K] | null;
export type StoredResult<N extends CollectionName> = {
  [K in StoredKey<N>]: PhysicalValue<N, K>;
};

type Comparable<D> = {
  equals?: D | null;
  not_equals?: D | null;
  in?: readonly (D | null)[];
  not_in?: readonly (D | null)[];
  exists?: boolean;
};
type Ordered<D> = { greater_than?: D; greater_than_equal?: D; less_than?: D; less_than_equal?: D };
type TextOps = { contains?: string; like?: string; not_like?: string };
/**
 * Whole UTC days from today or calendar months from this one, both inclusive: `days: { from: -6 }`
 * is the last seven days with today, `months: { from: -1, to: -1 }` is last month.
 */
type DayOps =
  | { days?: { from?: number; to?: number }; months?: never }
  | { months?: { from?: number; to?: number }; days?: never };
type AuthoredKindOfStored<N extends CollectionName, K extends StoredKey<N>> =
  K extends WritableKey<N>
    ? AuthoredOfStored<N, K>
    : { readonly type: K extends "id" ? "relationship" : "number" };
/**
 * A multiple enum's filters: `includes` one value, `includes_any` of a list, `exists` some value.
 * "All of" is an `and` of `includes`.
 */
/** A multiple enum's descriptor; false for `never`, an unknown collection's field. */
type IsMultiple<D> = [D] extends [never]
  ? false
  : D extends { readonly multiple: true }
    ? true
    : false;
type SetOps<D> = D extends { readonly values: infer V extends readonly string[] }
  ? { includes?: V[number]; includes_any?: readonly V[number][]; exists?: boolean }
  : never;
type Operator<N extends CollectionName, K extends StoredKey<N>> =
  AuthoredKindOfStored<N, K> extends { readonly type: "blob" }
    ? { exists?: boolean }
    : Comparable<Stored<N>[K]> &
        (AuthoredKindOfStored<N, K> extends { readonly type: "number" | "date" }
          ? Ordered<Stored<N>[K]>
          : {}) &
        (AuthoredKindOfStored<N, K> extends { readonly type: "text" } ? TextOps : {}) &
        (AuthoredKindOfStored<N, K> extends { readonly type: "date" } ? DayOps : {});
/**
 * A bare value is `equals`; a json field's object is data, so json and blob take operators only,
 * as a multiple enum does.
 */
type Condition<N extends CollectionName, K extends StoredKey<N>> =
  | Operator<N, K>
  | (AuthoredKindOfStored<N, K> extends { readonly type: "json" | "blob" }
      ? never
      : Stored<N>[K] | null);

type RelationFilter<N extends CollectionName, K extends RelationKey<N>> =
  Field<N, K> extends { readonly type: "join"; readonly hasMany: false }
    ? Where<Target<Field<N, K>>>
    : Field<N, K> extends { readonly type: "join" }
      ? {
          some?: Where<Target<Field<N, K>>>;
          none?: Where<Target<Field<N, K>>>;
          every?: Where<Target<Field<N, K>>>;
        }
      : Where<Target<Field<N, K>>>;

export type Where<N extends CollectionName> = {
  and?: readonly Where<N>[];
  or?: readonly Where<N>[];
} & {
  // One test of the collection's set keys, not a branch in every field's condition: the extra
  // branch cost every project's where about 10% more type instantiations.
  [K in StoredKey<N>]?: K extends SetKey<N>
    ? SetOps<Field<N, K & AuthoredKey<N>>>
    : Condition<N, K>;
} & { [K in RelationKey<N>]?: RelationFilter<N, K> };
/** The collection's multiple enums, which hold several values. */
type SetKey<N extends CollectionName> = {
  [K in AuthoredKey<N>]: Field<N, K> extends { readonly multiple: true } ? K : never;
}[AuthoredKey<N>];

/** One stored field each, never a multiple enum, which holds several values. */
export type Sort<N extends CollectionName> = readonly {
  [K in StoredKey<N>]: IsMultiple<AuthoredKindOfStored<N, K>> extends true
    ? never
    : { [P in K]: "asc" | "desc" } & { [P in Exclude<StoredKey<N>, K>]?: never };
}[StoredKey<N>][];

export type Select<N extends CollectionName> = {
  [K in StoredKey<N>]?: true;
} & {
  [K in RelationKey<N>]?: true | RelationSelect<N, K>;
};
type RelationSelect<N extends CollectionName, K extends RelationKey<N>> =
  Field<N, K> extends { readonly type: "join"; readonly hasMany: false }
    ? { select?: Select<Target<Field<N, K>>>; where?: Where<Target<Field<N, K>>> }
    : Field<N, K> extends { readonly type: "join" }
      ? {
          select?: Select<Target<Field<N, K>>>;
          where?: Where<Target<Field<N, K>>>;
          sort?: Sort<Target<Field<N, K>>>;
          limit?: number | null;
          offset?: number;
        }
      : { select?: Select<Target<Field<N, K>>>; where?: Where<Target<Field<N, K>>> };

type ExactRelationSelect<N extends CollectionName, K extends RelationKey<N>, O> = O extends true
  ? true
  : O extends object
    ? {
        [P in keyof O]: P extends "select"
          ? ExactSelect<Target<Field<N, K>>, O[P]>
          : P extends keyof RelationSelect<N, K>
            ? RelationSelect<N, K>[P]
            : never;
      }
    : never;

type ExactSelect<N extends CollectionName, S> = S extends object
  ? {
      [K in keyof S]: K extends StoredKey<N>
        ? true
        : K extends RelationKey<N>
          ? ExactRelationSelect<N, K, S[K]>
          : never;
    }
  : S;

type SelectedRelation<N extends CollectionName, K extends RelationKey<N>, O> =
  Field<N, K> extends { readonly type: "join"; readonly hasMany: false }
    ? Selected<Target<Field<N, K>>, O extends { readonly select: infer S } ? S : undefined> | null
    : Field<N, K> extends { readonly type: "join" }
      ? Selected<Target<Field<N, K>>, O extends { readonly select: infer S } ? S : undefined>[]
      : Selected<
          Target<Field<N, K>>,
          O extends { readonly select: infer S } ? S : undefined
        > | null;

export type Selected<N extends CollectionName, S = undefined> = [S] extends [undefined]
  ? StoredResult<N>
  : { [K in Extract<keyof S, StoredKey<N>>]: PhysicalValue<N, K> } & {
      [K in Extract<keyof S, RelationKey<N>>]: SelectedRelation<N, K, S[K]>;
    };

type TitleDescriptor<N extends CollectionName> = N extends keyof KarstCollectionTitles
  ? KarstCollectionTitles[N] extends keyof Facts<N>
    ? Facts<N>[KarstCollectionTitles[N]]
    : never
  : never;
/** A label keeps the title field's type; without a title, or for a null title, it is the id. */
export type RecordLabel<N extends CollectionName> = N extends CollectionName
  ? [TitleDescriptor<N>] extends [never]
    ? string
    : FieldValue<TitleDescriptor<N>> | string
  : never;
/** `field`: the target's title field, present when the label is its value. */
type LabelEntry<N extends CollectionName> = N extends CollectionName
  ? [TitleDescriptor<N>] extends [never]
    ? { label: RecordLabel<N>; collection: N }
    : {
        label: RecordLabel<N>;
        collection: N;
        field?: N extends keyof KarstCollectionTitles ? KarstCollectionTitles[N] : never;
      }
  : never;
/** Keyed by stored key (`owner` → `ownerId`); a null relationship has no entry. */
type RowLabels<N extends CollectionName, S> = {
  [
    K in RelationshipKey<N> as [S] extends [undefined]
      ? `${K}Id`
      : `${K}Id` extends keyof S
        ? `${K}Id`
        : never
  ]?: LabelEntry<Target<Field<N, K>>>;
};
/** The members a `labels: true` read adds to each row. */
export type Labeled<N extends CollectionName, S = undefined> = {
  _labels: RowLabels<N, S>;
  _label: RecordLabel<N>;
};
type Read<N extends CollectionName, S, L> = L extends true
  ? Selected<N, S> & Labeled<N, S>
  : Selected<N, S>;
/** The stored keys of `F`'s relationships to `N` (`customer` → `customerId`): a rollup's `on`. */
type LinkKey<F extends CollectionName, N extends CollectionName> = {
  [K in RelationshipKey<F>]: Target<Field<F, K>> extends N ? `${K}Id` : never;
}[RelationshipKey<F>];
/** A `where` over `F`'s stored fields only: a rollup's `where` takes no relation path. */
type StoredWhere<F extends CollectionName> = {
  and?: readonly StoredWhere<F>[];
  or?: readonly StoredWhere<F>[];
} & { [K in StoredKey<F>]?: Condition<F, K> } & { [K in RelationKey<F>]?: never };
/**
 * One field of one linked record: `latest` (or `earliest`) names a field of `F` other than a json or
 * blob field, `by` the number or date field that orders the records. The record with the greatest
 * (least) `by` gives the value, the greater (lesser) id among equal ones; a record whose `by` is null
 * is skipped. It names no measure, as a measure names no pick: an entry holds one or the other.
 */
type LinkedPick<F extends CollectionName> = OneOf<{
  latest: PickKey<F>;
  earliest: PickKey<F>;
}> & {
  by: NumberKey<F> | DateKey<F>;
  count?: never;
  sum?: never;
  average?: never;
  min?: never;
  max?: never;
};
/**
 * A rollup over the records of `F` linking to `N`: `from`, `on`, one measure as in `aggregate`,
 * `count: "all"` or a `LinkedPick`, and a `where` over `F`'s stored fields. A measure as in `aggregate` or
 * a pick takes `F`'s read rule, so it counts, totals or picks only among the records the caller may
 * read; `count: "all"` takes none and counts every linked record that matches `where`, as a
 * capacity needs. It reads `F`'s facts alone, so `find` types each rollup by its own `from` and a
 * module's diagnostics read only the collections it names (`collectionTypingsUsesV1` records each
 * literal `from`).
 */
export type RollupFrom<
  N extends CollectionName,
  F extends CollectionName = CollectionName,
> = F extends CollectionName
  ? { from: F; on: LinkKey<F, N>; where?: StoredWhere<F> } & (
      | (Measure<F, true | "all"> & { by?: never; latest?: never; earliest?: never })
      | LinkedPick<F>
    )
  : never;
/**
 * `find`'s and `findById`'s `rollups`: each entry typed by its own `from`, and no name of `N`'s fields or relations,
 * which share the row (`__proto__` neither).
 */
type Rollups<N extends CollectionName, R> = {
  [K in keyof R]: K extends StoredKey<N> | RelationKey<N> | "__proto__"
    ? never
    : R[K] extends { readonly from: infer F extends CollectionName }
      ? RollupFrom<N, F>
      : { from: CollectionName };
};
/** A count or sum over no records is 0; the others, and a pick over none, are null. */
type RollupValue<R> = R extends { readonly from: infer F extends CollectionName }
  ? R extends { readonly count: true | "all" } | { readonly sum: string }
    ? number
    : R extends
          | { readonly min: infer K }
          | { readonly max: infer K }
          | { readonly latest: infer K }
          | { readonly earliest: infer K }
      ? PhysicalValue<F, Extract<K, StoredKey<F>>> | null
      : number | null
  : never;
/** The member a `rollups` read adds to each row: each rollup's value by its name. */
export type RolledUp<R> = [keyof R] extends [never]
  ? {}
  : { _rollups: { -readonly [K in keyof R]: RollupValue<R[K]> } };

type Named<N extends CollectionName> = { collection: N };
type Selection<N extends CollectionName, S> = { select?: S & ExactSelect<N, S> };
type ById = { id: string };
export type BulkResult = { count: number };

export function find<
  const N extends CollectionName,
  const S extends Select<N> | undefined = undefined,
  const L extends boolean = false,
  const R extends Rollups<N, R> = {},
>(
  options: Named<N> & {
    where?: Where<N>;
    sort?: Sort<N>;
    limit?: number | null;
    offset?: number;
    labels?: L;
    rollups?: R;
  } & Selection<N, S>,
): Promise<(Read<N, S, L> & RolledUp<R>)[]> {
  return runInstalledCollectionOperation("find", options);
}
/**
 * Picker options for a to-one relationship: `field` is its stored key (`contactId`). Reads the
 * target's ids and labels, at most 500 (KST_RELATIONSHIP_OPTIONS_TOO_MANY above), sorted by label.
 */
export function relationshipOptions<const N extends CollectionName>(
  options: Named<N> & { field: `${RelationshipKey<N>}Id` },
): Promise<readonly { value: string; label: string }[]> {
  return runInstalledCollectionOperation("relationshipOptions", options);
}
export function findById<
  const N extends CollectionName,
  const S extends Select<N> | undefined = undefined,
  const L extends boolean = false,
  const R extends Rollups<N, R> = {},
>(
  options: Named<N> & ById & { labels?: L; rollups?: R } & Selection<N, S>,
): Promise<(Read<N, S, L> & RolledUp<R>) | null> {
  return runInstalledCollectionOperation("findById", options);
}
export function findOne<
  const N extends CollectionName,
  const S extends Select<N> | undefined = undefined,
  const L extends boolean = false,
>(
  options: Named<N> & { where?: Where<N>; sort?: Sort<N>; labels?: L } & Selection<N, S>,
): Promise<Read<N, S, L> | null> {
  return runInstalledCollectionOperation("findOne", options);
}
export function count<const N extends CollectionName>(
  options: Named<N> & { where?: Where<N> },
): Promise<number> {
  return runInstalledCollectionOperation("count", options);
}
/** The stored fields a rollup's pick takes: a multiple enum's pick is its array. */
type PickKey<N extends CollectionName> = {
  [K in StoredKey<N>]: AuthoredKindOfStored<N, K> extends { readonly type: "json" | "blob" }
    ? never
    : K;
}[StoredKey<N>];
/** The stored fields `groupBy` and `distinct` take. */
type GroupKey<N extends CollectionName> = {
  [K in PickKey<N>]: IsMultiple<AuthoredKindOfStored<N, K>> extends true ? never : K;
}[PickKey<N>];
type NumberKey<N extends CollectionName> = {
  [K in StoredKey<N>]: AuthoredKindOfStored<N, K> extends { readonly type: "number" } ? K : never;
}[StoredKey<N>];
type DateKey<N extends CollectionName> = {
  [K in StoredKey<N>]: AuthoredKindOfStored<N, K> extends { readonly type: "date" } ? K : never;
}[StoredKey<N>];
type OneOf<T> = {
  [K in keyof T]: { [P in K]: T[P] } & { [P in Exclude<keyof T, K>]?: never };
}[keyof T];
/** A count, or one operation on one field. A rollup's count also takes `"all"`. */
type Measure<N extends CollectionName, C = true> = OneOf<{
  count: C;
  sum: NumberKey<N>;
  average: NumberKey<N>;
  min: NumberKey<N> | DateKey<N>;
  max: NumberKey<N> | DateKey<N>;
}>;
type MeasureValue<N extends CollectionName, M> = M extends { readonly count: true }
  ? number
  : M extends { readonly min: infer K } | { readonly max: infer K }
    ? PhysicalValue<N, Extract<K, StoredKey<N>>>
    : number | null;
type AggregateRow<N extends CollectionName, G extends readonly string[], M> = {
  [K in Extract<G[number], StoredKey<N>>]: PhysicalValue<N, K>;
} & { -readonly [K in keyof M]: MeasureValue<N, M[K]> };
/** A sort entry names one group field or measure. */
type GroupSort<K extends string> = readonly {
  [P in K]: { [Q in P]: "asc" | "desc" } & { [Q in Exclude<K, P>]?: never };
}[K][];
/** With no group fields there is one row, so `sort` and `limit` have no meaning. */
type GroupOrder<G extends readonly string[], M> = G extends readonly []
  ? { sort?: never; limit?: never }
  : { sort?: GroupSort<G[number] | Extract<keyof M, string>>; limit?: number | null };

/**
 * One statement and one row per group. `measures` names each result member: `{ count: true }`,
 * `{ sum: field }`, `{ average: field }`, `{ min: field }` or `{ max: field }`. With no `groupBy` it
 * returns one row, where a `sum`, `average`, `min` or `max` over no records is null.
 */
export function aggregate<
  const N extends CollectionName,
  const M extends Readonly<Record<string, Measure<N>>>,
  const G extends readonly GroupKey<N>[] = readonly [],
>(
  options: Named<N> & {
    where?: Where<N>;
    groupBy?: G;
    measures: M & { readonly [K in G[number]]?: never };
  } & GroupOrder<G, M>,
): Promise<G extends readonly [] ? [AggregateRow<N, G, M>] : AggregateRow<N, G, M>[]> {
  return runInstalledCollectionOperation("aggregate", options);
}
/** Each value of `field` once, a null included, ordered by the value (`asc` by default). */
export function distinct<const N extends CollectionName, const F extends GroupKey<N>>(
  options: Named<N> & {
    field: F;
    where?: Where<N>;
    sort?: "asc" | "desc";
    limit?: number | null;
  },
): Promise<PhysicalValue<N, Extract<F, StoredKey<N>>>[]> {
  return runInstalledCollectionOperation("distinct", options);
}
export function create<
  const N extends CollectionName,
  const S extends Select<N> | undefined = undefined,
>(options: Named<N> & { data: CreateData<N> } & Selection<N, S>): Promise<Selected<N, S>> {
  return runInstalledCollectionOperation("create", options);
}
export function update<
  const N extends CollectionName,
  const S extends Select<N> | undefined = undefined,
>(
  options: Named<N> & ById & { where?: Where<N>; data: UpdateData<N> } & Selection<N, S>,
): Promise<Selected<N, S>> {
  return runInstalledCollectionOperation("update", options);
}
export function remove<
  const N extends CollectionName,
  const S extends Select<N> | undefined = undefined,
>(options: Named<N> & ById & Selection<N, S>): Promise<Selected<N, S>> {
  return runInstalledCollectionOperation("remove", options);
}
export function createMany<const N extends CollectionName>(
  options: Named<N> & { data: readonly CreateData<N>[] },
): Promise<BulkResult> {
  return runInstalledCollectionOperation("createMany", options);
}
export function updateMany<const N extends CollectionName>(
  options: Named<N> & { where: Where<N>; data: UpdateData<N> },
): Promise<BulkResult> {
  return runInstalledCollectionOperation("updateMany", options);
}
export function removeMany<const N extends CollectionName>(
  options: Named<N> & { where: Where<N> },
): Promise<BulkResult> {
  return runInstalledCollectionOperation("removeMany", options);
}
/**
 * Groups the callback's writes: they save together when it returns and none save if it throws. A
 * failed operation the callback catches keeps the writes before it. Nested, it is a savepoint.
 */
export function transaction<T>(callback: () => Promise<T>): Promise<T> {
  return runInstalledCollectionTransaction(callback);
}

type ColumnConfig<
  N extends string,
  D,
  NotNull extends boolean,
  HasDefault extends boolean,
  Primary extends boolean = false,
> = {
  readonly name: string;
  readonly tableName: N;
  readonly dataType: "custom";
  readonly data: D;
  readonly driverParam: unknown;
  readonly notNull: NotNull;
  readonly hasDefault: HasDefault;
  readonly isPrimaryKey: Primary;
  readonly isAutoincrement: false;
  readonly hasRuntimeDefault: false;
  readonly enumValues: undefined;
  readonly identity: undefined;
  readonly generated: undefined;
};
type Column<
  N extends string,
  D,
  NotNull extends boolean,
  HasDefault extends boolean,
  Primary extends boolean = false,
> = PgColumn<"custom", ColumnConfig<N, D, NotNull, HasDefault, Primary>, {}>;
type NativeColumns<N extends CollectionName> = {
  id: Column<N, string, true, true, true>;
} & { [K in WritableKey<N>]: Column<N, Writable<N>[K], false, false> };

/** Native schema export type; all application columns are physically nullable. */
export type CollectionTable<N extends CollectionName> = PgTableWithColumns<{
  readonly name: N;
  readonly schema: undefined;
  readonly columns: NativeColumns<N>;
  readonly dialect: "pg";
  readonly isAlias: false;
}>;

/** Accounted native builder roster; no transaction or session handle is exposed. */
export type CollectionDrizzle = Pick<
  PgRemoteDatabase,
  | "select"
  | "selectDistinct"
  | "selectDistinctOn"
  | "insert"
  | "update"
  | "delete"
  | "execute"
  | "$with"
  | "with"
>;

/** The installed database's real Drizzle instance, shared with the collection operations. */
export let drizzle: CollectionDrizzle = unboundDrizzle();

function unboundDrizzle(): CollectionDrizzle {
  return new Proxy({} as CollectionDrizzle, {
    get() {
      throw Object.assign(
        new Error(
          "KST_CAPABILITY_USED_OUTSIDE_REQUEST: database operations require an active admitted server invocation",
        ),
        {
          code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
          fault: "user",
          [Symbol.for("solid.SafeError")]: true,
        },
      );
    },
  });
}

/** @internal Binding hook; omitted from the authored package's public export roster. */
export function setCollectionDrizzle(database: CollectionDrizzle | undefined): void {
  drizzle = database ?? unboundDrizzle();
}
