/**
 * Canonical JSON encoding of analysis values: records by sorted key, maps and sets with tags,
 * bytes as base64. The preparer digests values with it. The per-edit analysis snapshot that also
 * used it is retired.
 */
const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type EncodedValue =
  | null
  | boolean
  | number
  | string
  | readonly EncodedValue[]
  | Readonly<{ readonly $: "bytes"; readonly value: string }>
  | Readonly<{
      readonly $: "map";
      readonly value: readonly (readonly [EncodedValue, EncodedValue])[];
    }>
  | Readonly<{ readonly $: "set"; readonly value: readonly EncodedValue[] }>
  | Readonly<{ readonly $: "record"; readonly value: readonly (readonly [string, EncodedValue])[] }>
  | Readonly<{ readonly $: "undefined" }>;

function canonicalTextCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function encodeValue(value: unknown, active = new Set<object>(), path = "$"): EncodedValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("analysis value number is not finite");
    return value;
  }
  if (value === undefined) return Object.freeze({ $: "undefined" as const });
  if (typeof value !== "object")
    throw new TypeError(`analysis value is not serializable at ${path}`);
  if (active.has(value)) throw new TypeError(`analysis value is cyclic at ${path}`);
  active.add(value);
  try {
    if (value instanceof Uint8Array) {
      return Object.freeze({ $: "bytes" as const, value: Buffer.from(value).toString("base64") });
    }
    const mapLike =
      value instanceof Map ||
      (typeof Reflect.get(value, "get") === "function" &&
        typeof Reflect.get(value, "has") === "function" &&
        typeof Reflect.get(value, "entries") === "function" &&
        typeof Reflect.get(value, Symbol.iterator) === "function");
    if (mapLike) {
      const entries = [...(value as ReadonlyMap<unknown, unknown>)].map(([key, entry]) =>
        Object.freeze([
          encodeValue(key, active, `${path}.map-key`),
          encodeValue(entry, active, `${path}.map-value`),
        ] as const),
      );
      entries.sort((left, right) =>
        canonicalTextCompare(JSON.stringify(left[0]), JSON.stringify(right[0])),
      );
      return Object.freeze({ $: "map" as const, value: Object.freeze(entries) });
    }
    const setLike =
      value instanceof Set ||
      (typeof Reflect.get(value, "has") === "function" &&
        typeof Reflect.get(value, "values") === "function" &&
        typeof Reflect.get(value, Symbol.iterator) === "function" &&
        typeof Reflect.get(value, "get") !== "function");
    if (setLike) {
      const entries = [...(value as ReadonlySet<unknown>)].map((entry, index) =>
        encodeValue(entry, active, `${path}.set[${index}]`),
      );
      entries.sort((left, right) =>
        canonicalTextCompare(JSON.stringify(left), JSON.stringify(right)),
      );
      return Object.freeze({ $: "set" as const, value: Object.freeze(entries) });
    }
    if (Array.isArray(value)) {
      return Object.freeze(
        value.map((entry, index) => encodeValue(entry, active, `${path}[${index}]`)),
      );
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`analysis value has a non-data prototype at ${path}`);
    }
    const entries = Reflect.ownKeys(value)
      .filter((key): key is string => typeof key === "string")
      .sort(canonicalTextCompare)
      .map((key) =>
        Object.freeze([
          key,
          encodeValue(Reflect.get(value, key), active, `${path}.${key}`),
        ] as const),
      );
    return Object.freeze({ $: "record" as const, value: Object.freeze(entries) });
  } finally {
    active.delete(value);
  }
}

function decodeValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return Object.freeze(value.map(decodeValue));
  if (typeof value !== "object" || value === null) {
    throw new TypeError("analysis value encoding is malformed");
  }
  const tagged = value as { readonly $?: unknown; readonly value?: unknown };
  if (tagged.$ === "undefined" && Reflect.ownKeys(tagged).length === 1) return undefined;
  if (
    tagged.$ === "bytes" &&
    typeof tagged.value === "string" &&
    Reflect.ownKeys(tagged).length === 2
  ) {
    const bytes = Uint8Array.from(Buffer.from(tagged.value, "base64"));
    if (Buffer.from(bytes).toString("base64") !== tagged.value) {
      throw new TypeError("analysis byte encoding is noncanonical");
    }
    return bytes;
  }
  if (
    (tagged.$ === "map" || tagged.$ === "set" || tagged.$ === "record") &&
    Array.isArray(tagged.value) &&
    Reflect.ownKeys(tagged).length === 2
  ) {
    if (tagged.$ === "set") return new Set(tagged.value.map(decodeValue));
    if (tagged.$ === "map") {
      return new Map(
        tagged.value.map((entry) => {
          if (!Array.isArray(entry) || entry.length !== 2) {
            throw new TypeError("analysis map encoding is malformed");
          }
          return [decodeValue(entry[0]), decodeValue(entry[1])] as const;
        }),
      );
    }
    const result: Record<string, unknown> = {};
    let previous: string | undefined;
    for (const entry of tagged.value) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "string" ||
        (previous !== undefined && canonicalTextCompare(previous, entry[0]) >= 0) ||
        Object.hasOwn(result, entry[0])
      ) {
        throw new TypeError("analysis record encoding is malformed");
      }
      previous = entry[0];
      result[entry[0]] = decodeValue(entry[1]);
    }
    return result;
  }
  throw new TypeError("analysis value tag is malformed");
}

export function encodeProjectAnalysisValueV1(value: unknown): Uint8Array {
  return UTF8.encode(JSON.stringify(encodeValue(value)));
}

export function decodeProjectAnalysisValueV1(bytes: Uint8Array): unknown {
  const owned = Uint8Array.from(bytes);
  const value = decodeValue(JSON.parse(UTF8_FATAL.decode(owned)));
  const reproduced = encodeProjectAnalysisValueV1(value);
  if (
    reproduced.byteLength !== owned.byteLength ||
    reproduced.some((byte, index) => byte !== owned[index])
  ) {
    throw new TypeError("analysis value bytes are noncanonical");
  }
  return value;
}
