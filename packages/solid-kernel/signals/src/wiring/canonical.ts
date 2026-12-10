// packages/solid-kernel/signals/src/wiring/canonical.ts — Karst-authored.
// Browser-safe canonical encoder for reactive values.
// Type-tagged, key-sorted, Date/Map/Set with simple primitive/date keys. Refusal is the
// declared marker "unhashable" — included in commit/state-root derivation, never skipped.

export const UNHASHABLE = "unhashable";
export const CANONICAL_BUDGET_EXCEEDED = Symbol("canonical-budget-exceeded");

/**
 * Host authority for the two JavaScript inspections that have no allocation-free size probe.
 * Implementations own any proportional inspection scratch and return either the exact
 * `Reflect.ownKeys(value)`/`String(value)` result or the budget marker. The journal validates the
 * returned size before retaining or traversing it. A JavaScript `Reflect`/`String` adapter bounds
 * journal-owned memory, not the host's transient process memory.
 */
export interface CanonicalValueInspection {
  ownKeys(value: object, maximumKeys: number): PropertyKey[] | typeof CANONICAL_BUDGET_EXCEEDED;
  bigintToString(value: bigint, maximumCodeUnits: number): string | typeof CANONICAL_BUDGET_EXCEEDED;
}

const REF_BYTES = 8;
const ARRAY_HEADER_BYTES = 16;
const MAP_HEADER_BYTES = 24;
const TABLE_ENTRY_BYTES = 16;
const HASH_FIXED_SCRATCH_BYTES = 64;
const DESCRIPTOR_SCRATCH_BYTES = 32;

interface ScratchBudget {
  remaining: number;
  failedChargeBytes?: number;
}

function charge(budget: ScratchBudget, bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > budget.remaining) {
    if (Number.isSafeInteger(bytes) && bytes >= 0) budget.failedChargeBytes = bytes;
    throw CANONICAL_BUDGET_EXCEEDED;
  }
  budget.remaining -= bytes;
}

function jsonStringCodeUnits(value: string): number {
  let units = 2;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 ||
      code === 0x0a || code === 0x0c || code === 0x0d) {
      units += 2;
    } else if (code < 0x20) {
      units += 6;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : -1;
      if (next >= 0xdc00 && next <= 0xdfff) {
        units += 2;
        i++;
      } else {
        units += 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      units += 6;
    } else {
      units++;
    }
  }
  return units;
}

function heapSort(values: string[]): void {
  const sift = (start: number, end: number) => {
    let root = start;
    while (root * 2 + 1 <= end) {
      let child = root * 2 + 1;
      if (child + 1 <= end && values[child] < values[child + 1]) child++;
      if (values[root] >= values[child]) return;
      const value = values[root];
      values[root] = values[child];
      values[child] = value;
      root = child;
    }
  };
  for (let start = Math.floor((values.length - 2) / 2); start >= 0; start--) {
    sift(start, values.length - 1);
  }
  for (let end = values.length - 1; end > 0; end--) {
    const value = values[end];
    values[end] = values[0];
    values[0] = value;
    sift(0, end - 1);
  }
}

function inspectedOwnKeys(
  value: object,
  inspection: CanonicalValueInspection,
  budget: ScratchBudget
): PropertyKey[] {
  const maximumKeys = Math.max(0, Math.floor((budget.remaining - ARRAY_HEADER_BYTES) / REF_BYTES));
  const keys = inspection.ownKeys(value, maximumKeys);
  if (keys === CANONICAL_BUDGET_EXCEEDED || keys.length > maximumKeys) {
    throw CANONICAL_BUDGET_EXCEEDED;
  }
  charge(budget, ARRAY_HEADER_BYTES + keys.length * REF_BYTES);
  return keys;
}

function arrayIndex(key: string, length: number): number {
  if (key === "0") return length === 0 ? -1 : 0;
  if (key.length === 0 || key.charCodeAt(0) < 0x31 || key.charCodeAt(0) > 0x39) return -1;
  let value = 0;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 0x30 || code > 0x39) return -1;
    value = value * 10 + code - 0x30;
    if (!Number.isSafeInteger(value) || value >= length) return -1;
  }
  return value;
}

/** Receives the canonical encoding in order, one chunk at a time. */
interface CanonicalSink {
  push(chunk: string): void;
}

/**
 * Materializes an encoding for sorting (Map entries, Set elements). Each chunk occupies one
 * vector slot; the joined result is charged once at its length.
 */
class Collector implements CanonicalSink {
  private readonly chunks: string[] = [];
  private units = 0;

  constructor(private readonly budget: ScratchBudget) {
    charge(budget, ARRAY_HEADER_BYTES);
  }

