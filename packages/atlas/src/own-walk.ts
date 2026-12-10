/**
 * Structural admission primitives shared by manifest-shaped codecs.
 *
 * They enforce own-enumerable data properties only, no accessors, no exotic prototypes, no extra
 * keys, and a `RevisionManifestError` for every rejection rather than a bare throw.
 */

export class RevisionManifestError extends Error {
  readonly kind = "shape" as const;
  constructor(message: string) {
    super(message);
    this.name = "RevisionManifestError";
  }
}

export function manifestError(message: string): never {
  throw new RevisionManifestError(message);
}

export function ownRecord(value: unknown, at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return manifestError(`${at} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return manifestError(`${at} must use the ordinary or null object prototype`);
  }
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      return manifestError(`${at} must not contain symbol properties`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      return manifestError(`${at}.${key} must be an own enumerable data property`);
    }
    out[key] = descriptor.value;
  }
  return out;
}

export function ownArray<T>(
  value: unknown,
  at: string,
  ownValue: (value: unknown, index: number) => T,
): T[] {
  if (!Array.isArray(value)) return manifestError(`${at} must be an array`);
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    return manifestError(`${at} must use the ordinary Array prototype`);
  }

  const descriptors = new Map<PropertyKey, PropertyDescriptor>();
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      return manifestError(`${at}.${String(key)} must be an own property`);
    }
    descriptors.set(key, descriptor);
  }
  const lengthDescriptor = descriptors.get("length");
  if (
    lengthDescriptor === undefined ||
    lengthDescriptor.enumerable ||
    !("value" in lengthDescriptor) ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0
  ) {
    return manifestError(`${at}.length must be an own non-enumerable data property`);
  }

  const length = lengthDescriptor.value as number;
  const out: T[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = descriptors.get(String(index));
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      return manifestError(`${at}[${index}] must be a dense own enumerable data property`);
    }
    out.push(ownValue(descriptor.value, index));
  }
  const allowedKeys = new Set(["length", ...out.map((_, index) => String(index))]);
  for (const key of descriptors.keys()) {
    if (typeof key !== "string" || !allowedKeys.has(key)) {
      return manifestError(`${at}.${String(key)} is an extra key`);
    }
  }
  return out;
}

export function exactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  at: string,
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) manifestError(`${at}.${key} is an extra key`);
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) manifestError(`${at}.${key} is required`);
  }
}

export function stringValue(value: unknown, at: string, allowEmpty = true): string {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    return manifestError(`${at} must be ${allowEmpty ? "a string" : "non-empty"}`);
  }
  return value;
}
