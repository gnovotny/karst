/**
 * A persistent map: a successor is its predecessor's base plus a change layer, so a step that
 * changes a few keys of a large retained map neither copies nor mutates the base. Each step copies
 * the predecessor's layer and applies its changes: O(layer + changes). The layer is folded into a
 * new base (a copy of the base, O(n)) once it holds more than 32 keys and an eighth of the base, so
 * a step over a base of n keys costs O(max(32, n/8) + changes) apart from that fold, which comes
 * at most once per n/8 changed keys. Lookups stay two map reads.
 */
const REMOVED: unique symbol = Symbol("removed");

/** Fold the layer into a new base once it holds more keys than this and an eighth of the base. */
const LAYER_KEYS = 32;

class LayeredMap<K, V> implements ReadonlyMap<K, V> {
  constructor(
    readonly base: ReadonlyMap<K, V>,
    readonly layer: ReadonlyMap<K, V | typeof REMOVED>,
    readonly size: number,
  ) {}

  get(key: K): V | undefined {
    const value = this.layer.get(key);
    if (value === REMOVED) return undefined;
    return value !== undefined || this.layer.has(key) ? value : this.base.get(key);
  }

  has(key: K): boolean {
    const value = this.layer.get(key);
    if (value === REMOVED) return false;
    return value !== undefined || this.layer.has(key) || this.base.has(key);
  }

  *entries(): MapIterator<[K, V]> {
    for (const entry of this.base) if (!this.layer.has(entry[0])) yield entry;
    for (const [key, value] of this.layer) if (value !== REMOVED) yield [key, value];
  }

  *keys(): MapIterator<K> {
    for (const [key] of this.entries()) yield key;
  }

  *values(): MapIterator<V> {
    for (const [, value] of this.entries()) yield value;
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }

  forEach(visit: (value: V, key: K, map: ReadonlyMap<K, V>) => void, self?: unknown): void {
    for (const [key, value] of this.entries()) visit.call(self, value, key, this);
  }
}

/**
 * `map` with each change applied: a value sets its key, `undefined` removes it. `map` is not
 * changed, and the result shares it.
 */
export function withChanges<K, V>(
  map: ReadonlyMap<K, V>,
  changes: Iterable<readonly [K, V | undefined]>,
): ReadonlyMap<K, V> {
  const base = map instanceof LayeredMap ? (map.base as ReadonlyMap<K, V>) : map;
  const layer = new Map<K, V | typeof REMOVED>(map instanceof LayeredMap ? map.layer : undefined);
  let size = map.size;
  let changed = false;
  for (const [key, value] of changes) {
    const had = map.has(key);
    if (value === undefined) {
      if (!had) continue;
      size -= 1;
      if (base.has(key)) layer.set(key, REMOVED);
      else layer.delete(key);
    } else {
      if (!had) size += 1;
      else if (map.get(key) === value) continue;
      layer.set(key, value);
    }
    changed = true;
  }
  if (!changed) return map;
  if (layer.size > LAYER_KEYS && layer.size * 8 > base.size) {
    const folded = new Map<K, V>(base);
    for (const [key, value] of layer) {
      if (value === REMOVED) folded.delete(key);
      else folded.set(key, value);
    }
    return folded;
  }
  return new LayeredMap(base, layer, size);
}
