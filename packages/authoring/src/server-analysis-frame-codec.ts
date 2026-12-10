/**
 * The restart snapshot's encoding of a server-analysis frame: a JSON table of a plain object graph
 * that keeps what a reader of the graph can observe beyond its values. Every object is one table
 * row, so two references to one object decode to one object; each row records whether its object
 * was frozen; `undefined`, Maps and Sets are kept. `bound` objects (the restored project and its
 * routing, which the graph names but does not own) encode as their names and decode to the objects
 * the restoring caller supplies. Anything else (a class instance, a function, a symbol key, a
 * non-finite number) refuses to encode: the snapshot then stores no frame and restart derives it.
 */
const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { fatal: true });

/** A primitive as itself; `[id]` a table row; `[name]` a bound object; `[]` undefined. */
type SlotV1 = string | number | boolean | null | readonly [] | readonly [number | string];
/**
 * An object's kind (array, object, null-prototype object, Map, Set), upper-case when frozen, then
 * its items, or Map/object pairs in order.
 */
type RowV1 = readonly [
  kind: "a" | "A" | "o" | "O" | "n" | "N" | "m" | "M" | "s" | "S",
  ...slots: SlotV1[],
];

export function encodeServerAnalysisFrameGraphV1(
  root: object,
  bound: ReadonlyMap<object, string>,
): Uint8Array {
  const ids = new Map<object, number>();
  const rows: RowV1[] = [];
  const slot = (value: unknown): SlotV1 => {
    if (value === undefined) return [];
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number") {
      if (!Number.isFinite(value) || Object.is(value, -0)) {
        throw new TypeError("a server-analysis frame holds an unencodable number");
      }
      return value;
    }
    if (typeof value !== "object") {
      throw new TypeError(`a server-analysis frame holds a ${typeof value}`);
    }
    const name = bound.get(value);
    if (name !== undefined) return [name];
    return [rowOf(value)];
  };
  const rowOf = (value: object): number => {
    const known = ids.get(value);
    if (known !== undefined) return known;
    const id = rows.length;
    ids.set(value, id);
    rows.push(["a"]);
    const frozen = Object.isFrozen(value);
    const pairs = (entries: Iterable<readonly [unknown, unknown]>): SlotV1[] => {
      const out: SlotV1[] = [];
      for (const [key, item] of entries) out.push(slot(key), slot(item));
      return out;
    };
    if (Array.isArray(value)) {
      if (Reflect.ownKeys(value).length !== value.length + 1) {
        throw new TypeError("a server-analysis frame holds a sparse or extended array");
      }
      rows[id] = [frozen ? "A" : "a", ...value.map(slot)];
    } else if (value instanceof Map) {
      rows[id] = [frozen ? "M" : "m", ...pairs(value)];
    } else if (value instanceof Set) {
      rows[id] = [frozen ? "S" : "s", ...[...value].map(slot)];
    } else {
      const prototype: unknown = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError("a server-analysis frame holds a class instance");
      }
      const keys = Reflect.ownKeys(value);
      if (keys.some((key) => typeof key !== "string" || key === "__proto__")) {
        throw new TypeError("a server-analysis frame holds an unencodable key");
      }
      const kind = prototype === null ? (frozen ? "N" : "n") : frozen ? "O" : "o";
      rows[id] = [kind, ...pairs(Object.entries(value))];
    }
    return id;
  };
  rowOf(root);
  return ENC.encode(JSON.stringify(rows));
}

/** Decode a stored graph; a malformed one throws. */
export function decodeServerAnalysisFrameGraphV1(
  bytes: Uint8Array,
  bound: ReadonlyMap<string, object>,
): unknown {
  const rows = JSON.parse(DEC.decode(bytes)) as unknown;
  if (!Array.isArray(rows) || rows.length === 0) throw new TypeError("malformed frame graph");
  const values: object[] = (rows as unknown[]).map((row) => {
    if (!Array.isArray(row)) throw new TypeError("malformed frame graph row");
    switch (row[0]) {
      case "a":
      case "A":
        return [];
      case "o":
      case "O":
        return {};
      case "n":
      case "N":
        return Object.create(null) as object;
      case "m":
      case "M":
        return new Map();
      case "s":
      case "S":
        return new Set();
      default:
        throw new TypeError("malformed frame graph row kind");
    }
  });
  const value = (slot: unknown): unknown => {
    if (!Array.isArray(slot)) {
      if (typeof slot === "object" && slot !== null) throw new TypeError("malformed frame slot");
      return slot;
    }
    if (slot.length === 0) return undefined;
    const target = slot[0] as unknown;
    const resolved = typeof target === "string" ? bound.get(target) : values[target as number];
    if (slot.length !== 1 || resolved === undefined) throw new TypeError("malformed frame ref");
    return resolved;
  };
  (rows as (readonly unknown[])[]).forEach((row, at) => {
    const target = values[at]!;
    if (target instanceof Map || (!Array.isArray(target) && !(target instanceof Set))) {
      if (row.length % 2 !== 1) throw new TypeError("malformed frame graph pairs");
      for (let index = 1; index < row.length; index += 2) {
        const key = value(row[index]);
        const item = value(row[index + 1]);
        if (target instanceof Map) target.set(key, item);
        else {
          if (typeof key !== "string" || key === "__proto__") {
            throw new TypeError("malformed frame graph key");
          }
          (target as Record<string, unknown>)[key] = item;
        }
      }
    } else if (target instanceof Set) {
      for (let index = 1; index < row.length; index += 1) target.add(value(row[index]));
    } else {
      for (let index = 1; index < row.length; index += 1) target.push(value(row[index]));
    }
  });
  (rows as (readonly unknown[])[]).forEach((row, at) => {
    if (row[0] === (row[0] as string).toUpperCase()) Object.freeze(values[at]);
  });
  return values[0];
}
