/**
 * Solid spread runtime parity in Chrome: each app runs under stock Solid, the Karst ESM client
 * and the relaxed interpreted client (`ssr: false`), and every arm must observe the same DOM before
 * and after updates. Row IDs (S1, S2, ...) name the cases;
 * every row renders under its own element ids, so a divergence names its row.
 */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import { parity } from "./native-browser-differential";

/** Text and attributes (except `id`) of every element with an `id`, keyed by id. */
const dom = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll("#root [id]")].map((node) => [
        node.id,
        {
          text: node.textContent,
          ...Object.fromEntries(
            [...node.attributes]
              .filter((attribute) => attribute.name !== "id")
              .map((attribute) => [attribute.name, attribute.value]),
          ),
        },
      ]),
    ),
  );

/**
 * Click each button in turn and record `read` once it differs from the previous record. Every
 * step changes the DOM, so a step that does not render times out instead of recording stale state.
 */
async function walk<T>(page: Page, buttons: readonly string[], read: (page: Page) => Promise<T>) {
  const steps: Record<string, T> = { initial: await read(page) };
  let previous = JSON.stringify(steps.initial);
  for (const id of buttons) {
    await page.locator(`#${id}`).click();
    await expect
      .poll(async () => JSON.stringify(await read(page)), { timeout: 5_000 })
      .not.toBe(previous);
    steps[id] = await read(page);
    previous = JSON.stringify(steps[id]);
  }
  return steps;
}

