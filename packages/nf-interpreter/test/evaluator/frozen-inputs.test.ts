/**
 * Frozen-inputs house suite: the interpreter freezes all
 * values crossing into a node — arguments, captured external objects,
 * capability-call results. Local allocation stays freely mutable. Mutation of
 * a frozen value is a stable-coded error (KST_FROZEN_VALUE_MUTATED), not a silent no-op.
 */
import { describe, expect, test } from "vitest";

import { Interpreter, callClosure, isHostHandle, mintHostHandle } from "../../src/evaluator/index";
import { isAuthoredSetInstance, mintAuthoredSet } from "../../src/evaluator/values";
import { expectCode, nf, run, val } from "./helpers";

describe("inputs are frozen", () => {
  test("assigning into an input object throws KST_FROZEN_VALUE_MUTATED", async () => {
    await expectCode("task.done = true;", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { task: { done: false } },
    });
  });
  test("deep freeze: nested objects and arrays in inputs are frozen too", async () => {
    await expectCode("task.tags[0] = 'x';", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { task: { tags: ["a", "b"] } },
    });
    await expectCode("task.meta.owner = 'me';", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { task: { meta: { owner: "you" } } },
    });
  });
  test("compound assignment into an input throws KST_FROZEN_VALUE_MUTATED", async () => {
    await expectCode("counter.n += 1;", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { counter: { n: 0 } },
    });
  });
  test("update of an input property throws KST_FROZEN_VALUE_MUTATED", async () => {
    await expectCode("counter.n++;", "KST_FROZEN_VALUE_MUTATED", { inputs: { counter: { n: 0 } } });
    await expectCode("--counter.n;", "KST_FROZEN_VALUE_MUTATED", { inputs: { counter: { n: 0 } } });
  });
  test("mutating array methods on an input throw KST_FROZEN_VALUE_MUTATED", async () => {
    const opts = { inputs: { xs: [1, 2, 3] } };
    await expectCode("xs.push(4);", "KST_FROZEN_VALUE_MUTATED", opts);
    await expectCode("xs.pop();", "KST_FROZEN_VALUE_MUTATED", opts);
    await expectCode("xs.sort((a: number, b: number) => a - b);", "KST_FROZEN_VALUE_MUTATED", opts);
    await expectCode("xs.reverse();", "KST_FROZEN_VALUE_MUTATED", opts);
  });
  test("Object.assign into a frozen input target throws KST_FROZEN_VALUE_MUTATED", async () => {
    await expectCode("Object.assign(cfg, { a: 1 });", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { cfg: {} },
    });
  });
  test("the caller's object is not observably mutated after a denied write", async () => {
    const task = { done: false };
    await expectCode("task.done = true;", "KST_FROZEN_VALUE_MUTATED", { inputs: { task } });
    expect(task.done).toBe(false);
  });
  test("a refused write runs none of its value's effects", async () => {
    let calls = 0;
    const capabilities = {
      cap: () => {
        calls++;
        return 1;
      },
    };
    for (const [source, code] of [
      ["task.done = cap();", "KST_FROZEN_VALUE_MUTATED"],
      ["task.done += cap();", "KST_FROZEN_VALUE_MUTATED"],
      ["const d = new Date(0); d.x = cap();", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ["const s = new Set(); s.x = cap();", "KST_INTERPRETED_FORM_UNSUPPORTED"],
    ] as const) {
      await expectCode(source, code, { inputs: { task: { done: false } }, capabilities });
    }
    expect(calls).toBe(0);
  });
  test("reading inputs is unrestricted", async () => {
    expect(
      await val("task.tags.length + (task.done ? 1 : 0)", {
        inputs: { task: { done: true, tags: ["a", "b"] } },
      }),
    ).toBe(3);
  });
});

describe("arguments crossing into a closure are frozen", () => {
  test("helper cannot silently mutate its caller's object (frozen-inputs consequence)", async () => {
    // The closure is invoked from the host through callClosure — the node boundary.
    const src = "const mutate = (o: { n: number }) => { o.n = 99; return o.n; }; mutate";
    const { value } = await run(src);
    const arg = { n: 1 };
    expect(() => callClosure(value, [arg], { budget: 1_000 })).toThrowError(
      /KST_FROZEN_VALUE_MUTATED/,
    );
    expect(arg.n).toBe(1);
  });
  test("non-mutating use of frozen arguments succeeds", async () => {
    const src = "const sum = (xs: number[]) => xs.reduce((a: number, b: number) => a + b, 0); sum";
    const { value } = await run(src);
    expect(callClosure(value, [[1, 2, 3]], { budget: 1_000 }).value).toBe(6);
  });
});

