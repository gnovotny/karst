import { expect, test } from "vitest";
import type { Page } from "playwright";
import {
  assertStrictInstalledSource,
  runNativeBrowserDifferential,
} from "./native-browser-differential";

const NON_NULL_SOURCE = `import { createSignal } from "solid-js";
export function App() {
  const [output, setOutput] = createSignal("");
  let reads = 0;
  function editing(): { id: string } | null { reads += 1; return { id: "task" }; }
  function continuous(value: { item: { name: string } | null } | null) { return value?.item!.name; }
  function grouped(value: { item: { name: string } | null } | null) { return (value?.item)!.name; }
  function invoke() {
    const id = editing()!.id;
    let groupedResult = "";
    try { grouped(null); } catch (error) { groupedResult = (error as Error).name; }
    const receiver: string | null = "receiver";
    setOutput([id, reads, String(continuous(null)), groupedResult,
      receiver?.toUpperCase!(), receiver?.toUpperCase!!(), (receiver?.toUpperCase)!(), receiver?.toUpperCase!()!].join("|"));
  }
  return <button id="invoke" onClick={() => invoke()}>{output()}</button>;
}
`;

test("native non-null assertions preserve evaluation, receiver and optional-chain grouping", async () => {
  await assertStrictInstalledSource(NON_NULL_SOURCE);
  const observed = await runNativeBrowserDifferential({
    source: NON_NULL_SOURCE,
    projectId: "native-non-null-assertions",
    observe: async (page: Page) => {
      await page.locator("#invoke").click();
      const first = await page.locator("#invoke").textContent();
      await page.locator("#invoke").click();
      return { first, second: await page.locator("#invoke").textContent() };
    },
  });
  expect(observed.errors).toEqual([]);
  expect(observed.emitted).toEqual({
    first: "task|1|undefined|TypeError|RECEIVER|RECEIVER|RECEIVER|RECEIVER",
    second: "task|2|undefined|TypeError|RECEIVER|RECEIVER|RECEIVER|RECEIVER",
  });
  expect(observed.emitted).toEqual(observed.stock);
}, 30_000);

const OBJECT_METHOD_SOURCE = `import { createSignal } from "solid-js";
export function App() {
  const [output, setOutput] = createSignal("");
  let keys = 0;
  function key(): "computed" { keys += 1; return "computed"; }
  const receiver = {
    label: "receiver",
    method(suffix = "!") { return this.label + suffix; },
    [key()]() { return this.label; },
    *values() { yield this.label; },
    async later() { return this.label; }
  };
  function invoke() {
    let construct = "";
    try { new (receiver.method as any)(); } catch (error) { construct = (error as Error).name; }
    const descriptor = Object.getOwnPropertyDescriptor(receiver, "method");
    setOutput([receiver?.method!(), receiver?.method!!(), (receiver?.method)!(),
      receiver?.method!()!, receiver.method.call({ label: "borrowed" }),
      receiver.computed(), receiver.values().next().value, keys,
      receiver.method.name, receiver.method.length, String("prototype" in receiver.method),
      descriptor?.enumerable, descriptor?.writable, descriptor?.configurable, construct].join("|"));
  }
  return <button id="invoke" onClick={() => invoke()}>{output()}</button>;
}
`;

test("native object methods preserve receivers, descriptors and nonconstructibility", async () => {
  await assertStrictInstalledSource(OBJECT_METHOD_SOURCE);
  const observed = await runNativeBrowserDifferential({
    source: OBJECT_METHOD_SOURCE,
    projectId: "native-object-methods",
    observe: async (page: Page) => {
      await page.locator("#invoke").click();
      const first = await page.locator("#invoke").textContent();
      await page.locator("#invoke").click();
      return { first, second: await page.locator("#invoke").textContent() };
    },
  });
  expect(observed.errors).toEqual([]);
  const expected =
    "receiver!|receiver!|receiver!|receiver!|borrowed!|receiver|receiver|1|method|0|false|true|true|true|TypeError";
  expect(observed.emitted).toEqual({ first: expected, second: expected });
  expect(observed.emitted).toEqual(observed.stock);
}, 30_000);
