/**
 * Whether two values are the same data, for reusing a derivation whose inputs are equal: equal
 * primitives (`Object.is`), arrays of the same values, and plain objects with the same own
 * enumerable keys in the same order holding the same values. Key order counts, since a derivation
 * may read it (a collection's field order is its column order). Any other object is the same only
 * as the same object, so a value this cannot compare never reuses a derivation.
 */
export function sameValueV1(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null)
    return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameValueV1(left[index], right[index])) return false;
    }
    return true;
  }
  if (!plainObject(left) || !plainObject(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index]!;
    if (key !== rightKeys[index]) return false;
    if (
      !sameValueV1((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])
    )
      return false;
  }
  return true;
}

function plainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}