describe("capability results are frozen (values crossing in)", () => {
  test("mutating a capability-returned object throws KST_FROZEN_VALUE_MUTATED", async () => {
    await expectCode("const row = cap.read(); row.n = 5;", "KST_FROZEN_VALUE_MUTATED", {
      capabilities: { cap: { read: () => ({ n: 1 }) } },
    });
  });
});

describe("frozen Set/Map inputs refuse mutating methods (KST_FROZEN_VALUE_MUTATED)", () => {
  test("a frozen input holding a Set rejects add with KST_FROZEN_VALUE_MUTATED — proving check", async () => {
    const s = await val("new Set([1, 2]);");
    const e = (await expectCode("s.add(3);", "KST_FROZEN_VALUE_MUTATED", { inputs: { s } })) as {
      message?: string;
    };
    expect(e.message).toMatch(/mutation of frozen set \(add\)/);
    expect(await val("s.has(3);", { inputs: { s } })).toBe(false);
  });

  test("a frozen input holding a Map rejects set with KST_FROZEN_VALUE_MUTATED", async () => {
    const m = await val("new Map([['k', 1]]);");
    const e = (await expectCode("m.set('k', 2);", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { m },
    })) as {
      message?: string;
    };
    expect(e.message).toMatch(/mutation of frozen map \(set\)/);
    expect(await val("m.get('k');", { inputs: { m } })).toBe(1);
  });

  test("deepFreeze walks Set/Map contents — a nested object is frozen", async () => {
    const s = await val("const o = { n: 1 }; const s = new Set([o]); s;");
    await expectCode(
      "let found = null; for (const x of s) { found = x; } found.n = 2;",
      "KST_FROZEN_VALUE_MUTATED",
      { inputs: { s } },
    );
  });

  test("a local Set stays freely mutable", async () => {
    expect(
      await val("const s = new Set(); s.add(1); s.add(2); s.delete(1); s.has(2) && s.size === 1;"),
    ).toBe(true);
  });

  test("rebuildIn walks planted own keys on an authored Set without sealing the host", async () => {
    const hidden = { n: 1 };
    const s = await val("new Set([7]);");
    Object.assign(s as object, { hidden });
    await val("s.size;", { inputs: { s } });
    expect(Object.isFrozen(hidden)).toBe(false);
    hidden.n = 99;
    expect(hidden.n).toBe(99);
    expect(await val("Object.keys(s).length;", { inputs: { s } })).toBe(0);
    expect(await val("Object.values(s).length;", { inputs: { s } })).toBe(0);
    expect(await val("s.has(7);", { inputs: { s } })).toBe(true);
  });

  test("AUTHORED_DATE planted own keys stay unread; host object is not sealed", async () => {
    const hidden = { n: 1 };
    const d = await val("new Date(0);");
    Object.assign(d as object, { hidden });
    await val("typeof d;", { inputs: { d } });
    expect(Object.isFrozen(hidden)).toBe(false);
    hidden.n = 99;
    expect(hidden.n).toBe(99);
    const e = (await expectCode("d.hidden;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { d },
    })) as {
      message?: string;
    };
    expect(e.message).toMatch(/DATE_METHODS/);
    expect(await val("Object.keys(d).length;", { inputs: { d } })).toBe(0);
  });

  test("a host Set/Map/WeakSet/WeakMap input is a coded refusal, not undefined", async () => {
    const hostSet = (await expectCode("s.size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { s: new Set([1, 2, 3]) },
    })) as {
      message?: string;
    };
    expect(hostSet.message).toMatch(/host Set/);
    const hostMap = (await expectCode("m.size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { m: new Map([[1, 2]]) },
    })) as { message?: string };
    expect(hostMap.message).toMatch(/host Map/);
    const hostWeakSet = (await expectCode("w.size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { w: new WeakSet() },
    })) as { message?: string };
    expect(hostWeakSet.message).toMatch(/host WeakSet/);
    const hostWeakMap = (await expectCode("w.size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { w: new WeakMap() },
    })) as { message?: string };
    expect(hostWeakMap.message).toMatch(/host WeakMap/);
  });

  test("a nested host Set is refused on the first and second run — parent is never certified", async () => {
    const wrap = { s: new Set([1, 2, 3]) };
    const first = (await expectCode("wrap.s;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { wrap },
    })) as {
      message?: string;
    };
    const second = (await expectCode("wrap.s;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { wrap },
    })) as {
      message?: string;
    };
    expect(first.message).toMatch(/host Set/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(wrap)).toBe(false);
    expect(wrap.s.size).toBe(3);
    wrap.s.add(99);
    expect(wrap.s.has(99)).toBe(true);
    const boxed = [new Set([1])];
    const boxedFirst = (await expectCode("boxed[0];", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { boxed },
    })) as {
      message?: string;
    };
    const boxedSecond = (await expectCode("boxed[0];", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { boxed },
    })) as {
      message?: string;
    };
    expect(boxedFirst.message).toMatch(/host Set/);
    expect(boxedSecond.message).toBe(boxedFirst.message);
  });

  test("a host Set at depth 2 and 3 refuses both runs; ancestors stay unfrozen", async () => {
    const depth2 = { a: { s: new Set([1, 2, 3]) } };
    const d2first = (await expectCode("1;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { outer: depth2 },
    })) as {
      message?: string;
    };
    const d2second = (await expectCode("1;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { outer: depth2 },
    })) as {
      message?: string;
    };
    expect(d2first.message).toMatch(/host Set/);
    expect(d2second.message).toBe(d2first.message);
    expect(Object.isFrozen(depth2)).toBe(false);
    expect(Object.isFrozen(depth2.a)).toBe(false);

    const depth3 = { a: { b: { s: new Set([1]) } } };
    const d3first = (await expectCode("1;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { outer: depth3 },
    })) as {
      message?: string;
    };
    const d3second = (await expectCode("1;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { outer: depth3 },
    })) as {
      message?: string;
    };
    expect(d3first.message).toMatch(/host Set/);
    expect(d3second.message).toBe(d3first.message);
    expect(Object.isFrozen(depth3)).toBe(false);
    expect(Object.isFrozen(depth3.a)).toBe(false);
    expect(Object.isFrozen(depth3.a.b)).toBe(false);
  });

  test("host collection at root, child, depth 2, and depth 3 — all refuse and leave outer unfrozen", async () => {
    const cases: Array<{ label: string; outer: object; src: string }> = [
      { label: "root", outer: new Set([1]), src: "outer;" },
      { label: "child", outer: { s: new Set([1]) }, src: "outer.s;" },
      { label: "depth-2", outer: { a: { s: new Set([1]) } }, src: "outer.a.s;" },
      { label: "depth-3", outer: { a: { b: { s: new Set([1]) } } }, src: "outer.a.b.s;" },
    ];
    for (const { outer, src } of cases) {
      const first = (await expectCode(src, "KST_INTERPRETED_FORM_UNSUPPORTED", {
        inputs: { outer },
      })) as {
        message?: string;
      };
      const second = (await expectCode(src, "KST_INTERPRETED_FORM_UNSUPPORTED", {
        inputs: { outer },
      })) as {
        message?: string;
      };
      expect(first.message).toMatch(/host Set/);
      expect(second.message).toBe(first.message);
      expect(Object.isFrozen(outer)).toBe(false);
    }
  });

  test("a finished child with a parent pointer is not certified when a later sibling refuses", async () => {
    // Ordinary back-edge, no defineProperty. Walk seals inner, then refuses
    // the Set. Mark-at-seal would certify inner; a later run via the child
    // would then mutate the live ancestor. The mark waits for walk success.
    const inner: { n: number; up?: object } = { n: 1 };
    const outer = { a: inner, b: new Set([1, 2, 3]) };
    inner.up = outer;

    const first = (await expectCode("1;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { outer },
    })) as {
      message?: string;
    };
    const second = (await expectCode("1;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { outer },
    })) as {
      message?: string;
    };
    expect(first.message).toMatch(/host Set/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(outer)).toBe(false);
    expect(Object.isFrozen(inner)).toBe(false);

    const viaChild = (await expectCode("a.up.n = 99; a.up.n;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { a: inner },
    })) as { message?: string };
    expect(viaChild.message).toBe(first.message);
    expect(inner.n).toBe(1);
    expect(outer.a.n).toBe(1);
  });

  test("an array's non-index own key is walked — the copy is frozen, the host is not", async () => {
    const hidden = { n: 1 };
    const arr = Object.assign([1, 2], { hidden });
    expect(await val("arr.hidden.n;", { inputs: { arr } })).toBe(1);
    await expectCode("arr.hidden.n = 2;", "KST_FROZEN_VALUE_MUTATED", { inputs: { arr } });
    expect(Object.isFrozen(arr)).toBe(false);
    expect(Object.isFrozen(hidden)).toBe(false);
    expect(hidden.n).toBe(1);
  });

  test("a host Set on an array's non-index own key is refused both runs", async () => {
    const hidden = new Set([1]);
    const arr = Object.assign([1, 2], { hidden });
    const first = (await expectCode("arr.hidden.size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { arr },
    })) as {
      message?: string;
    };
    const second = (await expectCode("arr.hidden.size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { arr },
    })) as {
      message?: string;
    };
    expect(first.message).toMatch(/host Set/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(arr)).toBe(false);
    expect(Object.isFrozen(hidden)).toBe(false);
    hidden.add(99);
    expect(hidden.has(99)).toBe(true);
  });

  test("a host Set at array key 2^32-1 is refused both runs", async () => {
    // 4294967295 is a canonical integer string but not an ES array index
    // (those stop at 2^32-2). It does not extend length, so for…of never
    // visits it; the extra pass must walk it or the certificate lies.
    const hidden = new Set([1]);
    const arr = Object.assign([1, 2], { 4294967295: hidden });
    const first = (await expectCode("arr[4294967295].size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { arr },
    })) as {
      message?: string;
    };
    const second = (await expectCode("arr[4294967295].size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { arr },
    })) as {
      message?: string;
    };
    expect(first.message).toMatch(/host Set/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(arr)).toBe(false);
    expect(Object.isFrozen(hidden)).toBe(false);
    hidden.add(99);
    expect(hidden.has(99)).toBe(true);
  });

  test("an enumerable own accessor on an input is a coded refusal — snapshot stays mutable", async () => {
    const obj: { _data: { n: number }; snapshot?: unknown } = { _data: { n: 1 } };
    Object.defineProperty(obj, "snapshot", {
      enumerable: true,
      get() {
        return { ...this._data };
      },
    });
    const e = (await expectCode(
      "const x = obj.snapshot; x.n = 99; x.n;",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        inputs: { obj },
      },
    )) as { message?: string };
    expect(e.message).toMatch(/own accessor 'snapshot'/);
    expect(Object.isFrozen(obj)).toBe(false);
    const snap = obj.snapshot as { n: number };
    snap.n = 99;
    expect(snap.n).toBe(99);
  });

  test("a host Date input is refused — setTime still writes the host object", async () => {
    const d = new Date(5);
    const e = (await expectCode("d;", "KST_INTERPRETED_FORM_UNSUPPORTED", { inputs: { d } })) as {
      message?: string;
    };
    expect(e.message).toMatch(/host Date/);
    expect(e.message).toMatch(/new Date\(ms\)/);
    expect(Object.isFrozen(d)).toBe(false);
    d.setTime(9999);
    expect(d.getTime()).toBe(9999);
  });

  test("a nested host Date is refused both runs; parent stays uncertified", async () => {
    const wrap = { inner: new Date(5) };
    const first = (await expectCode("wrap.inner;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { wrap },
    })) as {
      message?: string;
    };
    const second = (await expectCode("wrap.inner;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { wrap },
    })) as {
      message?: string;
    };
    expect(first.message).toMatch(/host Date/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(wrap)).toBe(false);
    wrap.inner.setTime(9);
    expect(wrap.inner.getTime()).toBe(9);
  });

  test("an ArrayBuffer input is refused; a view still writes", async () => {
    const buf = new ArrayBuffer(8);
    const e = (await expectCode("buf;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { buf },
    })) as { message?: string };
    expect(e.message).toMatch(/host ArrayBuffer/);
    expect(Object.isFrozen(buf)).toBe(false);
    new Uint8Array(buf)[0] = 3;
    expect(new Uint8Array(buf)[0]).toBe(3);
  });

  test("a non-enumerable own object on an input is readable and the copy is frozen (#883)", async () => {
    const hidden = { n: 1 };
    const rec: Record<string, unknown> = { vis: 1 };
    Object.defineProperty(rec, "hidden", { enumerable: false, value: hidden });
    expect(await val("rec.hidden.n;", { inputs: { rec } })).toBe(1);
    await expectCode("rec.hidden.n = 2;", "KST_FROZEN_VALUE_MUTATED", { inputs: { rec } });
    expect(Object.isFrozen(hidden)).toBe(false);
    expect(hidden.n).toBe(1);
  });

  test("a non-enumerable host Set on an array is refused both runs (#883)", async () => {
    const hidden = new Set([1]);
    const arr = [1, 2];
    Object.defineProperty(arr, "hidden", { enumerable: false, value: hidden });
    const first = (await expectCode("arr.hidden.size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { arr },
    })) as {
      message?: string;
    };
    const second = (await expectCode("arr.hidden.size;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { arr },
    })) as {
      message?: string;
    };
    expect(first.message).toMatch(/host Set/);
    expect(second.message).toBe(first.message);
    expect(Object.isFrozen(arr)).toBe(false);
    hidden.add(99);
    expect(hidden.has(99)).toBe(true);
  });

  test("a host Date with @@toStringTag Object is refused — a capability cannot mutate a certified input", async () => {
    const d = new Date(5);
    Object.defineProperty(d, Symbol.toStringTag, { value: "Object", configurable: true });
    expect(Object.prototype.toString.call(d)).toBe("[object Object]");
    let capSaw = 0;
    const e = (await expectCode("cap(d); d;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { d },
      capabilities: {
        cap: (x: Date) => {
          capSaw += 1;
          x.setTime(77);
          return x.getTime();
        },
      },
    })) as { message?: string };
    expect(e.message).toMatch(/host Date/);
    expect(capSaw).toBe(0);
    expect(Object.isFrozen(d)).toBe(false);
    d.setTime(9999);
    expect(d.getTime()).toBe(9999);
  });

  test("a capability returning a host Error refuses at own accessor stack", async () => {
    const e = (await expectCode("cap();", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      capabilities: { cap: () => new Error("boom") },
    })) as { message?: string };
    expect(e.message).toMatch(/own accessor 'stack'/);
    expect(e.message).toMatch(/Error\.stack/);
    expect(e.message).toMatch(/name, message/);
  });

  test("a Promise or WeakRef input is a coded refusal", async () => {
    const p = (await expectCode("p;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { p: Promise.resolve(1) },
    })) as {
      message?: string;
    };
    expect(p.message).toMatch(/host Promise/);
    const wr = (await expectCode("w;", "KST_INTERPRETED_FORM_UNSUPPORTED", {
      inputs: { w: new WeakRef({}) },
    })) as {
      message?: string;
    };
    expect(wr.message).toMatch(/host WeakRef/);
  });

  test("an object planted at array key 2^32-1 is readable and the copy is frozen", async () => {
    const child = { n: 1 };
    const arr = Object.assign([1, 2], { 4294967295: child });
    expect(await val("arr[4294967295].n;", { inputs: { arr } })).toBe(1);
    await expectCode("arr[4294967295].n = 2;", "KST_FROZEN_VALUE_MUTATED", { inputs: { arr } });
    expect(Object.isFrozen(arr)).toBe(false);
    expect(Object.isFrozen(child)).toBe(false);
    expect(child.n).toBe(1);
  });
});

