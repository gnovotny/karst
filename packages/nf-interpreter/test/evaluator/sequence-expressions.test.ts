import { expect, test } from "vitest";
import { run, val } from "./helpers";
import { relaxedHarness } from "./relaxed-harness";

test("sequence loop updates evaluate left to right with per-iteration bindings", async () => {
  expect(
    await val(`
    const out = [];
    const fs = [];
    for (let i = 0; i < 3; out.push(i), i++) {
      fs.push(() => i);
      if (i === 1) continue;
    }
    [out, fs.map(f => f())];
  `),
  ).toEqual([
    [0, 1, 2],
    [0, 1, 2],
  ]);
});

test("sequence values retain identity and never coerce either operand", async () => {
  let coercions = 0;
  const object = {
    valueOf() {
      coercions++;
      return 1;
    },
  };
  expect(
    await val(`const right = {value: 7}; (input, right) === right;`, { inputs: { input: object } }),
  ).toBe(true);
  expect(await val(`function f() { return 9; } (input, f)();`, { inputs: { input: object } })).toBe(
    9,
  );
  expect(coercions).toBe(0);
});

test("left abrupt completion suppresses the right operand and fuel is deterministic", async () => {
  const calls: string[] = [];
  const source = `(left(), right());`;
  await expect(
    run(source, {
      inputs: {
        left: () => {
          throw new Error("stop");
        },
        right: () => calls.push("right"),
      },
    }),
  ).rejects.toMatchObject({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" });
  expect(calls).toEqual([]);
  const first = await run(`let n = 0; (n += 1, n += 2);`, { traceFuel: true });
  const second = await run(`let n = 0; (n += 1, n += 2);`, { traceFuel: true });
  expect(first.value).toBe(3);
  expect(second.fuelUsed).toBe(first.fuelUsed);
  expect(second.trace).toEqual(first.trace);
});

test("a sequence observes an imported left value before its awaited right operand", async () => {
  const calls: string[] = [];
  const harness = await relaxedHarness(
    `import { left, wait } from "test-host";
    export async function run() { return (left, await wait()); }`,
    {
      get left() {
        calls.push("left");
        return {};
      },
      wait: () => {
        calls.push("wait");
        return Promise.resolve(7);
      },
    },
  );
  try {
    expect(await harness.invoke("run")).toBe(7);
    expect(calls).toEqual(["left", "wait"]);
  } finally {
    harness.instance.dispose();
  }
});

test("a sequence detaches a live member receiver while retaining the callable", async () => {
  const receiver = {
    method: function (this: unknown) {
      return this === undefined;
    },
  };
  const harness = await relaxedHarness(
    `import { receiver } from "test-host";
    export function run() { return [receiver.method(), (0, receiver.method)()]; }`,
    { receiver },
  );
  try {
    expect(harness.invoke("run")).toEqual([false, true]);
  } finally {
    harness.instance.dispose();
  }
});

test("resumable sequences preserve await order without adopting the discarded Promise", async () => {
  const calls: string[] = [];
  const never = new Promise(() => {});
  const harness = await relaxedHarness(
    `import { discarded, record } from "test-host";
    export async function run() {
      let count = 0;
      for (let i = 0; i < 2; record(i), count += await Promise.resolve(1), i++) {}
      return (discarded(), await Promise.resolve(count));
    }`,
    {
      discarded: () => {
        calls.push("discarded");
        return never;
      },
      record: (i: number) => calls.push(String(i)),
    },
  );
  try {
    expect(await harness.invoke("run")).toBe(2);
    expect(calls).toEqual(["0", "1", "discarded"]);
  } finally {
    harness.instance.dispose();
  }
});
