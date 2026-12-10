/**
 * Dialect forms whose only check is the TypeScript verdict: any event-attribute expression (a
 * factory member call, a conditional, an inline arrow with default and rest parameters), a `For`
 * key selector reference, `For` templates with optional or extra parameters, a function-valued
 * prop called as a JSX child, merged interfaces, a setter call in a child, a `Show` condition
 * and an attribute, and a handler declaring a `this` parameter. Each runs under stock Solid, the
 * Karst ESM client and the interpreted client in Chrome, and every arm must observe the same DOM.
 */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import { assertStrictInstalledSource, parity, texts } from "./native-browser-differential";

const SOURCE = `import { createSignal, For } from "solid-js";
interface Row { id: number }
interface Row { label: string }
const rows: Row[] = [{ id: 1, label: "a" }, { id: 2, label: "b" }];
const keyOf = (row: Row) => row.id;
const api = { make: (record: (entry: string) => void, entry: string) => () => record(entry) };
function Item(props: { render: () => string }) {
  return <li id={"item-" + props.render()}>{props.render()}</li>;
}
function Named({ render }: { render: () => string }) {
  return <li id={"named-" + render()}>{render()}</li>;
}
export function App() {
  const [log, setLog] = createSignal("");
  const record = (entry: string) => setLog(log() + entry + ";");
  const armed = true;
  return <main>
    <button id="factory" onClick={api.make(record, "made")}>factory</button>
    <button id="conditional" onClick={armed ? () => record("armed") : undefined}>conditional</button>
    <button id="defaults" onClick={(event, step = 2, ...rest: unknown[]) => record(event.type + step + rest.length)}>defaults</button>
    <ul><For each={rows} keyed={keyOf}>{(row) => <li id={"keyed-" + row().id}>{row().label}</li>}</For></ul>
    <ul><For each={rows}>{(row, index, extra?: string) => <li id={"extra-" + row.id}>{index()}{row.label}{String(extra)}</li>}</For></ul>
    <ul><For each={rows}>{(row?: Row) => <li id={"optional-" + row?.id}>{row?.label}</li>}</For></ul>
    <ul><Item render={() => "x"} /><Named render={() => "y"} /></ul>
    <output id="log">{log()}</output>
  </main>;
}
`;

async function observe(page: Page) {
  const initial = await texts(page);
  for (const id of ["factory", "conditional", "defaults"]) await page.locator(`#${id}`).click();
  await page.waitForFunction(() =>
    document.getElementById("log")?.textContent?.endsWith("click20;"),
  );
  return { initial, clicked: await texts(page) };
}

describe("lifted dialect forms across stock, ESM and interpreted clients", () => {
  it("event expressions, key selectors, template parameters, prop calls and merged interfaces", async () => {
    const observed = await parity({ source: SOURCE, projectId: "lifted-dialect-forms", observe });
    expect(observed.initial).toMatchObject({
      "keyed-1": "a",
      "keyed-2": "b",
      "extra-1": "0aundefined",
      "extra-2": "1bundefined",
      "optional-1": "a",
      "item-x": "x",
      "named-y": "y",
      log: "",
    });
    expect(observed.clicked.log).toBe("made;armed;click20;");
  }, 120_000);

  it("a setter call in a child, a Show condition and an attribute writes whenever it evaluates", async () => {
    const source = `import { createSignal, Show } from "solid-js";
export function App() {
  const [count, setCount] = createSignal(0);
  const [child, setChild] = createSignal(0);
  const [shown, setShown] = createSignal(0);
  const [titled, setTitled] = createSignal(0);
  return <main>
    <button id="inc" onClick={() => setCount(count() + 1)}>inc</button>
    <p id="child-slot">{setChild(count() * 10)}</p>
    <Show when={setShown(count() * 10) >= 0}><p id="show-slot">shown</p></Show>
    <p id="attr-slot" title={String(setTitled(count() * 10))}>attr</p>
    <output id="child">{child()}</output>
    <output id="shown">{shown()}</output>
    <output id="titled">{titled()}</output>
  </main>;
}
`;
    const read = async (page: Page) => ({
      ...(await texts(page)),
      title: await page.locator("#attr-slot").getAttribute("title"),
    });
    const observed = await parity({
      source,
      projectId: "read-position-writes",
      observe: async (page) => {
        const initial = await read(page);
        await page.locator("#inc").click();
        await page.locator("#inc").click();
        await page.waitForFunction(() => document.getElementById("titled")?.textContent === "20");
        return { initial, clicked: await read(page) };
      },
    });
    expect(observed.initial).toMatchObject({ "child-slot": "0", "show-slot": "shown", title: "0" });
    expect(observed.clicked).toMatchObject({
      "child-slot": "20",
      "show-slot": "shown",
      child: "20",
      shown: "20",
      titled: "20",
      title: "20",
    });
  }, 120_000);

  it("a handler's `this` parameter is erased and `this` is the element Solid calls it on", async () => {
    // Solid calls a handler as `handler.call(node, event)`. The `this` parameter takes no
    // argument: `event` stays the first one and `length` counts only the others.
    const source = `import { createSignal } from "solid-js";
function focusSelf(this: HTMLElement) { this.focus(); }
export function App() {
  const [log, setLog] = createSignal("");
  function report(this: HTMLElement, event: MouseEvent, suffix?: string) {
    setLog([this.id, event.type, String(suffix), report.length, focusSelf.length].join(":"));
  }
  return <main>
    <div id="target" tabindex={-1} onClick={focusSelf}>target</div>
    <button id="report" onClick={report}>report</button>
    <output id="log">{log()}</output>
  </main>;
}
`;
    await assertStrictInstalledSource(source);
    const observed = await parity({
      source,
      projectId: "this-parameter-handler",
      observe: async (page) => {
        const before = await page.evaluate(() => document.activeElement?.id ?? "");
        // A dispatched click moves no focus, so only the handler can focus the element.
        await page.locator("#target").dispatchEvent("click");
        const focused = await page.evaluate(() => document.activeElement?.id ?? "");
        await page.locator("#report").click();
        await page.waitForFunction(() => document.getElementById("log")?.textContent !== "");
        return { before, focused, log: (await texts(page)).log };
      },
    });
    expect(observed).toEqual({ before: "", focused: "target", log: "report:click:undefined:2:0" });
  }, 120_000);
});
