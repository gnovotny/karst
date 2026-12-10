// Relaxed class semantics: each `ClassDecl` evaluates to a minted constructor.
// Expected values are the native strict-mode results of the same source.

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  caught,
  CLIENT_TABLE,
  relaxedHarness,
  SERVER_TABLE,
  stubAmbientValues,
} from "./relaxed-harness";

const classes = (source: string, values: Readonly<Record<string, unknown>> = {}) =>
  relaxedHarness(source, values);

/** A host library class, as `relaxed-crossing.test.ts` supplies one. */
class LibraryCounter {
  n = 1;
  get doubled(): number {
    return this.n * 2;
  }
  increment(): number {
    return ++this.n;
  }
}

/** A host class whose constructor returns a Proxy over its receiver. */
class ProxyStore {
  constructor() {
    return new Proxy(this, {
      get: (target, key, receiver) => (key === "magic" ? 42 : Reflect.get(target, key, receiver)),
    });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("relaxed class receivers", () => {
  const SOURCE = `
    export class Counter {
      value = 0;
      n = 0;
      onClick = () => this.n++;
      increment() { this.value++; return this.value; }
      viaArrow() { return [1, 2].map(() => this.value); }
    }
    export class Base {
      a = 1;
      constructor() { this.b = 2; }
    }
    export class Derived extends Base {
      c = 3;
    }
    export function arrowInMethod() { const c = new Counter(); c.increment(); return c.viaArrow(); }
    export function detachedMethod() {
      const c = new Counter();
      const m = c.increment;
      try { m(); return "ran"; } catch (error) { return [error instanceof TypeError, error.message]; }
    }
    export function make() { return new Counter(); }
    export function both() { return [Base, Derived]; }
  `;

  test("an arrow inside a method sees the method's receiver", async () => {
    const harness = await classes(SOURCE);
    expect(harness.invoke("arrowInMethod")).toEqual([1, 1]);
  });

  test("an arrow field called detached by host code increments its instance", async () => {
    const harness = await classes(SOURCE);
    const counter = harness.invoke("make") as { onClick: () => number; n: number };
    const handler = counter.onClick;
    handler();
    handler();
    expect(counter.n).toBe(2);
  });

  test("a detached method throws the native TypeError reading this.value", async () => {
    const harness = await classes(SOURCE);
    expect(harness.invoke("detachedMethod")).toEqual([
      true,
      "Cannot read properties of undefined (reading 'value')",
    ]);
  });

  test("host new and Reflect.construct with a minted subclass as new.target", async () => {
    const harness = await classes(SOURCE);
    const [Base, Derived] = harness.invoke("both") as [
      new () => Record<string, unknown>,
      new () => Record<string, unknown>,
    ];
    const base = new Base();
    expect(base).toBeInstanceOf(Base);
    expect({ ...base }).toEqual({ a: 1, b: 2 });
    const derived = new Derived();
    expect(derived).toBeInstanceOf(Derived);
    expect({ ...derived }).toEqual({ a: 1, b: 2, c: 3 });
    // Base's constructor runs with Derived as new.target: Derived's prototype, Base's fields only.
    const crossed = Reflect.construct(Base, [], Derived) as Record<string, unknown>;
    expect(Object.getPrototypeOf(crossed)).toBe(Derived.prototype);
    expect(crossed).toBeInstanceOf(Derived);
    expect({ ...crossed }).toEqual({ a: 1, b: 2 });
    expect(() => (Base as unknown as () => unknown)()).toThrowError(TypeError);
  });
});

describe("relaxed minted classes", () => {
  const SOURCE = `
    import { LibraryCounter, ProxyStore, hostObject } from "host";
    let order: string[] = [];
    function note(tag: string) { order.push(tag); return tag; }
    class OrderBase {
      a = note("base field");
      constructor() { note("base body"); }
    }
    class OrderDerived extends OrderBase {
      b = note("derived field");
      constructor() { note("derived before super"); super(); note("derived after super"); }
    }
    export function fieldOrder() { order = []; new OrderDerived(); return order; }

    class Early extends OrderBase {
      constructor() { this.x = 1; super(); }
    }
    export function thisBeforeSuper() {
      try { new Early(); return "built"; } catch (error) { return [error instanceof ReferenceError, error.message]; }
    }
    export function callWithoutNew() {
      const f: any = OrderBase;
      try { f(); return "ran"; } catch (error) { return [error instanceof TypeError, error.message]; }
    }

    class Temperature {
      static unit = "C";
      static get label() { return "T" + Temperature.unit; }
      static set label(value: string) { Temperature.unit = value; }
      celsius = 0;
      get fahrenheit() { return this.celsius * 9 / 5 + 32; }
      set fahrenheit(value: number) { this.celsius = (value - 32) * 5 / 9; }
    }
    export function accessors() {
      const t = new Temperature();
      t.fahrenheit = 212;
      Temperature.label = "K";
      return [t.celsius, t.fahrenheit, Temperature.label, Object.keys(t)];
    }

    class Animal {
      name = "animal";
      static count = 2;
      speak() { return "speaks as " + this.name; }
      get kind() { return "animal"; }
      static create() { return "Animal.create on " + this.label; }
      static label = "Animal";
    }
    class Dog extends Animal {
      name = "dog";
      static label = "Dog";
      speak() { return "dog: " + super.speak(); }
      get kind() { return "dog<" + super.kind + ">"; }
      indexed(key: string) { return super[key]; }
      static create() { return "Dog+" + super.create(); }
    }
    class Puppy extends Dog {}
    export function supers() {
      const d = new Dog();
      return [d.speak(), d.kind, d.indexed("kind"), Dog.create(), Dog.count, Puppy.count, Puppy.create()];
    }
    export function instanceofLevels() {
      const p = new Puppy();
      return [p instanceof Puppy, p instanceof Dog, p instanceof Animal, new Dog() instanceof Puppy];
    }
    export function superProto() { return new ProtoProbe().read(); }
    class ProtoProbe extends Animal { read() { return super.__proto__; } }
    class ErrorProbe extends Error { read(key: string) { return super[key]; } }
    export function superConstructorKey() { return new ErrorProbe("x").read("constructor"); }

    export class A { a = 1; constructor(x: number) { this.x = x; } }
    export class B extends A { b = 2; constructor(x: number) { super(x + 1); } }
    export class C extends B { c = 3; }
    export function chain() { const c = new C(1); return [c.x, c.a, c.b, c.c, c instanceof A]; }

    export class HttpError extends Error {
      static readonly kind = "http";
      status: number;
      constructor(message: string, status: number) {
        super(message);
        this.name = this.constructor.name;
        this.status = status;
      }
      get retryable(): boolean { return this.status >= 500; }
    }
    export function httpError() {
      const e = new HttpError("down", 503);
      return [e.message, e.name, e.status, e.retryable, e instanceof Error, e instanceof HttpError, HttpError.kind];
    }
    export class Restored extends Error {
      constructor(message: string) {
        super(message);
        Object.setPrototypeOf(this, Restored.prototype);
      }
    }
    export function restored() { const e = new Restored("r"); return [e instanceof Restored, e instanceof Error, e.message]; }

    export class Registry extends Map<string, number> {
      total() { let sum = 0; for (const [, v] of this) sum += v; return sum; }
    }
    export function extendsMap() {
      const r = new Registry();
      r.set("a", 1);
      r.set("b", 2);
      return [r.size, r.get("b"), r.total(), r instanceof Map];
    }

    class Bumped extends LibraryCounter {
      increment() { return super.increment() + 100; }
    }
    export function extendsLibrary() {
      const b = new Bumped();
      return [b.increment(), b.doubled, b.n, b instanceof LibraryCounter];
    }

    class Mine extends ProxyStore {
      label = "mine";
      read() { return this.magic; }
      get doubled() { return this.magic * 2; }
      set twice(value: string) { this.label = value + value; }
    }
    export function proxied() {
      const m = new Mine();
      m.twice = "ab";
      return [m.read(), m.magic, m.doubled, m.label, m.constructor === Mine, m instanceof Mine];
    }

    export function writeConstructor() { const c = new Animal(); c.constructor = Animal; }
    export function writePrototype() { const p: any = {}; Animal.prototype = p; }
    export function readProtoKey() { return new Animal().__proto__; }
    export function plainConstructor() { return ({}).constructor; }
    export function classConstructor() { return Animal.constructor; }
    export function hostConstructor() { return hostObject.constructor; }
    export function computedConstructor(key: string) { return new Animal()[key]; }
    export function installed() { return new Animal().evil; }
    export function minted() { return [Animal, new Animal()]; }
    export function same(value: unknown) { return value; }
  `;
  const VALUES = { LibraryCounter, ProxyStore, hostObject: { tag: "host" } };

  test("fields initialize before a base body and right after super() returns", async () => {
    const harness = await classes(SOURCE, VALUES);
    expect(harness.invoke("fieldOrder")).toEqual([
      "derived before super",
      "base field",
      "base body",
      "derived field",
      "derived after super",
    ]);
  });

  test("this before super() throws ReferenceError; a call without new throws TypeError", async () => {
    const harness = await classes(SOURCE, VALUES);
    expect(harness.invoke("thisBeforeSuper")).toEqual([
      true,
      "Must call super constructor in derived class before accessing 'this' or returning from derived constructor",
    ]);
    expect(harness.invoke("callWithoutNew")).toEqual([
      true,
      "Class constructor OrderBase cannot be invoked without 'new'",
    ]);
  });

  test("instance and static getters and setters", async () => {
    const harness = await classes(SOURCE, VALUES);
    expect(harness.invoke("accessors")).toEqual([100, 212, "TK", ["celsius"]]);
  });

  test("super reads, calls and static inheritance", async () => {
    const harness = await classes(SOURCE, VALUES);
    expect(harness.invoke("supers")).toEqual([
      "dog: speaks as dog",
      "dog<animal>",
      "animal",
      "Dog+Animal.create on Dog",
      2,
      2,
      "Dog+Animal.create on Dog",
    ]);
    expect(harness.invoke("instanceofLevels")).toEqual([true, true, true, false]);
  });

  test("super.__proto__ and super[k] reaching the host Error constructor refuse KST_PROTOTYPE_MEMBER_AT_RUNTIME", async () => {
    const harness = await classes(SOURCE, VALUES);
    expect(caught(() => harness.invoke("superProto"))).toMatchObject({
      code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    });
    expect(caught(() => harness.invoke("superConstructorKey"))).toMatchObject({
      code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    });
  });

  test("an authored super() chain constructs in the interpreter, never through Reflect.construct", async () => {
    const harness = await classes(SOURCE, VALUES);
    const construct = vi.spyOn(Reflect, "construct");
    expect(harness.invoke("chain")).toEqual([2, 1, 2, 3, true]);
    expect(construct).not.toHaveBeenCalled();
  });

  test("extends Error keeps message, name and instanceof; prototype.constructor is own and hidden", async () => {
    const harness = await classes(SOURCE, VALUES);
    expect(harness.invoke("httpError")).toEqual([
      "down",
      "HttpError",
      503,
      true,
      true,
      true,
      "http",
    ]);
    const [Animal] = harness.invoke("minted") as [Function];
    expect(Object.getOwnPropertyDescriptor(Animal.prototype, "constructor")).toEqual({
      value: Animal,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    expect(Object.getOwnPropertyDescriptor(Animal, "prototype")).toMatchObject({
      writable: false,
      enumerable: false,
      configurable: false,
    });
    expect(harness.invoke("restored")).toEqual([true, true, "r"]);
  });

  test("a Function host code installed on a minted prototype refuses KST_PROTOTYPE_MEMBER_AT_RUNTIME", async () => {
    const harness = await classes(SOURCE, VALUES);
    const [Animal] = harness.invoke("minted") as [Function];
    (Animal.prototype as Record<string, unknown>).evil = Function;
    expect(caught(() => harness.invoke("installed"))).toMatchObject({
      code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    });
  });

  test.each([
    "writeConstructor",
    "writePrototype",
    "readProtoKey",
    "plainConstructor",
    "classConstructor",
    "hostConstructor",
  ])("narrow reads stay narrow: %s refuses KST_PROTOTYPE_MEMBER_AT_RUNTIME", async (entry) => {
    const harness = await classes(SOURCE, VALUES);
    expect(caught(() => harness.invoke(entry))).toMatchObject({
      code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    });
  });

  test("a computed constructor key refuses KST_PROTOTYPE_MEMBER_AT_RUNTIME", async () => {
    const harness = await classes(SOURCE, VALUES);
    expect(caught(() => harness.invoke("computedConstructor", "constructor"))).toMatchObject({
      code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    });
  });

  test("extends Map and a library class", async () => {
    const harness = await classes(SOURCE, VALUES);
    expect(harness.invoke("extendsMap")).toEqual([2, 2, 3, true]);
    expect(harness.invoke("extendsLibrary")).toEqual([102, 4, 2, true]);
  });

  test("an object a host super constructor returned reads through the host [[Get]]", async () => {
    const harness = await classes(SOURCE, VALUES);
    // Native: the Proxy's `get` trap answers `magic`; minted members run through it.
    expect(harness.invoke("proxied")).toEqual([42, 42, 84, "abab", true, true]);
  });

  test("an instance and a class cross to host code and back by identity", async () => {
    const harness = await classes(SOURCE, VALUES);
    const [Animal, animal] = harness.invoke("minted") as [Function, object];
    expect(animal).toBeInstanceOf(Animal);
    expect(harness.invoke("same", animal)).toBe(animal);
    expect(harness.invoke("same", Animal)).toBe(Animal);
  });
});

describe("relaxed construction results", () => {
  const SOURCE = `
    const replacement = { replaced: true };
    class Base { constructor() { return replacement; } }
    class Derived extends Base {}
    class DerivedReturns { constructor() { return { own: 1 }; } }
    class Plain {}
    class ReturnsObject extends Plain { constructor() { super(); return { own: 2 }; } }
    class ReturnsPrimitive extends Plain { constructor() { super(); return 1 as any; } }
    class BaseReturnsPrimitive { x = 1; constructor() { return 1 as any; } }
    class NoSuper extends Plain { constructor() {} }
    class SuperTwice extends Plain { constructor() { super(); super(); } }
    function attempt(make: () => unknown) {
      try { return make(); } catch (error) {
        return [error instanceof TypeError ? "TypeError" : error instanceof ReferenceError ? "ReferenceError" : "other", error.message];
      }
    }
    export function results() {
      return [
        new Base() === replacement,
        new Derived() === replacement,
        new DerivedReturns(),
        new ReturnsObject(),
        attempt(() => new ReturnsPrimitive()),
        new BaseReturnsPrimitive().x,
        attempt(() => new NoSuper()),
        attempt(() => new SuperTwice()),
      ];
    }
  `;

  test("constructor return override and derived-constructor errors match native", async () => {
    const harness = await classes(SOURCE);
    expect(harness.invoke("results")).toEqual([
      true,
      true,
      { own: 1 },
      { own: 2 },
      ["TypeError", "Derived constructors may only return object or undefined"],
      1,
      [
        "ReferenceError",
        "Must call super constructor in derived class before accessing 'this' or returning from derived constructor",
      ],
      ["ReferenceError", "Super constructor may only be called once"],
    ]);
  });
});

describe("relaxed super home objects and define semantics", () => {
  const SOURCE = `
    class First { m() { return "first"; } static s() { return "First.s"; } }
    class Second { m() { return "second"; } static s() { return "Second.s"; } }
    class Child extends First {
      m() { return super.m(); }
      static s() { return super.s(); }
    }
    export function rehomed() {
      const before = [new Child().m(), Child.s()];
      Object.setPrototypeOf(Child.prototype, Second.prototype);
      Object.setPrototypeOf(Child, Second);
      return [...before, new Child().m(), Child.s()];
    }

    let setterCalls = 0;
    class WithSetter { set x(value: number) { setterCalls++; } get x() { return -1; } }
    class Shadow extends WithSetter { x = 1; }
    export function defined() {
      const s = new Shadow();
      const own = Object.getOwnPropertyDescriptor(s, "x");
      return [setterCalls, s.x, own.enumerable, own.writable, own.configurable, Object.keys(s)];
    }
    class Shape { area = 0; get size() { return 1; } measure() { return 2; } static make() { return 3; } }
    export function shape() { return [Shape, new Shape()]; }
  `;

  test("super starts at the home object's prototype at call time", async () => {
    const harness = await classes(SOURCE);
    expect(harness.invoke("rehomed")).toEqual(["first", "First.s", "second", "Second.s"]);
  });

  test("fields define own enumerable properties without running inherited setters", async () => {
    const harness = await classes(SOURCE);
    expect(harness.invoke("defined")).toEqual([0, 1, true, true, true, ["x"]]);
  });

  test("methods and accessors are non-enumerable; fields are enumerable", async () => {
    const harness = await classes(SOURCE);
    const [Shape, shape] = harness.invoke("shape") as [
      { prototype: object; make: unknown },
      object,
    ];
    expect(Object.keys(shape)).toEqual(["area"]);
    expect(Object.keys(Shape.prototype)).toEqual([]);
    expect(Object.keys(Shape)).toEqual([]);
    const size = Object.getOwnPropertyDescriptor(Shape.prototype, "size")!;
    expect(size).toMatchObject({ enumerable: false, configurable: true });
    expect(size.get?.name).toBe("get size");
    expect(Object.getOwnPropertyDescriptor(Shape.prototype, "measure")).toMatchObject({
      enumerable: false,
      writable: true,
      configurable: true,
    });
    expect((shape as { measure: () => number }).measure()).toBe(2);
    expect((Shape as unknown as { make: () => number }).make()).toBe(3);
    expect((shape as { size: number }).size).toBe(1);
  });
});

describe("relaxed private members", () => {
  // Melty's `ReactiveECS.ts` forms, without its generator iterator.
  const SOURCE = `
    export class Store {
      #items;
      #count = 0;
      #tick;
      #label = () => 1;
      static #base = 7;
      static #made = 0;
      constructor(items) { this.#items = items; Store.#made++; }
      get #size() { return this.#items.length; }
      set #size(n) { this.#items = this.#items.slice(0, n); }
      static #twice(n) { return n * 2; }
      #bump() { this.#count++; this.#tick?.(); }
      add(times = 1) { this.#count += times; this.#bump(); return this; }
      onTick(f) { this.#tick = f; }
      trim(n) { this.#size = n; return this.#size; }
      describe() { return \`\${this.#size}:\${Store.#twice(this.#count)}:\${Store.#base}:\${Store.#made}\`; }
      names() { return [this.#label.name, this.#bump.name]; }
      static peek(o) { return o.#count; }
      static bump(o) { o.#bump(); }
      static twice(o) { return o.#twice(1); }
      static rewrite(o) { o.#bump = () => {}; }
      static base(o) { return o.#base; }
    }
    export class Sub extends Store { #count = "sub"; subCount() { return this.#count; } }
    class Thru { constructor(o) { return o; } }
    class Stamp extends Thru { #mark = 1; static has(o) { return o.#mark; } }
    class Gate { get #g() { return 1; } static write(o) { o.#g = 2; } }
    const caughtOf = (f) => { try { return f(); } catch (e) { return [e instanceof TypeError, e.message]; } };
    export function run() {
      const s = new Store(["a", "b", "c"]);
      let ticks = 0;
      s.onTick(() => { ticks++; });
      s.add().add(2);
      const sub = new Sub(["x"]);
      return [s.describe(), ticks, s.trim(1), s.describe(), Object.keys(s), JSON.stringify(s), s.names(), Store.peek(sub), sub.subCount()];
    }
    export function refusals() {
      const s = new Store([]);
      const o = {};
      return [
        caughtOf(() => Store.peek({})),
        caughtOf(() => Store.peek(undefined)),
        caughtOf(() => Store.bump({})),
        caughtOf(() => Store.twice(Sub)),
        caughtOf(() => Store.base(Sub)),
        caughtOf(() => Store.rewrite(s)),
        caughtOf(() => Gate.write(new Gate())),
        caughtOf(() => { new Stamp(o); return Stamp.has(o); }),
        caughtOf(() => new Stamp(o)),
      ];
    }
    export function make() { return new Store(["h"]); }
    export function peek(o) { return Store.peek(o); }
    class Loader {
      #items = [];
      async load(p) { this.#items = await p; this.#items.push("z"); return this.#items; }
    }
    export function load() { return new Loader().load(Promise.resolve(["y"])); }
  `;

  test("fields, methods, accessors and static members behave natively", async () => {
    const harness = await classes(SOURCE);
    expect(harness.invoke("run")).toEqual([
      "3:10:7:2",
      2,
      1,
      "1:10:7:2",
      [],
      "{}",
      ["#label", "#bump"],
      0,
      "sub",
    ]);
  });

  test("an object without the name throws the native TypeError", async () => {
    const harness = await classes(SOURCE);
    expect(harness.invoke("refusals")).toEqual([
      [true, "Cannot read private member #count from an object whose class did not declare it"],
      [true, "Cannot read properties of undefined (reading '#count')"],
      [true, "Receiver must be an instance of class Store"],
      [true, "Receiver must be class Store"],
      [true, "Cannot read private member #base from an object whose class did not declare it"],
      [true, "Private method '#bump' is not writable"],
      [true, "'#g' was defined without a setter"],
      1,
      [true, "Cannot initialize #mark twice on the same object"],
    ]);
  });

  test("an awaited value is written to a private field", async () => {
    const harness = await classes(SOURCE);
    await expect(harness.invoke("load")).resolves.toEqual(["y", "z"]);
  });

  test("a private field holds a method reference without its receiver, as a property does", async () => {
    const harness = await classes(`
      const caughtOf = (f) => { try { return f(); } catch (e) { return [e instanceof TypeError, e.message]; } };
      const shared = [];
      class PR {
        #push;
        #init = shared.push;
        pub;
        constructor(a) { this.#push = a.push; this.pub = a.push; }
        det() { const g = this.#push; return g(1); }
        detInit() { const g = this.#init; return g(1); }
        same() { return this.#push === this.pub; }
      }
      export function detached() {
        const a = [];
        const p = new PR(a);
        return [caughtOf(() => p.det()), caughtOf(() => p.detInit()), a.length, shared.length, p.same()];
      }
    `);
    expect(harness.invoke("detached")).toEqual([
      [true, "Cannot convert undefined or null to object"],
      [true, "Cannot convert undefined or null to object"],
      0,
      0,
      true,
    ]);
  });

  test("an awaited object's private field and method read as natively", async () => {
    const harness = await classes(`
      class Box { #v = "v"; #m() { return this.#v; } static async read(p) { return [(await p).#v, (await p).#m()]; } }
      export function awaited() { return Box.read(Promise.resolve(new Box())); }
    `);
    await expect(harness.invoke("awaited")).resolves.toEqual(["v", "v"]);
  });

  test("each class evaluation has its own names; host code sees no private state", async () => {
    const first = await classes(SOURCE);
    const second = await classes(SOURCE);
    const store = first.invoke("make") as { describe(): string };
    expect(Reflect.ownKeys(store)).toEqual([]);
    expect(store.describe()).toBe("1:0:7:1");
    expect(first.invoke("peek", store)).toBe(0);
    expect(caught(() => second.invoke("peek", store))).toMatchObject({
      message: "Cannot read private member #count from an object whose class did not declare it",
    });
  });
});

describe("relaxed computed class keys", () => {
  const SOURCE = `
    const next = (items) => {
      let i = 0;
      return { next: () => (i < items.length ? { value: items[i++], done: false } : { value: undefined, done: true }) };
    };
    export class Bag {
      #items;
      constructor(items) { this.#items = items; }
      [Symbol.iterator]() { return next(this.#items); }
    }
    export class Tagged {
      [Symbol.iterator] = () => next(["t"]);
    }
    export function bag() {
      const b = new Bag(["x", "y"]);
      const t = new Tagged();
      const own = Object.getOwnPropertyDescriptor(t, Symbol.iterator);
      return [
        Array.from(b),
        typeof b[Symbol.iterator],
        b[Symbol.iterator].name,
        Object.getOwnPropertyDescriptor(Bag.prototype, Symbol.iterator).enumerable,
        Array.from(t),
        Object.keys(t),
        own.enumerable,
        t[Symbol.iterator].name,
      ];
    }
    export function make() { return [new Bag(["h"]), new Tagged()]; }
  `;

  test("interpreted for…of, spread and destructuring iterate a subclass instance", async () => {
    const harness = await classes(`${SOURCE}
      class Named extends Bag {
        #tag;
        constructor(items, tag) { super(items); this.#tag = tag; }
        tag() { return this.#tag; }
      }
      export function iterate() {
        const t = new Named(["x", "y", "z"], "t");
        const viaFor = [];
        for (const v of t) viaFor.push(v);
        const [first, ...rest] = t;
        return [viaFor, [...t], first, rest, t.tag(), t instanceof Bag];
      }
    `);
    expect(harness.invoke("iterate")).toEqual([
      ["x", "y", "z"],
      ["x", "y", "z"],
      "x",
      ["y", "z"],
      "t",
      true,
    ]);
  });

  test("a generator [Symbol.iterator] over private state iterates a subclass instance natively", async () => {
    const harness = await classes(`
      class Ecs {
        #archetypes = [new Set(["pos"]), new Set(["pos", "vel"]), new Set(["vel"])];
        static #count = 0;
        archetypes() { return this.#archetypes; }
        query(...types) { Ecs.#count++; return new ReactiveQuery(this, types); }
        static get queries() { return Ecs.#count; }
      }
      class Query {
        #ecs;
        #types;
        constructor(ecs, types) { this.#ecs = ecs; this.#types = types; }
        *[Symbol.iterator]() {
          for (const arch of this.#ecs.archetypes()) if (this.#types.every((t) => arch.has(t))) yield arch;
        }
      }
      class ReactiveQuery extends Query {
        #reads = 0;
        read() { this.#reads++; return this; }
        get reads() { return this.#reads; }
      }
      export function run() {
        const ecs = new Ecs();
        const q = ecs.query("pos").read();
        const viaFor = [];
        for (const a of q) viaFor.push(a.size);
        const viaSpread = [...q].map((a) => a.size);
        const [first, ...rest] = q;
        return [viaFor, viaSpread, first.size, rest.length, q.reads, Ecs.queries];
      }
    `);
    expect(harness.invoke("run")).toEqual([[1, 2], [1, 2], 1, 1, 1, 1]);
  });

  test("a private generator method is lazy and break runs its finally", async () => {
    const harness = await classes(`
      class Range {
        #n;
        #log;
        constructor(n, log) { this.#n = n; this.#log = log; }
        *#walk() {
          try {
            for (let i = 0; i < this.#n; i++) { this.#log.push(i); yield i; }
          } finally { this.#log.push("done"); }
        }
        [Symbol.iterator]() { return this.#walk(); }
      }
      export function lazy() {
        const log = [];
        const seen = [];
        for (const v of new Range(5, log)) { if (v === 2) break; seen.push(v); }
        return [seen, log, new Range(1, log)[Symbol.iterator]()[Symbol.toStringTag]];
      }
    `);
    expect(harness.invoke("lazy")).toEqual([[0, 1], [0, 1, 2, "done"], "Generator"]);
  });

  test("a symbol-keyed method and field define once per class and instance", async () => {
    const harness = await classes(SOURCE);
    expect(harness.invoke("bag")).toEqual([
      ["x", "y"],
      "function",
      "[Symbol.iterator]",
      false,
      ["t"],
      [],
      true,
      "[Symbol.iterator]",
    ]);
    const [bag, tagged] = harness.invoke("make") as [Iterable<unknown>, Iterable<unknown>];
    expect([...bag]).toEqual(["h"]);
    expect([...tagged]).toEqual(["t"]);
  });
});

describe("relaxed prototype reads on host functions (#1503)", () => {
  // three-mesh-bvh's install pattern: a library class's prototype gets a library function at
  // module scope, and every instance created after it calls it.
  const INSTALL = `
    import * as THREE from "three";
    import { computeBoundsTree } from "host";
    THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
    THREE.BufferGeometry.prototype["describe"] = function () { return "geometry " + this.id; };
    export function use() {
      const g = new THREE.BufferGeometry(7);
      return [g.computeBoundsTree(), g.describe()];
    }
  `;
  const PROBES = `
    import * as THREE from "three";
    import { hostArrow, hostBound, Disguised } from "host";
    export function natives() { return [hostArrow.prototype, hostBound.prototype]; }
    export function prototypeConstructor() { return THREE.BufferGeometry.prototype.constructor; }
    export function viaObjectPrototype() { return Object.prototype.constructor; }
    export function viaAuthoredFunction() { return (function () {}).prototype; }
    export function disguisedFunction() { return Disguised.prototype; }
    export function writePrototype() { THREE.BufferGeometry.prototype = {}; }
    export function computedPrototype(key: string) { return THREE.BufferGeometry[key]; }
  `;

  function hostValues() {
    class BufferGeometry {
      constructor(readonly id: number) {}
    }
    function computeBoundsTree(this: BufferGeometry): string {
      return `bvh ${this.id}`;
    }
    // A host function whose `prototype` holds the realm's code evaluator.
    function Disguised(): void {}
    Disguised.prototype = Function;
    return {
      THREE: { BufferGeometry },
      computeBoundsTree,
      hostArrow: () => 1,
      hostBound: computeBoundsTree.bind(new BufferGeometry(0)),
      Disguised,
    };
  }

  const HOSTS = [
    ["client", { ambient: { table: CLIENT_TABLE, values: stubAmbientValues() } }],
    ["server", { ambient: { table: SERVER_TABLE, values: stubAmbientValues({}, SERVER_TABLE) } }],
  ] as const;

  describe.each(HOSTS)("on the %s table", (_host, options) => {
    test("a module-scope install patches the host prototype by identity", async () => {
      const values = hostValues();
      const harness = await relaxedHarness(INSTALL, values, options);
      expect(harness.invoke("use")).toEqual(["bvh 7", "geometry 7"]);
      const { BufferGeometry } = values.THREE;
      expect(
        (BufferGeometry.prototype as unknown as Record<string, unknown>).computeBoundsTree,
      ).toBe(values.computeBoundsTree);
      expect((new BufferGeometry(3) as unknown as { describe(): string }).describe()).toBe(
        "geometry 3",
      );
    });

    test("an arrow's and a bound function's prototype read undefined, as natively", async () => {
      const harness = await relaxedHarness(PROBES, hostValues(), options);
      expect(harness.invoke("natives")).toEqual([undefined, undefined]);
    });

    test.each([
      ["prototypeConstructor", "forbidden property constructor"],
      ["viaObjectPrototype", "forbidden property constructor"],
      // An authored function is not a host function: no prototype read.
      ["viaAuthoredFunction", "forbidden property prototype"],
      ["disguisedFunction", "forbidden access to a code-evaluating constructor"],
      ["writePrototype", "forbidden property prototype"],
    ])("%s refuses KST_PROTOTYPE_MEMBER_AT_RUNTIME", async (entry, message) => {
      const harness = await relaxedHarness(PROBES, hostValues(), options);
      const error = caught(() => harness.invoke(entry)) as { code: string; message: string };
      expect(error.code).toBe("KST_PROTOTYPE_MEMBER_AT_RUNTIME");
      expect(error.message).toContain(message);
    });

    test("a computed prototype key refuses KST_PROTOTYPE_MEMBER_AT_RUNTIME, as a computed constructor key does", async () => {
      const harness = await relaxedHarness(PROBES, hostValues(), options);
      expect(caught(() => harness.invoke("computedPrototype", "prototype"))).toMatchObject({
        code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
      });
    });
  });

  test("strict interpretation refuses the read", async () => {
    const values = hostValues();
    const source = `
      import { BufferGeometry } from "three";
      export function read() { return BufferGeometry.prototype; }
    `;
    const harness = await relaxedHarness(source, values.THREE, { relaxed: false });
    expect(caught(() => harness.invoke("read"))).toMatchObject({
      code: "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    });
  });
});