describe("Solid spread parity across stock, ESM and interpreted clients", () => {
  it("props: body copy, tracked copy, lone component spread and props rest (S1, S2, S3, S8)", async () => {
    const source = `import { createSignal } from "solid-js";
function Copy(props: { n: number }) {
  const copy = { ...props };
  return <p><span id="s1-copy">{copy.n}</span><span id="s1-props">{props.n}</span></p>;
}
function Json(props: { n: number; label: string }) {
  return <span id="s2-json">{JSON.stringify({ ...props })}</span>;
}
function Leaf(props: { n: number; label: string }) {
  Reflect.set(globalThis, "s3Inner", props);
  return <span id="s3-leaf">{props.label}:{props.n}</span>;
}
function Lone(props: { n: number; label: string }) {
  Reflect.set(globalThis, "s3Outer", props);
  return <Leaf {...props} />;
}
function RestChildLeaf(props: { title: string; n: number }) {
  return <span id="s8-child">{props.title}:{props.n}</span>;
}
function Rest(props: { label: string; title: string; n: number }) {
  const { label, ...rest } = props;
  return <p><button id="s8-button" {...rest}>{label}</button><RestChildLeaf {...rest} /></p>;
}
function RefSpread(props: { id: string; ref: (node: HTMLElement) => void }) {
  return <i {...props}>ref</i>;
}
function RefRest(props: { id: string; label: string; ref: (node: HTMLElement) => void }) {
  const { label, ...rest } = props;
  return <b {...rest}>{label}</b>;
}
function mark(node: HTMLElement) { node.setAttribute("data-ref", "attached"); }
export function App() {
  Reflect.set(globalThis, "s3Outer", undefined);
  Reflect.set(globalThis, "s3Inner", undefined);
  const [n, setN] = createSignal(1);
  const [label, setLabel] = createSignal("first");
  return <main>
    <button id="update" onClick={() => { setN(2); setLabel("second"); }}>update</button>
    <Copy n={n()} />
    <Json n={n()} label={label()} />
    <Lone n={n()} label={label()} />
    <Rest label={label()} title={label()} n={n()} />
    <RefSpread id="s8-ref-spread" ref={mark} />
    <RefRest id="s8-ref-rest" label="rest" ref={mark} />
  </main>;
}`;
    const observed = await parity({
      source,
      projectId: "spread-props",
      observe: async (page) => {
        await page.locator("#s1-copy").waitFor({ state: "attached" });
        const sameProps = await page.evaluate(
          () => Reflect.get(globalThis, "s3Outer") === Reflect.get(globalThis, "s3Inner"),
        );
        return { sameProps, steps: await walk(page, ["update"], dom) };
      },
    });
    const ref = { text: "ref", "data-ref": "attached" };
    const restRef = { text: "rest", "data-ref": "attached" };
    expect(observed.steps.initial).toEqual({
      update: { text: "update" },
      "s1-copy": { text: "1" },
      "s1-props": { text: "1" },
      "s2-json": { text: '{"n":1,"label":"first"}' },
      "s3-leaf": { text: "first:1" },
      "s8-button": { text: "first", title: "first", n: "1" },
      "s8-child": { text: "first:1" },
      "s8-ref-spread": ref,
      "s8-ref-rest": restRef,
    });
    // A lone component spread hands the child the parent's props object itself.
    expect(observed.sameProps).toBe(true);
    // The body copy and the rest object are snapshots; the tracked copy and the lone spread follow.
    expect(observed.steps.update).toEqual({
      ...observed.steps.initial,
      "s1-props": { text: "2" },
      "s2-json": { text: '{"n":2,"label":"second"}' },
      "s3-leaf": { text: "second:2" },
    });
  }, 60_000);

  it("sources: mixed, conditional, intrinsic and value spreads (S4, S6, S7, S11)", async () => {
    const source = `import { createMemo, createSignal } from "solid-js";
function Mixed(props: { id: string; label?: string; kind?: string; title?: string }) {
  return <span id={props.id} title={props.title}>{props.label}|{props.kind}|{props.title}</span>;
}
function Forward(props: { label: string; kind: string; extra: () => object; title: string }) {
  return <Mixed id="s4" label="a" {...props} {...props.extra()} title={props.title} />;
}
function Flags(props: { id: string; disabled?: boolean }) {
  return <span id={props.id}>{String(props.disabled)}</span>;
}
function ValueChild(props: { value: { a: string; n: number } }) {
  return <p><span id="s11-value">{props.value.a}:{props.value.n}</span><span id="s11-value-same">{String(props.value === props.value)}</span></p>;
}
function Nested(props: { value: { inner: { a: string } } }) {
  return <span id="s11-nested">{props.value.inner.a}|{String(props.value.inner === props.value.inner)}</span>;
}
function Items(props: { items: number[] }) {
  return <span id="s11-items">{props.items.join(",")}</span>;
}
function Styled(props: { style: { color: string; width: string }; c: string }) {
  const styleOf = () => ({ ...props.style, color: props.c });
  return <div id="s11-style" style={styleOf()}>styled</div>;
}
function SpreadStyleComputed(props: { style: { color: string; width: string }; c: () => string }) {
  return <div id="a3-style-computed" style={{ ...props.style, color: props.c() }}>computed</div>;
}
function SpreadStyleLiteral(props: { style: { color: string; width: string } }) {
  return <div id="a3-style-literal" style={{ ...props.style, color: "red" }}>literal</div>;
}
function ObjectChild(props: { value: { a: string; n: number } }) {
  return <p><span id="a3-value">{props.value.a}:{props.value.n}</span><span id="a3-value-same">{String(props.value === props.value)}</span></p>;
}
function ArrayChild(props: { items: number[] }) {
  return <span id="a3-items">{props.items.join(",")}</span>;
}
export function App() {
  Reflect.set(globalThis, "s4Calls", 0);
  const [label, setLabel] = createSignal("p1");
  const [ex, setEx] = createSignal<{ kind?: string; title?: string; label?: string }>({ kind: "x1", title: "ex-title" });
  const [title, setTitle] = createSignal("t1");
  const extra = () => { Reflect.set(globalThis, "s4Calls", (Reflect.get(globalThis, "s4Calls") as number) + 1); return ex(); };
  const [on, setOn] = createSignal(false);
  const [clicks, setClicks] = createSignal(0);
  const [hover, setHover] = createSignal("h1");
  const forwarded = () => ({ title: hover(), "data-k": "v", onClick: () => setClicks(clicks() + 1) });
  const base = { a: "A" };
  const [count, setCount] = createSignal(1);
  const value = createMemo(() => ({ ...base, n: count() }));
  const [cls, setCls] = createSignal({ b: true, c: false });
  const [xs, setXs] = createSignal([2, 3]);
  const [style, setStyle] = createSignal({ color: "blue", width: "10px" });
  const [color, setColor] = createSignal("red");
  const [words, setWords] = createSignal(["w1", "w2"]);
  return <main>
    <button id="s4-label" onClick={() => setLabel("p2")}>label</button>
    <button id="s4-extra" onClick={() => setEx({ title: "ex2", label: "ex-label" })}>extra</button>
    <button id="s4-title" onClick={() => setTitle("t2")}>title</button>
    <Forward label={label()} kind="k1" extra={extra} title={title()} />
    <button id="s6-on" onClick={() => setOn(true)}>on</button>
    <button id="s6-off" onClick={() => setOn(false)}>off</button>
    <Flags id="s6-component" {...(on() ? { disabled: true } : {})} />
    <button id="s6-intrinsic" {...(on() ? { disabled: true } : {})}>a</button>
    <div id="s11-cond" style={on() ? { ...{ color: "green" } } : {}}>cond</div>
    <button id="s7-forward" {...forwarded()} ref={(node: HTMLElement) => node.setAttribute("data-ref", "attached")}>forward</button>
    <output id="s7-clicks">{clicks()}</output>
    <button id="s7-hover" onClick={() => setHover("h2")}>hover</button>
    <p id="s7-children-spread" {...{ children: "spread" }} />
    <p id="s7-children-content" {...{ children: "spread" }}>content</p>
    <div id="s7-static-first" class="a" {...{ class: "b" }} />
    <div id="s7-explicit-last" {...{ title: "spread" }} title="explicit" />
    <button id="s11-count" onClick={() => setCount(count() + 1)}>count</button>
    <ValueChild value={value()} />
    <Nested value={{ inner: { ...base } }} />
    <div id="s11-class" class={["a", { ...cls() }]}>class</div>
    <button id="s11-cls" onClick={() => setCls({ b: false, c: true })}>cls</button>
    <Items items={[count(), ...xs()]} />
    <button id="s11-xs" onClick={() => setXs([4])}>xs</button>
    <Styled style={style()} c={color()} />
    <button id="s11-restyle" onClick={() => setStyle({ color: "yellow", width: "20px" })}>restyle</button>
    <button id="s11-color" onClick={() => setColor("purple")}>color</button>
    <SpreadStyleComputed style={style()} c={color} />
    <SpreadStyleLiteral style={style()} />
    <ObjectChild value={{ ...base, n: count() }} />
    <ArrayChild items={[...xs(), 9]} />
    <p id="a3-words">{[...words(), "!"]}</p>
    <button id="a3-words-update" onClick={() => setWords(["w3"])}>words</button>
  </main>;
}`;
    const read = async (page: Page) => ({
      dom: await dom(page),
      s4Calls: await page.evaluate(() => Reflect.get(globalThis, "s4Calls") as number),
    });
    const observed = await parity({
      source,
      projectId: "spread-sources",
      observe: async (page) => {
        await page.locator("#s4").waitFor({ state: "attached" });
        return walk(
          page,
          [
            "s4-label",
            "s4-extra",
            "s4-title",
            "s6-on",
            "s7-forward",
            "s7-hover",
            "s11-count",
            "s11-cls",
            "s11-xs",
            "s11-restyle",
            "s11-color",
            "a3-words-update",
            "s6-off",
          ],
          read,
        );
      },
    });
    const at = (step: string) => observed[step]!.dom;
    expect(observed.initial).toMatchObject({
      s4Calls: 1,
      dom: {
        s4: { text: "p1|x1|t1", title: "t1" },
        "s6-component": { text: "undefined" },
        "s6-intrinsic": { text: "a" },
        "s11-cond": { text: "cond" },
        "s7-forward": { text: "forward", title: "h1", "data-k": "v", "data-ref": "attached" },
        "s7-clicks": { text: "0" },
        "s7-children-spread": { text: "spread" },
        "s7-children-content": { text: "content" },
        "s7-static-first": { text: "", class: "b" },
        "s7-explicit-last": { text: "", title: "explicit" },
        "s11-value": { text: "A:1" },
        "s11-value-same": { text: "true" },
        // An inline literal value is a fresh object on every read.
        "s11-nested": { text: "A|false" },
        "s11-class": { text: "class", class: "a b" },
        "s11-items": { text: "1,2,3" },
        "s11-style": { text: "styled", style: "color: red; width: 10px;" },
        "a3-style-computed": { text: "computed", style: "color: red; width: 10px;" },
        "a3-style-literal": { text: "literal", style: "color: blue; width: 10px;" },
        "a3-value": { text: "A:1" },
        "a3-value-same": { text: "false" },
        "a3-items": { text: "2,3,9" },
        "a3-words": { text: "w1w2!" },
      },
    });
    // S4: the later source wins per key; extra() runs once per change of its own inputs.
    expect(at("s4-label").s4).toEqual({ text: "p2|x1|t1", title: "t1" });
    expect(observed["s4-label"]!.s4Calls).toBe(1);
    expect(at("s4-extra").s4).toEqual({ text: "ex-label|k1|t1", title: "t1" });
    expect(at("s4-title").s4).toEqual({ text: "ex-label|k1|t2", title: "t2" });
    expect(observed["s6-off"]!.s4Calls).toBe(2);
    // S6
    expect(at("s6-on")).toMatchObject({
      "s6-component": { text: "true" },
      "s6-intrinsic": { text: "a", disabled: "" },
      "s11-cond": { text: "cond", style: "color: green;" },
    });
    expect(at("s6-off")["s6-component"]).toEqual({ text: "undefined" });
    expect(at("s6-off")["s6-intrinsic"]).toEqual({ text: "a" });
    expect(at("s6-off")["s11-cond"]).toEqual({ text: "cond", style: "" });
    // S7
    expect(at("s7-forward")["s7-clicks"]).toEqual({ text: "1" });
    expect(at("s7-hover")["s7-forward"]).toMatchObject({ title: "h2", "data-ref": "attached" });
    // S11
    expect(at("s11-count")).toMatchObject({
      "s11-value": { text: "A:2" },
      "s11-value-same": { text: "true" },
      "s11-items": { text: "2,2,3" },
    });
    expect(at("s11-cls")["s11-class"]).toEqual({ text: "class", class: "a c" });
    expect(at("s11-xs")["s11-items"]).toEqual({ text: "2,4" });
    // The explicit color stays later than the spread style after the style object changes.
    expect(at("s11-restyle")["s11-style"]).toMatchObject({ style: "color: red; width: 20px;" });
    expect(at("s11-color")["s11-style"]).toMatchObject({ style: "color: purple; width: 20px;" });
    // A03: a style object with a spread is never split, so the computed color is applied with the
    // whole object and stays later than the spread after `props.style` changes.
    expect(at("s11-restyle")["a3-style-computed"]).toEqual({
      text: "computed",
      style: "color: red; width: 20px;",
    });
    expect(at("s11-color")["a3-style-computed"]).toEqual({
      text: "computed",
      style: "color: purple; width: 20px;",
    });
    // Babel inlines the literal member as a static style and writes the spread after it, so the
    // spread's own color wins: the reverse of JS later-wins.
    expect(at("s11-restyle")["a3-style-literal"]).toEqual({
      text: "literal",
      style: "color: yellow; width: 20px;",
    });
    expect(at("s11-color")["a3-style-literal"]).toEqual(at("s11-restyle")["a3-style-literal"]);
    // A03: a literal with a spread, written as a component prop value.
    expect(at("s11-count")).toMatchObject({
      "a3-value": { text: "A:2" },
      "a3-value-same": { text: "false" },
    });
    expect(at("s11-count")["a3-items"]).toEqual({ text: "2,3,9" });
    expect(at("s11-xs")["a3-items"]).toEqual({ text: "4,9" });
    expect(at("a3-words-update")["a3-words"]).toEqual({ text: "w3!" });
  }, 60_000);

  it("stores and lists: store, merge, omit, For rows, setter spreads and pending data (S9, S10, S14, S15, S16, S17)", async () => {
    const source = `import { createMemo, createSignal, createStore, For, Loading, merge, omit } from "solid-js";
function Row(props: { label: string; n: number }) {
  return <span id="s9-row">{props.label}:{props.n}</span>;
}
function MergeLeaf(props: { p: string; size: string; label?: string }) {
  return <span id={props.p + "-live"}>{props.size}/{String(props.label)}</span>;
}
function MergeView(props: { p: string; label?: string; size?: string }) {
  const merged = merge({ size: "m" }, props);
  const snap = { ...merged };
  return <p><span id={props.p + "-snap"}>{snap.size}/{String(snap.label)}</span><MergeLeaf {...merged} /></p>;
}
function OmitView(props: { label: string; title: string }) {
  return <p><button id="s10-omit" {...omit(props, "label")}>{props.label}</button><span id="s10-omit-keys">{Object.keys({ ...omit(props, "label") }).join(",")}</span></p>;
}
function ListRow(props: { prefix: string; id: string; v: number }) {
  return <li id={props.prefix + "-" + props.id}>{props.id}:{props.v}</li>;
}
function Profile(props: { name: string; role: string }) {
  return <span id="s17-profile">{props.name}/{props.role}</span>;
}
export function App() {
  const [store, setStore] = createStore({ count: 0, items: ["a"], row: { label: "r1", n: 1 }, attrs: { title: "st1", "data-s": "1" } });
  const snap = { ...store };
  const [size, setSize] = createSignal<string | undefined>(undefined);
  const [label, setLabel] = createSignal("l1");
  const a = { id: "a", v: 1 };
  const b = { id: "b", v: 1 };
  const [rows, setRows] = createSignal([a, b]);
  const [list, setList] = createStore({ name: "n1", list: ["x", "y"] });
  const i1 = { id: "i1" };
  const i2 = { id: "i2" };
  const [items, setItems] = createSignal([i1, i2]);
  const user = createMemo(async () => {
    await new Promise((resolve) => { Reflect.set(globalThis, "s17Resolve", resolve); });
    return { name: "Ada", role: "admin" };
  });
  return <main>
    <span id="s9-snap">{snap.count}|{store.count}</span>
    <span id="s9-items">{[...store.items].join(",")}</span>
    <Row {...store.row} />
    <div id="s9-attrs" {...store.attrs} />
    <button id="s9-write" onClick={() => setStore((s) => { s.count = 1; s.items.push("b"); s.row.label = "r2"; s.attrs.title = "st2"; })}>write</button>
    <MergeView p="s10-merge-undefined" size={size()} label={label()} />
    <MergeView p="s10-merge-default" label={label()} />
    <OmitView label={label()} title={label() + "-title"} />
    <button id="s10-update" onClick={() => { setSize("l"); setLabel("l2"); }}>update</button>
    <ul id="s14-keyed"><For each={rows()}>{(row) => <ListRow prefix="k" {...row} />}</For></ul>
    <ul id="s14-index"><For each={rows()} keyed={false}>{(row) => <ListRow prefix="i" {...row()} />}</For></ul>
    <button id="s14-replace" onClick={() => setRows([b, { id: "c", v: 1 }])}>replace</button>
    <button id="s14-update" onClick={() => setRows(rows().map((row) => (row.id === "b" ? { id: "b", v: 2 } : row)))}>update</button>
    <span id="s15-name">{list.name}</span>
    <span id="s15-list">{list.list.join(",")}</span>
    <button id="s15-clear" onClick={() => setList((s) => ({ ...s, list: [] }))}>clear</button>
    <button id="s15-rename" onClick={() => setList((s) => { s.name = "n2"; })}>rename</button>
    <ul id="s16"><For each={items()}>{(item) => <li id={"s16-" + item.id}>{item.id}</li>}</For></ul>
    <button id="s16-add" onClick={() => setItems([...items(), { id: "i" + (items().length + 1) }])}>add</button>
    <Loading fallback={<i id="s17-fallback">loading</i>}><Profile {...user()} /></Loading>
  </main>;
}`;
    const observed = await parity({
      source,
      projectId: "spread-stores",
      observe: async (page) => {
        await page.locator("#s17-fallback").waitFor({ state: "attached" });
        const pending = await dom(page);
        await page.evaluate(() => (Reflect.get(globalThis, "s17Resolve") as () => void)());
        await page.locator("#s17-profile").waitFor({ state: "attached" });
        await page.evaluate(() =>
          Reflect.set(globalThis, "s16First", document.querySelector("#s16-i1")),
        );
        const steps = await walk(
          page,
          [
            "s9-write",
            "s10-update",
            "s14-replace",
            "s14-update",
            "s15-clear",
            "s15-rename",
            "s16-add",
          ],
          dom,
        );
        const s16Retained = await page.evaluate(
          () => Reflect.get(globalThis, "s16First") === document.querySelector("#s16-i1"),
        );
        return { pending, steps, s16Retained };
      },
    });
    expect(observed.pending["s17-fallback"]).toEqual({ text: "loading" });
    expect(observed.pending["s17-profile"]).toBeUndefined();
    expect(observed.steps.initial).toMatchObject({
      "s17-profile": { text: "Ada/admin" },
      "s9-snap": { text: "0|0" },
      "s9-items": { text: "a" },
      "s9-row": { text: "r1:1" },
      "s9-attrs": { text: "", title: "st1", "data-s": "1" },
      // An explicit undefined overrides merge's default; a missing key does not.
      "s10-merge-undefined-snap": { text: "/l1" },
      "s10-merge-undefined-live": { text: "/l1" },
      "s10-merge-default-snap": { text: "m/l1" },
      "s10-merge-default-live": { text: "m/l1" },
      "s10-omit": { text: "l1", title: "l1-title" },
      "s10-omit-keys": { text: "title" },
      "s14-keyed": { text: "a:1b:1" },
      "s14-index": { text: "a:1b:1" },
      "s15-name": { text: "n1" },
      "s15-list": { text: "x,y" },
      s16: { text: "i1i2" },
    });
    expect(observed.steps["s9-write"]).toMatchObject({
      "s9-snap": { text: "0|1" },
      "s9-items": { text: "a,b" },
      "s9-row": { text: "r2:1" },
      "s9-attrs": { text: "", title: "st2", "data-s": "1" },
    });
    expect(observed.steps["s10-update"]).toMatchObject({
      "s10-merge-undefined-snap": { text: "/l1" },
      "s10-merge-undefined-live": { text: "l/l2" },
      "s10-merge-default-snap": { text: "m/l1" },
      "s10-merge-default-live": { text: "m/l2" },
      "s10-omit": { text: "l2", title: "l2-title" },
    });
    expect(observed.steps["s14-replace"]).toMatchObject({
      "s14-keyed": { text: "b:1c:1" },
      "s14-index": { text: "b:1c:1" },
    });
    expect(observed.steps["s14-update"]).toMatchObject({
      "s14-keyed": { text: "b:2c:1" },
      "s14-index": { text: "b:2c:1" },
    });
    expect(observed.steps["s15-clear"]).toMatchObject({
      "s15-name": { text: "n1" },
      "s15-list": { text: "" },
    });
    expect(observed.steps["s15-rename"]).toMatchObject({ "s15-name": { text: "n2" } });
    expect(observed.steps["s16-add"].s16).toEqual({ text: "i1i2i3" });
    expect(observed.s16Retained).toBe(true);
  }, 60_000);

  it("across executors: spreads between interpreted and ESM components (S12)", async () => {
    const esmChild =
      "export function EsmChild(props: { id: string; label: string; n: number }) { return <span id={props.id}>{props.label}:{props.n}</span>; }";
    const parent =
      'export function Parent(props: { id: string; label: string }) { const [count, setCount] = createSignal(0); return <p><button id="s12-count" onClick={() => setCount(count() + 1)}>+</button><EsmChild {...props} n={count()} /></p>; }';
    const interpretedChild =
      'export function InterpretedChild(props: { id: string; label: string; n: number }) { return <p><span {...props}>{props.label}:{props.n}</span><i id={props.id + "-json"}>{JSON.stringify({ ...props })}</i></p>; }';
    const esmParent =
      'export function EsmParent(props: { label: string }) { const [n, setN] = createSignal(0); return <p><button id="s12-n" onClick={() => setN(n() + 1)}>+</button><InterpretedChild {...props} id="s12-interpreted-child" n={n()} /></p>; }';
    const app =
      'export function App() { const [label, setLabel] = createSignal("first"); return <main><button id="s12-label" onClick={() => setLabel("second")}>label</button><Parent id="s12-esm-child" label={label()} /><EsmParent label={label()} /></main>; }';
    // In the interpreted arm, main.tsx, parent.tsx and interpreted-child.tsx are interpreted.
    const source = {
      "app/esm-child.tsx": `"use esm"; ${esmChild}`,
      "app/parent.tsx": `import { createSignal } from "solid-js"; import { EsmChild } from "./esm-child"; ${parent}`,
      "app/interpreted-child.tsx": interpretedChild,
      "app/esm-parent.tsx": `"use esm"; import { createSignal } from "solid-js"; import { InterpretedChild } from "./interpreted-child"; ${esmParent}`,
      "app/main.tsx": `import { createSignal } from "solid-js"; import { Parent } from "./parent"; import { EsmParent } from "./esm-parent"; ${app}`,
    };
    const stockSource = `import { createSignal } from "solid-js";
${esmChild}
${parent}
${interpretedChild}
${esmParent}
${app}`;
    const observed = await parity({
      source,
      stockSource,
      projectId: "spread-executors",
      observe: async (page) => {
        await page.locator("#s12-esm-child").waitFor({ state: "attached" });
        return walk(page, ["s12-count", "s12-n", "s12-label"], dom);
      },
    });
    expect(observed.initial).toMatchObject({
      "s12-esm-child": { text: "first:0" },
      "s12-interpreted-child": { text: "first:0", label: "first", n: "0" },
      "s12-interpreted-child-json": {
        text: '{"label":"first","id":"s12-interpreted-child","n":0}',
      },
    });
    expect(observed["s12-label"]).toMatchObject({
      "s12-esm-child": { text: "second:1" },
      "s12-interpreted-child": { text: "second:1", label: "second", n: "1" },
      "s12-interpreted-child-json": {
        text: '{"label":"second","id":"s12-interpreted-child","n":1}',
      },
    });
  }, 60_000);
});
