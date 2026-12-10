// `for await` in the relaxed profile: GetIterator(async) with the sync fallback, awaited `next` and
// `return`, native rejection precedence, and no iterator code after a host abort or a refused
// continuation. Each case that has a native counterpart compares against the same function run by
// the host engine.

import { describe, expect, test } from "vitest";

import { isInterpError } from "../../src/evaluator/index";
import { frameFixture, relaxedHarness } from "./relaxed-harness";

async function rejection(promise: unknown): Promise<unknown> {
  try {
    await (promise as Promise<unknown>);
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A host async iterator over `values` that logs each protocol call; `onReturn` decides `return`. */
function recorded(
  values: readonly unknown[],
  log: string[],
  onReturn: () => unknown = () => Promise.resolve({ done: true }),
): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        next() {
          log.push("next");
          const done = index >= values.length;
          const value = values[index];
          index += 1;
          return Promise.resolve(done ? { done: true, value: undefined } : { done: false, value });
        },
        return() {
          log.push("return");
          return onReturn() as Promise<IteratorResult<unknown>>;
        },
      };
    },
  };
}

const LOOPS = `
  export async function collect(items: any) {
    const out: unknown[] = [];
    for await (const item of items) out.push(item);
    return out;
  }
  export async function pairs(items: any) {
    const out: unknown[] = [];
    for await (const [key, { n }] of items) {
      if (key === "skip") continue;
      out.push(key + n);
    }
    return out;
  }
  export async function literal(a: Promise<number>, b: number) {
    const out: number[] = [];
    for await (const value of [a, b, Promise.resolve(3)]) out.push(value);
    for await (const char of "hi") out.push(char.length);
    return out;
  }
  export async function closures(items: any) {
    const reads: (() => number)[] = [];
    for await (let value of items) {
      value = value * 10;
      reads.push(() => value);
    }
    return reads.map((read) => read());
  }
  export async function stop(items: any, log: string[], mode: string) {
    for await (const item of items) {
      log.push("body:" + item);
      if (mode === "break") break;
      if (mode === "return") return "returned";
      if (mode === "throw") throw new Error("body");
    }
    log.push("after");
    return "done";
  }
  export async function guarded(items: any, mode: string) {
    try {
      return await stop(items, [], mode);
    } catch (error) {
      return "caught:" + (error as Error).message;
    }
  }
  export async function bad(items: any) {
    try {
      for await (const item of items) return item;
      return "none";
    } catch (error) {
      return (error as Error).name + ":" + (error as Error).message;
    }
  }
`;

