const DELETED = Symbol("deleted abstract location");
const MAX_LAYERS = 16;

interface Snapshot<V> {
  readonly parent: Snapshot<V> | undefined;
  readonly changes: ReadonlyMap<string, V | typeof DELETED>;
  readonly depth: number;
  readonly lookups: Map<string, V | typeof DELETED>;
  /** The materialized map is private and never mutated or returned. */
  materialized?: Map<string, V>;
}

/**
 * Private analyzer store. Values are persistent; only location bindings change.
 * Forks share sealed snapshots and each branch owns its subsequent writes.
 * Iteration observes a snapshot: analyzer walks do not mutate the iterated store.
 */
export class AbstractStore<V> extends Map<string, V> {
  private snapshot: Snapshot<V> | undefined;
  private changes = new Map<string, V | typeof DELETED>();
  private count = 0;

  constructor(private readonly visit: () => void) {
    super();
  }

  fork(): AbstractStore<V> {
    this.seal();
    const fork = new AbstractStore<V>(this.visit);
    fork.snapshot = this.snapshot;
    fork.count = this.count;
    return fork;
  }

  private seal(): void {
    if (this.changes.size === 0) return;
    const snapshot: Snapshot<V> = {
      parent: this.snapshot,
      changes: this.changes,
      depth: (this.snapshot?.depth ?? 0) + 1,
      lookups: new Map(),
    };
    // Neither branch can mutate the changes map after it becomes shared.
    this.changes = new Map();
    this.snapshot =
      snapshot.depth <= MAX_LAYERS
        ? snapshot
        : {
            parent: undefined,
            changes: this.materialize(snapshot),
            depth: 1,
            lookups: new Map(),
            materialized: snapshot.materialized!,
          };
  }

  private materialize(snapshot: Snapshot<V>): Map<string, V> {
    if (snapshot.materialized !== undefined) return snapshot.materialized;
    const layers: Snapshot<V>[] = [];
    let base: Snapshot<V> | undefined = snapshot;
    while (base !== undefined && base.materialized === undefined) {
      this.visit();
      layers.push(base);
      base = base.parent;
    }
    const result = new Map<string, V>();
    if (base?.materialized !== undefined) {
      for (const [key, value] of base.materialized) {
        this.visit();
        result.set(key, value);
      }
    }
    // Replay pending overlays once, rather than copying the complete store
    // again for every layer between this snapshot and its materialized base.
    for (const layer of layers.reverse()) {
      for (const [key, value] of layer.changes) {
        this.visit();
        if (value === DELETED) result.delete(key);
        else result.set(key, value);
      }
    }
    snapshot.materialized = result;
    return result;
  }

  private current(): Map<string, V> {
    this.seal();
    return this.snapshot === undefined ? new Map() : this.materialize(this.snapshot);
  }

  override get size(): number {
    return this.count;
  }

  private lookup(key: string): V | typeof DELETED {
    if (this.changes.has(key)) return this.changes.get(key)!;
    const visited: Snapshot<V>[] = [];
    let value: V | typeof DELETED = DELETED;
    for (let snapshot = this.snapshot; snapshot !== undefined; snapshot = snapshot.parent) {
      if (snapshot.lookups.has(key)) {
        value = snapshot.lookups.get(key)!;
        break;
      }
      if (snapshot.materialized !== undefined) {
        value = snapshot.materialized.has(key) ? snapshot.materialized.get(key)! : DELETED;
        break;
      }
      this.visit();
      visited.push(snapshot);
      if (snapshot.changes.has(key)) {
        value = snapshot.changes.get(key)!;
        break;
      }
    }
    // Snapshot bindings never change. Share their exact lookup answers across
    // repeated branch reads, including absence and explicitly undefined values.
    for (const snapshot of visited) snapshot.lookups.set(key, value);
    return value;
  }

  override get(key: string): V | undefined {
    const value = this.lookup(key);
    return value === DELETED ? undefined : value;
  }

  override has(key: string): boolean {
    return this.lookup(key) !== DELETED;
  }

  override set(key: string, value: V): this {
    const present = this.has(key);
    // Summary application commonly writes the exact persistent value already
    // stored. Avoid invalidating shared snapshots for an unchanged binding.
    if (present && Object.is(this.get(key), value)) return this;
    // Preserve native Map insertion order when a deleted key is reinserted.
    if (this.changes.get(key) === DELETED) this.seal();
    if (!present) this.count += 1;
    this.changes.set(key, value);
    return this;
  }

  override delete(key: string): boolean {
    if (!this.has(key)) return false;
    this.count -= 1;
    this.changes.set(key, DELETED);
    return true;
  }

  override clear(): void {
    this.snapshot = undefined;
    this.changes = new Map();
    this.count = 0;
  }

  override entries(): MapIterator<[string, V]> {
    return this.current().entries();
  }
  override keys(): MapIterator<string> {
    return this.current().keys();
  }
  override values(): MapIterator<V> {
    return this.current().values();
  }
  override [Symbol.iterator](): MapIterator<[string, V]> {
    return this.entries();
  }
  override forEach(
    callback: (value: V, key: string, map: Map<string, V>) => void,
    thisArg?: unknown,
  ): void {
    for (const [key, value] of this) callback.call(thisArg, value, key, this);
  }
}
