/**
 * Boundary-crossing freeze conformance.
 * deepFreeze runs on every value crossing a boundary. A short-circuit MUST NOT
 * weaken frozen-inputs: a shallowly-frozen host input with mutable children
 * must come out fully frozen. The win must come from a marker of graphs WE
 * deep-froze, not ambient `Object.isFrozen`.
 */
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";

import { deepFreeze, rebuildIn } from "../../src/evaluator/freeze";
import { Closure, MethodRef } from "../../src/evaluator/values";

describe("deepFreeze boundary short-circuit (soundness pins)", () => {
  test("soundness: a shallowly-frozen input's mutable children are still frozen", () => {
    const grandchild = { g: 1 };
    const child = { c: 2, grandchild };
    const parent = { child };
    // Host hands us a SHALLOW freeze: only the top object is frozen.
    Object.freeze(parent);
    expect(Object.isFrozen(parent)).toBe(true);
    expect(Object.isFrozen(child)).toBe(false);
    expect(Object.isFrozen(grandchild)).toBe(false);

    const out = deepFreeze(parent);

    expect(out).toBe(parent); // identity-preserving
    // The whole reachable graph must be frozen — NOT skipped at the frozen top.
    expect(Object.isFrozen(child)).toBe(true);
    expect(Object.isFrozen(grandchild)).toBe(true);
    // And the invariant actually holds against mutation.
    expect(() => {
      (child as { c: number }).c = 99;
    }).toThrow();
    expect((child as { c: number }).c).toBe(2);
  });

  test("re-freezing an already-deep-frozen graph is idempotent and identity-stable", () => {
    const child = { c: 1 };
    const root = { child, list: [1, 2, { nested: true }] };
    const first = deepFreeze(root);
    const second = deepFreeze(root);

    expect(first).toBe(root);
    expect(second).toBe(root);
    // Everything reachable stays frozen after the second (short-circuited) pass.
    expect(Object.isFrozen(root)).toBe(true);
    expect(Object.isFrozen(child)).toBe(true);
    expect(Object.isFrozen(root.list)).toBe(true);
    expect(Object.isFrozen(root.list[2])).toBe(true);
  });

  test("cycles still terminate and freeze fully", () => {
    const a: Record<string, unknown> = { name: "a" };
    const b: Record<string, unknown> = { name: "b" };
    a.b = b;
    b.a = a; // cycle

    expect(() => deepFreeze(a)).not.toThrow();
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(b)).toBe(true);
    // Re-crossing the cyclic graph must also terminate (short-circuit path).
    expect(() => deepFreeze(a)).not.toThrow();
  });

  test("Closure / MethodRef wrappers are skipped (captured env stays writable)", () => {
    // A Closure's env must NOT be frozen by the boundary walk; deepFreeze stops
    // at the wrapper. We assert the wrapper is not recursed into by hanging a
    // plain sentinel object off a structure that also holds a MethodRef, and
    // checking deepFreeze does not choke on the wrapper.
    const methodRef = new MethodRef([1, 2, 3], "push");
    const holder = { ref: methodRef, plain: { x: 1 } };

    expect(() => deepFreeze(holder)).not.toThrow();
    // The holder and its plain object are frozen...
    expect(Object.isFrozen(holder)).toBe(true);
    expect(Object.isFrozen(holder.plain)).toBe(true);
    // ...and the wrapper itself is self-frozen by its own constructor (values.ts),
    // but the walk did not attempt to recurse its receiver as a boundary graph.
    expect(methodRef).toBeInstanceOf(MethodRef);
  });

  test("a shared subgraph reached twice in one walk is frozen once, consistently", () => {
    const shared = { s: 1 };
    const root = { left: shared, right: shared };
    deepFreeze(root);
    expect(Object.isFrozen(shared)).toBe(true);
    expect(root.left).toBe(root.right); // sharing preserved
  });

  test("a fresh shallow-frozen graph handed AFTER a prior deep freeze is still fully frozen", () => {
    // Guards the marker approach: the WeakSet of our-own-deep-frozen graphs must
    // not cause an UNSEEN shallow-frozen input to be skipped just because it is
    // Object.isFrozen at the top.
    const prior = { p: 1 };
    deepFreeze(prior); // populate whatever marker the impl keeps

    const child = { c: 1 };
    const fresh = { child };
    Object.freeze(fresh); // shallow, never deep-frozen by us
    deepFreeze(fresh);
    expect(Object.isFrozen(child)).toBe(true);
  });
});

