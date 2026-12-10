import { expect, test } from "vitest";
import { val } from "./helpers";
import { relaxedHarness } from "./relaxed-harness";

test("loop declarations initialize left to right and every let captures its iteration", async () => {
  expect(
    await val(`
    const out = [];
    const j = 99;
    function stamp(value) { out.push(value); return value; }
    const fs = [];
    for (let i = stamp(0), j = stamp(i + 10); i < 3; i++) {
      fs.push(() => [i, j]);
      j += 2;
      if (i === 1) continue;
    }
    [out, fs.map(f => f()), j];
  `),
  ).toEqual([
    [0, 10],
    [
      [0, 12],
      [1, 14],
      [2, 16],
    ],
    99,
  ]);
});

test("later loop declarations shadow outer names in their temporal dead zone", async () => {
  expect(
    await val(`
    const later = "outer";
    let result = "none";
    try { for (let first = later, later = "inner"; false;) {} }
    catch (error) { result = error.name; }
    [result, later];
  `),
  ).toEqual(["ReferenceError", "outer"]);
  expect(
    await val(`
    let result = 0;
    for (const read = () => later, later = 7; true;) { result = read(); break; }
    result;
  `),
  ).toBe(7);
});

test("resumable loops preserve all initializer bindings across await and iteration copies", async () => {
  const harness = await relaxedHarness(
    `export async function run(p) {
    const fs = [];
    for (let i = await p, j = i + 10, k = await p; i < await Promise.resolve(3); i += await Promise.resolve(1)) {
      await Promise.resolve(0);
      fs.push(() => [i, j, k]);
      j += 2;
      k += 1;
      if (i === 1) continue;
    }
    return fs.map(f => f());
  }`,
    {},
  );
  try {
    expect(await harness.invoke("run", Promise.resolve(0))).toEqual([
      [0, 12, 1],
      [1, 14, 2],
      [2, 16, 3],
    ]);
  } finally {
    harness.instance.dispose();
  }
});
