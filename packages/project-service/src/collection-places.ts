/**
 * The collections of a project target, who owns each, and every place that shows its fields. A read
 * over one basis: it writes nothing and returns plain data.
 *
 * Collections are found by their declarations in the basis files; the schema facts give each
 * field's descriptor, and the declaration gives the field order (an instance record sorts its keys).
 * A declaration whose name is not a string literal (a template's name slot) names no collection and
 * is not listed. A declaration whose fields the shared decoder refuses is listed with
 * `fields: "unreadable"`; normalization admits such a form only in a template declaration that
 * still holds a hole.
 *
 * The owner decides the write (`CollectionOwnerV1`); the catalog instance core gives it: the
 * declarations template instances own, each instance's status and record, and the assemblies.
 *
 * A place is one field-list slot of one template instance: a slot whose named source is
 * `create-fields`, `edit-fields` (the form table, not one field's input), `row-keys` (a list, not
 * one record) or `filter-fields`, at any depth of the instance's recorded fills. The slot belongs to
 * the collection its node's recorded collection fill names. A node whose template the library no
 * longer holds lists no place. Hand-written uses are the last places (`handWrittenUsesV1`).
 *
 * `collectionFieldPlacesV1` is a second read over the same basis: what each place of one
 * collection does with new fields.
 */