describe("locals stay freely mutable (build your array in a loop)", () => {
  test("local object and array mutation", async () => {
    expect(
      await val(`
        const acc: number[] = [];
        for (const x of [1, 2, 3]) { acc.push(x * 2); }
        const o = { total: 0 };
        for (const x of acc) { o.total += x; }
        o.total;
      `),
    ).toBe(12);
  });
  test("locals derived from frozen inputs by copy are mutable", async () => {
    expect(
      await val("const copy = xs.slice(); copy.push(4); copy.length", {
        inputs: { xs: [1, 2, 3] },
      }),
    ).toBe(4);
  });
  test("let rebinding is not mutation — always allowed", async () => {
    expect(await val("let x = obj; x = { n: 2 }; x.n", { inputs: { obj: { n: 1 } } })).toBe(2);
  });
});

describe("freeze mechanics", () => {
  test("cyclic input structures freeze without diverging", async () => {
    const a: Record<string, unknown> = { name: "a" };
    a["self"] = a;
    expect(await val("a.self.name", { inputs: { a } })).toBe("a");
    await expectCode("a.self.name = 'b';", "KST_FROZEN_VALUE_MUTATED", { inputs: { a } });
  });
  test("two positional args that were the same host object compare === within one crossing", async () => {
    const shared = { k: 7 };
    const root = await nf("const f = (a: { k: number }, b: { k: number }) => a === b; f");
    const interp = new Interpreter();
    const { value } = interp.run(root, { budget: 1_000 });
    expect(callClosure(value, [shared, shared], { budget: 1_000 }).value).toBe(true);
  });

  test("run() named inputs intern as one crossing", async () => {
    // One run() is one crossing. Per-name rebuildIn walks used to
    // duplicate a shared host object, so authored a === b and s.has(o) were
    // false — a silent wrong answer. The pin is identity, then mutation of
    // the interned copy (KST_FROZEN_VALUE_MUTATED) so a passthrough cannot fake it.
    const shared = { k: 7 };
    expect(await val("a === b", { inputs: { a: shared, b: shared } })).toBe(true);
    await expectCode("a.k = 0;", "KST_FROZEN_VALUE_MUTATED", { inputs: { a: shared, b: shared } });

    const o = { n: 1 };
    const s = mintAuthoredSet([o]);
    expect(await val("s.has(o)", { inputs: { s, o } })).toBe(true);
    await expectCode(
      "let found = null; for (const x of s) { found = x; } found.n = 2;",
      "KST_FROZEN_VALUE_MUTATED",
      { inputs: { s, o } },
    );
  });
});

