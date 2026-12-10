import { expect, test } from "vitest";
import {
  assertStrictInstalledSource,
  parity,
  runNativeBrowserDifferential,
} from "./native-browser-differential";

const source = `import { createSignal, Show, Switch, Match, Loading } from "solid-js";
export function App() {
  const [active, setActive] = createSignal(false);
  const enabled = true;
  function condition() { return enabled; }
  return <main>
    <Show when={false} fallback={<p id="false">false fallback</p>}><p>hidden false</p></Show>
    <Show when={true}><p id="true">true child</p></Show>
    <Show when={null} fallback={<p id="null">null fallback</p>}><p>hidden null</p></Show>
    <Show when={0} fallback={<p id="zero">zero fallback</p>}><p>hidden zero</p></Show>
    <Show when={1 + 2}><p id="computed">computed child</p></Show>
    <Show when={{enabled:true}}>{value => <p id="object">{String(value().enabled)}</p>}</Show>
    <Show when={condition()}><p id="helper">helper child</p></Show>
    <Switch fallback={<p id="match">match off</p>}>
      <Match when={false}><p>hidden match</p></Match>
      <Match when={active()}><p id="match">match on</p></Match>
    </Switch>
    <Show when={active()} fallback={<p id="dynamic">dynamic off</p>}><p id="dynamic">dynamic on</p></Show>
    <Loading fallback={<p>loading</p>}><Show when={false}>.</Show></Loading>
    <button id="toggle" onClick={() => setActive(!active())}>Toggle</button>
  </main>;
}`;

test("installed types refuse a noncallable props value without borrowing a shadowed memo", async () => {
  await expect(
    assertStrictInstalledSource(`import { Show, createMemo } from "solid-js";
const props = createMemo(() => false);
export function App(props: {open:boolean}) { return <Show when={props()}><p>on</p></Show>; }`),
  ).rejects.toThrow(/not callable/);
});

test("installed callable component props remain ordinary Show value producers", async () => {
  await assertStrictInstalledSource(`import { Show } from "solid-js";
function Panel(props: {condition:() => boolean}) { return <Show when={props.condition()}><p>on</p></Show>; }
export function App() { return <Panel condition={() => true} />; }`);
});

test("native Show values and Match conditions preserve stock truthiness and updates", async () => {
  await assertStrictInstalledSource(source);
  const result = await runNativeBrowserDifferential({
    source,
    projectId: "native-show-values",
    observe: async (page) => {
      const initial = await page.locator("main").innerText();
      await page.locator("#toggle").click();
      await page.locator("#dynamic").getByText("dynamic on", { exact: true }).waitFor();
      await page.locator("#match").getByText("match on", { exact: true }).waitFor();
      const active = await page.locator("main").innerText();
      await page.locator("#toggle").click();
      await page.locator("#dynamic").getByText("dynamic off", { exact: true }).waitFor();
      return { initial, active, restored: await page.locator("main").innerText() };
    },
  });
  expect(result.errors).toEqual([]);
  expect(result.emitted).toEqual(result.stock);
  expect(result.emitted.initial).toContain("false fallback");
  expect(result.emitted.initial).toContain("null fallback");
  expect(result.emitted.initial).toContain("zero fallback");
  expect(result.emitted.initial).toContain("computed child");
  expect(result.emitted.initial).toContain("true");
  expect(result.emitted.initial).toContain("helper child");
  expect(result.emitted.initial).not.toContain("hidden");
  expect(result.emitted.restored).toBe(result.emitted.initial);
}, 30_000);