import {
  collectionDeclarationCall,
  collectionStatementFromNode,
  NormalizeError,
  templateWhenExcludedV1,
  type NormFile,
  type TemplateFillValue,
  type TemplateSlot,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import { nfRouteOfComponentV1, type NfCollectionFieldV1 } from "@karst/nf-transform/nf-operations";
import { readableLabel } from "@karst/catalog/readable-label";
import {
  collectionFieldRefusalV1,
  childAt,
  childCount,
  declarationLocalNames,
  forEachChild,
  moduleStatements,
  type CollectionFieldRefusalReasonV1,
  type InstanceRecordV1,
  type JsonValue,
  type NormNode,
} from "@karst/nf-core";
import {
  ArrayLit,
  CollectionDecl,
  Ident,
  ObjectLit,
  Prop,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";
import type { LibraryBlueprintFillV1, LibraryBlueprintRecordV1 } from "./blueprints.gen.js";
import { canonicalJson } from "./atomic-store.js";
import { blueprintCollectionOfV1, type BlueprintRawFillsV1 } from "./catalog-blueprint.js";
import {
  catalogAssemblyBlueprintRefusalV1,
  type CatalogAssemblyV1,
  type CatalogInstanceDiagnosticV1,
  type CatalogInstanceSummaryV1,
  type CatalogItemResolverV1,
  type createCatalogInstancesV1,
} from "./catalog-instance.js";
import {
  LIBRARY_ENUM_ENTRY_SOURCES_V1,
  libraryCreateFieldsV1,
  libraryEditFieldsV1,
  libraryEnumEntryOfValuesV1,
  libraryFilterFieldsV1,
  libraryRowKeyColumnsV1,
  librarySlotInputsV1,
  librarySourceCollectionSlotV1,
  libraryTemplateSlotFillCompletedV1,
  libraryTemplateUpstreamV1,
  manyToManyHintV1,
} from "./library-templates.js";
import {
  templateStoredKeyV1,
  type TemplateCollectionDescriptorV1,
  type TemplateSchemaCollectionV1,
  type TemplateSchemaFactsV1,
} from "@karst/nf-transform/template/specialization";

interface CollectionFieldV1 {
  /** The authored field name: a relationship `owner`, not its stored key `ownerId`. */
  readonly name: string;
  readonly descriptor: TemplateCollectionDescriptorV1;
}

/**
 * Who owns a collection, and so which write adds a field to it. A collection an assembly borrows
 * keeps the owner its declaration gives it.
 * - `assembly`: a part of an assembly that owns it, fed by the blueprint's fields parameter `param`.
 *   The write is an assembly update of `params[param]`: `recorded`, the recorded list, plus the new entries.
 *   `fields` is the collection part's recorded fields by name, which the new names are checked against.
 * - `instance`: a collection template instance whose fields no parameter feeds. The write is an
 *   instance update of `slot`. `recorded` is the slot's recorded value by field name; the record
 *   sorts its keys, so the order to write is that of the collection's `fields`.
 * - `source`: a declaration in ordinary source. The write is `collection.field.add` on its module.
 * - `none`, `template-instance`: `instance` owns the declaration and is not such a collection
 *   instance (a member, or a template without a fields slot). No write here.
 * - `none`, `needs-repair`: the owning instance or assembly cannot be updated until `instance` or
 *   `assembly` is repaired: a hand-edited instance, an unavailable template or blueprint version, a
 *   record no module holds, or a missing part. An owning assembly needs every present part
 *   updatable, since a fields update rewrites the parts that read the parameter. `repair` is the
 *   catalog's refusal when the library lacks the assembly's pinned blueprint version.
 */
type CollectionOwnerV1 =
  | {
      readonly kind: "assembly";
      readonly assembly: string;
      readonly param: string;
      /** The part that declares the collection, and its fields slot. */
      readonly instance: string;
      readonly slot: string;
      readonly recorded: JsonValue;
      readonly fields: Readonly<Record<string, JsonValue>>;
    }
  | {
      readonly kind: "instance";
      readonly instance: string;
      readonly slot: string;
      readonly recorded: Readonly<Record<string, JsonValue>>;
    }
  | { readonly kind: "source" }
  | { readonly kind: "none"; readonly reason: "template-instance"; readonly instance: string }
  | {
      readonly kind: "none";
      readonly reason: "needs-repair";
      readonly instance?: string;
      readonly assembly?: string;
      /** The owning assembly's missing part, which a source write removed. */
      readonly missing?: string;
      readonly repair?: CollectionOwnerRepairV1;
    };

/** A catalog refusal of an owner's update: its code, its message (`cause`, which names the repair call), and the repair's id and params. */
interface CollectionOwnerRepairV1 {
  readonly code: string;
  readonly cause: string;
  readonly id: string;
  readonly params: Readonly<Record<string, JsonValue>>;
}

type CollectionPlaceSourceV1 = "create-fields" | "edit-fields" | "row-keys" | "filter-fields";

/**
 * One field-list slot of one template instance. Classes, first match:
 * - `blocked`: the instance cannot be updated (an unavailable template, or for an assembly part a
 *   record or blueprint version that is gone or unavailable). Hand edits alone do not block: an
 *   update merges with them, or refuses where they conflict.
 * - `shows`: a detail list left out, which shows every field. Nothing is stored and nothing is to do.
 * - `derived`: a stored list on a part of an assembly that does not own the collection, which
 *   neither the blueprint nor an override sets: every plan of the part derives it from the schema
 *   again, so it follows the schema as an `assembly` list does.
 * - `borrowed`: any other list on a part of an assembly that does not own the collection: the
 *   blueprint or an override sets it, or it is left out.
 * - `default-list`: a record list left on its default columns, which a new field does not join.
 * - `assembly`: a stored list on a part of the owning assembly that an update of the fields
 *   parameter writes again: the blueprint computes it from that parameter, or neither the
 *   blueprint nor an override sets it, so the fill derives it from the schema again.
 * - `stored`: any other stored list: on an instance outside assemblies, or on a part of the owning
 *   assembly where an override or a blueprint value other than the fields parameter sets it.
 */
export interface CollectionSlotPlaceV1 {
  readonly class:
    | "assembly"
    | "derived"
    | "shows"
    | "stored"
    | "default-list"
    | "blocked"
    | "borrowed";
  readonly instance: string;
  /** The slot's address in the instance's recorded fills, as update refusals name slots: `list/rowActions[1]/fields`. */
  readonly address: string;
  /** The node that holds the slot: `root` or its child key. `<node>/<slot>` is the slot's override address. */
  readonly node: string;
  readonly slot: string;
  readonly source: CollectionPlaceSourceV1;
  /** The template item of the node that holds the slot (`library:EditRecordAction`). */
  readonly template: string;
  /** The recorded list; absent when the slot is left out (`shows`, `default-list`, or a `blocked` or `borrowed` place over either). */
  readonly entries?: JsonValue;
  /** A record list left on its default columns: the stored keys of the columns it shows now (a RecordList's title then detail). */
  readonly shown?: readonly string[];
  /**
   * A `borrowed` list the assembly's blueprint feeds from a parameter that no override of the part
   * holds: that parameter (Dashboard's `listColumns`), whose `assembly.update` writes the list.
   */
  readonly param?: string;
  /** The module and name of the instance's root declaration. */
  readonly module: string;
  readonly name: string;
  /** The root's route path as its one row of the routes table states it, relative to its parent row; absent when no single row renders it. */
  readonly route?: string;
  /** The instance's assembly, when it is a part. */
  readonly assembly?: { readonly id: string; readonly part: string };
}

/** A module outside template instances that uses the collection (`handWrittenUsesV1`). Named to the user, never changed. */
interface CollectionHandWrittenPlaceV1 {
  readonly class: "hand-written";
  readonly module: string;
  /** The forms found in the module, each once. */
  readonly uses: readonly ("operation" | "table")[];
}

export type CollectionPlaceV1 = CollectionSlotPlaceV1 | CollectionHandWrittenPlaceV1;

export interface CollectionV1 {
  readonly name: string;
  /** The declaration: its module, its statement index there, and its binding when it has one. */
  readonly declaration: { readonly path: string; readonly index: number; readonly name?: string };
  /**
   * The fields in declaration order. `unreadable`: the fields argument is not an object literal of
   * keyed members the shared decoder accepts, or the schema facts do not hold the collection as
   * declared (they describe another basis); a request for it leaves the classifier.
   */
  readonly fields: readonly CollectionFieldV1[] | "unreadable";
  readonly owner: CollectionOwnerV1;
  /** Template instance slots in instance order, each instance's depth first in slot table order, then hand-written uses in module order. */
  readonly places: readonly CollectionPlaceV1[];
}

export type CollectionPlacesResultV1 =
  | { readonly kind: "collections"; readonly collections: readonly CollectionV1[] }
  /** The catalog markers of the basis do not verify, as the instance list refuses. */
  | { readonly kind: "refused"; readonly diagnostics: readonly CatalogInstanceDiagnosticV1[] };

export interface CollectionPlacesInputV1 {
  /** The project's modules at the basis. */
  readonly files: readonly NormFile[];
  /** The schema those files declare. */
  readonly schema: TemplateSchemaFactsV1;
  /** The catalog instance core over the same files. */
  readonly instances: Pick<
    ReturnType<typeof createCatalogInstancesV1>,
    "list" | "read" | "owned" | "assemblies"
  >;
  readonly resolveItem: CatalogItemResolverV1;
  readonly resolveBlueprint: (name: string) => LibraryBlueprintRecordV1 | undefined;
}

const PLACE_SOURCES: ReadonlySet<string> = new Set<CollectionPlaceSourceV1>([
  "create-fields",
  "edit-fields",
  "row-keys",
  "filter-fields",
]);

/**
 * What a library template shows when its optional `row-keys` list is left out: every field, or the
 * columns its `columns` field slots name (none for RecordKanban's cards, which show only their title).
 * A template source states this only in prose, so it is listed here; a left-out list of a template
 * not listed is no place.
 */
export const OMITTED_ROW_KEYS_V1: Readonly<
  Record<
    string,
    Readonly<
      Record<
        string,
        | { readonly class: "shows" }
        | { readonly class: "default-list"; readonly columns: readonly string[] }
      >
    >
  >
> = Object.freeze({
  "library:RecordDetail": Object.freeze({ fields: Object.freeze({ class: "shows" }) }),
  "library:RecordKanban": Object.freeze({
    cardFields: Object.freeze({ class: "default-list", columns: Object.freeze([]) }),
  }),
  "library:RecordList": Object.freeze({
    columns: Object.freeze({
      class: "default-list",
      columns: Object.freeze(["titleField", "detailField"]),
    }),
  }),
});

type Recorded = Readonly<Record<string, JsonValue>>;
const object = (value: JsonValue | undefined): value is Recorded =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** The child rows a recorded fill or an override value holds, with whether they form a list. */
function children(
  value: JsonValue | undefined,
): { readonly list: boolean; readonly rows: readonly Recorded[] } | undefined {
  if (!object(value)) return undefined;
  return value.kind === "child-template"
    ? { list: false, rows: [value] }
    : value.kind === "child-list" && Array.isArray(value.items)
      ? { list: true, rows: value.items as readonly Recorded[] }
      : undefined;
}

/** Whether `slot` holds a field list of a collection: a place source that is a list the caller may set. */
function fieldListSlot(table: TemplateSlotTable, slot: TemplateSlot): boolean {
  return (
    slot.from !== undefined &&
    PLACE_SOURCES.has(slot.from) &&
    !libraryTemplateSlotFillCompletedV1(table, slot) &&
    (slot.rowKeys === undefined || slot.rowKeys.kind === "array")
  );
}

interface FoundSlot {
  readonly collection: string;
  readonly address: string;
  readonly node: string;
  readonly slot: TemplateSlot;
  readonly template: string;
  /** The node's recorded fills. */
  readonly fills: Recorded;
}

/** Every field-list slot of `record`, depth first in table order, with the collection its node's recorded fills name. */
function fieldListSlots(
  record: InstanceRecordV1,
  resolveItem: (item: string) => { readonly table: TemplateSlotTable } | undefined,
): readonly FoundSlot[] {
  const found: FoundSlot[] = [];
  const visit = (item: string, fills: Recorded, node: string, prefix: string): void => {
    const table = resolveItem(item)?.table;
    if (table === undefined) return;
    const upstream = libraryTemplateUpstreamV1(
      fills as unknown as Readonly<Record<string, TemplateFillValue>>,
    );
    for (const slot of table.slots) {
      if (fieldListSlot(table, slot)) {
        const named = librarySourceCollectionSlotV1(
          table.slots.find((row) => row.id === slot.dependsOn[0]),
        );
        const collection = named === undefined ? undefined : upstream[named];
        if (collection !== undefined)
          found.push({
            collection,
            address: `${prefix}${slot.id}`,
            node,
            slot,
            template: item,
            fills,
          });
      }
      const nested = children(fills[slot.id]);
      for (const [index, row] of (nested?.rows ?? []).entries()) {
        visit(
          row.item as string,
          row.fills as Recorded,
          row.key as string,
          `${prefix}${slot.id}${nested!.list ? `[${index}]` : ""}/`,
        );
      }
    }
  };
  visit(record.item, record.fills, "root", "");
  return found;
}

/**
 * The collection of the first stored column or form field list of `record` (a recorded
 * `create-fields`, `edit-fields` or `row-keys` literal, in `fieldListSlots` order), which a field
 * add of that collection writes while the instance is clean; undefined when it stores none.
 */
export function storedFieldListCollectionV1(
  record: InstanceRecordV1,
  resolveItem: (item: string) => { readonly table: TemplateSlotTable } | undefined,
): string | undefined {
  return fieldListSlots(record, resolveItem).find((found) => {
    const fill = found.fills[found.slot.id];
    return found.slot.from !== "filter-fields" && object(fill) && fill.kind === "literal";
  })?.collection;
}

/**
 * The slots of `part` that an update of assembly parameter `param` leaves as they are, by override
 * address (`root/<slot>`, `<child key>/<slot>`): those an override sets, and those the blueprint
 * sets from anything but the parameter. The update writes every other slot again: the blueprint
 * computes it from the parameter, or nothing sets it and the fill derives it. An override replaces
 * its slot with its whole subtree, as an assembly update applies it: under it, only the slots its
 * value holds are set. Without `param`, every slot the blueprint or an override sets is kept: the
 * others are those any plan of the part derives.
 */
function partKeptSlots(
  blueprint: LibraryBlueprintRecordV1,
  part: string,
  param: string | undefined,
  overrides: Recorded | undefined,
): ReadonlySet<string> {
  const kept = new Set<string>();
  const authored = (
    fills: { readonly [slot: string]: LibraryBlueprintFillV1 },
    node: string,
  ): void => {
    for (const [slot, fill] of Object.entries(fills)) {
      if ("compute" in fill) {
        if (param === undefined || !fill.params.includes(param)) kept.add(`${node}/${slot}`);
      } else if ("param" in fill) {
        if (fill.param !== param) kept.add(`${node}/${slot}`);
      } else if (fill.kind === "child-template") authored(fill.fills, fill.key);
      else if (fill.kind === "child-list")
        for (const child of fill.items) authored(child.fills, child.key);
      else kept.add(`${node}/${slot}`);
    }
  };
  authored(blueprint.parts[part]?.fills ?? {}, "root");
  const replaced = (value: JsonValue | undefined): void => {
    for (const row of children(value)?.rows ?? []) {
      const key = row.key as string;
      for (const address of [...kept]) if (address.startsWith(`${key}/`)) kept.delete(address);
      for (const [slot, fill] of Object.entries(row.fills as Recorded)) {
        kept.add(`${key}/${slot}`);
        replaced(fill);
      }
    }
  };
  for (const [address, override] of Object.entries(overrides ?? {})) {
    kept.add(address);
    replaced(object(override) ? override.value : undefined);
  }
  return kept;
}

/**
 * The parameter `blueprint` feeds slot `slot` of node `node` of part `part` from, as is (a literal
 * fill of the parameter); undefined when another fill sets it or an override of the part holds it:
 * one at the slot, or one whose children hold the node.
 */
export function blueprintPartSlotParamV1(
  blueprint: LibraryBlueprintRecordV1,
  part: string,
  overrides: Recorded | undefined,
  node: string,
  slot: string,
): string | undefined {
  const fedAt = (
    fills: { readonly [slot: string]: LibraryBlueprintFillV1 },
    at: string,
  ): string | undefined => {
    for (const [id, fill] of Object.entries(fills)) {
      if (at === node && id === slot)
        return "param" in fill && !("compute" in fill) && fill.kind === "literal"
          ? fill.param
          : undefined;
      const inner =
        fill.kind === "child-template"
          ? fedAt(fill.fills, fill.key)
          : fill.kind === "child-list"
            ? fill.items
                .map((child) => fedAt(child.fills, child.key))
                .find((row) => row !== undefined)
            : undefined;
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  const param = fedAt(blueprint.parts[part]?.fills ?? {}, "root");
  if (param === undefined || Object.hasOwn(overrides ?? {}, `${node}/${slot}`)) return undefined;
  const held = (value: JsonValue | undefined): boolean =>
    (children(value)?.rows ?? []).some(
      (row) => row.key === node || Object.values(row.fills as Recorded).some(held),
    );
  return Object.values(overrides ?? {}).some((override) =>
    held(object(override) ? override.value : undefined),
  )
    ? undefined
    : param;
}

/**
 * The collections each module uses outside template instances, one row per module and collection,
 * by two forms:
 * - `operation`: an object literal member `collection` whose value is the collection's name as a
 *   string literal, the form every `karst/db` operation takes it in (`find({ collection: "tasks" })`),
 *   or an identifier that a `const` of the same module initializes with that string literal;
 * - `table`: an identifier that is the local name of the collection's table imported from
 *   `karst/db/schema`.
 * Only statements no template instance owns are read (`owned`: statement indexes by module path),
 * and a collection declaration is skipped, so a relationship to the collection is not a use.
 * Identifiers are matched by name, without scopes: a shadowing binding of the same name counts.
 * Not found: a name passed any other way (a JSX attribute, a function argument, a computed or
 * imported value), a record read through another collection's relationship or join, and whether
 * the object or the table reaches a database call.
 */
export function handWrittenUsesV1(
  files: readonly NormFile[],
  owned: ReadonlyMap<string, ReadonlySet<number>>,
): readonly {
  readonly module: string;
  readonly collection: string;
  readonly uses: readonly ("operation" | "table")[];
}[] {
  const rows: { module: string; collection: string; uses: ("operation" | "table")[] }[] = [];
  for (const file of files) {
    const statements = moduleStatements(file.nf).filter(
      (node, index) =>
        owned.get(file.path)?.has(index) !== true && collectionDeclarationCall(node) === undefined,
    );
    const tables = new Map(
      file.imports
        .filter((row) => row.specifier === "karst/db/schema")
        .map((row) => [row.local, row.imported]),
    );
    const constants = new Map<string, Set<string>>();
    const bind = (node: NormNode): void => {
      if (VarDecl.is(node) && VarDecl.declKind(node) === "const") {
        const target = VarDecl.target(node),
          init = VarDecl.init(node);
        if (Ident.is(target) && init !== undefined && StrLit.is(init)) {
          constants.set(
            Ident.name(target),
            (constants.get(Ident.name(target)) ?? new Set<string>()).add(StrLit.value(init)),
          );
        }
      }
      forEachChild(node, bind);
    };
    statements.forEach(bind);
    const found = new Map<string, ("operation" | "table")[]>();
    const use = (collection: string, kind: "operation" | "table"): void => {
      const uses = found.get(collection);
      if (uses === undefined) found.set(collection, [kind]);
      else if (!uses.includes(kind)) uses.push(kind);
    };
    const read = (node: NormNode): void => {
      if (Ident.is(node) && tables.has(Ident.name(node)))
        use(tables.get(Ident.name(node))!, "table");
      if (Prop.is(node) && Prop.key(node) === "collection") {
        const value = Prop.value(node);
        if (StrLit.is(value)) use(StrLit.value(value), "operation");
        else if (Ident.is(value))
          for (const name of constants.get(Ident.name(value)) ?? []) use(name, "operation");
      }
      forEachChild(node, read);
    };
    statements.forEach(read);
    for (const [collection, uses] of found)
      rows.push({ module: file.path, collection, uses: uses.sort() });
  }
  return rows;
}

/** The read (see the module comment). */
export function collectionPlacesV1(input: CollectionPlacesInputV1): CollectionPlacesResultV1 {
  const { files, schema, instances, resolveItem, resolveBlueprint } = input;
  const listed = instances.list(),
    declared = instances.owned(),
    grouped = instances.assemblies();
  if (listed.kind === "refused") return listed;
  if (declared.kind === "refused") return declared;
  if (grouped.kind === "refused") return grouped;
  if (listed.kind !== "listed" || grouped.kind !== "assemblies")
    throw new TypeError("the catalog instance core answered a list with another result");
  const summaries = new Map(listed.instances.map((row) => [row.id, row]));
  const assemblies = new Map(grouped.assemblies.map((row) => [row.id, row]));
  const records = new Map<string, InstanceRecordV1>();
  const recordOf = (id: string): InstanceRecordV1 => {
    const known = records.get(id);
    if (known !== undefined) return known;
    const read = instances.read(id);
    if (read.kind !== "read") throw new TypeError(`listed template instance ${id} cannot be read`);
    records.set(id, read.instance.record);
    return read.instance.record;
  };
  /** The assembly's blueprint at its pinned version, which every update of it or of a part needs. */
  const pinned = (assembly: CatalogAssemblyV1): LibraryBlueprintRecordV1 | undefined => {
    const blueprint = resolveBlueprint(assembly.blueprint.name);
    return blueprint?.version === assembly.blueprint.version ? blueprint : undefined;
  };
  const blocked = (row: CatalogInstanceSummaryV1): boolean => {
    if (row.status.item !== "resolved") return true;
    if (row.assembly === undefined) return false;
    const assembly = assemblies.get(row.assembly.id);
    return assembly === undefined || pinned(assembly) === undefined;
  };

  const owners = new Map<
    string,
    Map<number, { readonly instance: string; readonly name: string }>
  >();
  for (const row of declared.declarations) {
    owners.set(
      row.path,
      (
        owners.get(row.path) ??
        new Map<number, { readonly instance: string; readonly name: string }>()
      ).set(row.index, row),
    );
  }
  /** The assembly that feeds each collection's fields from a parameter, whether or not it can be updated now. */
  const feeding = new Map<string, { readonly assembly: string; readonly param: string }>();
  const ownerOf = (collection: string, path: string, index: number): CollectionOwnerV1 => {
    const held = owners.get(path)?.get(index);
    if (held === undefined) return { kind: "source" };
    const row = summaries.get(held.instance)!;
    const elsewhere: CollectionOwnerV1 = {
      kind: "none",
      reason: "template-instance",
      instance: row.id,
    };
    // The declaration is the root of a collection template instance that takes its fields in one slot.
    if (row.path !== path || row.name !== held.name) return elsewhere;
    const table = resolveItem(row.item)?.table;
    if (table === undefined) return { kind: "none", reason: "needs-repair", instance: row.id };
    const record = recordOf(row.id);
    const slot = blueprintCollectionOfV1(table, record.fills as BlueprintRawFillsV1)?.fieldsSlot;
    if (slot === undefined) return elsewhere;
    const assembly = row.assembly === undefined ? undefined : assemblies.get(row.assembly.id);
    if (row.assembly !== undefined && assembly === undefined)
      return { kind: "none", reason: "needs-repair", assembly: row.assembly.id };
    if (assembly !== undefined) {
      const refused = catalogAssemblyBlueprintRefusalV1(
        assembly.id,
        assembly.blueprint,
        resolveBlueprint(assembly.blueprint.name),
      );
      if (refused !== undefined)
        return {
          kind: "none",
          reason: "needs-repair",
          assembly: assembly.id,
          repair: {
            code: refused.code,
            cause: refused.message,
            id: refused.repair.id,
            params: refused.repair.params,
          },
        };
    }
    const blueprint = assembly === undefined ? undefined : pinned(assembly);
    const fed = blueprint?.parts[row.assembly!.part]?.fills[slot];
    const param =
      fed !== undefined && "param" in fed && blueprint!.params[fed.param]?.kind === "fields"
        ? fed.param
        : undefined;
    const recorded = record.fills[slot];
    const fields = object(recorded) && object(recorded.value) ? recorded.value : undefined;
    if (assembly === undefined || param === undefined) {
      return blocked(row) || fields === undefined
        ? { kind: "none", reason: "needs-repair", instance: row.id }
        : { kind: "instance", instance: row.id, slot, recorded: fields };
    }
    feeding.set(collection, { assembly: assembly.id, param });
    const missing = Object.entries(assembly.parts).find(([, part]) => part.state === "missing");
    if (missing !== undefined)
      return { kind: "none", reason: "needs-repair", assembly: assembly.id, missing: missing[0] };
    const parts = Object.values(assembly.parts);
    const broken = parts.find(
      (part) => part.state === "present" && blocked(summaries.get(part.instance!)!),
    );
    return broken !== undefined || fields === undefined
      ? { kind: "none", reason: "needs-repair", instance: broken?.instance ?? row.id }
      : {
          kind: "assembly",
          assembly: assembly.id,
          param,
          instance: row.id,
          slot,
          recorded: assembly.params[param]!,
          fields,
        };
  };

  const collections: {
    name: string;
    declaration: CollectionV1["declaration"];
    fields: CollectionV1["fields"];
    owner: CollectionOwnerV1;
    places: CollectionPlaceV1[];
  }[] = [];
  for (const file of files)
    moduleStatements(file.nf).forEach((node, index) => {
      const call = collectionDeclarationCall(node);
      const named = call === undefined ? undefined : CollectionDecl.name(call);
      if (call === undefined || named === undefined || !StrLit.is(named)) return;
      const name = StrLit.value(named);
      let readable = true;
      try {
        collectionStatementFromNode(node);
      } catch (error) {
        if (!(error instanceof NormalizeError)) throw error;
        readable = false;
      }
      // A decoded declaration's fields are an object literal of named properties, in authored order.
      const authored = CollectionDecl.fields(call);
      const keys =
        readable && ObjectLit.is(authored)
          ? ObjectLit.properties(authored).flatMap((member) =>
              Prop.is(member) ? [Prop.key(member)] : [],
            )
          : [];
      const descriptors = schema.collections[name]?.descriptors;
      const fields =
        !readable ||
        descriptors === undefined ||
        keys.some((key) => !Object.hasOwn(descriptors, key))
          ? ("unreadable" as const)
          : keys.map((key) => ({ name: key, descriptor: descriptors[key]! }));
      const binding = declarationLocalNames(node)[0];
      collections.push({
        name,
        declaration: {
          path: file.path,
          index,
          ...(binding === undefined ? {} : { name: binding }),
        },
        fields,
        owner: ownerOf(name, file.path, index),
        places: [],
      });
    });
  collections.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const byName = new Map(collections.map((row) => [row.name, row]));

  for (const row of listed.instances) {
    const record = recordOf(row.id);
    const slots = fieldListSlots(record, resolveItem).filter((found) =>
      byName.has(found.collection),
    );
    if (slots.length === 0) continue;
    const route = nfRouteOfComponentV1(files, { path: row.path, name: row.name })?.routePath;
    const stuck = blocked(row);
    /**
     * The part's kept slots (`partKeptSlots`) by the slot's collection: under an update of the
     * owning assembly's fields parameter, or, for a collection the assembly borrows, under any plan.
     */
    const kept = new Map<string | undefined, ReadonlySet<string>>();
    for (const found of slots) {
      const fill = found.fills[found.slot.id];
      const entries = object(fill) && fill.kind === "literal" ? fill.value : undefined;
      const omitted =
        entries === undefined ? OMITTED_ROW_KEYS_V1[found.template]?.[found.slot.id] : undefined;
      // A written record stores every other list (the fill completes it).
      if (entries === undefined && omitted === undefined && !stuck) continue;
      const feeder = feeding.get(found.collection);
      let kind: CollectionSlotPlaceV1["class"];
      if (stuck) kind = "blocked";
      else if (omitted?.class === "shows") kind = "shows";
      else if (omitted !== undefined)
        kind =
          row.assembly !== undefined && feeder?.assembly !== row.assembly.id
            ? "borrowed"
            : "default-list";
      else if (row.assembly === undefined) kind = "stored";
      else {
        // A part; `stuck` is false, so its record and pinned blueprint are there.
        const owning = feeder?.assembly === row.assembly.id;
        const param = owning ? feeder!.param : undefined;
        let held = kept.get(param);
        if (held === undefined)
          kept.set(
            param,
            (held = partKeptSlots(
              pinned(assemblies.get(row.assembly.id)!)!,
              row.assembly.part,
              param,
              record.overrides,
            )),
          );
        const set = held.has(`${found.node}/${found.slot.id}`);
        kind = owning ? (set ? "stored" : "assembly") : set ? "borrowed" : "derived";
      }
      const param =
        kind === "borrowed"
          ? blueprintPartSlotParamV1(
              pinned(assemblies.get(row.assembly!.id)!)!,
              row.assembly!.part,
              record.overrides,
              found.node,
              found.slot.id,
            )
          : undefined;
      const upstream =
        omitted?.class !== "default-list"
          ? undefined
          : libraryTemplateUpstreamV1(
              found.fills as unknown as Readonly<Record<string, TemplateFillValue>>,
            );
      byName.get(found.collection)!.places.push({
        class: kind,
        instance: row.id,
        address: found.address,
        node: found.node,
        slot: found.slot.id,
        source: found.slot.from as CollectionPlaceSourceV1,
        template: found.template,
        ...(entries === undefined ? {} : { entries }),
        ...(upstream === undefined
          ? {}
          : {
              shown: (omitted as { readonly columns: readonly string[] }).columns.flatMap(
                (id) => upstream[id] ?? [],
              ),
            }),
        ...(param === undefined ? {} : { param }),
        module: row.path,
        name: row.name,
        ...(route === undefined ? {} : { route }),
        ...(row.assembly === undefined
          ? {}
          : { assembly: { id: row.assembly.id, part: row.assembly.part } }),
      });
    }
  }

  const ownedStatements = new Map([...owners].map(([path, rows]) => [path, new Set(rows.keys())]));
  for (const row of handWrittenUsesV1(files, ownedStatements))
    byName
      .get(row.collection)
      ?.places.push({ class: "hand-written", module: row.module, uses: row.uses });
  return { kind: "collections", collections };
}

/**
 * What one place does with the new fields of its collection, once the collection's own write adds them:
 * - `follows`: it will hold every new field with no entry of its own: an `assembly` place, which the
 *   write derives again, or a `shows` place; or it is a form and every new field is a stamped date,
 *   which no form asks for.
 * - `derives`: a `derived` place that will hold every new field once its instance's own update,
 *   in the same change set as the collection's write, derives it again from the new schema, as
 *   any later plan of the part would.
 * - `takes`: a `stored` or `default-list` place that can hold every new field. `value` is its new
 *   list: its entries, or for a default list the columns it shows now, then one entry per new field.
 *   The save writes it at the place's address, in the same change set as the collection's write.
 * - `cannot`: nothing is written to it. `blocked`, `borrowed` and `hand-written` are the place's
 *   class (a `borrowed` place has an owned list's reason, `borrowed` only where that list would
 *   take them); a `blocked` stored or default list outside assemblies that would take them, other than
 *   a filter, and a `borrowed` one with a `param`, carry that `value`. `cards`: a record list shown as cards, which ignores its
 *   columns. `steps`: a stored
 *   create form split into steps, which name every input. `kind`: its source completes no entry for
 *   `fields`, the new fields it cannot hold (a filter holds number, date, boolean and enum fields; a
 *   CSV import holds no link). `shown`: a default list shows `columns` now that no stored list can
 *   hold, so it has no list to add the new fields to.
 * - `refuses`: the collection's write would refuse on it. `steps`: a create form the write derives
 *   again (an `assembly` or `derived` place), whose steps an override sets: the new inputs would be
 *   in no step.
 * There is no partial fit: a place that cannot hold every new field takes none. An `assembly` or
 * `derived` place that is `cannot` by `kind` still gains the other new fields, since the write
 * derives it.
 */
type CollectionPlaceVerdictV1 =
  | { readonly verdict: "follows" }
  | { readonly verdict: "derives" }
  | { readonly verdict: "takes"; readonly value: readonly JsonValue[] }
  | {
      readonly verdict: "cannot";
      readonly reason: "blocked" | "borrowed" | "hand-written" | "cards" | "steps";
      /** A `blocked` stored or default list outside assemblies: what it would take once its instance can be updated; a `borrowed` list with a `param`: that parameter's new value. */
      readonly value?: readonly JsonValue[];
    }
  | { readonly verdict: "cannot"; readonly reason: "kind"; readonly fields: readonly string[] }
  | { readonly verdict: "cannot"; readonly reason: "shown"; readonly columns: readonly string[] }
  | { readonly verdict: "refuses"; readonly reason: "steps" };

export type CollectionFieldPlacesResultV1 =
  /** One row per place of the collection, in its order, and the value colors a new enum field joins. */
  | {
      readonly kind: "places";
      readonly places: readonly (CollectionPlaceVerdictV1 & {
        readonly place: CollectionPlaceV1;
      })[];
      readonly derived: readonly CollectionFieldColorsV1[];
    }
  /** The collection's fields are `unreadable`, so no field can be appended to them. */
  | { readonly kind: "refused"; readonly reason: "unreadable" }
  /** A new field the collection's write would refuse, by `collection.field.add`'s reasons (KST_COLLECTION_FIELD_ADD_REFUSED); `rule` is the descriptor rule of an `invalid-field`. */
  | {
      readonly kind: "refused";
      readonly reason:
        | "name-taken"
        | "required-without-default"
        | "missing-target"
        | "invalid-field";
      readonly field: string;
      readonly rule?: CollectionFieldRefusalReasonV1;
      /** The refusal's text, as KST_COLLECTION_FIELD_ADD_REFUSED gives it. */
      readonly message: string;
    };

/**
 * A slot that records the colors of every enum field of the collection (`field-colors`, a
 * RecordList's `colors`) or the decimals of every number field (`field-decimals`, its
 * `decimals`), which every update of its instance computes from the schema: a new enum field, or
 * number field with `decimals`, joins it once that update clears it. On an instance outside
 * assemblies or a part of a borrowing assembly, never on the collection's owner instance or the
 * owning assembly's parts, which their own update writes. `blocked`: its instance is a `blocked`
 * place, which no update can write.
 */
interface CollectionFieldColorsV1 {
  readonly instance: string;
  readonly address: string;
  readonly template: string;
  readonly assembly?: { readonly id: string; readonly part: string };
  readonly blocked?: true;
}

export interface CollectionFieldPlacesInputV1 {
  /** A collection of `collectionPlacesV1` over the same basis. */
  readonly collection: CollectionV1;
  /** The fields to append, in order, as `collection.field.add` takes them. */
  readonly fields: readonly NfCollectionFieldV1[];
  /** The schema of the basis: its collections are the ones a link may target. */
  readonly schema: TemplateSchemaFactsV1;
  /** Other collections a link may target: those the entries before a batch's field add create. */
  readonly links?: Iterable<string>;
  readonly instances: Pick<ReturnType<typeof createCatalogInstancesV1>, "list" | "read">;
  readonly resolveItem: CatalogItemResolverV1;
}

/**
 * The entry `slot`'s source completes for each field of `collection` it can hold, by the stored key
 * the entry names: what the fill writes into a left-out list (`libraryTemplateSourceV1`).
 */
function completedEntries(
  slot: TemplateSlot,
  collection: TemplateSchemaCollectionV1,
): ReadonlyMap<string, JsonValue> {
  switch (slot.from as CollectionPlaceSourceV1) {
    case "create-fields": {
      const plan = libraryCreateFieldsV1(collection, librarySlotInputsV1(slot));
      return new Map((plan.ok ? plan.fields : []).map((entry) => [entry.name, entry]));
    }
    case "edit-fields":
      return new Map(
        libraryEditFieldsV1(collection, librarySlotInputsV1(slot)).map((entry) => [
          entry.name,
          entry,
        ]),
      );
    case "filter-fields":
      return new Map(
        libraryFilterFieldsV1(slot.rowKeys!, collection).map((entry) => [entry.name, entry]),
      );
    case "row-keys": {
      // A column's header reads its field's name, as a blueprint's columns do: `owner`'s `ownerId` is "Owner".
      const names = new Map(
        Object.entries(collection.descriptors).map(([name, descriptor]) => [
          templateStoredKeyV1(name, descriptor) ?? name,
          name,
        ]),
      );
      return new Map(
        libraryRowKeyColumnsV1(slot.rowKeys!, collection).map((entry) => [
          entry.key,
          entry.header === undefined
            ? entry
            : { ...entry, header: readableLabel(names.get(entry.key) ?? entry.key) },
        ]),
      );
    }
  }
}

/**
 * The second read: a verdict for every place of `collection` (`CollectionPlaceVerdictV1`). It
 * plans no save. The new fields are checked as the collection's write checks them, by the shared
 * descriptor rule against the collection's names and the schema's collections. Each new entry is
 * the one the place's own source completes for the field, read from a collection of the new fields
 * alone: no source completes one field by another. An `assembly` place is derived by that same
 * completion (or holds every stored field, when the blueprint computes its columns), so it follows
 * exactly when a stored place of its source would take; a `derived` place is derived by that
 * completion too. Whether the collection can be written is its `owner`, which this read does not
 * look at.
 */
export function collectionFieldPlacesV1(
  input: CollectionFieldPlacesInputV1,
): CollectionFieldPlacesResultV1 {
  const { collection, fields, schema, instances, resolveItem, links = [] } = input;
  if (collection.fields === "unreadable") return { kind: "refused", reason: "unreadable" };
  const declared = collection.fields;
  const authored = declared.map((field) => field.name);
  // Stored keys: a link `owner` is stored as `ownerId`.
  const taken = new Set([
    ...authored,
    ...declared.flatMap((field) => templateStoredKeyV1(field.name, field.descriptor) ?? []),
  ]);
  const targets = new Set([...Object.keys(schema.collections), ...links]);
  // Every field's descriptor by name, for a date's `stampWhen`, which names another field.
  const descriptors: Record<string, JsonValue> = Object.fromEntries([
    ...declared.map((field) => [field.name, field.descriptor as unknown as JsonValue]),
    ...fields.map(({ name, ...descriptor }) => [name, descriptor as JsonValue]),
  ]);
  for (const [at, entry] of fields.entries()) {
    const { name: _name, ...descriptor } = entry;
    const refused = collectionFieldRefusalV1(
      entry.name,
      descriptor,
      new Set([
        ...authored,
        ...fields.flatMap((other, index) => (index === at ? [] : [other.name])),
      ]),
      targets,
      descriptors,
    );
    const field = entry.name;
    if (refused !== undefined) {
      const hint = manyToManyHintV1(collection.name, field, descriptor as JsonValue);
      const message = hint === undefined ? refused.message : `${refused.message}. ${hint}`;
      return refused.reason === "reserved-name" || refused.reason === "generated-field-collision"
        ? { kind: "refused", reason: "name-taken", field, message }
        : refused.reason === "missing-target"
          ? { kind: "refused", reason: "missing-target", field, message }
          : { kind: "refused", reason: "invalid-field", field, rule: refused.reason, message };
    }
    if (taken.has(field) || fields.findIndex((other) => other.name === field) !== at)
      return {
        kind: "refused",
        reason: "name-taken",
        field,
        message: `collection ${JSON.stringify(collection.name)} already has a field or stored key ${JSON.stringify(field)}`,
      };
    if (descriptor.required === true && !Object.hasOwn(descriptor, "default"))
      return {
        kind: "refused",
        reason: "required-without-default",
        field,
        message:
          `new field ${JSON.stringify(field)} is required and has no default, so existing records would ` +
          "have no value for it; give it a default or leave it optional (a relationship has no default)",
      };
  }
  // A checked descriptor is the schema's descriptor but for `required`, which the schema always states.
  const added: readonly CollectionFieldV1[] = fields.map(({ name, ...descriptor }) => ({
    name,
    descriptor: {
      ...descriptor,
      required: descriptor.required === true,
    } as unknown as TemplateCollectionDescriptorV1,
  }));
  const stampedDate = (descriptor: TemplateCollectionDescriptorV1): boolean =>
    descriptor.type === "date" && descriptor.stampWhen !== undefined;
  const only = (rows: readonly CollectionFieldV1[]): TemplateSchemaCollectionV1 => ({
    key: collection.name,
    descriptors: Object.fromEntries(rows.map((row) => [row.name, row.descriptor])),
  });

  const slots = new Map<string, readonly FoundSlot[]>();
  const slotOf = (place: CollectionSlotPlaceV1): FoundSlot => {
    let found = slots.get(place.instance);
    if (found === undefined) {
      const read = instances.read(place.instance);
      if (read.kind !== "read")
        throw new TypeError(`template instance ${place.instance} of a place cannot be read`);
      slots.set(place.instance, (found = fieldListSlots(read.instance.record, resolveItem)));
    }
    const slot = found.find((row) => row.address === place.address);
    if (slot === undefined)
      throw new TypeError(
        `template instance ${place.instance} has no field list at ${place.address}`,
      );
    return slot;
  };
  const verdict = (place: CollectionPlaceV1): CollectionPlaceVerdictV1 => {
    // No form asks for a stamped date, so a form needs entries for the other new fields only.
    const wanted =
      place.class !== "hand-written" &&
      (place.source === "create-fields" || place.source === "edit-fields")
        ? added.filter((field) => !stampedDate(field.descriptor))
        : added;
    if (wanted.length === 0) return { verdict: "follows" };
    const listed = place.class === "blocked" && (place.entries ?? place.shown) !== undefined;
    if (listed && place.assembly === undefined) {
      // What the list would take once its instance can be updated; a filter takes none.
      const clean =
        place.source === "filter-fields"
          ? undefined
          : verdict({ ...place, class: place.entries === undefined ? "default-list" : "stored" });
      return clean?.verdict === "takes"
        ? { verdict: "cannot", reason: "blocked", value: clean.value }
        : { verdict: "cannot", reason: "blocked" };
    }
    if (place.class === "borrowed") {
      // A borrowed list is `borrowed` only where an owned one would take the fields; else it has
      // the owned list's reason (cards, steps, a kind it cannot hold).
      if ((place.entries ?? place.shown) !== undefined) {
        const owned = verdict({
          ...place,
          class: place.entries === undefined ? "default-list" : "stored",
        });
        // A list a parameter feeds takes them through that parameter's update.
        return owned.verdict === "takes"
          ? {
              verdict: "cannot",
              reason: "borrowed",
              ...(place.param === undefined ? {} : { value: owned.value }),
            }
          : owned;
      }
      const completed = completedEntries(slotOf(place).slot, only(added));
      const missing = added.filter(
        (field) => !completed.has(templateStoredKeyV1(field.name, field.descriptor) ?? ""),
      );
      return missing.length > 0
        ? { verdict: "cannot", reason: "kind", fields: missing.map((field) => field.name) }
        : { verdict: "cannot", reason: "borrowed" };
    }
    if (place.class === "hand-written" || place.class === "blocked")
      return { verdict: "cannot", reason: place.class };
    const { slot, fills, template } = slotOf(place);
    // A list the template renders only under another of its fills (`when`): a record list shown as
    // cards ignores `columns`, and filling one there refuses. The rule is the fill's.
    if (templateWhenExcludedV1(resolveItem(template)!.table, slot, fills) !== undefined)
      return { verdict: "cannot", reason: "cards" };
    const completed = completedEntries(slot, only(wanted));
    const entry = (field: CollectionFieldV1): JsonValue | undefined =>
      completed.get(templateStoredKeyV1(field.name, field.descriptor) ?? "");
    const entries = wanted.flatMap((field) => entry(field) ?? []);
    // The steps of a create form partition its inputs (`form-steps`), and every new entry is an input.
    const steps =
      slot.from === "create-fields" &&
      entries.length > 0 &&
      resolveItem(template)!.table.slots.some(
        (row) =>
          row.from === "form-steps" &&
          row.dependsOn[0] === slot.dependsOn[0] &&
          fills[row.id] !== undefined,
      );
    if (steps)
      return place.class === "assembly" || place.class === "derived"
        ? { verdict: "refuses", reason: "steps" }
        : { verdict: "cannot", reason: "steps" };
    if (entries.length < wanted.length)
      return {
        verdict: "cannot",
        reason: "kind",
        fields: wanted.filter((field) => entry(field) === undefined).map((field) => field.name),
      };
    if (place.class === "assembly" || place.class === "shows") return { verdict: "follows" };
    if (place.class === "derived") return { verdict: "derives" };
    if (place.class === "stored")
      return { verdict: "takes", value: [...(place.entries as readonly JsonValue[]), ...entries] };
    // A default list: the columns it shows now, as its source completes them.
    const columns = completedEntries(slot, only(declared));
    const unstored = place.shown!.filter((key) => !columns.has(key));
    return unstored.length > 0
      ? { verdict: "cannot", reason: "shown", columns: unstored }
      : { verdict: "takes", value: [...place.shown!.map((key) => columns.get(key)!), ...entries] };
  };
  return {
    kind: "places",
    places: collection.places.map((place) => ({ place, ...verdict(place) })),
    derived: fieldColors(input),
  };
}

/** The instances of `collection`'s places that are `blocked`: an unresolved template or a missing assembly record. */
export function collectionBlockedInstancesV1(collection: CollectionV1): ReadonlySet<string> {
  return new Set(
    collection.places.flatMap((place) => (place.class === "blocked" ? [place.instance] : [])),
  );
}

/**
 * The value colors a new enum field of `fields` joins, and the decimals a new number field with
 * `decimals` joins (`CollectionFieldColorsV1`); none without either.
 */
function fieldColors(input: CollectionFieldPlacesInputV1): readonly CollectionFieldColorsV1[] {
  const { collection, instances, resolveItem } = input;
  const field = input.fields.find((row) => row.type === "enum");
  const places: Omit<CollectionFieldColorsV1, "blocked">[] = [];
  if (field !== undefined)
    for (const place of collectionEnumValuePlacesV1({
      instances,
      resolveItem,
      collection: collection.name,
      field: field.name,
      values: [],
    }))
      if (place.computed === true) places.push(place);
  if (input.fields.some((row) => row.type === "number" && row.decimals !== undefined))
    places.push(
      ...collectionDecimalsPlacesV1({
        instances: input.instances,
        resolveItem: input.resolveItem,
        collection: input.collection.name,
      }),
    );
  const { owner } = collection;
  const blocked = collectionBlockedInstancesV1(collection);
  return places.flatMap(({ instance, address, template, assembly }) =>
    (owner.kind === "assembly" && assembly?.id === owner.assembly) ||
    (owner.kind === "instance" && instance === owner.instance)
      ? []
      : [
          {
            instance,
            address,
            template,
            ...(assembly === undefined ? {} : { assembly }),
            ...(blocked.has(instance) ? { blocked: true as const } : {}),
          },
        ],
  );
}

/**
 * The decimals changes of a field add whose entry fields are `asked`: each field names a different
 * declared number field of `fields`, with its declared members (`required`, `unique`, `default` as
 * declared; `false` as left out) and its `decimals`, or none to remove them; one at least changes
 * them. The fields whose decimals change, in the entry's order; anything else is undefined.
 */
export function collectionDecimalsChangeOfV1(
  fields: readonly { readonly name: string; readonly descriptor: object }[],
  asked: readonly object[],
): readonly { readonly field: string; readonly decimals: number | undefined }[] | undefined {
  const members = (row: Readonly<Record<string, JsonValue>>) =>
    canonicalJson(
      Object.fromEntries(
        Object.entries(row).filter(
          ([key, value]) => key !== "name" && key !== "decimals" && value !== false,
        ),
      ),
    );
  const changes: { readonly field: string; readonly decimals: number | undefined }[] = [];
  const named = new Set<unknown>();
  for (const row of asked) {
    const sent = row as Readonly<Record<string, JsonValue>>;
    const declared = fields.find((field) => field.name === sent.name)?.descriptor as
      | Readonly<Record<string, JsonValue>>
      | undefined;
    if (
      named.has(sent.name) ||
      declared?.type !== "number" ||
      sent.type !== "number" ||
      members(sent) !== members(declared)
    )
      return undefined;
    named.add(sent.name);
    if (sent.decimals !== declared.decimals)
      changes.push({
        field: sent.name as string,
        decimals: typeof sent.decimals === "number" ? sent.decimals : undefined,
      });
  }
  return changes.length === 0 ? undefined : changes;
}

/** Every recorded `field-decimals` slot on `input.collection`, instances in list order, each depth first. */
export function collectionDecimalsPlacesV1(input: {
  readonly instances: Pick<ReturnType<typeof createCatalogInstancesV1>, "list" | "read">;
  readonly resolveItem: CatalogItemResolverV1;
  readonly collection: string;
}): Omit<CollectionFieldColorsV1, "blocked">[] {
  const { instances, resolveItem } = input;
  const listed = instances.list();
  if (listed.kind !== "listed") return [];
  const places: Omit<CollectionFieldColorsV1, "blocked">[] = [];
  for (const row of listed.instances) {
    const read = instances.read(row.id);
    if (read.kind !== "read")
      throw new TypeError(`listed template instance ${row.id} cannot be read`);
    const visit = (item: string, fills: Recorded, prefix: string): void => {
      const table = resolveItem(item)?.table;
      if (table === undefined) return;
      const upstream = libraryTemplateUpstreamV1(
        fills as unknown as Readonly<Record<string, TemplateFillValue>>,
      );
      for (const slot of table.slots) {
        const named = librarySourceCollectionSlotV1(
          table.slots.find((other) => other.id === slot.dependsOn[0]),
        );
        if (
          slot.from === "field-decimals" &&
          named !== undefined &&
          upstream[named] === input.collection
        )
          places.push({
            instance: row.id,
            address: `${prefix}${slot.id}`,
            template: item,
            ...(row.assembly === undefined
              ? {}
              : { assembly: { id: row.assembly.id, part: row.assembly.part } }),
          });
        const fill = fills[slot.id];
        const nested = children(fill);
        for (const [index, child] of (nested?.rows ?? []).entries())
          visit(
            child.item as string,
            child.fills as Recorded,
            `${prefix}${slot.id}${nested!.list ? `[${index}]` : ""}/`,
          );
      }
    };
    visit(read.instance.record.item, read.instance.record.fills, "");
  }
  return places;
}

/** A slot of a template instance that holds the values of one enum field (`collectionEnumValuePlacesV1`). */
export interface CollectionEnumValuePlaceV1 {
  readonly instance: string;
  /** The slot's address in the instance's recorded fills, as `CollectionSlotPlaceV1` names it. */
  readonly address: string;
  /** The template item of the node that holds the slot (`library:RecordKanban`). */
  readonly template: string;
  /**
   * The value to write there: the slot's value once the field holds the new values, or, for a slot
   * the fill computes from the schema other than a board's columns, its recorded value, which an
   * update computes again (`libraryRecordedSchemaFillsRefreshedV1`).
   */
  readonly value: JsonValue;
  /** A slot the fill computes from the schema (`libraryTemplateSlotFillCompletedV1`), which every plan of the instance computes again. */
  readonly computed?: true;
  /** The instance's assembly, when it is a part. */
  readonly assembly?: { readonly id: string; readonly part: string };
}

/**
 * Every recorded slot of a template instance that holds the values or value colors of enum field
 * `field` of `collection`, with the value to write once the field holds `values` (and their
 * `colors`): a slot the fill computes from the schema (`libraryTemplateSlotFillCompletedV1`) under
 * a dependency on the field (a board's `columnOrder`, an inline edit's input) or, for
 * `field-colors`, on the collection; and a create, edit or filter field list holding the field's
 * enum entry, which takes the new `options` and `colors`. Instances in list order, each depth first
 * in slot table order.
 */
export function collectionEnumValuePlacesV1(input: {
  readonly instances: Pick<ReturnType<typeof createCatalogInstancesV1>, "list" | "read">;
  readonly resolveItem: CatalogItemResolverV1;
  readonly collection: string;
  readonly field: string;
  readonly values: readonly string[];
  readonly colors?: Readonly<Record<string, string>>;
}): readonly CollectionEnumValuePlaceV1[] {
  const { instances, resolveItem, collection, field, values, colors } = input;
  const listed = instances.list();
  if (listed.kind !== "listed") return [];
  const places: CollectionEnumValuePlaceV1[] = [];
  for (const row of listed.instances) {
    const read = instances.read(row.id);
    if (read.kind !== "read")
      throw new TypeError(`listed template instance ${row.id} cannot be read`);
    const visit = (item: string, fills: Recorded, prefix: string): void => {
      const table = resolveItem(item)?.table;
      if (table === undefined) return;
      const upstream = libraryTemplateUpstreamV1(
        fills as unknown as Readonly<Record<string, TemplateFillValue>>,
      );
      for (const slot of table.slots) {
        const fill = fills[slot.id];
        const literal = object(fill) && fill.kind === "literal" ? fill.value : undefined;
        const dependency = slot.dependsOn[0];
        const named = librarySourceCollectionSlotV1(
          table.slots.find((other) => other.id === dependency),
        );
        let value: JsonValue | undefined;
        const computed = libraryTemplateSlotFillCompletedV1(table, slot);
        if (literal !== undefined && named !== undefined && upstream[named] === collection) {
          if (computed) {
            const onField = dependency !== named && upstream[dependency!] === field;
            if (slot.from === "group-order" && onField) value = [...values];
            else if (onField || (slot.from === "field-colors" && dependency === named))
              value = literal;
          } else if (
            slot.from !== undefined &&
            LIBRARY_ENUM_ENTRY_SOURCES_V1.has(slot.from) &&
            Array.isArray(literal)
          ) {
            const entries = literal.map(
              (entry) => libraryEnumEntryOfValuesV1(entry, field, values, colors) ?? entry,
            );
            if (canonicalJson(entries) !== canonicalJson(literal)) value = entries;
          }
        }
        if (value !== undefined)
          places.push({
            instance: row.id,
            address: `${prefix}${slot.id}`,
            template: item,
            value,
            ...(computed ? { computed: true as const } : {}),
            ...(row.assembly === undefined
              ? {}
              : { assembly: { id: row.assembly.id, part: row.assembly.part } }),
          });
        const nested = children(fill);
        for (const [index, child] of (nested?.rows ?? []).entries())
          visit(
            child.item as string,
            child.fills as Recorded,
            `${prefix}${slot.id}${nested!.list ? `[${index}]` : ""}/`,
          );
      }
    };
    visit(read.instance.record.item, read.instance.record.fills, "");
  }
  return places;
}

/**
 * The `values` array literal of enum field `field` in the collection declaration that is statement
 * `index` of module `nf` (with `member`, its `colors` object literal or its `default` value): its
 * content id and its child-index path from the module root, as an NF node handle names it. With
 * `descriptor`, the field's descriptor object literal itself, of any field. Undefined when the
 * declaration does not hold the member so in an object-literal descriptor.
 */
export function collectionEnumValuesNodeV1(
  nf: NormNode,
  index: number,
  field: string,
  member: "values" | "colors" | "default" | "descriptor" = "values",
): { readonly id: string; readonly occurrence: readonly number[] } | undefined {
  const statement = moduleStatements(nf)[index];
  const call = statement === undefined ? undefined : collectionDeclarationCall(statement);
  const memberOf = (node: NormNode | undefined, key: string) =>
    node !== undefined && ObjectLit.is(node)
      ? ObjectLit.properties(node).find(
          (row): row is typeof row & { readonly kind: "Prop" } =>
            Prop.is(row) && Prop.key(row) === key,
        )
      : undefined;
  const descriptor = memberOf(call === undefined ? undefined : CollectionDecl.fields(call), field);
  const held =
    member === "descriptor"
      ? descriptor
      : memberOf(descriptor === undefined ? undefined : Prop.value(descriptor), member);
  const array = held === undefined ? undefined : Prop.value(held);
  if (
    array === undefined ||
    (member === "values" && !ArrayLit.is(array)) ||
    (member === "descriptor" && !ObjectLit.is(array)) ||
    (member === "colors" && !ObjectLit.is(array))
  )
    return undefined;
  const pathTo = (node: NormNode, path: readonly number[]): readonly number[] | undefined => {
    if (node === array) return path;
    for (let at = 0; at < childCount(node); at += 1) {
      const found = pathTo(childAt(node, at), [...path, at]);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const occurrence = pathTo(nf, []);
  return occurrence === undefined ? undefined : { id: array.id, occurrence };
}
