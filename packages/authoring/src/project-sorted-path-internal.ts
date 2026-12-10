import { canonicalBytewiseCompare } from "@karst/nf-transform";

import type { ResolutionQueryV1 } from "./project-resolution-index.js";

/** Internal logarithmic lookup for canonical path-sorted retained fact arrays. */
export function findSortedPath<T extends { readonly path: string }>(
  rows: readonly T[],
  path: string,
): T | undefined {
  let low = 0;
  let high = rows.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const row = rows[middle]!;
    const order = canonicalBytewiseCompare(row.path, path);
    if (order === 0) return row;
    if (order < 0) low = middle + 1;
    else high = middle - 1;
  }
  return undefined;
}

export interface LazyGroupedPathRowsV1 {
  readonly paths: readonly string[];
  readonly atPath: (path: string) => readonly unknown[];
  readonly atIndex?: (index: number) => unknown;
}
/** Owner-addressed views of lazily grouped persistent row arrays. */
export const LAZY_GROUPED_PATH_ROWS = new WeakMap<object, LazyGroupedPathRowsV1>();

/** The rows of `path` in a lazily grouped persistent array; undefined for any other array. */
export function lazyRowsAtPathV1<T>(
  rows: readonly unknown[],
  path: string,
): readonly T[] | undefined {
  const retained = LAZY_GROUPED_PATH_ROWS.get(rows as object);
  if (retained === undefined) return undefined;
  let low = 0;
  let high = retained.paths.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (canonicalBytewiseCompare(retained.paths[middle]!, path) < 0) low = middle + 1;
    else high = middle;
  }
  return retained.paths[low] === path ? (retained.atPath(path) as readonly T[]) : Object.freeze([]);
}

export function lazyGroupedPathRowsV1<T>(
  paths: readonly string[],
  length: number,
  atPath: (path: string) => readonly T[],
  atIndex?: (index: number) => T | undefined,
): readonly T[] {
  let materialized: readonly T[] | undefined;
  const all = () => (materialized ??= Object.freeze(paths.flatMap(atPath)));
  const rows = persistentArray(length, (index) => atIndex?.(index) ?? all()[index]);
  LAZY_GROUPED_PATH_ROWS.set(rows as object, Object.freeze({ paths, atPath, atIndex }));
  return rows;
}

/** The resolution queries of one source path in a `sourcePath`-sorted query roster. */
export function resolutionRowsAtPathV1(
  rows: readonly ResolutionQueryV1[],
  path: string,
): readonly ResolutionQueryV1[] {
  const lazy = lazyRowsAtPathV1<ResolutionQueryV1>(rows, path);
  if (lazy !== undefined) return lazy;
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (canonicalBytewiseCompare(rows[middle]!.sourcePath, path) < 0) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (rows[end]?.sourcePath === path) end += 1;
  return low === end ? Object.freeze([]) : Object.freeze(rows.slice(low, end));
}

/**
 * The successor of a key-sorted array: each mutation inserts, replaces or removes its key. The
 * result is a new frozen array; `before` is unchanged and shares every unchanged row by reference.
 * Rows are copied, not viewed through `before`: a chain of views made every read walk all prior
 * revisions, so a project's reads grew with its edit history (measured: 2.2M view reads
 * per 162-module edit).
 */
