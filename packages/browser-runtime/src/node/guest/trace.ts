// Opt-in builtin member trace. Only a build with KARST_BROWSER_NODE_TRACE=1 imports this module
// (scripts/browser-node-build-options.mjs `tracePlugin` injects every call to it), so the default
// node.js does not contain it.
//
// It records which builtin members guest code reads or calls, per process, and posts a snapshot on
// the BroadcastChannel `karst-browser-node-trace` 100 ms after a use and when the run ends. The
// browser harness under KARST_BROWSER_NODE_TRACE_DIR writes the snapshots to disk
// (harness/src/harness.ts); scripts/browser-node-trace-merge.mjs merges them.
//
// What counts as a use (`kind` in a snapshot):
// - `r`: a property read on a builtin module object given to guest code (`require`, `import x`,
//   `process.getBuiltinModule`) or on the `process` and `Buffer` globals. Destructuring reads.
// - `c`: a call or construction of a function member (or a read of its static, `Buffer.from`),
//   however it was reached: after an `r` read, an ES named import (the image shim destructures
//   every export, so its reads say nothing), or a bulk copy (`{...fs}`, graceful-fs's descriptor
//   clone). Primitive members reached without an `r` read are invisible.
// - `b`: a non-function member taken by a bulk copy.
// - `i`: an instance method call on a traced class prototype; internal callers count too.
//
// It is loaded first (bootstrap.ts), so it captures the platform's Proxy, timers and
// BroadcastChannel before browser-node replaces them.

const NativeProxy = Proxy;
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);
const nativeQueueMicrotask = globalThis.queueMicrotask.bind(globalThis);
const NativeBroadcastChannel = globalThis.BroadcastChannel;
const reflectApply = Reflect.apply;
const reflectConstruct = Reflect.construct;
const getOwnDescriptor = Reflect.getOwnPropertyDescriptor;
const stringify = JSON.stringify;

type Kind = "r" | "c" | "b" | "i";

const counts = new Map<string, number>();
let dirty = false;
let seq = 0;
const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
let identity: Record<string, unknown> = {};
let rawProcess: { argv?: unknown; pid?: unknown } | undefined;

/** A pending snapshot post: a process may be terminated without notice (`runtime.stop`), so every
 * use reaches the channel within 100 ms. */
let pending = false;

function markDirty(): void {
  dirty = true;
  if (pending || NativeBroadcastChannel === undefined) return;
  pending = true;
  nativeSetTimeout(() => {
    pending = false;
    if (dirty) flush();
  }, 100);
}

function record(member: string, kind: Kind): void {
  const id = `${kind}\t${member}`;
  counts.set(id, (counts.get(id) ?? 0) + 1);
  markDirty();
}

/** Statics every function has; reading them says nothing about the member. */
const FUNCTION_KEYS = new Set([
  "prototype",
  "name",
  "length",
  "call",
  "apply",
  "bind",
  "constructor",
  "toString",
  "caller",
  "arguments",
  "__esModule",
  "then",
]);

/** Raw value → the module proxy given to guest code (one per raw object). */
const moduleProxies = new WeakMap<object, object>();
/** Module proxy → raw value. */
const rawOf = new WeakMap<object, object>();
/** Raw globals given as proxies (`Buffer`), returned for the same raw value read off a module. */
const globalProxies = new WeakMap<object, object>();
/** `<module>.<member>` → its call-recording wrapper. */
const valueWrappers = new Map<string, { raw: object; proxy: object }>();
/** Module proxies whose `ownKeys` ran this microtask: a bulk copy is reading them. */
const bulk = new WeakSet<object>();

