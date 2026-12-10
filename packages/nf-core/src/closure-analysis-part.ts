/**
 * The value table of a stored closure-analysis part: plain data (objects, arrays, strings,
 * non-negative integers, booleans, null, undefined) as one hash-consed table of interned strings,
 * object shapes and integer rows. A value appears once however many entries hold it, and decodes
 * to deeply frozen objects equal to what was encoded, `undefined` fields included.
 */

/** Child code: row r is 4r, string s is 4s+1, integer n is 4n+2, constant c is 4c+3. */
const CONSTANTS: readonly unknown[] = [false, true, null, undefined];
/** The largest integer whose code 4n+2 is still exact. */
const MAX_INTEGER = (Number.MAX_SAFE_INTEGER - 3) / 4;

/**
 * Whether `value` is plain data the table encodes exactly: no class instance, function, symbol,
 * negative, fractional or larger than {@link MAX_INTEGER} number, and no NF node (its identity would not survive the round trip).
 */
export function isClosurePartValue(value: unknown): boolean {
  if (typeof value === "string" || CONSTANTS.includes(value)) return true;
  if (typeof value === "number")
    return Number.isInteger(value) && value >= 0 && value <= MAX_INTEGER && !Object.is(value, -0);
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.every(isClosurePartValue);
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) return false;
  if ("atoms" in value && "children" in value) return false;
  return Object.values(value).every(isClosurePartValue);
}

/** The table text of `root`, which {@link isClosurePartValue} accepts. */
export function encodeClosurePartTable(root: unknown): string {
  const strings: string[] = [];
  const stringIndex = new Map<string, number>();
  const shapes: (readonly string[])[] = [];
  const shapeIndex = new Map<string, number>();
  const rows: number[][] = [];
  const rowIndex = new Map<string, number>();
  const code = (value: unknown): number => {
    if (typeof value === "string") {
      let at = stringIndex.get(value);
      if (at === undefined) stringIndex.set(value, (at = strings.push(value) - 1));
      return 4 * at + 1;
    }
    if (typeof value === "number") return 4 * value + 2;
    const constant = CONSTANTS.indexOf(value);
    if (constant !== -1) return 4 * constant + 3;
    let row: number[];
    if (Array.isArray(value)) row = [0, ...value.map(code)];
    else {
      const keys = Object.keys(value as object);
      const shapeText = keys.join("\0");
      let shape = shapeIndex.get(shapeText);
      if (shape === undefined) shapeIndex.set(shapeText, (shape = shapes.push(keys) - 1));
      row = [shape + 1, ...keys.map((key) => code((value as Record<string, unknown>)[key]))];
    }
    const text = row.join(",");
    let at = rowIndex.get(text);
    if (at === undefined) rowIndex.set(text, (at = rows.push(row) - 1));
    return 4 * at;
  };
  const rootCode = code(root);
  return JSON.stringify([strings, shapes, rows, rootCode]);
}

/** The value of table text; a malformed table throws. */
export function decodeClosurePartTable(text: string): unknown {
  const [strings, shapes, rows, rootCode] = JSON.parse(text) as [
    readonly string[],
    readonly (readonly string[])[],
    readonly (readonly number[])[],
    number,
  ];
  const built: unknown[] = [];
  const value = (code: number): unknown => {
    const tag = code & 3;
    const at = (code - tag) / 4;
    if (tag === 2) return at;
    const table = tag === 0 ? built : tag === 1 ? strings : CONSTANTS;
    if (!Number.isSafeInteger(at) || at < 0 || at >= table.length)
      throw new TypeError("closure part table names a missing value");
    return table[at];
  };
  for (const row of rows) {
    if (row[0] === 0) {
      built.push(Object.freeze(row.slice(1).map(value)));
      continue;
    }
    const keys = shapes[row[0]! - 1];
    if (keys === undefined || keys.length !== row.length - 1)
      throw new TypeError("closure part table names a missing shape");
    const object: Record<string, unknown> = {};
    for (let at = 0; at < keys.length; at += 1) object[keys[at]!] = value(row[at + 1]!);
    built.push(Object.freeze(object));
  }
  return value(rootCode);
}
