/** Portable values for the PGlite TCP/Unix frame body. The outer protocol owns the frame bound. */
const DOMAIN = "karst.pglite.portable-frame.v1";
const utf8 = new TextDecoder("utf-8", { fatal: true });

function malformed(): never {
  throw new TypeError("PGlite transport frame value is invalid");
}

function bytesOf(value: ArrayBuffer | Uint8Array): string {
  return Buffer.from(value instanceof ArrayBuffer ? new Uint8Array(value) : value).toString(
    "base64",
  );
}

function bytesFrom(value: unknown): Buffer {
  if (typeof value !== "string") malformed();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) malformed();
  return bytes;
}

function ownEntries(value: object): readonly (readonly [string, unknown])[] {
  const entries: Array<readonly [string, unknown]> = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") malformed();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) malformed();
    entries.push([key, descriptor.value]);
  }
  return entries;
}

function encode(value: unknown, ancestors: WeakSet<object>): unknown[] {
  if (value === null) return ["null"];
  if (value === undefined) return ["undefined"];
  if (typeof value === "boolean") return ["boolean", value];
  if (typeof value === "string") return ["string", value];
  if (typeof value === "bigint") return ["bigint", String(value)];
  if (typeof value === "number") {
    if (Object.is(value, -0)) return ["negative-zero"];
    if (Number.isNaN(value)) return ["nan"];
    if (value === Infinity) return ["positive-infinity"];
    if (value === -Infinity) return ["negative-infinity"];
    return ["number", value];
  }
  if (typeof value !== "object") malformed();
  if (Buffer.isBuffer(value)) return ["buffer", bytesOf(value)];
  if (value instanceof Uint8Array) return ["uint8", bytesOf(value)];
  if (value instanceof ArrayBuffer) return ["array-buffer", bytesOf(value)];
  if (value instanceof Date) {
    const epochMs = Date.prototype.getTime.call(value);
    if (!Number.isFinite(epochMs)) malformed();
    return ["date", epochMs];
  }
  if (ancestors.has(value)) malformed();
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const keys = Reflect.ownKeys(value);
      if (keys.length !== value.length + 1 || !keys.includes("length")) malformed();
      const items: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor))
          malformed();
        items.push(encode(descriptor.value, ancestors));
      }
      return ["array", items];
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) malformed();
    return [
      prototype === null ? "null-record" : "record",
      ownEntries(value).map(([key, item]) => [key, encode(item, ancestors)]),
    ];
  } finally {
    ancestors.delete(value);
  }
}

function tuple(value: unknown, tag: string, length: number): unknown[] {
  if (!Array.isArray(value) || value.length !== length || value[0] !== tag) malformed();
  return value;
}

function decode(value: unknown): unknown {
  if (!Array.isArray(value) || typeof value[0] !== "string") malformed();
  switch (value[0]) {
    case "null":
      tuple(value, "null", 1);
      return null;
    case "undefined":
      tuple(value, "undefined", 1);
      return undefined;
    case "negative-zero":
      tuple(value, "negative-zero", 1);
      return -0;
    case "nan":
      tuple(value, "nan", 1);
      return NaN;
    case "positive-infinity":
      tuple(value, "positive-infinity", 1);
      return Infinity;
    case "negative-infinity":
      tuple(value, "negative-infinity", 1);
      return -Infinity;
    case "boolean": {
      const row = tuple(value, "boolean", 2);
      if (typeof row[1] !== "boolean") malformed();
      return row[1];
    }
    case "string": {
      const row = tuple(value, "string", 2);
      if (typeof row[1] !== "string") malformed();
      return row[1];
    }
    case "number": {
      const row = tuple(value, "number", 2);
      if (typeof row[1] !== "number" || !Number.isFinite(row[1]) || Object.is(row[1], -0))
        malformed();
      return row[1];
    }
    case "bigint": {
      const row = tuple(value, "bigint", 2);
      if (typeof row[1] !== "string" || !/^-?(?:0|[1-9][0-9]*)$/u.test(row[1])) malformed();
      const result = BigInt(row[1]);
      if (String(result) !== row[1]) malformed();
      return result;
    }
    case "date": {
      const row = tuple(value, "date", 2);
      if (typeof row[1] !== "number" || !Number.isInteger(row[1])) malformed();
      const date = new Date(row[1]);
      if (Number.isNaN(date.getTime())) malformed();
      return date;
    }
    case "uint8":
      return Uint8Array.from(bytesFrom(tuple(value, "uint8", 2)[1]));
    case "buffer":
      return bytesFrom(tuple(value, "buffer", 2)[1]);
    case "array-buffer":
      return Uint8Array.from(bytesFrom(tuple(value, "array-buffer", 2)[1])).buffer;
    case "array": {
      const items = tuple(value, "array", 2)[1];
      if (!Array.isArray(items)) malformed();
      return items.map((item) => decode(item));
    }
    case "record":
    case "null-record": {
      const tag = value[0];
      const entries = tuple(value, tag, 2)[1];
      if (!Array.isArray(entries)) malformed();
      const record: Record<string, unknown> = Object.create(
        tag === "null-record" ? null : Object.prototype,
      );
      for (const pair of entries) {
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          typeof pair[0] !== "string" ||
          Object.hasOwn(record, pair[0])
        )
          malformed();
        Object.defineProperty(record, pair[0], {
          value: decode(pair[1]),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return record;
    }
    default:
      return malformed();
  }
}

export function encodePGliteWireValue(value: unknown): Buffer {
  return Buffer.from(JSON.stringify([DOMAIN, encode(value, new WeakSet<object>())]), "utf8");
}

export function decodePGliteWireValue(body: Uint8Array): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8.decode(body));
  } catch {
    return malformed();
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[0] !== DOMAIN) malformed();
  return decode(parsed[1]);
}
