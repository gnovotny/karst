// `internalBinding('types')` — upstream provides these predicates from C++.
// Upstream `internal/util/types.js` spreads this object and layers the TypedArray
// predicates on top, so this binding makes that file (and `node:util/types`)
// work verbatim via the build's resolver fallthrough.
//
// node's predicates read the value's internal slots: no property is read, no getter or proxy
// trap runs, and a `Symbol.toStringTag` cannot fake one (Karst patch). Here each is a call to
// a builtin that requires the slot — a getter such as `Map.prototype.size`, or a `valueOf` —
// which throws for anything else before it reads a property, and throws for a proxy without
// running a trap. `isProxy` answers from the registry in ../../proxies. There are no externals.
//
// Promise is the exception: the only builtin that checks its slot, `then`, goes on to read
// `constructor` and attach a reaction. `isPromise` refuses proxies and otherwise walks the
// prototype chain, which reads nothing; `Object.create(Promise.prototype)` passes it, and every
// promise operation then throws on it.

import { isProxy } from "../../proxies";

const toString = Object.prototype.toString;

function branded(check: (v: any) => unknown): (v: unknown) => boolean {
  return (v: unknown) => {
    if (typeof v !== "object" || v === null) return false;
    try {
      check(v);
      return true;
    } catch {
      return false;
    }
  };
}

function getter(proto: object, key: string): (v: any) => unknown {
  const get = Object.getOwnPropertyDescriptor(proto, key)!.get!;
  return (v) => get.call(v);
}

function tagged(...tags: string[]): (v: unknown) => boolean {
  const expected = tags.map((tag) => `[object ${tag}]`);
  // The predicates with no side-effect-free slot check (iterators, generators, arguments, module
  // namespaces, async and generator functions) stay tag-based, but a proxy is never one of them
  // and its `Symbol.toStringTag` trap does not run.
  return (v: unknown) => !isProxy(v) && expected.includes(toString.call(v));
}

const dateTime = Date.prototype.getTime;
const isDate = branded((v) => dateTime.call(v));
// `source` answers for `RegExp.prototype` itself, which has no regexp slot.
const regExpSource = getter(RegExp.prototype, "source");
const isRegExp = branded((v) => {
  if (v === RegExp.prototype) throw v;
  regExpSource(v);
});
const isArgumentsObject = tagged("Arguments");
// V8 counts async generators as both async functions and generator functions.
const isGeneratorFunction = tagged("GeneratorFunction", "AsyncGeneratorFunction");
const isAsyncFunction = tagged("AsyncFunction", "AsyncGeneratorFunction");
const isGeneratorObject = tagged("Generator", "AsyncGenerator");
const isMap = branded(getter(Map.prototype, "size"));
const isSet = branded(getter(Set.prototype, "size"));
const weakMapHas = WeakMap.prototype.has;
const isWeakMap = branded((v) => weakMapHas.call(v, v));
const weakSetHas = WeakSet.prototype.has;
const isWeakSet = branded((v) => weakSetHas.call(v, v));
const isMapIterator = tagged("Map Iterator");
const isSetIterator = tagged("Set Iterator");
const isArrayBuffer = branded(getter(ArrayBuffer.prototype, "byteLength"));
const isSharedArrayBuffer =
  typeof SharedArrayBuffer === "function"
    ? branded(getter(SharedArrayBuffer.prototype, "byteLength"))
    : () => false;
const isModuleNamespaceObject = tagged("Module");

function valueOf(ctor: { prototype: { valueOf(): unknown } }): (v: unknown) => boolean {
  const own = ctor.prototype.valueOf;
  return branded((v) => own.call(v));
}
const isNumberObject = valueOf(Number);
const isStringObject = valueOf(String);
const isBooleanObject = valueOf(Boolean);
const isBigIntObject = valueOf(BigInt);
const isSymbolObject = valueOf(Symbol);

// `Error.isError` is the slot check; every engine this runs on in a qualified browser has it.
const errorIsError = (Error as unknown as { isError?: (v: unknown) => boolean }).isError;
function isNativeError(v: unknown): boolean {
  if (typeof errorIsError === "function") return errorIsError(v);
  return !isProxy(v) && (v instanceof Error || toString.call(v) === "[object Error]");
}

function isPromise(v: unknown): boolean {
  return typeof v === "object" && v !== null && !isProxy(v) && v instanceof Promise;
}

const isDataView = branded(getter(DataView.prototype, "byteLength"));

function isArrayBufferView(v: unknown): boolean {
  return ArrayBuffer.isView(v);
}

function isTypedArray(v: unknown): boolean {
  return ArrayBuffer.isView(v) && !isDataView(v);
}

function isAnyArrayBuffer(v: unknown): boolean {
  return isArrayBuffer(v) || isSharedArrayBuffer(v);
}

function isBoxedPrimitive(v: unknown): boolean {
  return (
    isNumberObject(v) ||
    isStringObject(v) ||
    isBooleanObject(v) ||
    isBigIntObject(v) ||
    isSymbolObject(v)
  );
}

export default {
  // No JS equivalent — see file header.
  isExternal: (_v: unknown) => false,
  isProxy,

  isDate,
  isArgumentsObject,
  isBigIntObject,
  isBooleanObject,
  isNumberObject,
  isStringObject,
  isSymbolObject,
  isNativeError,
  isRegExp,
  isAsyncFunction,
  isGeneratorFunction,
  isGeneratorObject,
  isPromise,
  isMap,
  isSet,
  isMapIterator,
  isSetIterator,
  isWeakMap,
  isWeakSet,
  isArrayBuffer,
  isDataView,
  isSharedArrayBuffer,
  isModuleNamespaceObject,
  isAnyArrayBuffer,
  isBoxedPrimitive,
  isArrayBufferView,
  isTypedArray,

  // TypedArray predicates via toString tag. `internal/util/types.js` overrides
  // these with its own copies, but direct binding consumers get them too.
  isUint8Array: tagged("Uint8Array"),
  isUint8ClampedArray: tagged("Uint8ClampedArray"),
  isUint16Array: tagged("Uint16Array"),
  isUint32Array: tagged("Uint32Array"),
  isInt8Array: tagged("Int8Array"),
  isInt16Array: tagged("Int16Array"),
  isInt32Array: tagged("Int32Array"),
  isFloat16Array: tagged("Float16Array"),
  isFloat32Array: tagged("Float32Array"),
  isFloat64Array: tagged("Float64Array"),
  isBigInt64Array: tagged("BigInt64Array"),
  isBigUint64Array: tagged("BigUint64Array"),
};