  push(chunk: string): void {
    charge(this.budget, REF_BYTES);
    this.chunks.push(chunk);
    this.units += chunk.length;
  }

  finish(): string {
    charge(this.budget, this.units * 2);
    return this.chunks.join("");
  }
}

function materialized(
  value: unknown,
  seen: Set<object>,
  budget: ScratchBudget,
  inspection: CanonicalValueInspection
): string {
  const collector = new Collector(budget);
  emitWithin(value, seen, budget, inspection, collector);
  return collector.finish();
}

/**
 * Journal-only streaming encoder: it writes the same encoding as {@link encodeCanonicalReactiveValue}
 * to `out` without building a container's string. Scratch is charged per allocation before it
 * happens and is never refunded, so a value costs in proportion to its encoded size, not its depth:
 * each component string (a quoted string, a quoted object key, a number, BigInt or Date spelling)
 * at two bytes per code unit, each visited object's cycle-table entry, own-key vector, ordered
 * (array) or sorted (object) key vector and property descriptors, and for Map entries and Set
 * elements, which sort by their encoding, the materialized entry strings and their vectors.
 * Punctuation and type tags are constants. The host inspection authority bounds own-key discovery
 * and BigInt spelling before those proportional results cross into journal ownership. Sorting is
 * in-place heapsort and therefore has constant scratch.
 */
function emitWithin(
  value: unknown,
  seen: Set<object>,
  budget: ScratchBudget,
  inspection: CanonicalValueInspection,
  out: CanonicalSink
): void {
  if (value === null) return out.push("null");
  if (value === undefined) return out.push("undef");
  const t = typeof value;
  if (t === "boolean") return out.push(value ? "b:1" : "b:0");
  if (t === "number") {
    if (Object.is(value, -0) || !Number.isFinite(value)) throw new EncodeRefuse();
    // A decimal spelling has at most 24 units.
    charge(budget, 2 * 24);
    out.push("n:");
    return out.push(String(value));
  }
  if (t === "string") {
    const stringValue = value as string;
    charge(budget, jsonStringCodeUnits(stringValue) * 2);
    out.push("s:");
    return out.push(JSON.stringify(stringValue));
  }
  if (t === "bigint") {
    const maximumCodeUnits = Math.max(0, Math.floor(budget.remaining / 2));
    const spelling = inspection.bigintToString(value as bigint, maximumCodeUnits);
    if (spelling === CANONICAL_BUDGET_EXCEEDED || spelling.length > maximumCodeUnits) {
      throw CANONICAL_BUDGET_EXCEEDED;
    }
    charge(budget, spelling.length * 2);
    out.push("i:");
    return out.push(spelling);
  }
  if (t === "symbol" || t === "function" || t !== "object") {
    throw new EncodeRefuse();
  }

  const obj = value as object;
  if (seen.has(obj)) throw new EncodeRefuse();
  charge(budget, TABLE_ENTRY_BYTES);
  seen.add(obj);
  try {
    if (obj instanceof Date) {
      if (Object.getPrototypeOf(obj) !== Date.prototype || inspectedOwnKeys(obj, inspection, budget).length !== 0) {
        throw new EncodeRefuse();
      }
      const ms = obj.getTime();
      if (Number.isNaN(ms)) throw new EncodeRefuse();
      charge(budget, 2 * 24);
      out.push("d:");
      return out.push(String(ms));
    }
    if (Array.isArray(obj)) {
      if (Object.getPrototypeOf(obj) !== Array.prototype) throw new EncodeRefuse();
      // One length read: a proxied array could answer each read differently.
      const length = obj.length;
      const own = inspectedOwnKeys(obj, inspection, budget);
      // The own index keys in index order (a proxy may list them in any order).
      charge(budget, ARRAY_HEADER_BYTES + length * REF_BYTES);
      const ordered = new Array<string>(length);
      let indexed = 0;
      for (const key of own) {
        if (typeof key !== "string") throw new EncodeRefuse();
        if (key === "length") continue;
        const index = arrayIndex(key, length);
        if (index < 0) throw new EncodeRefuse();
        ordered[index] = key;
        indexed++;
      }
      if (indexed !== length) throw new EncodeRefuse();
      out.push("[");
      for (let index = 0; index < length; index++) {
        if (index > 0) out.push(",");
        charge(budget, DESCRIPTOR_SCRATCH_BYTES);
        const desc = Object.getOwnPropertyDescriptor(obj, ordered[index]);
        if (!desc?.enumerable || !("value" in desc)) throw new EncodeRefuse();
        emitWithin(desc.value, seen, budget, inspection, out);
      }
      return out.push("]");
    }
    if (obj instanceof Map) {
      if (Object.getPrototypeOf(obj) !== Map.prototype || inspectedOwnKeys(obj, inspection, budget).length !== 0) {
        throw new EncodeRefuse();
      }
      // Result pairs from the built-in iterator are included before iteration starts.
      charge(budget, ARRAY_HEADER_BYTES + obj.size * REF_BYTES +
        obj.size * (ARRAY_HEADER_BYTES + 2 * REF_BYTES));
      const entries = new Array<string>(obj.size);
      let index = 0;
      for (const [key, entry] of obj) {
        if (!isSimpleMapKey(key)) throw new EncodeRefuse();
        const collector = new Collector(budget);
        emitWithin(key, seen, budget, inspection, collector);
        collector.push(":");
        emitWithin(entry, seen, budget, inspection, collector);
        entries[index++] = collector.finish();
      }
      heapSort(entries);
      return emitSorted(entries, "M{", out);
    }
    if (obj instanceof Set) {
      if (Object.getPrototypeOf(obj) !== Set.prototype || inspectedOwnKeys(obj, inspection, budget).length !== 0) {
        throw new EncodeRefuse();
      }
      charge(budget, ARRAY_HEADER_BYTES + obj.size * REF_BYTES +
        obj.size * (ARRAY_HEADER_BYTES + REF_BYTES));
      const entries = new Array<string>(obj.size);
      let index = 0;
      for (const entry of obj) {
        if (!isSimpleMapKey(entry)) throw new EncodeRefuse();
        entries[index++] = materialized(entry, seen, budget, inspection);
      }
      heapSort(entries);
      return emitSorted(entries, "S{", out);
    }
    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) throw new EncodeRefuse();
    const own = inspectedOwnKeys(obj, inspection, budget);
    charge(budget, ARRAY_HEADER_BYTES + own.length * REF_BYTES);
    const keys: string[] = new Array(own.length);
    for (let i = 0; i < own.length; i++) {
      if (typeof own[i] === "symbol") throw new EncodeRefuse();
      keys[i] = own[i] as string;
    }
    heapSort(keys);
    out.push("{");
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (i > 0) out.push(",");
      charge(budget, DESCRIPTOR_SCRATCH_BYTES);
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (!desc?.enumerable || !("value" in desc)) throw new EncodeRefuse();
      charge(budget, jsonStringCodeUnits(key) * 2);
      out.push(JSON.stringify(key));
      out.push(":");
      emitWithin(desc.value, seen, budget, inspection, out);
    }
    return out.push("}");
  } finally {
    seen.delete(obj);
  }
}

