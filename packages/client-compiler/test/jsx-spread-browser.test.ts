import { expect, test } from "vitest";
import type { Page } from "playwright";
import { fileURLToPath } from "node:url";
import {
  typecheckProjectFiles,
  TYPECHECK_TSCONFIG,
  formatDiagnostics,
} from "@karst/nf-transform/testing";
import { parity } from "./native-browser-differential";
import { deriveProject } from "../../authoring/src/project-derive";

const SOURCE = `import { createSignal, For, Show, type ParentProps } from "solid-js";
import { Button, type ButtonRootProps } from "@kobalte/core/button";

function SaveButton(props: ButtonRootProps) { return <Button {...props}>Save</Button>; }
function Children(props: ParentProps) { return <p id="children">{props.children}</p>; }
function makeProps(onClick: () => void) { return { onClick, title: "factory" }; }

export function App() {
  const [title, setTitle] = createSignal("first");
  const [count, setCount] = createSignal(0);
  const [visible, setVisible] = createSignal(true);
  const first = { id: "a" };
  const second = { id: "b" };
  const third = { id: "c" };
  const [rows, setRows] = createSignal([first, second]);
  function increment() { setCount(n => n + 1); }
  function ref(node: HTMLElement) { node.setAttribute("data-ref", "attached"); }
  const bag = Object.defineProperty({ id: "getter", title: "" }, "title", {
    enumerable: true, get: () => title(),
  });
  return <main>
    <SaveButton {...{ id: "save", title: title(), onClick: increment, ref }} />
    <button {...bag} {...makeProps(increment)} title={title()}>Getter</button>
    <button id="change" onClick={() => setTitle("second")}>Change</button>
    <button id="toggle" onClick={() => setVisible(value => !value)}>Toggle</button>
    <button id="rows-change" onClick={() => setRows([second, third])}>Rows</button>
    <output id="count">{count()}</output>
    <Children {...{ children: "spread" }}>content</Children>
    <Show {...{ when: visible(), fallback: <p id="fallback">fallback</p>, children: <p id="shown">shown</p> }} />
    <ul><For {...{ each: rows(), keyed: true, children: (row: { id: string }) => <li id={"row-" + row.id}>{row.id}</li> }} /></ul>
    <svg><circle {...{ cx: 4, cy: 5, r: 3 }} /></svg>
  </main>;
}`;

async function read(page: Page) {
  return page.evaluate(() => ({
    title: document.querySelector("#save")?.getAttribute("title"),
    ref: document.querySelector("#save")?.getAttribute("data-ref"),
    getter: document.querySelector("#getter")?.getAttribute("title"),
    children: document.querySelector("#children")?.textContent,
    count: document.querySelector("#count")?.textContent,
    shown: document.querySelector("#shown") !== null,
    fallback: document.querySelector("#fallback")?.textContent ?? null,
    rows: [...document.querySelectorAll("li")].map((node) => node.id),
    circle: document.querySelector("circle")?.getAttribute("cx"),
  }));
}

function checkSourceTypes(source: string): void {
  const diagnostics = typecheckProjectFiles(
    [{ path: "app.tsx", text: source }],
    "",
    "spread-browser-types-",
    {
      jsx: "react-jsx",
      jsxImportSource: "@solidjs/web",
      paths: {
        ...TYPECHECK_TSCONFIG.compilerOptions.paths,
        "@kobalte/core/button": [
          fileURLToPath(
            new URL(
              "../../catalog/node_modules/@kobalte/core/dist/button/index.d.ts",
              import.meta.url,
            ),
          ),
        ],
      },
    },
  );
  expect(formatDiagnostics(diagnostics)).toBe("");
}

test("typed forwarding, ordered spreads and platform slots match installed Solid in Chrome", async () => {
  checkSourceTypes(SOURCE);
  await deriveProject([{ path: "app/main.tsx", source: SOURCE }]);
  const observed = await parity({
    source: SOURCE,
    projectId: "jsx-spread",
    ecosystemSpecifiers: ["@kobalte/core/button"],
    ecosystemResolveDir: fileURLToPath(new URL("../../catalog", import.meta.url)),
    async observe(page) {
      await page.locator("#save").waitFor({ state: "attached" });
      const initial = await read(page);
      await page.locator("#save").click();
      await page.locator("#getter").click();
      await page.locator("#change").click();
      const changed = await read(page);
      await page.evaluate(() => {
        Reflect.set(globalThis, "__spreadRow", document.querySelector("#row-b"));
      });
      await page.locator("#rows-change").click();
      await page.locator("#row-c").waitFor({ state: "attached" });
      const retainedRow = await page.evaluate(
        () => Reflect.get(globalThis, "__spreadRow") === document.querySelector("#row-b"),
      );
      await page.locator("#toggle").click();
      await page.locator("#fallback").waitFor({ state: "attached" });
      return { initial, changed, final: await read(page), retainedRow };
    },
  });
  expect(observed.initial).toMatchObject({
    title: "first",
    ref: "attached",
    children: "content",
    circle: "4",
  });
  expect(observed.changed).toMatchObject({ title: "second", getter: "second", count: "2" });
  expect(observed.final).toMatchObject({
    shown: false,
    fallback: "fallback",
    rows: ["row-b", "row-c"],
  });
  expect(observed.retainedRow).toBe(true);
}, 120_000);

