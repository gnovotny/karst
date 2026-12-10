/**
 * A data tool's relationship named by its relation name where its stored key belongs (`tool` for
 * `toolId`, KST_RELATION_NAME_AS_STORED_KEY). The name has one reading when it is no stored key of
 * the collection, the collection's to-one relationship of that name stores the key, the object does
 * not name the stored key too, and the value is one only a stored key holds: null or a row id (a
 * uuid; a stored reference holds nothing else). In `where` the name also filters the related
 * collection, so it is read only for null, a row id, or reference operators over row ids none of
 * which the related collection names. Every other key passes untouched, for the operation to take
 * or refuse; the operation checks each value read as its own.
 */
import { UUID_RE, type ProjectServiceRowsBinding } from "@karst/app-host/project-database";
import type { DataRelationKeyV1 } from "@karst/authoring-surface/data-tools-contract";

type Collections =
  ProjectServiceRowsBinding["image"]["projection"]["collectionFacts"]["collections"];
type CollectionView = Collections[string];

const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A value only a stored relationship key holds: a row id, which is a uuid. */
const rowId = (value: unknown): boolean => typeof value === "string" && UUID_RE.test(value);

/** A stored key's own value: null or a row id. */
const keyValue = (value: unknown): boolean => value === null || rowId(value);

/** Whether `operand` is one the reference operator `operator` takes over row ids. */
function idOperand(operator: string, operand: unknown): boolean {
  switch (operator) {
    case "equals":
    case "not_equals":
      return keyValue(operand);
    case "in":
    case "not_in":
      return Array.isArray(operand) && operand.length > 0 && operand.every(rowId);
    case "exists":
      return typeof operand === "boolean";
    default:
      return false;
  }
}

/** Whether `view` declares any relation: a collection with none has no name to read. */
function hasRelation(view: CollectionView): boolean {
  for (const name in view.relations) if (Object.hasOwn(view.relations, name)) return true;
  return false;
}

/** The stored key `key` names by relation name in `view`, or undefined. */
function storedKeyOf(view: CollectionView, key: string): string | undefined {
  if (own(view.fields, key) !== undefined) return undefined;
  const relation = own(view.relations, key);
  if (relation?.kind !== "relationship" || relation.cardinality !== "one") return undefined;
  return own(view.fields, relation.sourceField)?.kind === "relationship-id"
    ? relation.sourceField
    : undefined;
}

/** Collects each relation name read, once, in first-seen order, with the request parts it was read in. */
class Taken {
  readonly keys = new Map<string, { readonly to: string; readonly at: Set<"data" | "where"> }>();
  add(from: string, to: string, at: "data" | "where"): void {
    const known = this.keys.get(from);
    if (known === undefined) this.keys.set(from, { to, at: new Set([at]) });
    else known.at.add(at);
  }
  list(): readonly DataRelationKeyV1[] {
    return [...this.keys].map(([from, { to, at }]) =>
      Object.freeze({ from, to, at: Object.freeze([...at].sort()) }),
    );
  }
}

/**
 * `object` with each entry `entryOf` returns in place of its own, every key keeping its position, or the
 * same object when none is; nothing is copied before the first rename.
 */
function renamedKeys(
  object: Readonly<Record<string, unknown>>,
  entryOf: (key: string, value: unknown) => readonly [string, unknown] | undefined,
): Readonly<Record<string, unknown>> {
  const keys = Object.keys(object);
  let next: [string, unknown][] | undefined;
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!;
    const changed = entryOf(key, object[key]);
    if (changed !== undefined && next === undefined)
      next = keys.slice(0, index).map((kept) => [kept, object[kept]]);
    next?.push(changed === undefined ? [key, object[key]] : [changed[0], changed[1]]);
  }
  return next === undefined ? object : Object.fromEntries(next);
}

