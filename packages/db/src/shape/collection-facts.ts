import { sha256Hex } from "@karst/crypto";
import type {
  CollectionAccess,
  CollectionRelation,
  EntityStatement,
  FieldSpec,
  JsonValue,
} from "@karst/nf-core";

import type { EntityProjectionView } from "./projection";
import { shapePlanErrorMetadata } from "./refusal";

/** Serialized facts shared by generated public types and the authorized runtime. */
export interface CollectionFieldFact {
  readonly physicalName: string;
  readonly kind:
    | "id"
    | "text"
    | "number"
    | "boolean"
    | "date"
    | "blob"
    | "json"
    | "enum"
    | "enum-set"
    | "relationship-id";
  readonly required: boolean;
  readonly unique: boolean;
  readonly default?: JsonValue;
  readonly enumValues?: readonly string[];
  readonly target?: string;
  /** A date field's stamp rule (`FieldSpec.stampWhen`, `@karst/nf-core`). */
  readonly stampWhen?: { readonly field: string; readonly value: string | boolean } | "create";
}

/** Exact descriptor data, independent of a declaration's local binding name. */
export type CollectionDescriptorFact =
  | {
      readonly type: "text";
      readonly required: boolean;
      readonly unique: boolean;
      readonly default?: string;
    }
  | {
      readonly type: "number";
      readonly required: boolean;
      readonly unique: boolean;
      readonly default?: number;
      /** The digits catalog views show after the decimal point, display metadata only. */
      readonly decimals?: number;
    }
  | {
      readonly type: "boolean";
      readonly required: boolean;
      readonly unique: boolean;
      readonly default?: boolean;
    }
  | {
      readonly type: "date";
      readonly required: boolean;
      readonly unique: boolean;
      readonly default?: number;
      /** As declared: the one field it watches and the value that stamps it. */
      readonly stampWhen?: Readonly<Record<string, string | boolean>> | "create";
    }
  | { readonly type: "blob"; readonly required: boolean; readonly unique: boolean }
  | {
      readonly type: "json";
      readonly required: boolean;
      readonly unique: boolean;
      readonly default?: JsonValue;
    }
  | {
      readonly type: "enum";
      readonly values: readonly string[];
      /** Declared value colors only; `enumValueColorsV1` (`@karst/nf-core`) resolves every value's. */
      readonly colors?: Readonly<Record<string, string>>;
      readonly required: boolean;
      readonly unique: boolean;
      readonly default?: string;
    }
  | {
      readonly type: "enum";
      /** A set of `values`, stored as a JSON array in `values` order. */
      readonly multiple: true;
      readonly values: readonly string[];
      readonly colors?: Readonly<Record<string, string>>;
      readonly required: boolean;
      readonly unique: false;
      readonly default?: readonly string[];
    }
  | {
      readonly type: "relationship";
      readonly collection: string;
      readonly required: boolean;
      readonly unique: boolean;
    }
  | {
      readonly type: "join";
      readonly collection: string;
      readonly on: string;
      readonly hasMany: boolean;
    };

export interface CollectionRelationFact {
  readonly kind: "relationship" | "join";
  readonly target: string;
  readonly sourceField: string;
  readonly targetField: string;
  readonly sourcePhysicalField: string;
  readonly targetPhysicalField: string;
  readonly cardinality: "one" | "many";
  readonly required?: boolean;
  readonly unique?: boolean;
  readonly on?: string;
}

export interface CollectionView {
  readonly key: string;
  readonly entity: string;
  readonly physicalTable: string;
  readonly idField: "id";
  readonly fields: Readonly<Record<string, CollectionFieldFact>>;
  readonly relations: Readonly<Record<string, CollectionRelationFact>>;
  readonly descriptors: Readonly<Record<string, CollectionDescriptorFact>>;
  /** The declared title field; display metadata with no physical effect. */
  readonly title?: string;
  /** The declared access rule; it has no physical effect. */
  readonly access?: CollectionAccess;
}

/** A single edge; recursive relation paths compose from this finite roster. */
export interface RelationPathRow extends CollectionRelationFact {
  readonly collection: string;
  readonly relation: string;
}

export interface NativeCollectionExport {
  /** Exact string-named export, including names that are not JS identifiers. */
  readonly name: string;
  readonly physicalTable: string;
  readonly columns: Readonly<Record<string, string>>;
}

export interface CollectionProjectionFacts {
  readonly generation: string;
  readonly relationDigest: string;
  readonly collections: Readonly<Record<string, CollectionView>>;
  readonly relationPaths: readonly RelationPathRow[];
  readonly nativeExports: readonly NativeCollectionExport[];
  /** Observed usage only; serving policy grants blob capability separately. */
  readonly usesBlob: boolean;
}

const ordered = <T>(entries: readonly (readonly [string, T])[]): Readonly<Record<string, T>> =>
  Object.freeze(Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));

/**
 * Descriptors in the declaration's order, which forms and default columns follow: a relationship
 * stands where its stored key is declared, and joins, which store nothing, follow in their order.
 */