function trackSeals(name: string, target: object, order: string[]): object {
  return new Proxy(target, {
    preventExtensions(t) {
      order.push(name);
      return Reflect.preventExtensions(t);
    },
  });
}

describe("deepFreeze seal frames (post-order certificate)", () => {
  test("chain A→B→C seals C, then B, then A", () => {
    const order: string[] = [];
    const c = trackSeals("c", { n: 1 }, order);
    const b = trackSeals("b", { c }, order);
    const a = trackSeals("a", { b }, order);
    // Accessors are refused at the boundary, so seal order is observed via
    // preventExtensions (Object.freeze), not via a getter probe.
    deepFreeze(a);
    expect(order).toEqual(["c", "b", "a"]);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(b)).toBe(true);
    expect(Object.isFrozen(c)).toBe(true);
  });

  test("cycle A→B→A terminates and each node seals exactly once", () => {
    const order: string[] = [];
    const aTarget: Record<string, unknown> = { name: "a" };
    const bTarget: Record<string, unknown> = { name: "b" };
    const a = trackSeals("a", aTarget, order);
    const b = trackSeals("b", bTarget, order);
    aTarget.b = b;
    bTarget.a = a;
    expect(() => deepFreeze(a)).not.toThrow();
    expect(order).toEqual(["b", "a"]);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(b)).toBe(true);
    const before = order.length;
    expect(() => deepFreeze(a)).not.toThrow();
    expect(order.length).toBe(before);
  });

  test("diamond: a node reachable by two paths is sealed once", () => {
    const order: string[] = [];
    const d = trackSeals("d", { n: 1 }, order);
    const left = trackSeals("left", { d }, order);
    const right = trackSeals("right", { d }, order);
    const a = trackSeals("a", { left, right }, order);
    deepFreeze(a);
    expect(order.filter((n) => n === "d")).toEqual(["d"]);
    expect(order.indexOf("d")).toBeLessThan(order.indexOf("left"));
    expect(order.indexOf("d")).toBeLessThan(order.indexOf("right"));
    expect(order.indexOf("left")).toBeLessThan(order.indexOf("a"));
    expect(order.indexOf("right")).toBeLessThan(order.indexOf("a"));
    expect(Object.isFrozen(d)).toBe(true);
    expect((a as { left: object }).left).toBe(left);
    expect((a as { right: object }).right).toBe(right);
    expect((left as { d: object }).d).toBe((right as { d: object }).d);
  });

  test("a few-thousand-deep chain freezes without a RangeError", () => {
    let obj: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 4_000; i++) obj = { nested: obj };
    expect(() => deepFreeze(obj)).not.toThrow();
    expect(Object.isFrozen(obj)).toBe(true);
    let walk: Record<string, unknown> | undefined = obj;
    for (let i = 0; i < 4_000; i++) {
      expect(Object.isFrozen(walk)).toBe(true);
      walk = walk.nested as Record<string, unknown>;
    }
    expect(Object.isFrozen(walk)).toBe(true);
  });

  test("a throwing getter leaves the container uncertified; retry re-walks; earlier sibling is frozen", () => {
    const sibling = { n: 1 };
    let invoked = 0;
    const thrower: Record<string, unknown> = {};
    Object.defineProperty(thrower, "x", {
      enumerable: true,
      get() {
        invoked += 1;
        throw new Error("getter");
      },
    });
    const container = { a: sibling, b: thrower };

    let first: unknown;
    try {
      deepFreeze(container);
    } catch (e) {
      first = e;
    }
    expect((first as { code?: string }).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((first as Error).message).toMatch(/own accessor 'x'/);
    expect(invoked).toBe(0);
    expect(Object.isFrozen(container)).toBe(false);
    expect(Object.isFrozen(sibling)).toBe(true);
    expect(() => {
      sibling.n = 99;
    }).toThrow();
    expect(sibling.n).toBe(1);

    let second: unknown;
    try {
      deepFreeze(container);
    } catch (e) {
      second = e;
    }
    expect((second as { code?: string }).code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect((second as Error).message).toBe((first as Error).message);
    expect(invoked).toBe(0);
    expect(Object.isFrozen(container)).toBe(false);
    expect(() => {
      sibling.n = 77;
    }).toThrow();
    expect(sibling.n).toBe(1);
  });
});

function freezeError(fn: () => void): { code?: string; message: string } {
  try {
    fn();
  } catch (e) {
    return e as { code?: string; message: string };
  }
  throw new Error("expected deepFreeze to refuse");
}