function isObject(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/** Whether a proxy may answer `property` with another value (the Proxy get invariant). */
function substitutable(target: object, property: PropertyKey): boolean {
  const descriptor = getOwnDescriptor(target, property);
  return (
    descriptor === undefined || descriptor.configurable === true || descriptor.writable === true
  );
}

/** A member taken without a meaningful read: records its calls, constructions and static reads. */
function valueWrapper(name: string, raw: unknown): unknown {
  if (!isObject(raw)) return raw;
  const cached = valueWrappers.get(name);
  if (cached !== undefined && cached.raw === raw) return cached.proxy;
  const methods = new Map<PropertyKey, object>();
  let proxy: object;
  const handler: ProxyHandler<object> = {
    get(target, property) {
      const value = (target as Record<PropertyKey, unknown>)[property];
      if (typeof property !== "string" || FUNCTION_KEYS.has(property)) return value;
      if (typeof target === "function") {
        record(`${name}.${property}`, "c");
        return value;
      }
      // An object member (`promises`, `constants`, `performance`): reading off it uses it.
      record(name, "c");
      record(`${name}.${property}`, "c");
      if (typeof value !== "function" || !substitutable(target, property)) return value;
      // Called as `object.method()`, `this` is this proxy; a platform object's method needs the
      // object itself.
      let method = methods.get(property);
      if (method === undefined || rawOf.get(method) !== value) {
        method = new NativeProxy(value, {
          apply: (fn, self, args) => reflectApply(fn, self === proxy ? target : self, args),
        });
        rawOf.set(method, value);
        methods.set(property, method);
      }
      return method;
    },
    set(target, property, value) {
      (target as Record<PropertyKey, unknown>)[property] = value;
      return true;
    },
  };
  if (typeof raw === "function") {
    handler.apply = (target, self, args) => {
      record(name, "c");
      return reflectApply(target as (...a: unknown[]) => unknown, self, args);
    };
    handler.construct = (target, args, newTarget) => {
      record(name, "c");
      return reflectConstruct(
        target as new (...a: unknown[]) => object,
        args,
        (newTarget === proxy ? target : newTarget) as Function,
      );
    };
  }
  proxy = new NativeProxy(raw, handler);
  valueWrappers.set(name, { raw, proxy });
  return proxy;
}

function moduleProxy(name: string, raw: object): object {
  const existing = moduleProxies.get(raw);
  if (existing !== undefined) return existing;
  let proxy: object;
  const handler: ProxyHandler<object> = {
    get(target, property) {
      const value = (target as Record<PropertyKey, unknown>)[property];
      if (typeof property !== "string") return value;
      if (typeof target === "function" && FUNCTION_KEYS.has(property)) return value;
      if (bulk.has(proxy)) {
        if (typeof value === "function" && substitutable(target, property))
          return valueWrapper(`${name}.${property}`, value);
        record(`${name}.${property}`, "b");
        return value;
      }
      record(`${name}.${property}`, "r");
      if (!substitutable(target, property)) return value;
      const global = isObject(value) ? globalProxies.get(value) : undefined;
      if (global !== undefined) return global;
      // A function member also records its calls, so a read at load (a destructure) and a call
      // are told apart.
      return typeof value === "function" ? valueWrapper(`${name}.${property}`, value) : value;
    },
    set(target, property, value) {
      (target as Record<PropertyKey, unknown>)[property] = value;
      return true;
    },
    ownKeys(target) {
      if (!bulk.has(proxy)) {
        bulk.add(proxy);
        nativeQueueMicrotask(() => bulk.delete(proxy));
      }
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, property) {
      const descriptor = getOwnDescriptor(target, property);
      if (descriptor === undefined || typeof property !== "string") return descriptor;
      if ("value" in descriptor && descriptor.configurable) {
        if (typeof descriptor.value === "function")
          return { ...descriptor, value: valueWrapper(`${name}.${property}`, descriptor.value) };
        record(`${name}.${property}`, "b");
      }
      return descriptor;
    },
  };
  if (typeof raw === "function") {
    handler.apply = (target, self, args) => {
      record(`${name}()`, "r");
      return reflectApply(target as (...a: unknown[]) => unknown, self, args);
    };
    handler.construct = (target, args, newTarget) => {
      record(`${name}()`, "r");
      return reflectConstruct(
        target as new (...a: unknown[]) => object,
        args,
        (newTarget === proxy ? target : newTarget) as Function,
      );
    };
  }
  proxy = new NativeProxy(raw, handler);
  moduleProxies.set(raw, proxy);
  rawOf.set(proxy, raw);
  return proxy;
}

/** A builtin's exports as guest code receives them (`resolveSource`). */
export function traceModule(name: string, exports: unknown): unknown {
  return isObject(exports) ? moduleProxy(name, exports) : exports;
}

/** A global as guest code receives it (`process`, `Buffer`). */
export function traceGlobal<T>(name: string, value: T): T {
  if (!isObject(value)) return value;
  const proxy = moduleProxy(name, value);
  globalProxies.set(value, proxy);
  return proxy as T;
}

/**
 * The target of the image shim's `named` proxy (`native.ts` `builtin`): the raw module, whose
 * members read as call-recording wrappers, since the shim destructures every export.
 */
export function traceNamed(name: string, module: object): object {
  const raw = rawOf.get(module) ?? module;
  return new NativeProxy(raw, {
    get(target, property) {
      const value = (target as Record<PropertyKey, unknown>)[property];
      return typeof property === "string" && substitutable(target, property)
        ? valueWrapper(`${name}.${property}`, value)
        : value;
    },
  });
}

/** Instance methods traced on these classes, by module and export name. */
const TRACED_CLASSES: ReadonlyArray<readonly [string, string]> = [
  ["child_process", "ChildProcess"],
  ["worker_threads", "Worker"],
  ["net", "Socket"],
  ["net", "Server"],
  ["http", "Server"],
  ["http", "IncomingMessage"],
  ["http", "ServerResponse"],
  ["tls", "TLSSocket"],
];

/**
 * What each registry module offers guest code, by export name: `refuse` (a KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE stub,
 * `unavailableMember` or a build cut), `function`, `object`, `getter` or `value`.
 */
let inventory: Record<string, Record<string, string>> = {};

function takeInventory(registry: Record<string, unknown>): void {
  for (const name of Object.keys(registry)) {
    // `punycode` and `sys` warn when read.
    if (name === "punycode" || name === "sys" || name.startsWith("browser-node/")) continue;
    const module = registry[name];
    if (!isObject(module)) continue;
    const members: Record<string, string> = {};
    for (const property of Object.keys(module)) {
      const descriptor = getOwnDescriptor(module, property)!;
      const value = descriptor.value as unknown;
      members[property] =
        descriptor.get !== undefined
          ? "getter"
          : typeof value === "function"
            ? (value as { name?: string }).name === "refuse"
              ? "refuse"
              : "function"
            : isObject(value)
              ? "object"
              : "value";
    }
    inventory[name] = members;
  }
}

/** From `builtins/index.ts` once its registry is complete. */
export function installRegistry(registry: Record<string, unknown>): void {
  takeInventory(registry);
  rawProcess = registry.process as typeof rawProcess;
  const process = registry.process as Record<string, unknown>;
  const getBuiltinModule = process.getBuiltinModule as (id: string) => unknown;
  process.getBuiltinModule = (id: string) => {
    const value = getBuiltinModule(id);
    const name = String(id).replace(/^node:/u, "");
    return traceModule(name, value);
  };
  for (const [module, exportName] of TRACED_CLASSES) {
    const owner = registry[module] as Record<string, unknown> | undefined;
    const klass = owner?.[exportName] as { prototype?: object } | undefined;
    const prototype = klass?.prototype;
    if (prototype === undefined) continue;
    for (const property of Reflect.ownKeys(prototype)) {
      if (typeof property !== "string" || property === "constructor") continue;
      const descriptor = getOwnDescriptor(prototype, property);
      if (
        descriptor === undefined ||
        !("value" in descriptor) ||
        typeof descriptor.value !== "function" ||
        !descriptor.configurable
      )
        continue;
      const original = descriptor.value as (...a: unknown[]) => unknown;
      const member = `${module}.${exportName}#${property}`;
      Object.defineProperty(prototype, property, {
        ...descriptor,
        value: function traced(this: unknown, ...args: unknown[]) {
          record(member, "i");
          return reflectApply(original, this, args);
        },
      });
    }
  }
}

/** From `guest/index.ts` before the entry module runs. */
export function traceEntry(target: string, argv: unknown, thread: boolean): void {
  identity = { target, argv, thread };
  markDirty();
}

let channel: BroadcastChannel | undefined;

/** Posts this process's snapshot (the inventory only in the first); 100 ms after a use and when the run ends. */
export function flush(): void {
  if (NativeBroadcastChannel === undefined) return;
  dirty = false;
  seq += 1;
  const members: Record<string, Record<string, number>> = {};
  for (const [id, count] of counts) {
    const tab = id.indexOf("\t");
    const kind = id.slice(0, tab);
    const member = id.slice(tab + 1);
    (members[member] ??= {})[kind] = count;
  }
  channel ??= new NativeBroadcastChannel("karst-browser-node-trace");
  channel.postMessage(
    stringify({
      schema: 1,
      key,
      seq,
      pid: rawProcess?.pid,
      argv: rawProcess?.argv,
      ...identity,
      members,
      ...(seq === 1 ? { inventory } : {}),
    }),
  );
}
