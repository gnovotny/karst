// Statement-level `await` in the relaxed profile: the
// resumable statement layer, continuations as fresh entries, Promise identity
// and retirement. Ordinary instantiation keeps refusing async and await.

import { describe, expect, test } from "vitest";

import { isInterpError } from "../../src/evaluator/index";
import { caught, frameFixture, relaxedHarness } from "./relaxed-harness";

/** A Promise settled from the test, and a record of every settlement order. */
function deferred<T = unknown>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function rejection(promise: unknown): Promise<unknown> {
  try {
    await (promise as Promise<unknown>);
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/** Lets every queued continuation run. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("statement-level await", () => {
  test("each admitted position suspends and resumes with the settled value", async () => {
    const harness = await relaxedHarness(
      `
        export async function forms(p: Promise<number>, q: Promise<{ a: number; b: number[] }>) {
          const x = await p;
          let y = 0;
          y = await p;
          await p;
          const { a, b: [first] } = await q;
          const cast = (await p) as number;
          return await Promise.resolve(x + y + a + first + cast);
        }
        export const arrow = async (p: Promise<number>) => await p;
      `,
      {},
    );
    const forms = harness.invoke("forms", Promise.resolve(1), Promise.resolve({ a: 10, b: [100] }));
    expect(forms).toBeInstanceOf(Promise);
    expect(await forms).toBe(113);
    expect(await (harness.invoke("arrow", Promise.resolve(7)) as Promise<number>)).toBe(7);
    // Values that are not thenables fulfill as they are.
    expect(await (harness.invoke("arrow", 5) as Promise<number>)).toBe(5);
  });

  test("the first segment runs synchronously; each continuation is a fresh entry", async () => {
    const log: string[] = [];
    const gate = deferred<number>();
    const harness = await relaxedHarness(
      `
        import { note } from "app";
        export async function run(p: Promise<number>) {
          note("before");
          const value = await p;
          note("after:" + value);
          return value * 2;
        }
      `,
      { note: (entry: string) => log.push(entry) },
    );
    const before = harness.entries.count;
    const first = frameFixture();
    const result = harness.instance.invoke("run", [gate.promise], first).value as Promise<number>;
    expect(log).toEqual(["before"]);
    const firstFuel = first.meter.used;
    expect(firstFuel).toBeGreaterThan(0);
    gate.resolve(21);
    expect(await result).toBe(42);
    expect(log).toEqual(["before", "after:21"]);
    // The continuation entered through the profile's `enter` with its own frame and meter.
    expect(harness.entries.count).toBe(before + 1);
    const continuation = harness.frames.at(-1)!;
    expect(continuation).not.toBe(first);
    expect(continuation.meter.used).toBeGreaterThan(0);
    expect(first.meter.used).toBe(firstFuel);
  });

  test("a continuation's enter receives the frame its suspended segment ran on", async () => {
    const harness = await relaxedHarness(
      `
        export async function run(p: Promise<number>, q: Promise<number>) {
          let total = await p;
          try {
            await q;
          } catch (error) {
            total = total + 1;
          }
          return total;
        }
      `,
      {},
    );
    const first = frameFixture();
    const p = deferred<number>();
    const q = deferred<number>();
    const result = harness.instance.invoke("run", [p.promise, q.promise], first)
      .value as Promise<number>;
    p.resolve(1);
    await flush();
    // Fulfilment: the first continuation receives the invocation's own frame.
    expect(harness.resumeFrames).toEqual([first]);
    q.reject(new Error("refused"));
    expect(await result).toBe(2);
    // Rejection: the second continuation receives the frame the first continuation ran on.
    expect(harness.resumeFrames).toHaveLength(2);
    expect(harness.resumeFrames[1]).toBe(harness.frames[0]);
  });

  test("fuel is charged per segment and is deterministic", async () => {
    const source = `
      export async function stepped(values: Promise<number>[]) {
        let total = 0;
        for (const value of values) {
          const settled = await value;
          total = total + settled;
        }
        return total;
      }
    `;
    const measure = async (delays: readonly number[]) => {
      const harness = await relaxedHarness(source, {});
      const first = frameFixture();
      const values = delays.map(
        (ms, index) => new Promise<number>((resolve) => setTimeout(() => resolve(index + 1), ms)),
      );
      const total = await (harness.instance.invoke("stepped", [values], first)
        .value as Promise<number>);
      return {
        total,
        fuel: [first.meter.used, ...harness.frames.map((frame) => frame.meter.used)],
      };
    };
    const fast = await measure([0, 0, 0]);
    const slow = await measure([20, 5, 10]);
    expect(fast.total).toBe(6);
    expect(slow).toEqual(fast);
    // One first segment and three continuations, each charged to its own meter.
    expect(fast.fuel).toHaveLength(4);
    expect(fast.fuel.every((used) => used > 0)).toBe(true);
  });

  test("loops, switch and try/catch/finally resume across suspensions", async () => {
    const harness = await relaxedHarness(
      `
        export async function loops(p: Promise<number>) {
          const out: number[] = [];
          for (let i = 0; i < 3; i++) {
            const v = await p;
            if (i === 1) continue;
            out.push(v + i);
          }
          let n = 0;
          while (true) {
            n = await Promise.resolve(n + 1);
            if (n >= 2) break;
          }
          out.push(n);
          for (const key of ["a", "b"]) {
            switch (key) {
              case "a":
                const got = await Promise.resolve(key.toUpperCase());
                out.push(got.length * 10);
                break;
              default:
                await p;
                out.push(99);
            }
          }
          return out;
        }
        export async function guarded(p: Promise<number>) {
          const trace: string[] = [];
          try {
            trace.push("try");
            await p;
            trace.push("unreached");
          } catch (error) {
            trace.push("catch:" + (error as Error).message);
            await Promise.resolve(0);
            trace.push("after-await-in-catch");
          } finally {
            await Promise.resolve(0);
            trace.push("finally");
          }
          return trace;
        }
        export async function rethrows(p: Promise<number>) {
          try {
            return await p;
          } finally {
            await Promise.resolve(0);
          }
        }
        export async function same(p: Promise<number>, expected: unknown) {
          try {
            await p;
            return "none";
          } catch (error) {
            return error === expected;
          }
        }
      `,
      {},
    );
    expect(await (harness.invoke("loops", Promise.resolve(5)) as Promise<number[]>)).toEqual([
      5, 7, 2, 10, 99,
    ]);
    expect(
      await (harness.invoke("guarded", Promise.reject(new Error("no"))) as Promise<string[]>),
    ).toEqual(["try", "catch:no", "after-await-in-catch", "finally"]);
    // A rejection is caught by identity, and an uncaught one rejects with the same object.
    const marker = Object.assign(new Error("marker"), { tag: 1 });
    expect(await (harness.invoke("same", Promise.reject(marker), marker) as Promise<unknown>)).toBe(
      true,
    );
    expect(await rejection(harness.invoke("rethrows", Promise.reject(marker)))).toBe(marker);
  });

  test("an async function returns a Promise whether or not it awaits; throws reject by identity", async () => {
    const marker = new Error("default");
    const harness = await relaxedHarness(
      `
        import { boom, isTypeError } from "app";
        export async function plain() { return 3; }
        export async function fails(error: unknown) { throw error; }
        export async function defaults(value = boom()) { return value; }
        async function inner(fail: boolean) {
          await Promise.resolve(0);
          if (fail) throw new Error("inner");
          return "inner";
        }
        export async function outer(fail: boolean) {
          try {
            const value = await inner(fail);
            return value;
          } catch (error) {
            return [(error as Error).message, isTypeError(error)];
          }
        }
        export function direct() { const p = plain(); return typeof p.then; }
      `,
      {
        isTypeError: (error: unknown) => error instanceof Error && !(error instanceof TypeError),
        boom: () => {
          throw marker;
        },
      },
    );
    const plain = harness.invoke("plain");
    expect(plain).toBeInstanceOf(Promise);
    expect(await plain).toBe(3);
    const thrown = { authored: true };
    // No synchronous throw: the call returns a rejected Promise.
    const failing = harness.invoke("fails", thrown);
    expect(await rejection(failing)).toBe(thrown);
    // A parameter default that throws rejects too.
    expect(await rejection(harness.invoke("defaults"))).toBe(marker);
    expect(await (harness.invoke("defaults", 4) as Promise<unknown>)).toBe(4);
    expect(await (harness.invoke("outer", false) as Promise<unknown>)).toBe("inner");
    expect(await (harness.invoke("outer", true) as Promise<unknown>)).toEqual(["inner", true]);
    // An interpreted caller receives the native Promise.
    expect(harness.invoke("direct")).toBe("function");
  });

  test("a host abort in a continuation is uncatchable and rejects coded; thenables are adopted", async () => {
    const harness = await relaxedHarness(
      `
        export async function spin(p: Promise<number>) {
          try {
            await p;
            while (true) {}
          } catch (error) {
            return "caught";
          }
        }
        export async function thenable() {
          const value = { then: (resolve: (value: number) => void) => resolve(1) };
          return await value;
        }
      `,
      {},
    );
    const fuel = await rejection(harness.invoke("spin", Promise.resolve(1)));
    expect(isInterpError(fuel) && fuel.code).toBe("KST_FUEL_EXHAUSTED");
    // An interpreted thenable is adopted by calling its `then`, as natively.
    expect(await (harness.invoke("thenable") as Promise<unknown>)).toBe(1);
  });

  test("a continuation of a retired instance refuses without running", async () => {
    const log: string[] = [];
    const gate = deferred<number>();
    const harness = await relaxedHarness(
      `
        import { note } from "app";
        export async function run(p: Promise<number>) {
          note("before");
          try {
            await p;
          } finally {
            note("finally");
          }
          note("after");
        }
      `,
      { note: (entry: string) => log.push(entry) },
    );
    const pending = harness.invoke("run", gate.promise);
    harness.instance.dispose();
    gate.resolve(1);
    const refused = await rejection(pending);
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect((refused as Error).message).toMatch(/retired/);
    await flush();
    expect(log).toEqual(["before"]);
  });

  test("nested call arguments capture the callee and receiver once before suspension", async () => {
    const log: string[] = [];
    const gate = deferred<number>();
    const receiver = {
      label: "first",
      get apply() {
        log.push("get:apply");
        return function (this: { label: string }, ...args: unknown[]) {
          log.push("call:" + this.label);
          return args;
        };
      },
    };
    const harness = await relaxedHarness(
      `
      import { receiver, note } from "app";
      export async function run(p: Promise<number>) {
        return receiver.apply(note("before"), await p, note("after"));
      }
    `,
      {
        receiver,
        note: (x: string) => {
          log.push(x);
          return x;
        },
      },
    );
    const pending = harness.invoke("run", gate.promise);
    expect(log).toEqual(["get:apply", "before"]);
    Object.defineProperty(receiver, "apply", {
      value: () => {
        throw new Error("reread callee");
      },
    });
    receiver.label = "current";
    gate.resolve(7);
    expect(await pending).toEqual(["before", 7, "after"]);
    expect(log).toEqual(["get:apply", "before", "after", "call:current"]);
  });

  test("live imported values and callees are captured before a later argument suspends", async () => {
    const values = { left: 10, apply: (value: number) => "old:" + value };
    const gate = deferred<number>();
    const harness = await relaxedHarness(
      `
      import { left, apply } from "app";
      export async function sum(p: Promise<number>) { return left + await p; }
      export async function call(p: Promise<number>) { return apply(await p); }
      export async function branch(p: Promise<number>) { return left || await p; }
    `,
      values,
    );
    const sum = harness.invoke("sum", gate.promise);
    const call = harness.invoke("call", gate.promise);
    const branch = harness.invoke("branch", gate.promise);
    values.left = 100;
    values.apply = (value) => "new:" + value;
    gate.resolve(2);
    expect(await sum).toBe(12);
    expect(await call).toBe("old:2");
    expect(await branch).toBe(10);
  });

  test("awaited receivers and computed member keys preserve method this", async () => {
    const harness = await relaxedHarness(
      `
      export async function run(object: Promise<any>, key: Promise<string>, value: Promise<number>) {
        return (await object)[await key](await value);
      }
    `,
      {},
    );
    const object = {
      n: 4,
      add(this: { n: number }, value: number) {
        return this.n + value;
      },
    };
    expect(
      await harness.invoke(
        "run",
        Promise.resolve(object),
        Promise.resolve("add"),
        Promise.resolve(3),
      ),
    ).toBe(7);
  });

  test("containers, spread, conversion and short circuits keep native evaluation order", async () => {
    const source = `
      export async function run(note: any, object: any, spread: any) {
        const rows = [note("first"), ...await spread, false && await note("skipped"),
          true || await note("also-skipped"), note(0) ?? await note("nullish-skipped")];
        const row = { ...object, [await note("key")]: await note("value"),
          text: \`head:\${await note("span")}:tail\`,
          branch: await note(true) ? await note("yes") : await note("no") };
        return JSON.stringify([rows, row, !(await note(false)), 1 + await note(2)]);
      }
    `;
    const interpreted = await relaxedHarness(source, {});
    const native = async (
      note: (value: unknown) => unknown,
      object: object,
      spread: Promise<number[]>,
    ) => {
      const rows = [
        note("first"),
        ...(await spread),
        // oxlint-disable-next-line eslint/no-constant-binary-expression -- native reference for the interpreted short-circuit
        false && (await note("skipped")),
        // oxlint-disable-next-line eslint/no-constant-binary-expression -- native reference for the interpreted short-circuit
        true || (await note("also-skipped")),
        note(0) ?? (await note("nullish-skipped")),
      ];
      const row = {
        ...object,
        [(await note("key")) as string]: await note("value"),
        // oxlint-disable-next-line typescript/restrict-template-expressions -- native reference mirrors the interpreted template's coercion
        text: `head:${await note("span")}:tail`,
        branch: (await note(true)) ? await note("yes") : await note("no"),
      };
      return JSON.stringify([rows, row, !(await note(false)), 1 + ((await note(2)) as number)]);
    };
    const run = async (
      invoke: (
        note: (value: unknown) => unknown,
        object: object,
        spread: Promise<number[]>,
      ) => unknown,
    ) => {
      const log: unknown[] = [];
      const note = (value: unknown) => {
        log.push(value);
        return value;
      };
      const object = {
        get copied() {
          log.push("get:copied");
          return 8;
        },
      };
      return { value: await invoke(note, object, Promise.resolve([2, 3])), log };
    };
    expect(await run((...args) => interpreted.invoke("run", ...args))).toEqual(await run(native));
  });

  test("loop conditions, updates, throw operands and compound identifier assignment resume", async () => {
    const harness = await relaxedHarness(
      `
      export async function run() {
        let sum = 0;
        for (let i = await Promise.resolve(0); i < await Promise.resolve(3); i = await Promise.resolve(i + 1)) {
          if (await Promise.resolve(i === 1)) continue;
          sum += await Promise.resolve(i);
        }
        for (const n of await Promise.resolve([3, 4])) sum += await Promise.resolve(n);
        while (await Promise.resolve(sum < 10)) sum += await Promise.resolve(1);
        try { throw await Promise.resolve("done"); }
        catch (error) { return [sum, error]; }
      }
    `,
      {},
    );
    expect(await harness.invoke("run")).toEqual([10, "done"]);
  });

  test("nested rejection suppresses later arguments; ordinary Promise arguments retain identity", async () => {
    const log: unknown[] = [];
    const marker = new Error("nested rejection");
    const harness = await relaxedHarness(
      `
      import { note, receive } from "app";
      export async function run(p: Promise<number>, expected: unknown) {
        try { return receive(note("before"), await p, note("after")); }
        catch (error) { return error === expected; }
      }
      export async function promises(p: Promise<number>, q: Promise<number>) {
        return receive(p, await q);
      }
    `,
      {
        note: (x: unknown) => {
          log.push(x);
          return x;
        },
        receive: (...args: unknown[]) => args,
      },
    );
    expect(await harness.invoke("run", Promise.reject(marker), marker)).toBe(true);
    expect(log).toEqual(["before"]);
    const p = new Promise(() => {});
    expect(await harness.invoke("promises", p, Promise.resolve(2))).toEqual([p, 2]);
  });

  test("retirement while a call argument is pending suppresses the remaining expression", async () => {
    const log: unknown[] = [];
    const gate = deferred<number>();
    const harness = await relaxedHarness(
      `
      import { note } from "app";
      export async function run(p: Promise<number>) { return note(await p, note("after")); }
    `,
      {
        note: (...args: unknown[]) => {
          log.push(args);
          return args;
        },
      },
    );
    const pending = harness.invoke("run", gate.promise);
    harness.instance.dispose();
    gate.resolve(1);
    const refused = await rejection(pending);
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect(log).toEqual([]);
  });

  test("creating a nested async closure does not execute or await its body", async () => {
    const harness = await relaxedHarness(
      `
      export async function run(p: Promise<number>) {
        const values = [async () => 1 + await p, await Promise.resolve(3)];
        return [await values[0](), values[1]];
      }
    `,
      {},
    );
    expect(await harness.invoke("run", Promise.resolve(4))).toEqual([5, 3]);
  });

  test("new arguments, optional chains and member assignment keep native order and receivers", async () => {
    // One body runs interpreted and as a native strict async function.
    const counter = `
      class Counter {
        constructor(n, m) { note("construct"); this.n = n + m; }
        add(x) { return this.n + x; }
      }
    `;
    const body = `
      const out = [];
      const own = new Counter(note(1), await p);
      out.push(own.n, new Date(await p).getTime(), new Host(note("h"), await note(2), note(3)).sum);
      out.push(own?.add(await p), host?.["add"](await p), ((await note(own))?.add)(10));
      out.push(note(null)?.add(await note("skipped")), note(undefined)?.[await note("skipped")]);
      out.push(own?.missing?.(await note("skipped")), (await note(host)).inner?.deep.add?.(await p));
      const base = () => note(own);
      const key = () => note("slot");
      base()[key()] = await note("value");
      own.n += await p;
      own.n *= await p;
      host.total = await note(9);
      out.push(own.slot, own.n, host.total);
      for (const [label, write] of [
        ["null", async () => { const n = null; n.x = await note("null-value"); }],
        ["null-compound", async () => { const n = null; n.x += await note("compound-value"); }],
        ["string", async () => { const s = "s"; s.x = await note("string-value"); }],
      ]) {
        try { await write(); out.push(label + ":none"); }
        catch (error) { out.push(label + ":" + (error instanceof TypeError) + ":" + error.message); }
      }
      return out;
    `;
    const log: unknown[] = [];
    const note = (value: unknown) => {
      log.push(value);
      return value;
    };
    class Host {
      sum: number;
      constructor(...values: unknown[]) {
        log.push("host-construct");
        this.sum = values.length;
      }
    }
    const host: Record<string, unknown> = {
      base: 5,
      add(this: { base: number }, x: number) {
        return this.base + x;
      },
      inner: {
        deep: {
          base: 7,
          add(this: { base: number }, x: number) {
            return this.base + x;
          },
        },
      },
    };
    const interpreted = await relaxedHarness(
      `
      import { note, Host, host } from "app";
      ${counter}
      export async function run(p) { ${body} }
    `,
      { note, Host, host },
    );
    // oxlint-disable-next-line typescript/no-implied-eval -- the native reference runs the same body text
    const native = new (Object.getPrototypeOf(async () => {}).constructor as FunctionConstructor)(
      "p",
      "note",
      "Host",
      "host",
      `"use strict";${counter}${body}`,
    ) as (...args: unknown[]) => Promise<unknown>;
    const run = async (invoke: () => unknown) => {
      log.length = 0;
      delete host.total;
      return { value: await invoke(), log: [...log] };
    };
    const expected = await run(() => native(Promise.resolve(2), note, Host, host));
    expect(await run(() => interpreted.invoke("run", Promise.resolve(2)))).toEqual(expected);
    expect(expected.log).not.toContain("skipped");
    expect(expected.log).toContain("null-value");
    expect(expected.log).not.toContain("compound-value");
  });

  test("a compound write to a live accessor or proxy reads once before the await and sets after", async () => {
    const log: string[] = [];
    let stored = 10;
    const accessor = {
      get n() {
        log.push("get");
        return stored;
      },
      set n(value: number) {
        log.push("set:" + value);
        stored = value;
      },
    };
    const proxy = new Proxy<Record<string, number>>(
      { n: 10 },
      {
        get(target, key: string) {
          log.push("get:" + key);
          return target[key];
        },
        set(target, key: string, value: number) {
          log.push("set:" + key + "=" + value);
          target[key] = value;
          return true;
        },
      },
    );
    const harness = await relaxedHarness(
      `
      export async function run(box: any, p: Promise<number>) {
        box.n += await p;
        return box.n;
      }
    `,
      {},
    );
    for (const [box, expected] of [
      [accessor, ["get", "set:15", "get"]],
      [proxy, ["get:n", "set:n=15", "get:n"]],
    ] as const) {
      log.length = 0;
      const gate = deferred<number>();
      const result = harness.invoke("run", box, gate.promise) as Promise<number>;
      // Read once in the first segment; the set waits for the awaited value.
      expect(log).toEqual(expected.slice(0, 1));
      gate.resolve(5);
      expect(await result).toBe(15);
      expect(log).toEqual(expected);
    }
  });

  test("a continuation of a new, optional call or member write is charged to its own entry", async () => {
    const gate = deferred<number>();
    const harness = await relaxedHarness(
      `
      export async function run(p: Promise<number>, box: any) {
        box.value = await p;
        box.items = new Array(await p);
        return box?.items.fill(await p).length;
      }
    `,
      {},
    );
    const first = frameFixture();
    const box: Record<string, unknown> = {};
    const result = harness.instance.invoke("run", [gate.promise, box], first)
      .value as Promise<number>;
    const firstFuel = first.meter.used;
    gate.resolve(2);
    expect(await result).toBe(2);
    expect(box).toEqual({ value: 2, items: [2, 2] });
    expect(first.meter.used).toBe(firstFuel);
    expect(harness.frames.slice(-3).every((frame) => frame.meter.used > 0)).toBe(true);
  });

  test("synchronous-only await positions still refuse defensively", async () => {
    // Qualification refuses these first; the harness reaches the evaluator directly.
    const harness = await relaxedHarness(
      `
      export async function update(box: any, p: Promise<string>) { box[await p]++; }
      export async function target(box: any, p: Promise<string>) { box[await p] = 1; }
    `,
      {},
    );
    for (const [entry, message] of [
      ["update", /await is not evaluated inside Update/],
      ["target", /await is not evaluated inside an assignment target/],
    ] as const) {
      const refused = caught(() => harness.invoke(entry, { a: 1 }, Promise.resolve("a")));
      expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
      expect((refused as Error).message).toMatch(message);
    }
  });
});

describe("ordinary instantiation keeps refusing async and await", () => {
  test("async functions and await stay refused with unchanged codes", async () => {
    for (const source of [
      "export async function f(p: Promise<number>) { return await p; }",
      "export function f() { const g = async () => 1; return g; }",
    ]) {
      const refused = await relaxedHarness(source, {}, { relaxed: false }).then(
        (h) => caught(() => h.invoke("f")),
        (error: unknown) => error,
      );
      expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
      expect((refused as Error).message).toMatch(
        /async and generator forms run only on an admitted compiled module/,
      );
    }
  });
});
