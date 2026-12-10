// `util.types.isProxy` for this realm (Karst patch).
//
// node answers it from V8's internal slots; JavaScript cannot tell a proxy from its target after
// the fact. So the global `Proxy` is replaced, before anything else in the worker runs, by one
// that records every proxy it creates — `new Proxy` and `Proxy.revocable` both. The replacement is
// itself a proxy of the native constructor, so `name`, `length`, the missing `prototype` and the
// TypeError on a call without `new` are the native ones. Values from other realms arrive by
// structured clone, which cannot carry a proxy.
//
// A leaf module: imported first by ./bootstrap.ts and by the `types` binding.

const NativeProxy = Proxy;
const created = new WeakSet<object>();

function revocable<T extends object>(target: T, handler: ProxyHandler<T>) {
  const result = NativeProxy.revocable(target, handler);
  created.add(result.proxy);
  return result;
}

globalThis.Proxy = new NativeProxy(NativeProxy, {
  construct(target, args, newTarget) {
    const proxy = Reflect.construct(
      target,
      args,
      newTarget === globalThis.Proxy ? target : newTarget,
    );
    created.add(proxy);
    return proxy;
  },
  get(target, key, receiver) {
    return key === "revocable" ? revocable : Reflect.get(target, key, receiver);
  },
});

export function isProxy(value: unknown): boolean {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    created.has(value)
  );
}