/** One `data` object with each relation name read as its stored key; the same object when none. */
function dataObject<T>(view: CollectionView, row: T, taken: Taken): T {
  if (!isRecord(row)) return row;
  return renamedKeys(row, (key, value) => {
    const stored = storedKeyOf(view, key);
    if (stored === undefined || Object.hasOwn(row, stored) || !keyValue(value)) return undefined;
    taken.add(key, stored, "data");
    return [stored, value];
  }) as T;
}

/** Whether a `where` value under relation name `key` is one only its stored key can read. */
function idWhere(collections: Collections, view: CollectionView, key: string, value: unknown) {
  if (!isRecord(value)) return keyValue(value);
  const operators = Object.keys(value);
  const target = own(collections, own(view.relations, key)!.target);
  return (
    operators.length > 0 &&
    operators.every(
      (operator) =>
        idOperand(operator, value[operator]) &&
        (target === undefined ||
          (own(target.fields, operator) === undefined &&
            own(target.relations, operator) === undefined)),
    )
  );
}

/** `parts` with each part read, the same array when none changes. */
function whereParts(
  collections: Collections,
  view: CollectionView,
  parts: readonly unknown[],
  taken: Taken,
): readonly unknown[] {
  let next: unknown[] | undefined;
  for (let index = 0; index < parts.length; index++) {
    const part = whereObject(collections, view, parts[index], taken);
    if (part !== parts[index] && next === undefined) next = parts.slice(0, index);
    next?.push(part);
  }
  return next ?? parts;
}

/** One `where` with each id-valued relation name read, through `and` and `or`; the same object when none. */
function whereObject<T>(collections: Collections, view: CollectionView, where: T, taken: Taken): T {
  if (!isRecord(where)) return where;
  return renamedKeys(where, (key, value) => {
    if ((key === "and" || key === "or") && Array.isArray(value)) {
      const parts = whereParts(collections, view, value, taken);
      return parts === value ? undefined : [key, parts];
    }
    const stored = storedKeyOf(view, key);
    if (
      stored === undefined ||
      Object.hasOwn(where, stored) ||
      !idWhere(collections, view, key, value)
    )
      return undefined;
    taken.add(key, stored, "where");
    return [stored, value];
  }) as T;
}

/** `data_create`'s rows with relation names read as stored keys, and the names read. */
export function createRowsByStoredKey<T>(
  binding: ProjectServiceRowsBinding,
  collection: string,
  rows: readonly T[],
): { readonly rows: readonly T[]; readonly keys: readonly DataRelationKeyV1[] } {
  const view = own(binding.image.projection.collectionFacts.collections, collection);
  if (view === undefined || !hasRelation(view)) return { rows, keys: [] };
  const taken = new Taken();
  let next: T[] | undefined;
  for (let index = 0; index < rows.length; index++) {
    const row = dataObject(view, rows[index], taken);
    if (row !== rows[index] && next === undefined) next = rows.slice(0, index);
    next?.push(row);
  }
  return next === undefined ? { rows, keys: [] } : { rows: next, keys: taken.list() };
}

/** `data_update`'s `data` and `where` with relation names read as stored keys, and the names read. */
export function updateByStoredKey<T extends Readonly<Record<string, unknown>>>(
  binding: ProjectServiceRowsBinding,
  collection: string,
  options: T,
): { readonly options: T; readonly keys: readonly DataRelationKeyV1[] } {
  const collections = binding.image.projection.collectionFacts.collections;
  const view = own(collections, collection);
  if (view === undefined || !hasRelation(view)) return { options, keys: [] };
  const taken = new Taken();
  const data = dataObject(view, options.data, taken);
  const where = whereObject(collections, view, options.where, taken);
  if (taken.keys.size === 0) return { options, keys: [] };
  return {
    options: Object.freeze({
      ...options,
      ...(data === options.data ? {} : { data }),
      ...(where === options.where ? {} : { where }),
    }),
    keys: taken.list(),
  };
}
