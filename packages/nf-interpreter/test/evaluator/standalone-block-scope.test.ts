import { expect, test } from "vitest";
import { val } from "./helpers";

test("ordinary standalone blocks retain lexical shadowing, hoisting and escaped closure state", async () => {
  expect(
    await val(`
    const value = "outer";
    let invoke = () => "unused";
    {
      const value = "inner";
      let count = 0;
      invoke = next;
      function next() { count += 1; return value + ":" + count; }
    }
    [value, invoke(), invoke()];
  `),
  ).toEqual(["outer", "inner:1", "inner:2"]);
});

test("standalone block declarations shadow outer values before initialization", async () => {
  expect(
    await val(`
    const value = "outer";
    let result = "none";
    try { { result = value; const value = "inner"; } }
    catch (error) { result = error.name + ": " + error.message; }
    [value, result];
  `),
  ).toEqual(["outer", "ReferenceError: Cannot access 'value' before initialization"]);
});

test("standalone blocks propagate break and return to their enclosing statement", async () => {
  expect(
    await val(`
    function read() {
      let count = 0;
      while (true) { { count += 1; break; } count += 100; }
      { return count; }
      return 100;
    }
    read();
  `),
  ).toBe(1);
});
