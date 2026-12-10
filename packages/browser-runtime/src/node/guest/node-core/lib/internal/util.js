import { Buffer } from "buffer";
import { validateFunction, validateOneOf, validateString } from "internal/validators";
// The leaf binding modules, not `internalBinding`: the binding table reaches `fs`, whose graph
// requires this module while it initializes.
import constantsBinding from "../../internal-binding/constants";
import typesBinding from "../../internal-binding/types";
import uvBinding from "../../internal-binding/uv";

const kEmptyObject = Object.freeze(Object.create(null));
const customInspectSymbol = Symbol.for("nodejs.util.inspect.custom");

// Helpers `internal/util/inspect.js` pulls from here.
// oxlint-disable-next-line eslint/no-control-regex -- matches ANSI color escapes
const colorRegExp = /\x1b\[\d+m/g;
function removeColors(str) {
  return String(str).replace(colorRegExp, "");
}
function isError(e) {
  return e instanceof Error || Object.prototype.toString.call(e) === "[object Error]";
}
function join(output, separator) {
  return Array.prototype.join.call(output, separator);
}
const platform = globalThis["process"]?.platform ?? "linux";
const isWindows = platform === "win32";
const isMacOS = platform === "darwin";
const kEnumerableProperty = {
  __proto__: null,
  enumerable: true,
};

function getLazy(fn) {
  let value;
  let loaded = false;
  return function lazy() {
    if (!loaded) {
      value = fn();
      loaded = true;
    }
    return value;
  };
}

function spliceOne(list, index) {
  list.splice(index, 1);
}

function once(fn) {
  let called = false;
  return function wrapped(...args) {
    if (called) {
      return;
    }
    called = true;
    return fn.apply(this, args);
  };
}

function assignFunctionName(name, fn, descriptor = kEmptyObject) {
  Object.defineProperty(fn, "name", {
    __proto__: null,
    configurable: true,
    value: name,
    ...descriptor,
  });
  return fn;
}

function getConstructorOf(value) {
  return Object.getPrototypeOf(value)?.constructor;
}

function SideEffectFreeRegExpPrototypeSymbolReplace(regex, value, replacement) {
  return String.prototype.replace.call(value, regex, replacement);
}

function SideEffectFreeRegExpPrototypeSymbolSplit(regex, string, limit) {
  return String.prototype.split.call(string, regex, limit);
}

/*
 * Prepend the source-line arrow to an error's stack, when something attached one.
 *
 * Upstream reads two V8 private symbols that a native frame sets while compiling —
 * the "^^^^" line under the offending column. Nothing in this runtime produces them,
 * so there is never an arrow to prepend and this is a no-op with the right shape.
 * `lib/repl.js:519` calls it on every error it reports, so it has to exist; what it
 * costs is that a syntax error at the prompt prints without the caret line under it.
 */
function decorateErrorStack(_err) {}

function normalizeEncoding(encoding) {
  if (encoding == null || encoding === "") {
    return "utf8";
  }

  const normalized = String(encoding).toLowerCase();
  return Buffer.isEncoding(normalized) ? normalized : undefined;
}

// From here to `defineLazyProperties`, Node's own `lib/internal/util.js` (v26.13.0), which
// `lib/util.js` serves as `util.promisify`, `util.deprecate` and `util.getSystemError*`.
const kCustomPromisifiedSymbol = Symbol.for("nodejs.util.promisify.custom");
const customPromisifyArgs = Symbol("customPromisifyArgs");

function promisify(original) {
  validateFunction(original, "original");

  if (original[kCustomPromisifiedSymbol]) {
    const fn = original[kCustomPromisifiedSymbol];

    validateFunction(fn, "util.promisify.custom");

    return Object.defineProperty(fn, kCustomPromisifiedSymbol, {
      __proto__: null,
      value: fn,
      enumerable: false,
      writable: false,
      configurable: true,
    });
  }

  // Names to create an object from in case the callback receives multiple
  // arguments, e.g. ['bytesRead', 'buffer'] for fs.read.
  const argumentNames = original[customPromisifyArgs];

  function fn(...args) {
    const { promise, resolve, reject } = Promise.withResolvers();
    args.push((err, ...values) => {
      if (err) {
        return reject(err);
      }
      if (argumentNames !== undefined && values.length > 1) {
        const obj = {};
        for (let i = 0; i < argumentNames.length; i++) obj[argumentNames[i]] = values[i];
        resolve(obj);
      } else {
        resolve(values[0]);
      }
    });
    if (typesBinding.isPromise(Reflect.apply(original, this, args))) {
      nodeProcess().emitWarning(
        "Calling promisify on a function that returns a Promise is likely a mistake.",
        "DeprecationWarning",
        "DEP0174",
      );
    }
    return promise;
  }

  Object.setPrototypeOf(fn, Object.getPrototypeOf(original));

  Object.defineProperty(fn, kCustomPromisifiedSymbol, {
    __proto__: null,
    value: fn,
    enumerable: false,
    writable: false,
    configurable: true,
  });

  const descriptors = Object.getOwnPropertyDescriptors(original);
  const propertiesValues = Object.values(descriptors);
  for (let i = 0; i < propertiesValues.length; i++) {
    // We want to use null-prototype objects to not rely on globally mutable
    // %Object.prototype%.
    Object.setPrototypeOf(propertiesValues[i], null);
  }
  return Object.defineProperties(fn, descriptors);
}

promisify.custom = kCustomPromisifiedSymbol;

// The global, read at call time. A free `process` would make the build import node/process, whose
// graph (events) requires this module while it initializes.
const nodeProcess = () => globalThis["process"];

// Keep a list of deprecation codes that have been warned on so we only warn on
// each one once.
const codesWarned = new Set();

// Node passes `useEmitSync` for warnings that must print before a synchronous exit; the warning
// goes through `process.emitWarning` either way here.
function getDeprecationWarningEmitter(
  code,
  msg,
  deprecated,
  _useEmitSync,
  shouldEmitWarning = () => true,
) {
  let warned = false;
  return function (arg) {
    if (!warned && shouldEmitWarning(arg)) {
      warned = true;
      if (code === "ExperimentalWarning") {
        nodeProcess().emitWarning(msg, code, deprecated);
      } else if (code !== undefined) {
        if (!codesWarned.has(code)) {
          nodeProcess().emitWarning(msg, "DeprecationWarning", code, deprecated);
          codesWarned.add(code);
        }
      } else {
        nodeProcess().emitWarning(msg, "DeprecationWarning", deprecated);
      }
    }
  };
}

// Mark that a method should not be used.
// Returns a modified function which warns once by default.
// If --no-deprecation is set, then it is a no-op.
function deprecate(fn, msg, code, useEmitSync, modifyPrototype = true) {
  if (code !== undefined) validateString(code, "code");

  const emitDeprecationWarning = getDeprecationWarningEmitter(code, msg, deprecated, useEmitSync);

  function deprecated(...args) {
    if (!nodeProcess().noDeprecation) {
      emitDeprecationWarning();
    }
    if (new.target) {
      return Reflect.construct(fn, args, new.target);
    }
    return Reflect.apply(fn, this, args);
  }

  if (modifyPrototype) {
    // The wrapper will keep the same prototype as fn to maintain prototype chain
    // Modifying the prototype does alter the object chains, and as observed in
    // most cases, it slows the code.
    Object.setPrototypeOf(deprecated, fn);
    if (fn.prototype) {
      // Setting this (rather than using Object.setPrototype, as above) ensures
      // that calling the unwrapped constructor gives an instanceof the wrapped
      // constructor.
      deprecated.prototype = fn.prototype;
    }

    Object.defineProperty(deprecated, "length", {
      __proto__: null,
      ...Object.getOwnPropertyDescriptor(fn, "length"),
    });
  }

  return deprecated;
}

function convertProcessSignalToExitCode(signalCode) {
  const { signals } = constantsBinding.os;
  validateOneOf(signalCode, "signalCode", Object.keys(signals));

  // POSIX standard: exit code for signal termination is 128 + signal number.
  return 128 + signals[signalCode];
}

function uvErrmapGet(name) {
  uvBinding.errmap ??= uvBinding.getErrorMap();
  return uvBinding.errmap.get(name);
}

function getSystemErrorMessage(err) {
  return uvBinding.getErrorMessage(err);
}

function getSystemErrorName(err) {
  const entry = uvErrmapGet(err);
  return entry ? entry[0] : `Unknown system error ${err}`;
}

function getSystemErrorMap() {
  return uvBinding.getErrorMap();
}

// Node's takes a module id and `require`s it on first read. The ids `lib/util.js` passes are listed
// here so the bundle sees static requires; the build's cut list stubs the ones Karst never runs.
const lazyModules = {
  __proto__: null,
  "internal/encoding": () => require("internal/encoding"),
  "internal/mime": () => require("internal/mime"),
  "internal/util/diff": () => require("internal/util/diff"),
  "internal/util/parse_args/parse_args": () => require("internal/util/parse_args/parse_args"),
  "internal/util/trace_sigint": () => require("internal/util/trace_sigint"),
};

function defineLazyProperties(target, id, keys, enumerable = true) {
  const descriptors = { __proto__: null };
  let mod;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    let lazyLoadedValue;
    function set(value) {
      Object.defineProperty(target, key, {
        __proto__: null,
        writable: true,
        value,
      });
    }
    Object.defineProperty(set, "name", {
      __proto__: null,
      value: `set ${key}`,
    });
    function get() {
      mod ??= lazyModules[id]();
      if (lazyLoadedValue === undefined) {
        lazyLoadedValue = mod[key];
        set(lazyLoadedValue);
      }
      return lazyLoadedValue;
    }
    Object.defineProperty(get, "name", {
      __proto__: null,
      value: `get ${key}`,
    });
    descriptors[key] = {
      __proto__: null,
      configurable: true,
      enumerable,
      get,
      set,
    };
  }
  Object.defineProperties(target, descriptors);
}