function declared(
  entity: EntityStatement,
  scalars: ReadonlyMap<string, CollectionDescriptorFact>,
  linked: ReadonlyMap<string, CollectionDescriptorFact>,
): Readonly<Record<string, CollectionDescriptorFact>> {
  const relationAt = new Map(
    Object.entries(entity.relations ?? {}).flatMap(([name, relation]) =>
      relation.kind === "relationship" ? [[relation.sourceField, name] as const] : [],
    ),
  );
  const entries: Array<readonly [string, CollectionDescriptorFact]> = [];
  for (const name of Object.keys(entity.fields)) {
    const relation = relationAt.get(name);
    if (relation !== undefined) entries.push([relation, linked.get(relation)!]);
    else if (scalars.has(name)) entries.push([name, scalars.get(name)!]);
  }
  for (const [name, descriptor] of linked)
    if (!entries.some(([placed]) => placed === name)) entries.push([name, descriptor]);
  return Object.freeze(Object.fromEntries(entries));
}

const digest = (domain: string, value: unknown): string =>
  sha256Hex(`${domain}-v1\0${JSON.stringify(value)}`);

const inconsistent = (detail: string): Error =>
  Object.assign(
    new Error(`KST_DATABASE_EXECUTION_FAILED: collection projection disagreement: ${detail}`),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      name: "ShapeProjectionError",
      fault: "system" as const,
      repair: {
        id: "report-system-fault" as const,
        params: { component: "shape-projection", phase: "collection-facts" },
      },
    },
  );

const fieldKind = (spec: FieldSpec): CollectionFieldFact["kind"] =>
  spec.type.kind === "string"
    ? "text"
    : spec.type.kind === "reference"
      ? "relationship-id"
      : spec.type.kind;

const fieldFact = (spec: FieldSpec, physicalName: string): CollectionFieldFact =>
  Object.freeze({
    physicalName,
    kind: fieldKind(spec),
    required: spec.optional !== true,
    unique: spec.unique === true,
    ...(spec.default === undefined ? {} : { default: spec.default }),
    ...(spec.type.kind === "enum" || spec.type.kind === "enum-set"
      ? { enumValues: Object.freeze([...spec.type.values]) }
      : {}),
    ...(spec.type.kind === "reference" ? { target: spec.type.entity } : {}),
    ...(spec.stampWhen === undefined
      ? {}
      : {
          stampWhen:
            spec.stampWhen === "create" ? spec.stampWhen : Object.freeze({ ...spec.stampWhen }),
        }),
  });

const scalarDescriptor = (spec: FieldSpec): CollectionDescriptorFact | undefined => {
  if (spec.type.kind === "reference") return undefined;
  if (spec.type.kind === "enum") {
    return Object.freeze({
      type: "enum",
      values: Object.freeze([...spec.type.values]),
      ...(spec.type.colors === undefined ? {} : { colors: Object.freeze({ ...spec.type.colors }) }),
      required: spec.optional !== true,
      unique: spec.unique === true,
      ...(spec.default === undefined ? {} : { default: spec.default as string }),
    });
  }
  if (spec.type.kind === "enum-set") {
    return Object.freeze({
      type: "enum",
      multiple: true,
      values: Object.freeze([...spec.type.values]),
      ...(spec.type.colors === undefined ? {} : { colors: Object.freeze({ ...spec.type.colors }) }),
      required: spec.optional !== true,
      unique: false,
      ...(spec.default === undefined
        ? {}
        : { default: Object.freeze([...(spec.default as readonly string[])]) }),
    });
  }
  const shared = { required: spec.optional !== true, unique: spec.unique === true };
  switch (spec.type.kind) {
    case "string":
      return Object.freeze({
        type: "text",
        ...shared,
        ...(spec.default === undefined ? {} : { default: spec.default as string }),
      });
    case "number":
      return Object.freeze({
        type: "number",
        ...shared,
        ...(spec.default === undefined ? {} : { default: spec.default as number }),
        ...(spec.type.decimals === undefined ? {} : { decimals: spec.type.decimals }),
      });
    case "boolean":
      return Object.freeze({
        type: "boolean",
        ...shared,
        ...(spec.default === undefined ? {} : { default: spec.default as boolean }),
      });
    case "date":
      return Object.freeze({
        type: "date",
        ...shared,
        ...(spec.default === undefined ? {} : { default: spec.default as number }),
        ...(spec.stampWhen === undefined
          ? {}
          : {
              stampWhen:
                spec.stampWhen === "create"
                  ? spec.stampWhen
                  : Object.freeze({ [spec.stampWhen.field]: spec.stampWhen.value }),
            }),
      });
    case "blob":
      return Object.freeze({ type: "blob", ...shared });
    case "json":
      return Object.freeze({
        type: "json",
        ...shared,
        ...(spec.default === undefined ? {} : { default: spec.default }),
      });
  }
};