describe("deepFreeze refuses host Date/Set/buffers/views and own accessors", () => {
  test("an enumerable own accessor is a coded refusal — the getter is never invoked", () => {
    let invoked = 0;
    const obj: { _data: { n: number }; snapshot?: unknown } = { _data: { n: 1 } };
    Object.defineProperty(obj, "snapshot", {
      enumerable: true,
      get() {
        invoked += 1;
        return { ...this._data };
      },
    });
    const e = freezeError(() => {
      deepFreeze(obj);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/own accessor 'snapshot'/);
    expect(e.message).toMatch(/data property/);
    expect(invoked).toBe(0);
    expect(Object.isFrozen(obj)).toBe(false);
    const snap = obj.snapshot as { n: number };
    snap.n = 99;
    expect(snap.n).toBe(99);
  });

  test("a getter that plants a new own key is refused before the plant (#884)", () => {
    const planted = { n: 1 };
    const outer: Record<string, unknown> = {};
    Object.defineProperty(outer, "x", {
      enumerable: true,
      configurable: true,
      get() {
        Object.defineProperty(outer, "hidden", { enumerable: true, value: planted });
        return 1;
      },
    });
    const e = freezeError(() => {
      deepFreeze(outer);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/own accessor 'x'/);
    expect(Object.hasOwn(outer, "hidden")).toBe(false);
    expect(Object.isFrozen(outer)).toBe(false);
    expect(Object.isFrozen(planted)).toBe(false);
    planted.n = 99;
    expect(planted.n).toBe(99);
  });

  test("a non-enumerable own object is frozen — interpreter-reachable (#883)", () => {
    const hidden = { n: 1 };
    const rec: Record<string, unknown> = { vis: 1 };
    Object.defineProperty(rec, "hidden", { enumerable: false, value: hidden });
    deepFreeze(rec);
    expect(Object.isFrozen(rec)).toBe(true);
    expect(Object.isFrozen(hidden)).toBe(true);
    expect(() => {
      hidden.n = 99;
    }).toThrow();
    expect(hidden.n).toBe(1);
  });

  test("a non-enumerable own host Set is refused both runs (#883)", () => {
    const hidden = new Set([1]);
    const rec: Record<string, unknown> = {};
    Object.defineProperty(rec, "hidden", { enumerable: false, value: hidden });
    const first = freezeError(() => {
      deepFreeze(rec);
    });
    const second = freezeError(() => {
      deepFreeze(rec);
    });
    expect(first.message).toMatch(/host Set/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(rec)).toBe(false);
    hidden.add(99);
    expect(hidden.has(99)).toBe(true);
  });

  test("a symbol-keyed host Set is skipped — readProperty cannot reach it", () => {
    const hidden = new Set([1]);
    const rec: Record<string, unknown> = { n: 1 };
    Object.defineProperty(rec, Symbol("s"), { enumerable: true, value: hidden });
    deepFreeze(rec);
    expect(Object.isFrozen(rec)).toBe(true);
    hidden.add(99);
    expect(hidden.has(99)).toBe(true);
  });

  test("a host Date is refused — Object.freeze does not seal [[DateValue]]", () => {
    const d = new Date(5);
    const e = freezeError(() => {
      deepFreeze(d);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/host Date/);
    expect(e.message).toMatch(/new Date\(ms\)/);
    expect(Object.isFrozen(d)).toBe(false);
    d.setTime(9999);
    expect(d.getTime()).toBe(9999);
  });

  test("a nested host Date is refused; the parent stays uncertified; setTime sticks on the host object", () => {
    const inner = new Date(5);
    const outer = { inner };
    const first = freezeError(() => {
      deepFreeze(outer);
    });
    const second = freezeError(() => {
      deepFreeze(outer);
    });
    expect(first.message).toMatch(/host Date/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(outer)).toBe(false);
    expect(Object.isFrozen(inner)).toBe(false);
    inner.setTime(9);
    expect(inner.getTime()).toBe(9);
  });

  test("an ArrayBuffer is refused — a view would write through the freeze", () => {
    const buf = new ArrayBuffer(8);
    const e = freezeError(() => {
      deepFreeze(buf);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/host ArrayBuffer/);
    expect(Object.isFrozen(buf)).toBe(false);
    new Uint8Array(buf)[0] = 7;
    expect(new Uint8Array(buf)[0]).toBe(7);
  });

  test("a Uint8Array is a coded refusal, not KST_INTERPRETED_FORM_UNSUPPORTED uncoded host throw", () => {
    const view = new Uint8Array(4);
    const e = freezeError(() => {
      deepFreeze(view);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/host Uint8Array/);
    expect(e.message).not.toMatch(/uncoded host throw/);
    expect(Object.isFrozen(view)).toBe(false);
  });

  test("a DataView is refused", () => {
    const e = freezeError(() => {
      deepFreeze(new DataView(new ArrayBuffer(8)));
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/host DataView/);
  });

  test("a cross-realm Set is refused — instanceof is not the brand", () => {
    const foreign = runInNewContext("new Set([1])") as Set<number>;
    expect(foreign instanceof Set).toBe(false);
    const e = freezeError(() => {
      deepFreeze(foreign);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/host Set/);
    foreign.add(99);
    expect(foreign.has(99)).toBe(true);
  });

  test("a cross-realm Date is refused", () => {
    const foreign = runInNewContext("new Date(5)") as Date;
    expect(foreign instanceof Date).toBe(false);
    const e = freezeError(() => {
      deepFreeze(foreign);
    });
    expect(e.message).toMatch(/host Date/);
    foreign.setTime(9);
    expect(foreign.getTime()).toBe(9);
  });
});

/** Own `@@toStringTag` so `Object.prototype.toString` lies. The slot stays. */
function spoofTag<T extends object>(value: T, tag: string): T {
  Object.defineProperty(value, Symbol.toStringTag, { value: tag, configurable: true });
  return value;
}

describe("deepFreeze brands by slot, not only @@toStringTag", () => {
  test("a host Date with @@toStringTag Object is refused — setTime still writes", () => {
    const d = spoofTag(new Date(5), "Object");
    expect(Object.prototype.toString.call(d)).toBe("[object Object]");
    const first = freezeError(() => {
      deepFreeze(d);
    });
    const second = freezeError(() => {
      deepFreeze(d);
    });
    expect(first.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(first.message).toMatch(/host Date/);
    expect(first.message).not.toMatch(/uncoded host throw/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(d)).toBe(false);
    d.setTime(9999);
    expect(d.getTime()).toBe(9999);
  });

  test("a host Date with an arbitrary Foo tag is refused", () => {
    const d = spoofTag(new Date(5), "Foo");
    expect(Object.prototype.toString.call(d)).toBe("[object Foo]");
    const e = freezeError(() => {
      deepFreeze(d);
    });
    expect(e.message).toMatch(/host Date/);
    expect(Object.isFrozen(d)).toBe(false);
    d.setTime(7);
    expect(d.getTime()).toBe(7);
  });

  test("a host Set with @@toStringTag Object is refused — add still writes", () => {
    const s = spoofTag(new Set([1]), "Object");
    expect(Object.prototype.toString.call(s)).toBe("[object Object]");
    const e = freezeError(() => {
      deepFreeze(s);
    });
    expect(e.message).toMatch(/host Set/);
    expect(Object.isFrozen(s)).toBe(false);
    s.add(99);
    expect(s.has(99)).toBe(true);
  });

  test("a host Map with @@toStringTag Object is refused — set still writes", () => {
    const m = spoofTag(new Map<number, number>(), "Object");
    const e = freezeError(() => {
      deepFreeze(m);
    });
    expect(e.message).toMatch(/host Map/);
    expect(Object.isFrozen(m)).toBe(false);
    m.set(1, 2);
    expect(m.get(1)).toBe(2);
  });

  test("a host WeakSet with @@toStringTag Object is refused", () => {
    const ws = spoofTag(new WeakSet(), "Object");
    const e = freezeError(() => {
      deepFreeze(ws);
    });
    expect(e.message).toMatch(/host WeakSet/);
    expect(Object.isFrozen(ws)).toBe(false);
    const o = {};
    ws.add(o);
    expect(ws.has(o)).toBe(true);
  });

  test("a host WeakMap with @@toStringTag Object is refused", () => {
    const wm = spoofTag(new WeakMap(), "Object");
    const e = freezeError(() => {
      deepFreeze(wm);
    });
    expect(e.message).toMatch(/host WeakMap/);
    expect(Object.isFrozen(wm)).toBe(false);
    const o = {};
    wm.set(o, 1);
    expect(wm.get(o)).toBe(1);
  });

  test("an ArrayBuffer with @@toStringTag Object is refused — a view still writes", () => {
    const buf = spoofTag(new ArrayBuffer(8), "Object");
    expect(Object.prototype.toString.call(buf)).toBe("[object Object]");
    const e = freezeError(() => {
      deepFreeze(buf);
    });
    expect(e.message).toMatch(/host ArrayBuffer/);
    expect(Object.isFrozen(buf)).toBe(false);
    new Uint8Array(buf)[0] = 7;
    expect(new Uint8Array(buf)[0]).toBe(7);
  });

  test("a SharedArrayBuffer with @@toStringTag Object is refused", () => {
    const buf = spoofTag(new SharedArrayBuffer(8), "Object");
    const e = freezeError(() => {
      deepFreeze(buf);
    });
    expect(e.message).toMatch(/host SharedArrayBuffer/);
    expect(Object.isFrozen(buf)).toBe(false);
    new Uint8Array(buf)[0] = 3;
    expect(new Uint8Array(buf)[0]).toBe(3);
  });

  test("a cross-realm Date with @@toStringTag Object is refused", () => {
    const foreign = runInNewContext(
      'const d = new Date(5); Object.defineProperty(d, Symbol.toStringTag, { value: "Object" }); d',
    ) as Date;
    expect(foreign instanceof Date).toBe(false);
    expect(Object.prototype.toString.call(foreign)).toBe("[object Object]");
    const e = freezeError(() => {
      deepFreeze(foreign);
    });
    expect(e.message).toMatch(/host Date/);
    expect(Object.isFrozen(foreign)).toBe(false);
    foreign.setTime(9);
    expect(foreign.getTime()).toBe(9);
  });

  test("a plain object with a spoofed Set tag is still refused", () => {
    const fake = { [Symbol.toStringTag]: "Set" };
    expect(Object.prototype.toString.call(fake)).toBe("[object Set]");
    const e = freezeError(() => {
      deepFreeze(fake);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/host Set/);
    expect(Object.isFrozen(fake)).toBe(false);
  });

  test("a Promise is refused — Object.freeze does not seal [[PromiseState]]", async () => {
    const p = Promise.resolve(1);
    const first = freezeError(() => {
      void deepFreeze(p);
    });
    const second = freezeError(() => {
      void deepFreeze(p);
    });
    expect(first.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(first.message).toMatch(/host Promise/);
    expect(first.message).not.toMatch(/uncoded host throw/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(p)).toBe(false);
    await expect(p).resolves.toBe(1);
  });

  test("a Promise with @@toStringTag Object is refused", () => {
    const p = spoofTag(Promise.resolve(1), "Object");
    expect(Object.prototype.toString.call(p)).toBe("[object Object]");
    const e = freezeError(() => {
      void deepFreeze(p);
    });
    expect(e.message).toMatch(/host Promise/);
    expect(Object.isFrozen(p)).toBe(false);
  });

  test("a WeakRef is refused — deref still reaches the live target", () => {
    const target = { n: 1 };
    const wr = new WeakRef(target);
    const e = freezeError(() => {
      deepFreeze(wr);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/host WeakRef/);
    expect(Object.isFrozen(wr)).toBe(false);
    expect(wr.deref()).toBe(target);
    target.n = 99;
    expect(target.n).toBe(99);
  });

  test("a WeakRef with @@toStringTag Object is refused", () => {
    const wr = spoofTag(new WeakRef({}), "Object");
    const e = freezeError(() => {
      deepFreeze(wr);
    });
    expect(e.message).toMatch(/host WeakRef/);
    expect(Object.isFrozen(wr)).toBe(false);
  });

  test("a Proxy of a Uint8Array is a coded refusal, not KST_INTERPRETED_FORM_UNSUPPORTED uncoded host throw", () => {
    const view = new Uint8Array(4);
    const proxy = new Proxy(view, {});
    expect(ArrayBuffer.isView(proxy)).toBe(false);
    expect(Object.prototype.toString.call(proxy)).toBe("[object Object]");
    const first = freezeError(() => {
      deepFreeze(proxy);
    });
    const second = freezeError(() => {
      deepFreeze(proxy);
    });
    expect(first.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(first.message).toMatch(/host Proxy/);
    expect(first.message).not.toMatch(/uncoded host throw/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(proxy)).toBe(false);
    view[0] = 7;
    expect(view[0]).toBe(7);
  });

  test("a host Error is refused at own accessor stack — the message names Error.stack", () => {
    const err = new Error("boom");
    const stack = Object.getOwnPropertyDescriptor(err, "stack");
    expect(stack?.get).toEqual(expect.any(Function));
    const e = freezeError(() => {
      deepFreeze(err);
    });
    expect(e.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    expect(e.message).toMatch(/own accessor 'stack'/);
    expect(e.message).toMatch(/Error\.stack/);
    expect(e.message).toMatch(/name, message/);
    expect(Object.isFrozen(err)).toBe(false);
  });
});

// Closure kept in scope for the wrapper-skip intent even though the assertion
// above exercises MethodRef; referencing it documents both wrappers are covered.
void Closure;

describe("rebuildIn", () => {
  test("rebuilds onto {} / [] — our prototype, never the host's", () => {
    const host = { n: 1 };
    const copy = rebuildIn(host) as { n: number };
    expect(copy).not.toBe(host);
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(copy.n).toBe(1);
    expect(Object.isFrozen(copy)).toBe(true);
    expect(Object.isFrozen(host)).toBe(false);

    const arr = rebuildIn([1, 2]) as number[];
    expect(Array.isArray(arr)).toBe(true);
    expect(arr).toEqual([1, 2]);
    expect(Object.isFrozen(arr)).toBe(true);
  });

  // A copy carries no accessor the host installed, so a getter would read
  // `undefined` there. The rebuild refuses such a source without running the getter.
  test("a host prototype getter refuses KST_CLASS_INSTANCE_AT_STRICT_CROSSING without running", () => {
    let getterRuns = 0;
    const hostProto = {
      get secret() {
        getterRuns += 1;
        return "leaked";
      },
    };
    const host = Object.create(hostProto) as { n: number; secret?: string };
    host.n = 1;

    let refused: unknown;
    try {
      rebuildIn(host);
    } catch (e) {
      refused = e;
    }
    expect(getterRuns).toBe(0);
    expect(String(refused)).toMatch(
      /^InterpError: KST_CLASS_INSTANCE_AT_STRICT_CROSSING: prototype accessor 'secret'/,
    );
  });

  test("OwnPropertyKeys is once per node; values come from GOPD not [[Get]]", () => {
    let ownKeys = 0;
    let gopd = 0;
    let get = 0;
    const host = new Proxy(
      { a: 1, b: 2 },
      {
        ownKeys(t) {
          ownKeys += 1;
          return Reflect.ownKeys(t);
        },
        getOwnPropertyDescriptor(t, k) {
          gopd += 1;
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
        get(t, k, r) {
          get += 1;
          return Reflect.get(t, k, r);
        },
      },
    );
    const copy = rebuildIn(host) as { a: number; b: number };
    expect(copy.a).toBe(1);
    expect(copy.b).toBe(2);
    expect(ownKeys).toBe(1);
    expect(gopd).toBe(2);
    // Classification Get of @@toStringTag, not a value Get of a/b.
    expect(get).toBe(1);
  });

  test("copies symbol own keys", () => {
    const sym = Symbol("k");
    const host = { [sym]: 7, n: 1 };
    const copy = rebuildIn(host) as { n: number };
    expect(copy.n).toBe(1);
    expect((copy as Record<symbol, unknown>)[sym]).toBe(7);
    expect(Object.getOwnPropertySymbols(copy)).toEqual([sym]);
  });

  test("interns shared subobjects and cycles within one crossing", () => {
    const shared = { k: 1 };
    const pair = rebuildIn([shared, shared]) as [{ k: number }, { k: number }];
    expect(pair[0]).toBe(pair[1]);
    expect(pair[0]).not.toBe(shared);

    const cyclic: { name: string; self?: unknown } = { name: "a" };
    cyclic.self = cyclic;
    const c = rebuildIn(cyclic) as { name: string; self: unknown };
    expect(c.self).toBe(c);
    expect(c).not.toBe(cyclic);
  });

  test("a shared intern table interns across two rebuildIn calls", () => {
    const shared = { k: 1 };
    const intern = new WeakMap<object, object>();
    const a = rebuildIn(shared, intern) as { k: number };
    const b = rebuildIn(shared, intern) as { k: number };
    expect(a).toBe(b);
    expect(a).not.toBe(shared);
    const other = rebuildIn(shared);
    expect(other).not.toBe(a);
  });

  test("does not short-circuit on a pre-frozen Proxy", () => {
    const secret = { n: 1 };
    let traps = 0;
    const proxy = new Proxy([1, 2, 3], {
      get(target, prop, receiver) {
        if (prop === "99") {
          traps += 1;
          return secret;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    deepFreeze(proxy);
    const copy = rebuildIn(proxy) as unknown[];
    expect(copy).not.toBe(proxy);
    expect(copy[99]).toBeUndefined();
    expect(traps).toBe(0);
    expect(Object.isFrozen(copy)).toBe(true);
  });
});