const openBranchSource = `import { createSignal, Show } from "solid-js";
function Dot() { return <span>.</span>; }
function Dash() { return <span>-</span>; }
function Panel(props: { open: boolean; n: number; icon: typeof Dot }) {
  return <p id="props">
    <Show when={props.open}>{props.n}</Show>
    <Show when={props.open}><props.icon /></Show>
    <Show when={!props.open} fallback={<props.icon />}>closed</Show>
  </p>;
}
export function App() {
  const [open, setOpen] = createSignal(true);
  const [count, setCount] = createSignal(1);
  const [dash, setDash] = createSignal(false);
  return <main>
    <p id="text"><Show when={open()}>{count()}</Show></p>
    <p id="nested"><Show when={open()}><b title={String(count())}>{count()}</b></Show></p>
    <p id="conditional"><Show when={open()}>{dash() ? <Dash /> : <Dot />}</Show></p>
    <p id="keyed"><Show when={open() && count()} keyed>{(value) => <b>{value}:{dash() ? 1 : 0}</b>}</Show></p>
    <p id="keyed-read"><Show when={open() && "k"} keyed>{(value) => value + String(count())}</Show></p>
    <p id="function"><Show when={open() && count()}>{(value) => <b>{value()}:{dash() ? 1 : 0}</b>}</Show></p>
    <p id="function-read"><Show when={open()}>{(value) => String(value()) + String(count())}</Show></p>
    <p id="fallback"><Show when={!open()} fallback={count()}>closed</Show></p>
    <p id="fallback-element"><Show when={!open()} fallback={<em>{count()}</em>}>closed</Show></p>
    <Panel open={open()} n={count()} icon={dash() ? Dash : Dot} />
    <button id="toggle" onClick={() => setOpen(!open())}>Toggle</button>
    <button id="inc" onClick={() => setCount(count() + 1)}>Inc</button>
    <button id="swap" onClick={() => setDash(!dash())}>Swap</button>
  </main>;
}`;

test("an open Show branch re-creates on a direct read; keyed and function children run as stock", async () => {
  await assertStrictInstalledSource(openBranchSource);
  const ids = [
    "text",
    "nested",
    "conditional",
    "keyed",
    "keyed-read",
    "function",
    "function-read",
    "fallback",
    "fallback-element",
    "props",
  ];
  const result = await runNativeBrowserDifferential({
    source: openBranchSource,
    projectId: "native-show-open-branch",
    observe: async (page) => {
      const read = () =>
        page.evaluate(
          (names) =>
            names.map(
              (id) =>
                `${id}=${document.getElementById(id)!.innerHTML.replace(/<!--[^>]*-->|\s+/gu, "")}`,
            ),
          ids,
        );
      const seen = [await read()];
      for (const id of ["inc", "swap", "toggle", "inc", "swap", "toggle"]) {
        await page.locator(`#${id}`).click();
        seen.push(await read());
      }
      return seen;
    },
  });
  expect(result.errors).toEqual([]);
  expect(result.emitted).toEqual(result.stock);
  const [initial, incremented, swapped, closed, , , reopened] = result.stock;
  expect(initial).toEqual([
    "text=1",
    'nested=<btitle="1">1</b>',
    "conditional=<span>.</span>",
    "keyed=<b>1:0</b>",
    "keyed-read=k1",
    "function=<b>1:0</b>",
    "function-read=true1",
    "fallback=1",
    "fallback-element=<em>1</em>",
    "props=1<span>.</span><span>.</span>",
  ]);
  // A direct read re-creates the open branch; a read in a function child's own body does not.
  expect(incremented).toEqual([
    "text=2",
    'nested=<btitle="2">2</b>',
    "conditional=<span>.</span>",
    "keyed=<b>2:0</b>",
    "keyed-read=k1",
    "function=<b>2:0</b>",
    "function-read=true1",
    "fallback=2",
    "fallback-element=<em>2</em>",
    "props=2<span>.</span><span>.</span>",
  ]);
  expect(swapped).toEqual([
    "text=2",
    'nested=<btitle="2">2</b>',
    "conditional=<span>-</span>",
    "keyed=<b>2:1</b>",
    "keyed-read=k1",
    "function=<b>2:1</b>",
    "function-read=true1",
    "fallback=2",
    "fallback-element=<em>2</em>",
    "props=2<span>-</span><span>-</span>",
  ]);
  expect(closed).toEqual([
    "text=",
    "nested=",
    "conditional=",
    "keyed=",
    "keyed-read=",
    "function=",
    "function-read=",
    "fallback=closed",
    "fallback-element=closed",
    "props=closed",
  ]);
  expect(reopened).toEqual([
    "text=3",
    'nested=<btitle="3">3</b>',
    "conditional=<span>.</span>",
    "keyed=<b>3:0</b>",
    "keyed-read=k3",
    "function=<b>3:0</b>",
    "function-read=true3",
    "fallback=3",
    "fallback-element=<em>3</em>",
    "props=3<span>.</span><span>.</span>",
  ]);
}, 60_000);