describe("for await", () => {
  test("runs over a host stream, a host async iterable, live sync iterables and authored arrays", async () => {
    const harness = await relaxedHarness(LOOPS, {});
    const collect = (items: unknown) => harness.invoke("collect", items) as Promise<unknown[]>;
    const stream = new ReadableStream<string>({
      start(controller) {
        controller.enqueue("a");
        controller.enqueue("b");
        controller.close();
      },
    });
    expect(await collect(stream)).toEqual(["a", "b"]);
    expect(await collect(recorded([1, 2], []))).toEqual([1, 2]);
    // A host array of promises and a host Set iterate synchronously, each value awaited.
    expect(await collect([Promise.resolve(1), 2])).toEqual([1, 2]);
    expect(await collect(new Set([Promise.resolve("x")]))).toEqual(["x"]);
    expect(await (harness.invoke("literal", Promise.resolve(1), 2) as Promise<unknown[]>)).toEqual([
      1, 2, 3, 1, 1,
    ]);
    // Destructuring, `continue`, and a fresh `let` binding per iteration.
    const entries = [Promise.resolve(["a", { n: 1 }]), ["skip", { n: 0 }], ["b", { n: 2 }]];
    expect(await (harness.invoke("pairs", entries) as Promise<unknown[]>)).toEqual(["a1", "b2"]);
    expect(await (harness.invoke("closures", [1, 2]) as Promise<unknown[]>)).toEqual([10, 20]);
  });

  test("awaits `return` on break, return and a throw, and not after exhaustion", async () => {
    const harness = await relaxedHarness(LOOPS, {});
    for (const [mode, expected] of [
      ["break", "done"],
      ["return", "returned"],
      ["throw", "caught:body"],
      ["none", "done"],
    ] as const) {
      const log: string[] = [];
      let finish!: () => void;
      const iterable = recorded([1, 2], log, () => {
        // The loop waits for this Promise before it continues.
        return new Promise((resolve) => {
          finish = () => {
            log.push("return-settled");
            resolve({ done: true });
          };
        });
      });
      const result = harness.invoke("guarded", iterable, mode) as Promise<string>;
      await flush();
      if (mode !== "none") {
        expect(log.at(-1)).toBe("return");
        finish();
      }
      expect(await result).toBe(expected);
      expect(log).toEqual(
        mode === "none" ? ["next", "next", "next"] : ["next", "return", "return-settled"],
      );
    }
  });

  test("a rejecting `return` propagates on break; a body throw wins over it", async () => {
    const harness = await relaxedHarness(LOOPS, {});
    const reason = new Error("return failed");
    const rejecting = () => recorded([1], [], () => Promise.reject(reason));
    expect(await rejection(harness.invoke("stop", rejecting(), [], "break"))).toBe(reason);
    expect(await rejection(harness.invoke("stop", rejecting(), [], "return"))).toBe(reason);
    const body = await rejection(harness.invoke("stop", rejecting(), [], "throw"));
    expect((body as Error).message).toBe("body");
    // A `return` that resolves to a non-object is a TypeError on break, dropped after a throw.
    const primitive = () => recorded([1], [], () => Promise.resolve(1));
    const typeError = await rejection(harness.invoke("stop", primitive(), [], "break"));
    expect(typeError).toBeInstanceOf(TypeError);
    expect((typeError as Error).message).toBe("Iterator result 1 is not an object");
    expect(
      ((await rejection(harness.invoke("stop", primitive(), [], "throw"))) as Error).message,
    ).toBe("body");
    // Native agrees on all three.
    const native = async (iterable: AsyncIterable<unknown>, mode: string) => {
      try {
        for await (const _ of iterable) {
          if (mode === "break") break;
          throw new Error("body");
        }
      } catch (error) {
        return error;
      }
    };
    expect(await native(rejecting(), "break")).toBe(reason);
    expect(((await native(rejecting(), "throw")) as Error).message).toBe("body");
    expect(((await native(primitive(), "break")) as Error).message).toBe(
      "Iterator result 1 is not an object",
    );
  });

  test("a rejected value of a sync iterator closes it; non-iterables throw TypeError", async () => {
    const harness = await relaxedHarness(LOOPS, {});
    const reason = new Error("item");
    const run = async (vehicle: (items: Iterable<unknown>) => Promise<unknown>) => {
      const log: string[] = [];
      const items: Iterable<unknown> = {
        [Symbol.iterator]() {
          let index = 0;
          return {
            next: () => {
              index += 1;
              log.push("next");
              return { done: false, value: index === 1 ? 1 : Promise.reject(reason) };
            },
            return: () => {
              log.push("return");
              return { done: true, value: undefined };
            },
          };
        },
      };
      const error = await vehicle(items).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return { same: error === reason, log };
    };
    const interpreted = await run((items) => harness.invoke("collect", items) as Promise<unknown>);
    const native = await run(async (items) => {
      // oxlint-disable-next-line typescript/await-thenable -- the native sync fallback is under test
      for await (const _ of items);
    });
    expect(interpreted).toEqual({ same: true, log: ["next", "next", "return"] });
    expect(interpreted).toEqual(native);
    for (const [value, message] of [
      [5, "TypeError:5 is not async iterable"],
      [{ a: 1 }, "TypeError:object is not async iterable"],
    ] as const) {
      expect(await (harness.invoke("bad", value) as Promise<string>)).toBe(message);
    }
  });

  test("steps take as many reactions as native, for async and sync iterators", async () => {
    const harness = await relaxedHarness(
      `
        export async function order(log: string[], items: any) {
          for await (const item of items) log.push("loop" + item);
        }
        export async function literal(log: string[]) {
          for await (const item of [1, 2]) log.push("loop" + item);
        }
      `,
      {},
    );
    const interleave = async (start: (log: string[]) => Promise<unknown>) => {
      const log: string[] = [];
      const done = start(log);
      let chain = Promise.resolve();
      for (let turn = 1; turn <= 6; turn++) chain = chain.then(() => void log.push("t" + turn));
      await done;
      await chain;
      return log;
    };
    const asyncItems = () => recorded([1, 2], []);
    expect(
      await interleave((log) => harness.invoke("order", log, asyncItems()) as Promise<unknown>),
    ).toEqual(
      await interleave(async (log) => {
        for await (const item of asyncItems()) log.push("loop" + String(item));
      }),
    );
    expect(await interleave((log) => harness.invoke("literal", log) as Promise<unknown>)).toEqual(
      await interleave(async (log) => {
        // oxlint-disable-next-line typescript/await-thenable -- the native sync fallback is under test
        for await (const item of [1, 2]) log.push("loop" + item);
      }),
    );
  });

  test("each continuation is charged to its own entry", async () => {
    const harness = await relaxedHarness(LOOPS, {});
    const first = frameFixture();
    const result = harness.instance.invoke("collect", [recorded([1, 2, 3], [])], first)
      .value as Promise<unknown[]>;
    const firstFuel = first.meter.used;
    expect(await result).toEqual([1, 2, 3]);
    expect(first.meter.used).toBe(firstFuel);
    // Four `next` results awaited: four continuations, each on its own meter.
    expect(harness.frames).toHaveLength(4);
    expect(harness.frames.every((frame) => frame.meter.used > 0)).toBe(true);
  });

  test("a host abort or a refused continuation does not call `return`", async () => {
    const harness = await relaxedHarness(
      `
        export async function spin(items: any) {
          try {
            for await (const item of items) {
              while (true) {}
            }
          } catch (error) {
            return "caught";
          }
        }
        export async function wait(items: any, gate: Promise<number>) {
          for await (const item of items) {
            await gate;
          }
        }
      `,
      {},
    );
    const log: string[] = [];
    const fuel = await rejection(harness.invoke("spin", recorded([1], log)));
    expect(isInterpError(fuel) && fuel.code).toBe("KST_FUEL_EXHAUSTED");
    expect(log).toEqual(["next"]);

    let open!: (value: number) => void;
    const gate = new Promise<number>((resolve) => (open = resolve));
    const pending = harness.invoke("wait", recorded([1], log), gate);
    await flush();
    harness.instance.dispose();
    open(1);
    const refused = await rejection(pending);
    expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    await flush();
    expect(log).toEqual(["next", "next"]);
  });

  test("an authored sync or async iterable refuses KST_INTERPRETED_FORM_UNSUPPORTED past a catch", async () => {
    const harness = await relaxedHarness(
      `
        export async function authored(kind: string) {
          const sync = { [Symbol.iterator]: () => ({ next: () => ({ done: true }) }) };
          const async = { [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true }) }) };
          try {
            for await (const item of kind === "sync" ? sync : async) return item;
            return "none";
          } catch (error) {
            return "caught";
          }
        }
      `,
      {},
    );
    for (const kind of ["sync", "async"]) {
      // The refusal comes in the first synchronous segment, so the entry throws it directly.
      const refused = await rejection((async () => harness.invoke("authored", kind))());
      expect(isInterpError(refused) && refused.code).toBe("KST_INTERPRETED_FORM_UNSUPPORTED");
    }
  });
});