const relationDescriptor = (relation: CollectionRelation): CollectionDescriptorFact =>
  relation.kind === "relationship"
    ? Object.freeze({
        type: "relationship" as const,
        collection: relation.target,
        required: relation.required,
        unique: relation.unique,
      })
    : Object.freeze({
        type: "join" as const,
        collection: relation.target,
        on: relation.on,
        hasMany: relation.hasMany,
      });

/** Pure projection from the same frozen statements and physical views as Drizzle/Kit. */
export function deriveCollectionFacts(
  statements: readonly EntityStatement[],
  views: readonly EntityProjectionView[],
): CollectionProjectionFacts {
  const byName = new Map(views.map((view) => [view.entity, view]));
  const records: Array<readonly [string, CollectionView]> = [];
  const paths: RelationPathRow[] = [];
  const nativeExports: NativeCollectionExport[] = [];
  let blob = false;

  for (const entity of [...statements].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    const view = byName.get(entity.name);
    if (view === undefined) throw inconsistent(`missing table ${entity.name}`);
    const physical = new Map(view.columns.map((column) => [column.name, column.name]));
    const storedRelationFields = new Set(
      Object.values(entity.relations ?? {}).flatMap((relation) =>
        relation.kind === "relationship" ? [relation.sourceField] : [],
      ),
    );
    const fields: Array<readonly [string, CollectionFieldFact]> = [
      [
        "id",
        Object.freeze({
          physicalName: physical.get("id")!,
          kind: "id",
          required: true,
          unique: true,
        }),
      ],
    ];
    const scalars = new Map<string, CollectionDescriptorFact>();
    for (const [name, spec] of Object.entries(entity.fields)) {
      const physicalName = physical.get(name);
      if (physicalName === undefined) throw inconsistent(`missing column ${entity.name}.${name}`);
      fields.push([name, fieldFact(spec, physicalName)]);
      if (spec.type.kind === "blob") blob = true;
      if (!storedRelationFields.has(name)) {
        const descriptor = scalarDescriptor(spec);
        if (descriptor !== undefined) scalars.set(name, descriptor);
      }
    }
    const relations: Array<readonly [string, CollectionRelationFact]> = [];
    const linked = new Map<string, CollectionDescriptorFact>();
    for (const [name, relation] of Object.entries(entity.relations ?? {})) {
      const targetView = byName.get(relation.target);
      if (targetView === undefined) throw inconsistent(`missing target table ${relation.target}`);
      const targetPhysical = targetView.columns.find(
        (column) => column.name === relation.targetField,
      )?.name;
      const sourcePhysical = physical.get(relation.sourceField);
      if (sourcePhysical === undefined || targetPhysical === undefined) {
        throw inconsistent(`missing relation columns ${entity.name}.${name}`);
      }
      const fact: CollectionRelationFact = Object.freeze({
        kind: relation.kind,
        target: relation.target,
        sourceField: relation.sourceField,
        targetField: relation.targetField,
        sourcePhysicalField: sourcePhysical,
        targetPhysicalField: targetPhysical,
        cardinality: relation.kind === "join" && relation.hasMany ? "many" : "one",
        ...(relation.kind === "relationship"
          ? { required: relation.required, unique: relation.unique }
          : { on: relation.on }),
      });
      relations.push([name, fact]);
      linked.set(name, relationDescriptor(relation));
      paths.push(Object.freeze({ collection: entity.name, relation: name, ...fact }));
    }
    const collection: CollectionView = Object.freeze({
      key: entity.name,
      entity: entity.name,
      physicalTable: `${view.schema}.${view.table}`,
      idField: "id",
      fields: ordered(fields),
      relations: ordered(relations),
      descriptors: declared(entity, scalars, linked),
      ...(entity.title === undefined ? {} : { title: entity.title }),
      ...(entity.access === undefined ? {} : { access: entity.access }),
    });
    records.push([entity.name, collection]);
    nativeExports.push(
      Object.freeze({
        name: entity.name,
        physicalTable: collection.physicalTable,
        columns: ordered(fields.map(([name, field]) => [name, field.physicalName])),
      }),
    );
  }

  const collections = ordered(records);
  const relationPaths = Object.freeze(
    paths.sort((a, b) =>
      a.collection < b.collection
        ? -1
        : a.collection > b.collection
          ? 1
          : a.relation < b.relation
            ? -1
            : a.relation > b.relation
              ? 1
              : 0,
    ),
  );
  const frozenExports = Object.freeze(nativeExports);
  return Object.freeze({
    // Descriptor order is the declaration's, not identity: the generation reads them sorted.
    generation: digest("collection-projection", {
      collections: Object.fromEntries(
        Object.entries(collections).map(([name, collection]) => [
          name,
          { ...collection, descriptors: ordered(Object.entries(collection.descriptors)) },
        ]),
      ),
      nativeExports: frozenExports,
    }),
    relationDigest: digest("collection-relations", relationPaths),
    collections,
    relationPaths,
    nativeExports: frozenExports,
    usesBlob: blob,
  });
}