function emitSorted(entries: readonly string[], prefix: string, out: CanonicalSink): void {
  out.push(prefix);
  for (let i = 0; i < entries.length; i++) {
    if (i > 0) out.push(",");
    out.push(entries[i]);
  }
  out.push("}");
}

class EncodeRefuse extends Error {
  constructor() {
    super(UNHASHABLE);
    this.name = "EncodeRefuse";
  }
}

function isSimpleMapKey(key: unknown): boolean {
  if (key === null || key === undefined) return true;
  const t = typeof key;
  if (t === "string" || t === "boolean" || t === "bigint") return true;
  if (t === "number") return Number.isFinite(key) || Object.is(key, -0);
  if (t === "object" && key instanceof Date && !Number.isNaN(key.getTime())) return true;
  return false;
}

function write(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return "null";
  if (value === undefined) return "undef";
  const t = typeof value;
  if (t === "boolean") return value ? "b:1" : "b:0";
  if (t === "number") {
    if (Object.is(value, -0)) throw new EncodeRefuse();
    if (!Number.isFinite(value)) throw new EncodeRefuse();
    return "n:" + String(value);
  }
  if (t === "string") return "s:" + JSON.stringify(value);
  if (t === "bigint") return "i:" + String(value);
  if (t === "symbol" || t === "function") throw new EncodeRefuse();
  if (t !== "object") throw new EncodeRefuse();

  const obj = value as object;
  if (seen.has(obj)) throw new EncodeRefuse();
  seen.add(obj);
  try {
    if (obj instanceof Date) {
      if (Object.getPrototypeOf(obj) !== Date.prototype || Reflect.ownKeys(obj).length !== 0) {
        throw new EncodeRefuse();
      }
      const ms = obj.getTime();
      if (Number.isNaN(ms)) throw new EncodeRefuse();
      return "d:" + String(ms);
    }
    if (Array.isArray(obj)) {
      if (Object.getPrototypeOf(obj) !== Array.prototype) throw new EncodeRefuse();
      const own = Reflect.ownKeys(obj);
      if (
        own.some((key) =>
          typeof key === "symbol" ||
          (key !== "length" && !/^(0|[1-9]\d*)$/.test(key)) ||
          (typeof key === "string" && key !== "length" && Number(key) >= obj.length)
        )
      ) {
        throw new EncodeRefuse();
      }
      const parts: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(obj, String(i));
        if (!desc?.enumerable || !("value" in desc)) throw new EncodeRefuse();
        parts.push(write(desc.value, seen));
      }
      return "[" + parts.join(",") + "]";
    }
    if (obj instanceof Map) {
      if (Object.getPrototypeOf(obj) !== Map.prototype || Reflect.ownKeys(obj).length !== 0) {
        throw new EncodeRefuse();
      }
      const entries: string[] = [];
      for (const [k, v] of obj) {
        if (!isSimpleMapKey(k)) throw new EncodeRefuse();
        entries.push(write(k, seen) + ":" + write(v, seen));
      }
      entries.sort();
      return "M{" + entries.join(",") + "}";
    }
    if (obj instanceof Set) {
      if (Object.getPrototypeOf(obj) !== Set.prototype || Reflect.ownKeys(obj).length !== 0) {
        throw new EncodeRefuse();
      }
      const els: string[] = [];
      for (const el of obj) {
        if (!isSimpleMapKey(el)) throw new EncodeRefuse();
        els.push(write(el, seen));
      }
      els.sort();
      return "S{" + els.join(",") + "}";
    }
    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) throw new EncodeRefuse();
    const own = Reflect.ownKeys(obj);
    if (own.some((key) => typeof key === "symbol")) throw new EncodeRefuse();
    const keys = (own as string[]).sort();
    const parts: string[] = [];
    for (const k of keys) {
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (!desc?.enumerable || !("value" in desc)) throw new EncodeRefuse();
      parts.push(JSON.stringify(k) + ":" + write(desc.value, seen));
    }
    return "{" + parts.join(",") + "}";
  } finally {
    seen.delete(obj);
  }
}

