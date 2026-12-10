/**
 * Bounded carrier primitives used by the authored-site lineage witness.
 *
 * The caller injects failure mapping so malformed and basis failures retain
 * their domain-specific diagnostic reason. The helpers do not
 * validate any witness-specific shape beyond ordinary canonical carriers.
 */

export interface CanonicalCarrierPolicy {
  readonly maxBytes: number;
  readonly maxItems: number;
  readonly fail: (message: string) => never;
  readonly isFailure: (error: unknown) => boolean;
}

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const TYPED_ARRAY_BYTE_LENGTH = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype) as object,
  "byteLength",
)!.get!;

export function preflightCanonicalWork(
  value: unknown,
  at: string,
  policy: CanonicalCarrierPolicy,
): void {
  let budget = 0;
  const consume = (amount: number): void => {
    budget += amount;
    if (budget > policy.maxBytes) policy.fail(`${at} exceeds the aggregate 4 MiB work bound`);
  };
  const stack: unknown[] = [value];
  try {
    while (stack.length > 0) {
      const current = stack.pop();
      if (typeof current === "string") {
        for (let index = 0; index < current.length; index += 1) {
          const code = current.charCodeAt(index);
          if (code <= 0x7f) consume(1);
          else if (code <= 0x7ff) consume(2);
          else if (code >= 0xd800 && code <= 0xdbff) {
            const low = current.charCodeAt(index + 1);
            consume(low >= 0xdc00 && low <= 0xdfff ? 4 : 3);
            if (low >= 0xdc00 && low <= 0xdfff) index += 1;
          } else consume(3);
        }
        continue;
      }
      if (current === null || typeof current !== "object") {
        consume(typeof current === "number" ? 8 : 1);
        continue;
      }
      consume(8);
      if (Array.isArray(current)) {
        const lengthDescriptor = Object.getOwnPropertyDescriptor(current, "length");
        const length =
          lengthDescriptor !== undefined && "value" in lengthDescriptor
            ? lengthDescriptor.value
            : undefined;
        if (!Number.isSafeInteger(length) || length < 0 || length > policy.maxItems) {
          policy.fail(`${at} exceeds the canonical item bound`);
        }
        consume(length);
        for (let index = length - 1; index >= 0; index -= 1) {
          const descriptor = Object.getOwnPropertyDescriptor(current, String(index));
          if (descriptor === undefined || !("value" in descriptor)) {
            policy.fail(`${at} must contain only data properties`);
          }
          stack.push(descriptor.value);
        }
        continue;
      }
      const descriptors = Object.getOwnPropertyDescriptors(current);
      const keys = Reflect.ownKeys(descriptors);
      consume(keys.length * 2);
      for (let index = keys.length - 1; index >= 0; index -= 1) {
        const key = keys[index]!;
        if (typeof key !== "string") policy.fail(`${at} contains a symbol key`);
        consume(key.length);
        const descriptor = descriptors[key]!;
        if (!("value" in descriptor)) policy.fail(`${at} must contain only data properties`);
        stack.push(descriptor.value);
      }
    }
  } catch (error) {
    if (policy.isFailure(error)) throw error;
    policy.fail(`${at} could not be safely preflighted`);
  }
}