export function persistentSortedArray<T>(
  before: readonly T[],
  mutations: readonly {
    readonly key: string;
    readonly after: T | null;
  }[],
  keyOf: (value: T) => string,
): readonly T[] {
  const lowerBound = (key: string): number => {
    let low = 0;
    let high = before.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (canonicalBytewiseCompare(keyOf(before[middle]!), key) < 0) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const rows = [...mutations]
    .sort((left, right) => canonicalBytewiseCompare(left.key, right.key))
    .map((mutation, index, sorted) => {
      if (index > 0 && sorted[index - 1]!.key === mutation.key) {
        throw new TypeError(`sorted array mutation names ${mutation.key} twice`);
      }
      const beforeIndex = lowerBound(mutation.key);
      const prior = before[beforeIndex];
      const beforeExists = prior !== undefined && keyOf(prior) === mutation.key;
      return { after: mutation.after, beforeIndex, beforeExists };
    })
    .filter((row) => row.beforeExists || row.after !== null);
  if (rows.length === 0) return before;
  // Sized once: pushing row by row regrows the copy of a long array several times.
  let length = before.length;
  for (const row of rows) length += (row.after !== null ? 1 : 0) - (row.beforeExists ? 1 : 0);
  const next = new Array<T>(length);
  let at = 0;
  let beforeAt = 0;
  for (const row of rows) {
    while (beforeAt < row.beforeIndex) next[at++] = before[beforeAt++]!;
    if (row.beforeExists) beforeAt += 1;
    if (row.after !== null) next[at++] = row.after;
  }
  while (beforeAt < before.length) next[at++] = before[beforeAt++]!;
  return Object.freeze(next);
}

export function persistentArray<T>(
  length: number,
  at: (index: number) => T | undefined,
): readonly T[] {
  const target = new Array<T>(length);
  const numeric = (property: PropertyKey): number | null => {
    if (typeof property !== "string" || !/^(?:0|[1-9]\d*)$/u.test(property)) {
      return null;
    }
    const index = Number(property);
    return Number.isSafeInteger(index) && index < length ? index : null;
  };
  const projected = new Proxy(target, {
    get(targetValue, property, receiver) {
      const index = numeric(property);
      return index === null ? Reflect.get(targetValue, property, receiver) : at(index);
    },
    has(targetValue, property) {
      return numeric(property) !== null || Reflect.has(targetValue, property);
    },
    ownKeys(targetValue) {
      return [
        ...Array.from({ length }, (_, index) => String(index)),
        ...Reflect.ownKeys(targetValue).filter((key) => key !== "length"),
        "length",
      ];
    },
    getOwnPropertyDescriptor(targetValue, property) {
      const index = numeric(property);
      return index === null
        ? Reflect.getOwnPropertyDescriptor(targetValue, property)
        : {
            configurable: true,
            enumerable: true,
            writable: false,
            value: at(index),
          };
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
    setPrototypeOf: () => false,
  });
  return projected;
}

/** `before` with `deleteCount` rows at `start` replaced by `after`, as a new frozen array. */
export function persistentSplice<T>(
  before: readonly T[],
  start: number,
  deleteCount: number,
  after: readonly T[],
): readonly T[] {
  return Object.freeze([...before.slice(0, start), ...after, ...before.slice(start + deleteCount)]);
}

const PERSISTENT_MAP_LAYER_LIMIT = 16;
/** How many views a `persistentMap` result stacks over its nearest plain map. */
const PERSISTENT_MAP_LAYERS = new WeakMap<object, number>();

/**
 * `source` with `mutations` applied (`null` deletes), as a view in `source`'s order with added keys
 * placed in canonical order. A view over a view answers through both, so a lineage of successors
 * is copied into a plain map every `PERSISTENT_MAP_LAYER_LIMIT` views: lookups stay shallow and
 * the mutations of older revisions are released. Neither `source` nor `mutations` may change after
 * the call: the view's size and its sorted additions are computed once.
 */
export function persistentMap<K extends string, V>(
  source: ReadonlyMap<K, V>,
  mutations: ReadonlyMap<K, V | null>,
): ReadonlyMap<K, V> {
  const layers = PERSISTENT_MAP_LAYERS.get(source) ?? 0;
  let before: ReadonlyMap<K, V> = source;
  if (layers >= PERSISTENT_MAP_LAYER_LIMIT) {
    const flat = new Map<K, V>();
    source.forEach((value, key) => flat.set(key, value));
    before = flat;
  }
  let size = before.size;
  for (const [key, value] of mutations) {
    if (!before.has(key) && value !== null) size += 1;
    if (before.has(key) && value === null) size -= 1;
  }
  // The added keys in canonical order, computed on the first iteration.
  let sortedAdditions: readonly (readonly [K, V | null])[] | undefined;
  const additionsOf = () =>
    (sortedAdditions ??= [...mutations]
      .filter(([key, value]) => value !== null && !before.has(key))
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right)));
  // Iterators read a snapshot that forEach fills: one array per iteration, not a generator, a pair
  // and a result per entry at every stacked layer.
  const collect = <T>(item: (value: V, key: K) => T) => {
    const items: T[] = [];
    result.forEach((value, key) => items.push(item(value, key)));
    return items[Symbol.iterator]();
  };
  const entries = () => collect((value, key): [K, V] => [key, value]);
  const result: ReadonlyMap<K, V> = Object.freeze({
    size,
    get: (key: K) => (mutations.has(key) ? (mutations.get(key) ?? undefined) : before.get(key)),
    has: (key: K) => (mutations.has(key) ? mutations.get(key) !== null : before.has(key)),
    entries,
    keys: () => collect((_, key) => key),
    values: () => collect((value) => value),
    [Symbol.iterator]: entries,
    // Through `before.forEach`: a view over views visits each entry once per layer, allocating one
    // closure per layer.
    forEach(callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) {
      const additions = additionsOf();
      let added = 0;
      before.forEach((prior, key) => {
        while (
          added < additions.length &&
          canonicalBytewiseCompare(additions[added]![0], key) < 0
        ) {
          const [newKey, value] = additions[added++]!;
          callback.call(thisArg, value!, newKey, result);
        }
        const next = mutations.has(key) ? mutations.get(key)! : prior;
        if (next !== null) callback.call(thisArg, next, key, result);
      });
      while (added < additions.length) {
        const [key, value] = additions[added++]!;
        callback.call(thisArg, value!, key, result);
      }
    },
  });
  PERSISTENT_MAP_LAYERS.set(result, before === source ? layers + 1 : 1);
  return result;
}