/**
 * Canonical type-tagged encoding of a reactive value. Refused inputs return
 * the declared marker {@link UNHASHABLE} rather than throwing.
 */
export function encodeCanonicalReactiveValue(value: unknown): string {
  try {
    return write(value, new WeakSet());
  } catch (err) {
    if (err instanceof EncodeRefuse) return UNHASHABLE;
    return UNHASHABLE;
  }
}

class H64State implements CanonicalSink {
  private a = 0x811c9dc5 | 0;
  private b = 0x01000193 ^ 0x5bd1e995;

  push(chunk: string): void {
    this.update(chunk);
  }

  update(value: string): void {
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      this.a = Math.imul(this.a ^ c, 0x01000193);
      this.b = Math.imul(this.b ^ c, 0x2f0b6c8b) ^ (this.b >>> 15);
    }
  }

  digest(): string {
    const a = this.a ^ (this.a >>> 16);
    const b = this.b ^ (this.b >>> 13);
    return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
  }
}

/**
 * Journal-only bounded canonical hash. The encoding streams into the hash state, which with its
 * bounded digest strings costs 64 bytes; the result equals hashing the whole encoding.
 */
export function hashCanonicalReactiveValueWithin(
  value: unknown,
  scratchBytes: number,
  inspection: CanonicalValueInspection,
  usage?: { usedBytes: number; attemptedBytes?: number }
): string | typeof UNHASHABLE | typeof CANONICAL_BUDGET_EXCEEDED {
  if (!Number.isSafeInteger(scratchBytes) || scratchBytes < HASH_FIXED_SCRATCH_BYTES) {
    if (usage !== undefined) {
      usage.usedBytes = 0;
      usage.attemptedBytes = HASH_FIXED_SCRATCH_BYTES;
    }
    return CANONICAL_BUDGET_EXCEEDED;
  }
  const hash = new H64State();
  const budget: ScratchBudget = { remaining: scratchBytes - HASH_FIXED_SCRATCH_BYTES };
  try {
    charge(budget, MAP_HEADER_BYTES);
    emitWithin(value, new Set(), budget, inspection, hash);
    return hash.digest();
  } catch (error) {
    if (error === CANONICAL_BUDGET_EXCEEDED) {
      if (usage !== undefined) {
        usage.usedBytes = scratchBytes - budget.remaining;
        usage.attemptedBytes = budget.failedChargeBytes;
      }
      return CANONICAL_BUDGET_EXCEEDED;
    }
    return UNHASHABLE;
  }
}