export function snapshotCanonicalDataGraph<T>(
  value: T,
  at: string,
  policy: CanonicalCarrierPolicy,
): T {
  let budget = 0;
  const snapshots = new WeakMap<object, unknown>();
  const active = new WeakSet<object>();
  const consume = (amount: number): void => {
    budget += amount;
    if (budget > policy.maxBytes) policy.fail(`${at} exceeds the retained basis bound`);
  };
  const visit = (current: unknown, depth: number): unknown => {
    if (depth > 256) policy.fail(`${at} is too deeply nested`);
    if (typeof current === "string") {
      consume(ENCODER.encode(current).byteLength);
      return current;
    }
    if (current === null || typeof current !== "object") {
      consume(8);
      return current;
    }
    let byteLength: number | undefined;
    // The getter succeeds only on a genuine typed array, which is always a view.
    if (ArrayBuffer.isView(current)) {
      try {
        byteLength = Reflect.apply(TYPED_ARRAY_BYTE_LENGTH, current, []) as number;
      } catch {
        /* a DataView */
      }
    }
    if (byteLength !== undefined) {
      if (Object.getPrototypeOf(current) !== Uint8Array.prototype) {
        policy.fail(`${at} contains a noncanonical byte view`);
      }
      consume(byteLength);
      const copy = new Uint8Array(byteLength);
      Reflect.apply(Uint8Array.prototype.set, copy, [current, 0]);
      return copy;
    }
    if (active.has(current)) policy.fail(`${at} contains a cycle`);
    const prior = snapshots.get(current);
    if (prior !== undefined) return prior;
    active.add(current);
    if (Array.isArray(current)) {
      const lengthDescriptor = Object.getOwnPropertyDescriptor(current, "length");
      const length =
        lengthDescriptor !== undefined && "value" in lengthDescriptor
          ? lengthDescriptor.value
          : undefined;
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > policy.maxItems ||
        Reflect.ownKeys(current).length !== length + 1
      ) {
        policy.fail(`${at} contains a noncanonical array`);
      }
      consume(length * 8);
      const result: unknown[] = [];
      snapshots.set(current, result);
      for (let index = 0; index < length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(current, String(index));
        if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
          policy.fail(`${at} contains an array accessor`);
        }
        result.push(visit(descriptor.value, depth + 1));
      }
      active.delete(current);
      return Object.freeze(result);
    }
    const prototype = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) {
      policy.fail(`${at} contains a noncanonical object`);
    }
    const descriptors = Object.getOwnPropertyDescriptors(current) as Record<
      string,
      PropertyDescriptor
    >;
    const keys = Reflect.ownKeys(descriptors);
    consume(keys.length * 8);
    const result = Object.create(null) as Record<string, unknown>;
    snapshots.set(current, result);
    for (const key of keys) {
      if (typeof key !== "string") policy.fail(`${at} contains a symbol key`);
      const descriptor = descriptors[key]!;
      if (!descriptor.enumerable) policy.fail(`${at}.${key} must be enumerable`);
      const member =
        "value" in descriptor
          ? descriptor.value
          : typeof descriptor.get === "function" && descriptor.set === undefined
            ? Reflect.apply(descriptor.get, current, [])
            : policy.fail(`${at}.${key} is not snapshot-readable`);
      result[key] = visit(member, depth + 1);
    }
    active.delete(current);
    return Object.freeze(result);
  };
  try {
    return visit(value, 0) as T;
  } catch (error) {
    if (policy.isFailure(error)) throw error;
    return policy.fail(`${at} could not be snapshotted`);
  }
}

export function concatCanonicalBytes(
  parts: readonly Uint8Array[],
  policy: CanonicalCarrierPolicy,
): Uint8Array {
  const length = parts.reduce((total, part) => total + part.byteLength, 0);
  if (length > policy.maxBytes) policy.fail("canonical bytes exceed 4 MiB");
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

export function compareCanonicalBytes(left: Uint8Array, right: Uint8Array): number {
  const length = Math.min(left.byteLength, right.byteLength);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.byteLength - right.byteLength;
}

export function sameCanonicalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return compareCanonicalBytes(left, right) === 0;
}

export function canonicalByteKey(value: Uint8Array): string {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    result += String.fromCharCode(value[index]!);
  }
  return result;
}

export function ownCanonicalBytes(
  value: unknown,
  at: string,
  policy: CanonicalCarrierPolicy,
): Uint8Array {
  try {
    if (typeof value !== "object" || value === null) {
      return policy.fail(`${at} must be a genuine Uint8Array`);
    }
    const length = Reflect.apply(TYPED_ARRAY_BYTE_LENGTH, value, []) as number;
    if (Object.getPrototypeOf(value) !== Uint8Array.prototype) {
      return policy.fail(`${at} must be a genuine Uint8Array`);
    }
    if (length > policy.maxBytes) return policy.fail(`${at} exceeds 4 MiB`);
    const owned = new Uint8Array(length);
    Reflect.apply(Uint8Array.prototype.set, owned, [value, 0]);
    return owned;
  } catch (error) {
    if (policy.isFailure(error)) throw error;
    return policy.fail(`${at} is not readable canonical bytes`);
  }
}