const nestedConditionSource = `import { createSignal } from "solid-js";
function Item(props: { label: string }) { return <i>{props.label}</i>; }
export function App() {
  const [open, setOpen] = createSignal(true);
  const [count, setCount] = createSignal(2);
  const [label, setLabel] = createSignal("x");
  return <main>
    <p id="and-in-branch">{open() ? count() > 1 && <b>{count()}</b> : null}</p>
    <p id="value-and">{open() ? (label() && <b>{label()}</b>) : <s>shut</s>}</p>
    <p id="chain">{count() > 3 ? <b>many</b> : count() > 1 ? <b>some {count()}</b> : <b>one</b>}</p>
    <p id="component">{open() ? (count() > 1 ? <Item label={label()} /> : null) : null}</p>
    <p id="prop"><Item label={open() ? (label() ? label() : "-") : "shut"} /></p>
    <button id="toggle" onClick={() => setOpen(!open())}>Toggle</button>
    <button id="inc" onClick={() => setCount(count() + 1)}>Inc</button>
    <button id="dec" onClick={() => setCount(count() - 1)}>Dec</button>
    <button id="label" onClick={() => setLabel(label() ? "" : "x")}>Label</button>
  </main>;
}`;

test("a condition nested in a conditional branch memoizes inline, under stock, ESM and interpreted clients", async () => {
  // `transformCondition(…, true)`: the inner condition's memo is created as its branch runs, so a
  // change that keeps the inner condition's value keeps the branch's elements (`kept`).
  const ids = ["and-in-branch", "value-and", "chain", "component", "prop"];
  const stock = await parity({
    source: nestedConditionSource,
    projectId: "nested-condition",
    observe: async (page) => {
      const read = () =>
        page.evaluate((names) => {
          const views = names.map((id) => {
            const node = document.getElementById(id)!;
            const kept = [...node.querySelectorAll("b, i, s")].map((element) =>
              (element as { mark?: true }).mark === true ? "kept" : "new",
            );
            for (const element of node.querySelectorAll("b, i, s"))
              (element as { mark?: true }).mark = true;
            return `${id}=${node.innerHTML.replace(/<!--[^>]*-->|\s+/gu, "")}|${kept.join(",")}`;
          });
          return views;
        }, ids);
      const seen = [await read()];
      for (const id of ["inc", "inc", "dec", "dec", "dec", "label", "toggle", "toggle", "inc"]) {
        await page.locator(`#${id}`).click();
        seen.push(await read());
      }
      return seen;
    },
  });
  const [initial, three, four, , two, one, cleared, closed, , reopened] = stock;
  expect(initial).toEqual([
    "and-in-branch=<b>2</b>|new",
    "value-and=<b>x</b>|new",
    "chain=<b>some2</b>|new",
    "component=<i>x</i>|new",
    "prop=<i>x</i>|new",
  ]);
  // 2 -> 3: every inner condition keeps its value, so no branch is re-created.
  expect(three).toEqual([
    "and-in-branch=<b>3</b>|kept",
    "value-and=<b>x</b>|kept",
    "chain=<b>some3</b>|kept",
    "component=<i>x</i>|kept",
    "prop=<i>x</i>|kept",
  ]);
  expect(four[2]).toBe("chain=<b>many</b>|new");
  expect(two[2]).toBe("chain=<b>some2</b>|kept");
  expect(one.slice(0, 4)).toEqual([
    "and-in-branch=|",
    "value-and=<b>x</b>|kept",
    "chain=<b>one</b>|new",
    "component=|",
  ]);
  expect(cleared[1]).toBe("value-and=|");
  expect(cleared[4]).toBe("prop=<i>-</i>|kept");
  expect(closed).toEqual([
    "and-in-branch=|",
    "value-and=<s>shut</s>|new",
    "chain=<b>one</b>|kept",
    "component=|",
    "prop=<i>shut</i>|kept",
  ]);
  expect(reopened[0]).toBe("and-in-branch=<b>2</b>|new");
}, 60_000);
