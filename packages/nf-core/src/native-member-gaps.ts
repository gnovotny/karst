/**
 * Native member names the interpreted tier does not implement, by receiver kind.
 *
 * The interpreter reads members of its own values own-only, so a key outside its method tables
 * reads `undefined`. A name listed here is a member the engine provides that the strict
 * interpreter lacks: reading it on the interpreted tier refuses KST_INTERPRETED_FORM_UNSUPPORTED ("not available on the
 * interpreted tier") instead of reading `undefined`, which a later `try`/`catch` could mistake
 * for a native `TypeError`. A name in no list reads `undefined`, as natively (`[].foo`).
 *
 * Each set is the engine's own string-named members minus what the STRICT interpreter implements
 * for that kind (relaxed-only extras such as `substring`, `toLocaleString`, and `call`, `apply`
 * and `bind` on every interpreted function value, stay listed), and
 * minus `BLOCKED_KEYS` (`__proto__`, `constructor`, `prototype`), which refuse separately.
 * Namespace sets also hold their base kind's names: `Math` and `JSON` are objects; `Number`,
 * `Object`, `Array`, `String` and `Error` are functions. Literal lists, never an engine probe, so
 * client and server classify a read alike on every engine. Symbol keys are out of scope.
 */

const freeze = (names: readonly string[]): ReadonlySet<string> =>
  Object.freeze(new Set(names)) as ReadonlySet<string>;

/** `Object.prototype` members (a record's native surface). */
const OBJECT_NAMES = [
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
] as const;

/**
 * `Function.prototype` members; `name` and `length` are served by the interpreter. Relaxed
 * interpretation answers `call`, `apply` and `bind` on closures, method references and stdlib
 * callables, and refuses the rest.
 */
const FUNCTION_NAMES = ["apply", "arguments", "bind", "call", "caller", "toString"] as const;

/**
 * `Array.prototype` members absent from the strict tables (`length` is served), and the
 * `Object.prototype` members an array inherits unshadowed.
 */
const ARRAY_NAMES = [
  "copyWithin",
  "entries",
  "findLast",
  "findLastIndex",
  "hasOwnProperty",
  "isPrototypeOf",
  "keys",
  "propertyIsEnumerable",
  "reduceRight",
  "toLocaleString",
  "toReversed",
  "toSorted",
  "toSpliced",
  "toString",
  "valueOf",
  "values",
  "with",
] as const;

/** `String.prototype` members absent from the strict tables (`length` is served). */
const STRING_NAMES = [
  "anchor",
  "big",
  "blink",
  "bold",
  "fixed",
  "fontcolor",
  "fontsize",
  "isWellFormed",
  "italics",
  "link",
  "localeCompare",
  "match",
  "matchAll",
  "normalize",
  "replace",
  "replaceAll",
  "search",
  "small",
  "strike",
  "sub",
  "substr",
  "substring",
  "sup",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "toLocaleString",
  "toString",
  "toWellFormed",
  "trimLeft",
  "trimRight",
  "valueOf",
] as const;

const NUMBER_NAMES = ["toExponential", "toLocaleString", "valueOf"] as const;

const BOOLEAN_NAMES = ["toString", "valueOf"] as const;

const MATH_NAMES = [
  "acos",
  "acosh",
  "asin",
  "asinh",
  "atan",
  "atan2",
  "atanh",
  "clz32",
  "cos",
  "cosh",
  "expm1",
  "f16round",
  "fround",
  "imul",
  "log1p",
  "LOG10E",
  "LOG2E",
  "random",
  "sin",
  "sinh",
  "SQRT1_2",
  "tan",
  "tanh",
] as const;

const JSON_NAMES = ["isRawJSON", "rawJSON"] as const;

/** Function namespaces without a native `name` / `length` read (plain records in the stdlib). */
const RECORD_FUNCTION_SLOTS = ["length", "name"] as const;

const NUMBER_STATIC_NAMES = [...RECORD_FUNCTION_SLOTS] as const;