// --- helpers needed by the upstream crypto layer (internal/crypto/*) ---------

// Crypto is available in this runtime (a pure-JS binding), so the guard is a
// no-op rather than the upstream throw.
function assertCrypto() {}

// Memoize a zero-arg function (getCiphers/getHashes/getCurves).
function cachedResult(fn) {
  let cache;
  let loaded = false;
  return function () {
    if (!loaded) {
      cache = fn();
      loaded = true;
    }
    return cache;
  };
}

function emitExperimentalWarning() {}

// node maps encoding names to numeric ids consumed by the C++ StringBytes
// layer; our JS binding ignores that id, so an empty map suffices.
const encodingsMap = { __proto__: null };

function filterDuplicateStrings(items, low) {
  const set = new Set();
  for (const item of items) {
    const s = String(item);
    set.add(low ? s.toLowerCase() : s);
  }
  return [...set].sort();
}

// Returns a validator that emits a deprecation warning when `key` is present on the passed options
// object (used by internal/http2/core.js).
function deprecateProperty(key, msg, code, isPendingDeprecation) {
  const emit = getDeprecationWarningEmitter(code, msg, undefined, false, isPendingDeprecation);
  return (options) => {
    if (options != null && key in options) {
      emit();
    }
  };
}

function lazyDOMException(message, name) {
  try {
    return new DOMException(message, name);
  } catch {
    const err = new Error(message);
    err.name = name;
    return err;
  }
}

