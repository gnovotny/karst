import { expect, test } from "vitest";
import {
  assertStrictInstalledSource,
  runNativeBrowserDifferential,
} from "./native-browser-differential";

const SOURCE = `import { createSignal } from "solid-js";
let moduleValue = "uninitialized";
{
  const moduleValue = "module-inner";
  function readModule() { return moduleValue; }
  assign(readModule());
}
function assign(value: string) { moduleValue = value; }
export function App() {
  const [output, setOutput] = createSignal("");
  const value = "outer";
  let invoke = () => {};
  {
    const value = "inner";
    let count = 0;
    invoke = () => { count += 1; setOutput(value + ":" + count); };
  }
  return <button id="invoke" onClick={() => invoke()}>{moduleValue}|{value}|{output()}</button>;
}
`;

test("native standalone blocks retain module ordering, lexical shadows and captured lifetime", async () => {
  await assertStrictInstalledSource(SOURCE);
  const observed = await runNativeBrowserDifferential({
    source: SOURCE,
    projectId: "native-standalone-block",
    observe: async (page) => {
      await page.locator("#invoke").click();
      const first = await page.locator("#invoke").textContent();
      await page.locator("#invoke").click();
      return { first, second: await page.locator("#invoke").textContent() };
    },
  });
  expect(observed.errors).toEqual([]);
  expect(observed.emitted).toEqual({
    first: "module-inner|outer|inner:1",
    second: "module-inner|outer|inner:2",
  });
  expect(observed.emitted).toEqual(observed.stock);
}, 30_000);
