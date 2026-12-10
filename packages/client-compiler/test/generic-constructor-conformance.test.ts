import { expect, test } from "vitest";

import {
  assertStrictInstalledSource,
  runNativeBrowserDifferential,
} from "./native-browser-differential";

const SOURCE = `import { createSignal } from "solid-js";
export function App() {
  const [output, setOutput] = createSignal("");
  let evaluations = 0;
  function constructor() { evaluations += 1; return Map; }
  function entries(): [string, number][] { evaluations += 10; return [["stock", 3]]; }
  const Alias = Map;
  function invoke() {
    const stock = new Map<string, number>();
    stock.set("stock", 2);
    const selected = new (constructor())<string, number>(entries());
    const aliased = new Alias<string, number>([["stock", 4]]);
    const unique = new Set<number>([2, 2, 3]);
    setOutput([stock.get("stock"), selected.get("stock"), aliased.get("stock"), unique.size, evaluations].join("|"));
  }
  return <button id="construct" onClick={() => invoke()}>{output()}</button>;
}`;

test("typed native construction erases only types and preserves evaluation order", async () => {
  await assertStrictInstalledSource(SOURCE);
  const observed = await runNativeBrowserDifferential({
    source: SOURCE,
    projectId: "generic-constructors",
    observe: async (page) => {
      await page.locator("#construct").click();
      const first = await page.locator("#construct").textContent();
      await page.locator("#construct").click();
      return { first, second: await page.locator("#construct").textContent() };
    },
  });
  expect(observed.errors).toEqual([]);
  expect(observed.emitted).toEqual({ first: "2|3|4|2|11", second: "2|3|4|2|22" });
  expect(observed.emitted).toEqual(observed.stock);
}, 30_000);