function setOwnProperty(obj, key, value) {
  Object.defineProperty(obj, key, {
    __proto__: null,
    configurable: true,
    enumerable: true,
    writable: true,
    value,
  });
  return value;
}

// `lib/net.js` for `new net.Socket({ fd })`: no descriptor is a socket here, so it throws
// ERR_INVALID_FD_TYPE.
function guessHandleType(_fd) {
  return "UNKNOWN";
}

// Read by Node's `lib/fs.js`.
function SideEffectFreeRegExpPrototypeExec(regex, string) {
  return RegExp.prototype.exec.call(regex, string);
}

export {
  SideEffectFreeRegExpPrototypeExec,
  assertCrypto,
  assignFunctionName,
  cachedResult,
  convertProcessSignalToExitCode,
  customInspectSymbol,
  customPromisifyArgs,
  decorateErrorStack,
  defineLazyProperties,
  isError,
  join,
  removeColors,
  deprecate,
  deprecateProperty,
  emitExperimentalWarning,
  encodingsMap,
  filterDuplicateStrings,
  getConstructorOf,
  getDeprecationWarningEmitter,
  getLazy,
  guessHandleType,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  isMacOS,
  isWindows,
  kEmptyObject,
  kEnumerableProperty,
  lazyDOMException,
  normalizeEncoding,
  once,
  promisify,
  setOwnProperty,
  SideEffectFreeRegExpPrototypeSymbolReplace,
  SideEffectFreeRegExpPrototypeSymbolSplit,
  spliceOne,
};

export default {
  SideEffectFreeRegExpPrototypeExec,
  assertCrypto,
  assignFunctionName,
  cachedResult,
  convertProcessSignalToExitCode,
  customInspectSymbol,
  customPromisifyArgs,
  decorateErrorStack,
  defineLazyProperties,
  isError,
  join,
  removeColors,
  deprecate,
  deprecateProperty,
  emitExperimentalWarning,
  encodingsMap,
  filterDuplicateStrings,
  getConstructorOf,
  getDeprecationWarningEmitter,
  getLazy,
  guessHandleType,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  isMacOS,
  isWindows,
  kEmptyObject,
  kEnumerableProperty,
  lazyDOMException,
  normalizeEncoding,
  once,
  promisify,
  setOwnProperty,
  SideEffectFreeRegExpPrototypeSymbolReplace,
  SideEffectFreeRegExpPrototypeSymbolSplit,
  spliceOne,
};