function missingIndexProxy(secret: { n: number }, onTrap: () => void): unknown[] {
  return new Proxy([1, 2, 3], {
    get(target, prop, receiver) {
      if (prop === "99") {
        onTrap();
        return secret;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function lengthTrapProxy(onTrap: () => void): unknown[] {
  return new Proxy([1, 2, 3], {
    get(target, prop, receiver) {
      if (prop === "length") {
        onTrap();
        return 999;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function admissionConjunctionProxy(hostSet: Set<number>): object {
  return new Proxy(hostSet, {
    has(target, key) {
      if (key === Symbol.toStringTag) return false;
      return Reflect.has(target, key);
    },
    get(target, key, receiver) {
      if (key === Symbol.toStringTag) return "Object";
      return Reflect.get(target, key, receiver);
    },
  });
}

describe("rebuildIn closes #892 / #879(b) / #889 on every inbound spelling", () => {
  test("#892 run() input: missing index is our copy, not the trap", async () => {
    const secret = { n: 1 };
    let traps = 0;
    const xs = missingIndexProxy(secret, () => {
      traps += 1;
    });
    expect(await val("xs[99]", { inputs: { xs } })).toBeUndefined();
    expect(traps).toBe(0);
    expect(secret.n).toBe(1);
    await expectCode("xs[0] = 9;", "KST_FROZEN_VALUE_MUTATED", { inputs: { xs } });
  });

  test("#879(b) run() input: authored .length reads our copy", async () => {
    let traps = 0;
    const xs = lengthTrapProxy(() => {
      traps += 1;
    });
    expect(await val("xs.length", { inputs: { xs } })).toBe(3);
    expect(traps).toBe(0);
  });

  test("#889 run() input: spoofed tag does not survive the rebuild", async () => {
    const hostSet = new Set([1, 2]);
    const s = admissionConjunctionProxy(hostSet);
    // A copy holds own data only, so a source whose prototype defines an accessor
    // (`Set.prototype.size`) refuses at the crossing.
    for (const read of ["s.add", "s.size"]) {
      const refused = (await expectCode(read, "KST_CLASS_INSTANCE_AT_STRICT_CROSSING", {
        inputs: { s },
      })) as Error;
      expect(refused.message).toMatch(/prototype accessor 'size' of class 'Set'/);
    }
    hostSet.add(99);
    expect(hostSet.has(99)).toBe(true);
  });

  test("#892 callClosure args: missing index is our copy, not the trap", async () => {
    const secret = { n: 1 };
    let traps = 0;
    const xs = missingIndexProxy(secret, () => {
      traps += 1;
    });
    const root = await nf("const f = (a: number[]) => a[99]; f");
    const interp = new Interpreter();
    const { value } = interp.run(root, { budget: 1_000 });
    expect(callClosure(value, [xs], { budget: 1_000 }).value).toBeUndefined();
    expect(traps).toBe(0);
    expect(secret.n).toBe(1);
  });

  test("#879(b) callClosure args: authored .length reads our copy", async () => {
    let traps = 0;
    const xs = lengthTrapProxy(() => {
      traps += 1;
    });
    const root = await nf("const f = (a: number[]) => a.length; f");
    const interp = new Interpreter();
    const { value } = interp.run(root, { budget: 1_000 });
    expect(callClosure(value, [xs], { budget: 1_000 }).value).toBe(3);
    expect(traps).toBe(0);
  });

  test("#892 host-call result: missing index is our copy, not the trap", async () => {
    const secret = { n: 1 };
    let traps = 0;
    const xs = missingIndexProxy(secret, () => {
      traps += 1;
    });
    expect(
      await val("give()[99]", {
        capabilities: { give: () => xs },
      }),
    ).toBeUndefined();
    expect(traps).toBe(0);
    expect(secret.n).toBe(1);
    await expectCode("const a = give(); a[0] = 9;", "KST_FROZEN_VALUE_MUTATED", {
      capabilities: { give: () => xs },
    });
  });

  test("#892 host function on the data path: give() result is rebuilt", async () => {
    const secret = { n: 1 };
    let traps = 0;
    const xs = missingIndexProxy(secret, () => {
      traps += 1;
    });
    expect(await val("give()[99]", { inputs: { give: () => xs } })).toBeUndefined();
    expect(traps).toBe(0);
    expect(secret.n).toBe(1);
    await expectCode("const a = give(); a[0] = 9;", "KST_FROZEN_VALUE_MUTATED", {
      inputs: { give: () => xs },
    });
  });

  test("capability binding stays on crossIn — host object is sealed in place, get trap still fires", async () => {
    let gets = 0;
    const target = {
      read: () => ({ id: 1 }),
    };
    const membrane = new Proxy(target, {
      get(t, key, receiver) {
        gets += 1;
        return Reflect.get(t, key, receiver);
      },
    });
    expect(await val("db.read().id", { capabilities: { db: membrane } })).toBe(1);
    expect(gets).toBeGreaterThan(0);
    expect(Object.isFrozen(membrane)).toBe(true);
    expect(Object.getPrototypeOf(target)).toBe(Object.prototype);
  });

  test("#892 Object.fromEntries of a planted @@iterator does not hand back the live proxy", async () => {
    const secret = { n: 1 };
    let traps = 0;
    let nexts = 0;
    const proxy = missingIndexProxy(secret, () => {
      traps += 1;
    });
    const it = {
      [Symbol.iterator]: function* () {
        nexts += 1;
        yield ["xs", proxy] as const;
      },
    };
    // Non-array iterable: refuse without invoking the host generator.
    const e = (await expectCode(
      "Object.fromEntries(it).xs[99];",
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      {
        inputs: { it },
      },
    )) as { message?: string };
    expect(e.message).toMatch(/not iterable/);
    expect(traps).toBe(0);
    expect(nexts).toBe(0);
  });

  test("#892 Object.fromEntries of an array with planted @@iterator uses the index walk", async () => {
    const secret = { n: 1 };
    let traps = 0;
    let nexts = 0;
    const proxy = missingIndexProxy(secret, () => {
      traps += 1;
    });
    const pairs: unknown[] = [["keep", 1]];
    Object.defineProperty(pairs, Symbol.iterator, {
      value: function* () {
        nexts += 1;
        yield ["xs", proxy];
      },
      enumerable: false,
      writable: true,
      configurable: true,
    });
    expect(await val("Object.fromEntries(pairs).xs", { inputs: { pairs } })).toBeUndefined();
    expect(await val("Object.fromEntries(pairs).keep", { inputs: { pairs } })).toBe(1);
    expect(traps).toBe(0);
    expect(nexts).toBe(0);
    // Materializer local stays mutable — do not "fix" by rebuilding the result.
    expect(await val('const o = Object.fromEntries([["a", 1]]); o.b = 2; o.b;')).toBe(2);
  });

  test("#892 Object.fromEntries of plain array pairs containing a Proxy is rebuilt at crossing", async () => {
    const secret = { n: 1 };
    let traps = 0;
    const proxy = missingIndexProxy(secret, () => {
      traps += 1;
    });
    expect(
      await val("Object.fromEntries(pairs).xs[99]", {
        inputs: { pairs: [["xs", proxy]] },
      }),
    ).toBeUndefined();
    expect(traps).toBe(0);
  });

  test("#892 new Set of an array with planted @@iterator does not hand back the live proxy", async () => {
    const secret = { n: 1 };
    let traps = 0;
    let nexts = 0;
    const proxy = missingIndexProxy(secret, () => {
      traps += 1;
    });
    const live = { n: 1 };
    const xs: unknown[] = [live];
    Object.defineProperty(xs, Symbol.iterator, {
      value: function* () {
        nexts += 1;
        yield proxy;
      },
      enumerable: false,
      writable: true,
      configurable: true,
    });
    const first = await val(
      "let found = null; const s = new Set(xs); for (const x of s) { found = x; } found;",
      { inputs: { xs } },
    );
    expect(first).not.toBe(proxy);
    expect(first).not.toBe(live);
    expect((first as { n: number }).n).toBe(1);
    expect(traps).toBe(0);
    expect(nexts).toBe(0);
    // Index-walked element is our frozen copy. Spread-the-iterator would store
    // the live Proxy and this write would land.
    await expectCode(
      "let found = null; const s = new Set(xs); for (const x of s) { found = x; } found.n = 9;",
      "KST_FROZEN_VALUE_MUTATED",
      { inputs: { xs } },
    );
    expect(live.n).toBe(1);
  });

  test("planted own @@iterator is not invoked by for-of, spread, JSON.stringify, or Object.assign", async () => {
    let it = 0;
    const plant = (base: unknown[]): unknown[] => {
      Object.defineProperty(base, Symbol.iterator, {
        value: function* () {
          it += 1;
          yield "leaked";
        },
        enumerable: false,
        writable: true,
        configurable: true,
      });
      return base;
    };
    const xs = plant([1, 2, 3, 4, 5, 6, 7]);
    expect(await val("let n = 0; for (const x of xs) n += 1; n;", { inputs: { xs } })).toBe(7);
    expect(it).toBe(0);
    expect(await val("const ys = [...xs]; ys.length;", { inputs: { xs } })).toBe(7);
    expect(it).toBe(0);
    expect(await val("JSON.stringify(xs);", { inputs: { xs } })).toBe("[1,2,3,4,5,6,7]");
    expect(it).toBe(0);
    expect(await val("Object.keys(Object.assign({}, xs)).length;", { inputs: { xs } })).toBe(7);
    expect(it).toBe(0);
  });

  test("rebuildIn of a host array preserves holes", async () => {
    // t262 reverse-preserves-holes now runs on a local (host give() is
    // rebuilt+frozen). This is the host-array pin: length and HasProperty
    // survive the descriptor walk.
    // oxlint-disable-next-line eslint/no-sparse-arrays -- the hole is the case under test
    const xs = [1, , 3];
    expect(
      await val("[xs.length, Object.hasOwn(xs, '1'), xs[0], xs[2]]", { inputs: { xs } }),
    ).toEqual([3, false, 1, 3]);
  });

  test("HostHandle and authored Set keep identity across a crossing", async () => {
    const handle = mintHostHandle({ brand: "scoped-dom", epoch: 1, key: "el-1" });
    const echoed = await val("echo(handle)", {
      capabilities: { handle, echo: (v: unknown) => v },
    });
    expect(isHostHandle(echoed)).toBe(true);
    expect(echoed).toBe(handle);

    const s = await val("new Set([1, 2]);");
    expect(isAuthoredSetInstance(s)).toBe(true);
    expect(await val("s.has(1);", { inputs: { s } })).toBe(true);
    expect(isAuthoredSetInstance(s)).toBe(true);
  });
});
