/** JSON document values have no host objects, accessors, holes, or lossy numbers. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type JsonSnapshot =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false };

/** Own the complete value before a database write; never invoke toJSON or getters. */
export function snapshotJsonValue(value: unknown): JsonSnapshot {
  const ancestors = new Set<object>();
  const invalid = Symbol("invalid JSON");
  function string(input: string): string {
    // JSONB stores Unicode scalar values; PostgreSQL text cannot store NUL.
    if (
      input.includes("\u0000") ||
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(input)
    )
      throw invalid;
    return input;
  }
  function walk(input: unknown, depth: number): JsonValue {
    if (depth > 64) throw invalid;
    if (typeof input === "string") return string(input);
    if (input === null || typeof input === "boolean") return input;
    if (typeof input === "number") {
      if (!Number.isFinite(input) || Object.is(input, -0)) throw invalid;
      return input;
    }
    if (typeof input !== "object" || ancestors.has(input)) throw invalid;
    const array = Array.isArray(input);
    const prototype = Object.getPrototypeOf(input);
    if (
      prototype !== (array ? Array.prototype : Object.prototype) &&
      !(prototype === null && !array)
    )
      throw invalid;
    ancestors.add(input);
    try {
      const descriptors = Object.getOwnPropertyDescriptors(input);
      const keys = Reflect.ownKeys(descriptors);
      if (array) {
        if (keys.length !== input.length + 1) throw invalid;
        const result: JsonValue[] = [];
        for (let index = 0; index < input.length; index++) {
          const item = descriptors[String(index)];
          if (!item?.enumerable || !Object.hasOwn(item, "value")) throw invalid;
          result.push(walk(item.value, depth + 1));
        }
        return Object.freeze(result);
      }
      const result: Record<string, JsonValue> = {};
      for (const key of keys) {
        if (typeof key !== "string") throw invalid;
        string(key);
        const item = descriptors[key]!;
        if (!item.enumerable || !Object.hasOwn(item, "value")) throw invalid;
        Object.defineProperty(result, key, {
          value: walk(item.value, depth + 1),
          enumerable: true,
        });
      }
      return Object.freeze(result);
    } finally {
      ancestors.delete(input);
    }
  }
  try {
    return { ok: true, value: walk(value, 0) };
  } catch {
    return { ok: false };
  }
}