test.each([false, true, "selector", "omitted"] as const)(
  "opaque For spread captures native keyed=%s without extra reads",
  async (mode) => {
    const initial =
      mode === "selector"
        ? '(row: { id: string }) => { trace.push("id:" + row.id); return row.id; }'
        : String(mode === "omitted" ? true : mode);
    const changed =
      mode === "selector"
        ? '(row: { id: string }) => { trace.push("changed:" + row.id); return "same"; }'
        : String(!mode);
    const row = mode === true || mode === "omitted" ? "row" : "row()";
    const source = `import { createSignal, For } from "solid-js";
export function App() {
  const trace: string[] = [];
  Reflect.set(globalThis, "spreadTrace", trace);
  const first = { id: "a" };
  const second = { id: "b" };
  const third = { id: "c" };
  const [rows, setRows] = createSignal([first, second]);
  const [pick, setPick] = createSignal<${mode === "selector" ? "(row: { id: string }) => string" : "boolean"}>(${mode === "selector" ? `() => (${initial})` : initial});
  const options = Object.defineProperties({ each: rows()${mode === "omitted" ? "" : `, keyed: ${mode === "selector" ? initial : `${mode} as const`}`} }, {
    each: { enumerable: true, get: () => rows() },
    ${mode === "omitted" ? "" : 'keyed: { enumerable: true, get: () => { trace.push("keyed"); return pick(); } },'}
  });
  return <main>
    <button id="change" onClick={() => { setPick(() => ${changed}); setRows([second, third]); }}>change</button>
    <ul><For {...options}>{row => <li id={"row-" + ${row}.id}>{${row}.id}</li>}</For></ul>
  </main>;
}`;
    checkSourceTypes(source);
    await deriveProject([{ path: "app/main.tsx", source }]);
    const observed = await parity({
      source,
      projectId: "jsx-spread-for",
      async observe(page) {
        await page.locator("#row-a").waitFor({ state: "attached" });
        const initialTrace = await page.evaluate(() => [...Reflect.get(globalThis, "spreadTrace")]);
        await page.evaluate(
          (id) => Reflect.set(globalThis, "spreadRetained", document.querySelector(id)),
          mode === false ? "#row-a" : "#row-b",
        );
        await page.locator("#change").click();
        await page.locator("#row-c").waitFor({ state: "attached" });
        return {
          initialTrace,
          ...(await page.evaluate(() => ({
            trace: [...Reflect.get(globalThis, "spreadTrace")],
            rows: [...document.querySelectorAll("li")].map((node) => node.textContent),
            retained:
              Reflect.get(globalThis, "spreadRetained") === document.querySelector("#row-b"),
          }))),
        };
      },
    });
    expect(observed.rows).toEqual(["b", "c"]);
    expect(observed.retained).toBe(true);
  },
  120_000,
);

test("spread-supplied Switch, Loading, Reveal and Errored props retain native settlement", async () => {
  const source = `import { createSignal, createMemo, Switch, Match, Loading, Reveal, Errored } from "solid-js";
function AsyncText() {
  const ready = createMemo(async () => { await new Promise(resolve => { Reflect.set(globalThis, "spreadResolve", resolve); }); return "ready"; });
  return <span id="ready">{ready()}</span>;
}
function Bomb(props: { explode: boolean }) {
  const text = createMemo(() => { if (props.explode) throw new Error("boom"); return "safe"; });
  // An authored boundary inside the component handles errors before its automatic boundary.
  return <Errored {...{ fallback: (error: () => unknown) => <b id="error">{String(error())}</b> }}>
    <span id="safe">{text()}</span>
  </Errored>;
}
export function App() {
  const [visible, setVisible] = createSignal(true);
  const [explode, setExplode] = createSignal(false);
  return <main>
    <button id="toggle" onClick={() => setVisible(false)}>toggle</button>
    <button id="explode" onClick={() => setExplode(true)}>explode</button>
    <Switch {...{ fallback: <b id="switch-fallback">empty</b> }}>
      <Match {...{ when: visible() }}><b id="match">match</b></Match>
    </Switch>
    <Reveal {...{ order: "together" }}>
      <Loading {...{ fallback: <i id="loading">waiting</i> }}><AsyncText /></Loading>
    </Reveal>
    <Bomb explode={explode()} />
  </main>;
}`;
  checkSourceTypes(source);
  await deriveProject([{ path: "app/main.tsx", source }]);
  const observed = await parity({
    source,
    projectId: "jsx-spread-boundaries",
    async observe(page) {
      await page.locator("#loading").waitFor({ state: "attached" });
      const initial = await page.locator("main").textContent();
      await page.evaluate(() => Reflect.get(globalThis, "spreadResolve")("ready"));
      await page.locator("#ready").waitFor({ state: "attached" });
      await page.locator("#toggle").click();
      await page.locator("#switch-fallback").waitFor({ state: "attached" });
      await page.locator("#explode").click();
      await page.locator("#error").waitFor({ state: "attached" });
      return {
        initial,
        ready: await page.locator("#ready").textContent(),
        fallback: await page.locator("#switch-fallback").textContent(),
        error: await page.locator("#error").textContent(),
      };
    },
  });
  expect(observed).toMatchObject({ ready: "ready", fallback: "empty", error: "Error: boom" });
}, 120_000);