export function canonicalText(
  value: unknown,
  at: string,
  allowEmpty: boolean,
  policy: CanonicalCarrierPolicy,
): string {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    return policy.fail(`${at} must be ${allowEmpty ? "text" : "non-empty text"}`);
  }
  if (value.length > policy.maxBytes) return policy.fail(`${at} exceeds the canonical UTF-8 bound`);
  let utf8Length = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) utf8Length += 1;
    else if (code <= 0x7ff) utf8Length += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const low = value.charCodeAt(index + 1);
      if (low < 0xdc00 || low > 0xdfff) return policy.fail(`${at} is not canonical UTF-8`);
      utf8Length += 4;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return policy.fail(`${at} is not canonical UTF-8`);
    } else utf8Length += 3;
    if (utf8Length > policy.maxBytes) return policy.fail(`${at} exceeds the canonical UTF-8 bound`);
  }
  let decoded: string;
  try {
    decoded = DECODER.decode(ENCODER.encode(value));
  } catch {
    return policy.fail(`${at} is not canonical UTF-8`);
  }
  if (decoded !== value) return policy.fail(`${at} is not canonical UTF-8`);
  return value;
}

export function canonicalUint(value: unknown, at: string, policy: CanonicalCarrierPolicy): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    Object.is(value, -0)
  ) {
    return policy.fail(`${at} must be a nonnegative safe integer`);
  }
  return value;
}

export type CanonicalDataRecord = Record<string, unknown>;

export function canonicalRecord(
  value: unknown,
  keys: readonly string[],
  at: string,
  policy: CanonicalCarrierPolicy,
): CanonicalDataRecord {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return policy.fail(`${at} must be a record`);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return policy.fail(`${at} has an invalid prototype`);
    }
    const descriptors = Object.getOwnPropertyDescriptors(value) as Record<
      string,
      PropertyDescriptor
    >;
    const actual = Reflect.ownKeys(descriptors);
    if (
      actual.length !== keys.length ||
      actual.some((key) => typeof key !== "string" || !keys.includes(key)) ||
      keys.some((key) => !Object.hasOwn(descriptors, key))
    )
      return policy.fail(`${at} has missing or unexpected fields`);
    const output = Object.create(null) as CanonicalDataRecord;
    for (const key of keys) {
      const descriptor = descriptors[key]!;
      if (!descriptor.enumerable || !("value" in descriptor)) {
        return policy.fail(`${at}.${key} must be an enumerable data property`);
      }
      output[key] = descriptor.value;
    }
    return output;
  } catch (error) {
    if (policy.isFailure(error)) throw error;
    return policy.fail(`${at} could not be snapshotted`);
  }
}

interface CanonicalArrayMessages {
  readonly kind: string;
  readonly bound: string;
  readonly dense: string;
  readonly item: string;
}

const DEFAULT_ARRAY_MESSAGES: CanonicalArrayMessages = {
  kind: "must be an ordinary array",
  bound: "exceeds the canonical item bound",
  dense: "must be dense and have no extra keys",
  item: "must be an enumerable data property",
};

export function canonicalArray<T>(
  value: unknown,
  at: string,
  map: (item: unknown, at: string) => T,
  policy: CanonicalCarrierPolicy,
  messages: CanonicalArrayMessages = DEFAULT_ARRAY_MESSAGES,
): readonly T[] {
  try {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
      return policy.fail(`${at} ${messages.kind}`);
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    const length =
      lengthDescriptor !== undefined && "value" in lengthDescriptor
        ? lengthDescriptor.value
        : undefined;
    if (!Number.isSafeInteger(length) || length < 0 || length > policy.maxItems) {
      return policy.fail(`${at} ${messages.bound}`);
    }
    if (Reflect.ownKeys(value).length !== length + 1) {
      return policy.fail(`${at} ${messages.dense}`);
    }
    const result: T[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        return policy.fail(`${at}[${index}] ${messages.item}`);
      }
      result.push(map(descriptor.value, `${at}[${index}]`));
    }
    return Object.freeze(result);
  } catch (error) {
    if (policy.isFailure(error)) throw error;
    return policy.fail(`${at} could not be snapshotted`);
  }
}