const OBJECT_STATIC_NAMES = [
  ...RECORD_FUNCTION_SLOTS,
  "create",
  "defineProperties",
  "defineProperty",
  "freeze",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "getPrototypeOf",
  "groupBy",
  "isExtensible",
  "isSealed",
  "preventExtensions",
  "seal",
  "setPrototypeOf",
] as const;

const ARRAY_STATIC_NAMES = [...RECORD_FUNCTION_SLOTS, "from", "fromAsync"] as const;

const STRING_STATIC_NAMES = ["raw"] as const;

const ERROR_STATIC_NAMES = [
  "captureStackTrace",
  "isError",
  "prepareStackTrace",
  "stackTraceLimit",
] as const;

/** The receiver kinds a gap read is keyed by. */
export type NativeMemberGapKind =
  | "object"
  | "function"
  | "array"
  | "string"
  | "number"
  | "boolean"
  | "Math"
  | "JSON"
  | "Number"
  | "Object"
  | "Array"
  | "String"
  | "Error";

export const NATIVE_MEMBER_GAPS: Readonly<Record<NativeMemberGapKind, ReadonlySet<string>>> =
  Object.freeze({
    object: freeze(OBJECT_NAMES),
    function: freeze(FUNCTION_NAMES),
    array: freeze(ARRAY_NAMES),
    string: freeze(STRING_NAMES),
    number: freeze(NUMBER_NAMES),
    boolean: freeze(BOOLEAN_NAMES),
    Math: freeze([...OBJECT_NAMES, ...MATH_NAMES]),
    JSON: freeze([...OBJECT_NAMES, ...JSON_NAMES]),
    Number: freeze([...FUNCTION_NAMES, ...NUMBER_STATIC_NAMES]),
    Object: freeze([...FUNCTION_NAMES, ...OBJECT_STATIC_NAMES]),
    Array: freeze([...FUNCTION_NAMES, ...ARRAY_STATIC_NAMES]),
    String: freeze([...FUNCTION_NAMES, ...STRING_STATIC_NAMES]),
    Error: freeze([...FUNCTION_NAMES, ...ERROR_STATIC_NAMES]),
  });

/**
 * The modelled subset of `NATIVE_MEMBER_GAPS.array`: array methods that return a copy or drive a
 * callback, which the compiled tiers' engines provide and the strict interpreter's tables lack.
 */
export const NATIVE_ONLY_ARRAY_METHODS: ReadonlySet<string> = freeze([
  "findLast",
  "findLastIndex",
  "reduceRight",
  "toSorted",
  "toReversed",
  "with",
  "toSpliced",
]);

/**
 * Gap members relaxed interpretation implements, by receiver kind. The relaxed evaluator serves
 * them and relaxed effects analysis treats them as defined, so a callback or value they receive
 * keeps its effects. `NATIVE_MEMBER_GAPS` stays the strict list, and a name here is still a gap
 * there. A literal list like it, so client, server and analysis classify a read alike.
 */
export const RELAXED_NATIVE_MEMBERS: Readonly<
  Record<"string" | "array" | "object" | "number", ReadonlySet<string>>
> = Object.freeze({
  string: freeze([
    "localeCompare",
    "match",
    "matchAll",
    "normalize",
    "replace",
    "replaceAll",
    "search",
    "substring",
    "toLocaleLowerCase",
    "toLocaleString",
    "toLocaleUpperCase",
    "toString",
    "valueOf",
  ]),
  array: freeze([
    "copyWithin",
    "entries",
    "findLast",
    "findLastIndex",
    "hasOwnProperty",
    "isPrototypeOf",
    "keys",
    "propertyIsEnumerable",
    "reduceRight",
    "toLocaleString",
    "toReversed",
    "toSorted",
    "toSpliced",
    "toString",
    "valueOf",
    "values",
    "with",
  ]),
  object: freeze([
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
  ]),
  number: freeze(["toLocaleString"]),
});
