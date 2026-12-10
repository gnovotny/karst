/**
 * Canonical JSON: the one text form for hashed, stored and transmitted JSON records.
 *
 * Object keys are ordered by `canonicalBytewiseCompare` (UTF-8 byte order, the order the linker
 * uses for rows), arrays keep their order, and no whitespace is emitted. Values outside JSON are
 * refused rather than normalised: `undefined`, non-finite numbers, bigint, functions, symbols,
 * non-plain objects (class instances, `Date`, `Map`, ...), cycles, sparse arrays (a hole has no JSON
 * form) and object keys that are not well-formed UTF-16. A lone surrogate encodes to U+FFFD in
 * UTF-8, so two distinct such keys would tie in the bytewise order and insertion order would leak
 * into the text. String values need no such rule: `JSON.stringify` writes a lone surrogate as an
 * escape, so the text stays lossless and deterministic. Callers that want an absent field omit the
 * key.
 *
 * UTF-8 order and UTF-16 code-unit order agree except between a supplementary-plane character and
 * a character in U+E000..U+FFFF; ASCII and every other Basic Multilingual Plane key order the same.
 */
import { canonicalBytewiseCompare } from "@karst/crypto/identity";

const textEncoder = new TextEncoder();

/** True when every surrogate code unit is half of a valid pair (`String.prototype.isWellFormed`). */
function isWellFormedUtf16(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
    if (unit > 0xdbff || next < 0xdc00 || next > 0xdfff) return false;
    index += 1;
  }
  return true;
}

/**
 * A key with a code unit at or above U+D800: a surrogate (possibly lone) or a character in
 * U+E000..U+FFFF, where UTF-16 and UTF-8 order can differ.
 */
const HIGH_CODE_UNIT = /[\ud800-\uffff]/;

/** Up to this many keys, {@link sortKeys} sorts by insertion, which needs no work array. */
const INSERTION_SORT_KEYS = 16;

/**
 * Sort `keys[from..]` in place in code-unit order (the default `sort` order for strings). A short
 * range is insertion sorted: the builtin sort copies its input into a work array on every call.
 */
export function sortKeys(keys: string[], from = 0): void {
  if (keys.length - from > INSERTION_SORT_KEYS) {
    if (from === 0) keys.sort();
    else keys.push(...keys.splice(from).sort());
    return;
  }
  for (let index = from + 1; index < keys.length; index += 1) {
    const key = keys[index]!;
    let at = index - 1;
    for (; at >= from && key < keys[at]!; at -= 1) keys[at + 1] = keys[at]!;
    keys[at + 1] = key;
  }
}

function canonical(value: unknown, seen: Set<object>): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonical JSON numbers must be finite");
    return JSON.stringify(value);
  }
  if (typeof value !== "object") throw new TypeError("canonical JSON accepts only JSON values");
  if (seen.has(value)) throw new TypeError("canonical JSON must not be cyclic");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      let text = "[";
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index))
          throw new TypeError(`canonical JSON array has a hole at ${index}`);
        if (index > 0) text += ",";
        text += canonical(value[index], seen);
      }
      return `${text}]`;
    }
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("canonical JSON accepts only plain objects");
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    // Keys below U+D800 are well-formed and their UTF-16 code-unit order is their UTF-8 byte
    // order, so the native sort orders them; any other key takes the bytewise comparator and the
    // well-formedness check.
    let plain = true;
    for (const key of keys) {
      if (HIGH_CODE_UNIT.test(key)) {
        plain = false;
        break;
      }
    }
    if (plain) sortKeys(keys);
    else keys.sort(canonicalBytewiseCompare);
    let text = "{";
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      if (!plain && !isWellFormedUtf16(key))
        throw new TypeError("canonical JSON object keys must be well-formed UTF-16");
      const entry = record[key];
      if (entry === undefined) throw new TypeError(`canonical JSON key ${key} is undefined`);
      if (index > 0) text += ",";
      text += `${JSON.stringify(key)}:${canonical(entry, seen)}`;
    }
    return `${text}}`;
  } finally {
    seen.delete(value);
  }
}

/** Canonical JSON text of a JSON value; see the module note for what is refused. */
export function canonicalJsonText(value: unknown): string {
  return canonical(value, new Set());
}

/** Whether `value`'s type is one JSON has: null, string, number, boolean or object. */
function jsonType(value: unknown): boolean {
  const type = typeof value;
  return type === "string" || type === "number" || type === "boolean" || type === "object";
}

/**
 * `canonicalJsonText(left) === canonicalJsonText(right)` for JSON values, without building either
 * text: it stops at the first difference. It validates only what it reads, so it is for values
 * already known to be JSON: an `undefined` member, a non-finite number or a non-plain object it
 * reaches still throws, but one object compared with itself is equal unread, and an `undefined`
 * member present only on the right reads as a difference.
 */
export function canonicalJsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    if (typeof left === "number" && !Number.isFinite(left))
      throw new TypeError("canonical JSON numbers must be finite");
    if (!jsonType(left)) throw new TypeError("canonical JSON accepts only JSON values");
    return true;
  }
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    if (
      (typeof left === "number" && !Number.isFinite(left)) ||
      (typeof right === "number" && !Number.isFinite(right))
    )
      throw new TypeError("canonical JSON numbers must be finite");
    if (!jsonType(left) || !jsonType(right))
      throw new TypeError("canonical JSON accepts only JSON values");
    return false;
  }
  const leftArray = Array.isArray(left);
  if (leftArray !== Array.isArray(right)) return false;
  if (leftArray) {
    const rightArray = right as readonly unknown[];
    if (left.length !== rightArray.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!Object.hasOwn(left, index) || !Object.hasOwn(rightArray, index))
        throw new TypeError(`canonical JSON array has a hole at ${index}`);
      if (!canonicalJsonEqual(left[index], rightArray[index])) return false;
    }
    return true;
  }
  for (const value of [left, right]) {
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError("canonical JSON accepts only plain objects");
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  let count = 0;
  for (const key in leftRecord) {
    if (!Object.hasOwn(leftRecord, key)) continue;
    count += 1;
    const entry = leftRecord[key];
    if (entry === undefined) throw new TypeError(`canonical JSON key ${key} is undefined`);
    if (!Object.prototype.propertyIsEnumerable.call(rightRecord, key)) return false;
    if (!canonicalJsonEqual(entry, rightRecord[key])) return false;
  }
  for (const key in rightRecord) {
    if (!Object.hasOwn(rightRecord, key)) continue;
    count -= 1;
    if (count < 0) return false;
  }
  return count === 0;
}

/** UTF-8 bytes of `canonicalJsonText(value)`: the id preimage, stored and transmitted form. */
export function canonicalJsonBytes(value: unknown): Uint8Array {
  return textEncoder.encode(canonicalJsonText(value));
}
