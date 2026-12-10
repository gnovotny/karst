/**
 * Solid context runtime parity in Chrome: each fixture runs under stock Solid, the Karst ESM
 * client and the interpreted client (`ssr: false`), and every arm must observe the same
 * DOM text, before and after interactions.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import { parity, texts } from "./native-browser-differential";

describe("Solid context parity across stock, ESM and interpreted clients", () => {
  it("default form and nested providers: nearest provider wins, the default applies outside", async () => {
    const source = `import { createContext, useContext } from "solid-js";
const Theme = createContext("light");
function Read(props: { id: string }) { return <span id={props.id}>{useContext(Theme)}</span>; }
function ReadInBody(props: { id: string }) { const theme = useContext(Theme); return <span id={props.id}>{theme}</span>; }
export function App() {
  return <main>
    <Theme value="dark"><Read id="inside" /></Theme>
    <Read id="outside" />
    <Theme value="outer">
      <ReadInBody id="outer-before" />
      <Theme value="inner"><Read id="inner" /><ReadInBody id="inner-body" /></Theme>
      <Read id="outer-after" />
    </Theme>
  </main>;
}`;
    expect(await parity({ source, projectId: "context-static", observe: texts })).toEqual({
      inside: "dark",
      outside: "light",
      "outer-before": "outer",
      inner: "inner",
      "inner-body": "inner",
      "outer-after": "outer",
    });
  }, 60_000);

  it("a default-less context without a provider throws ContextNotFoundError into Errored", async () => {
    const source = `import { createContext, useContext, Errored } from "solid-js";
import { ContextNotFoundError } from "@solidjs/signals";
const Session = createContext<string>();
function Read() { return <span id="provided">{useContext(Session)}</span>; }
export function App() {
  return <main>
    <Errored fallback={(error) => <p id="caught">{error() instanceof ContextNotFoundError ? "not found" : "other"}</p>}>
      <span id="missing">{useContext(Session)}</span>
    </Errored>
    <Session value="present"><Read /></Session>
  </main>;
}`;
    expect(await parity({ source, projectId: "context-missing", observe: texts })).toEqual({
      caught: "not found",
      provided: "present",
    });
  }, 60_000);

  // The error here is ContextNotFoundError, but any throw from a child component's render behaves
  // the same. Each Karst component has its own automatic boundary inside the authored one; it
  // hands the error to the authored Errored, as stock Solid does (automatic component boundaries,
  // [HUMAN] 2026-10-21), and Karst still reports it once (reports under an app Errored, [HUMAN]
  // 2026-12-04). The ESM and interpreted reports differ in code, so the arms compare the count.
  it("a missing provider read in a child component under Errored reaches the authored fallback", async () => {
    const source = `import { createContext, useContext, Errored } from "solid-js";
const Session = createContext<string>();
function Read() { const session = useContext(Session); return <span id="missing">{session}</span>; }
export function App() {
  return <main><Errored fallback={<p id="caught">caught</p>}><Read /></Errored></main>;
}`;
    const observe = async (page: Page) => ({
      caught: await page.locator("#caught").count(),
      contained: await page.locator("[data-component-error]").count(),
      reports: await page.evaluate(
        () => ((Reflect.get(globalThis, "__NATIVE_DIAGNOSTICS") ?? []) as unknown[]).length,
      ),
    });
    expect(await parity({ source, projectId: "context-missing-child", observe })).toEqual({
      caught: 1,
      contained: 0,
      reports: 1,
    });
  }, 60_000);

  it("contexts cross ESM and interpreted module boundaries", async () => {
    const theme =
      'import { createContext } from "solid-js"; export const Theme = createContext("theme default");';
    const session =
      'import { createContext } from "solid-js"; export const Session = createContext("session default");';
    const scope =
      'export function SessionScope(props: ParentProps) { return <Session value="scoped">{props.children}</Session>; }';
    const readers =
      'export function Readers(props: { prefix: string }) { return <p><span id={props.prefix + "-theme"}>{useContext(Theme)}</span><span id={props.prefix + "-session"}>{useContext(Session)}</span></p>; }';
    const esmReader =
      "export function EsmReader(props: { id: string }) { return <span id={props.id}>{useContext(Session)}</span>; }";
    const app = `export function App() {
  return <main>
    <Theme value="theme provided"><SessionScope><Readers prefix="in" /><EsmReader id="esm-in" /></SessionScope></Theme>
    <Readers prefix="out" /><EsmReader id="esm-out" />
  </main>;
}`;
    const source = {
      "app/theme.ts": `"use esm"; ${theme}`,
      "app/session.ts": session,
      "app/scope.tsx": `import type { ParentProps } from "solid-js"; import { Session } from "./session"; ${scope}`,
      "app/readers.tsx": `import { useContext } from "solid-js"; import { Theme } from "./theme"; import { Session } from "./session"; ${readers}`,
      "app/esm-reader.tsx": `"use esm"; import { useContext } from "solid-js"; import { Session } from "./session"; ${esmReader}`,
      "app/main.tsx": `import { Theme } from "./theme"; import { SessionScope } from "./scope"; import { Readers } from "./readers"; import { EsmReader } from "./esm-reader"; ${app}`,
    };
    const stockSource = `import { createContext, useContext, type ParentProps } from "solid-js";
${theme.replace(/^import[^;]*;/, "")}
${session.replace(/^import[^;]*;/, "")}
${scope}
${readers}
${esmReader}
${app}`;
    expect(
      await parity({ source, stockSource, projectId: "context-modules", observe: texts }),
    ).toEqual({
      "in-theme": "theme provided",
      "in-session": "scoped",
      "esm-in": "scoped",
      "out-theme": "theme default",
      "out-session": "session default",
      "esm-out": "session default",
    });
  }, 60_000);

  it("an authored Errored takes a child component's error across ESM and interpreted modules", async () => {
    const broken =
      'export function Broken(): any { const value: any = undefined; return <span id="broken">{value.missing}</span>; }';
    const esmBroken =
      'export function EsmBroken(): any { const value: any = undefined; return <span id="esm-broken">{value.missing}</span>; }';
    const wrap =
      'export function Wrap() { return <Errored fallback={<p id="interpreted-over-esm">caught</p>}><EsmBroken /></Errored>; }';
    const app =
      'export function App() { return <main><Errored fallback={<p id="esm-over-interpreted">caught</p>}><Broken /></Errored><Wrap /></main>; }';
    const source = {
      "app/broken.tsx": broken,
      "app/esm-broken.tsx": `"use esm"; ${esmBroken}`,
      "app/wrap.tsx": `import { Errored } from "solid-js"; import { EsmBroken } from "./esm-broken"; ${wrap}`,
      "app/main.tsx": `"use esm"; import { Errored } from "solid-js"; import { Broken } from "./broken"; import { Wrap } from "./wrap"; ${app}`,
    };
    const stockSource = `import { Errored } from "solid-js";\n${broken}\n${esmBroken}\n${wrap}\n${app}`;
    const observe = async (page: Page) => ({
      esmOverInterpreted: await page.locator("#esm-over-interpreted").count(),
      interpretedOverEsm: await page.locator("#interpreted-over-esm").count(),
      contained: await page.locator("[data-component-error]").count(),
      reports: await page.evaluate(
        () => ((Reflect.get(globalThis, "__NATIVE_DIAGNOSTICS") ?? []) as unknown[]).length,
      ),
    });
    expect(
      await parity({ source, stockSource, projectId: "errored-mixed-executors", observe }),
    ).toEqual({
      esmOverInterpreted: 1,
      interpretedOverEsm: 1,
      contained: 0,
      reports: 2,
    });
  }, 60_000);

  it("an accessor value stays reactive; a read value is the provider's first value", async () => {
    const source = `import { createContext, createSignal, useContext } from "solid-js";
const Count = createContext<() => number>(() => -1);
const Snapshot = createContext<number>(-1);
function ReadAccessor() { const count = useContext(Count); return <span id="accessor">{count()}</span>; }
function ReadSnapshot() { const value = useContext(Snapshot); return <span id="snapshot">{value}</span>; }
function ReadSnapshotInline() { return <span id="snapshot-inline">{useContext(Snapshot)}</span>; }
export function App() {
  const [count, setCount] = createSignal(0);
  return <main>
    <button id="increment" onClick={() => setCount(count() + 1)}>+</button>
    <span id="direct">{count()}</span>
    <Count value={count}><ReadAccessor /></Count>
    <Snapshot value={count()}><ReadSnapshot /><ReadSnapshotInline /></Snapshot>
  </main>;
}`;
    const observed = await parity({
      source,
      projectId: "context-reactive",
      observe: async (page) => {
        const initial = await texts(page);
        await page.locator("#increment").click();
        await page.locator("#direct").getByText("1", { exact: true }).waitFor();
        const once = await texts(page);
        await page.locator("#increment").click();
        await page.locator("#direct").getByText("2", { exact: true }).waitFor();
        return { initial, once, twice: await texts(page) };
      },
    });
    expect(observed.initial).toMatchObject({
      accessor: "0",
      snapshot: "0",
      "snapshot-inline": "0",
    });
    // The provider stores \`value\` once, when it mounts: a read value stays the first one.
    expect(observed.twice).toEqual({
      direct: "2",
      accessor: "2",
      snapshot: "0",
      "snapshot-inline": "0",
      increment: "+",
    });
  }, 60_000);

  it("a provider per For row shadows the outer provider through reorder and append", async () => {
    const source = `import { createContext, createSignal, useContext, For } from "solid-js";
const Outer = createContext("no outer");
const Row = createContext("no row");
function Cell() { return <li>{useContext(Outer)}/{useContext(Row)}</li>; }
export function App() {
  const [rows, setRows] = createSignal(["a", "b"]);
  return <main>
    <button id="reverse" onClick={() => setRows(rows().slice().reverse())}>reverse</button>
    <button id="append" onClick={() => setRows(rows().concat(["c"]))}>append</button>
    <Outer value="outer"><ul id="rows"><For each={rows()}>{(row) => <Row value={row}><Cell /></Row>}</For></ul></Outer>
  </main>;
}`;
    const rows = (page: Page) => page.locator("#rows li").allTextContents();
    const observed = await parity({
      source,
      projectId: "context-rows",
      observe: async (page) => {
        const initial = await rows(page);
        await page.locator("#reverse").click();
        await page.locator("#rows li").first().getByText("outer/b", { exact: true }).waitFor();
        const reversed = await rows(page);
        await page.locator("#append").click();
        await page.locator("#rows li").nth(2).waitFor();
        return { initial, reversed, appended: await rows(page) };
      },
    });
    expect(observed).toEqual({
      initial: ["outer/a", "outer/b"],
      reversed: ["outer/b", "outer/a"],
      appended: ["outer/b", "outer/a", "outer/c"],
    });
  }, 60_000);

  it("a provider around a retained library component reaches the component's descendants", async () => {
    const source = `import { createContext, createSignal, useContext } from "solid-js";
import { Button } from "@kobalte/core/button";
const Label = createContext("default");
function Read(props: { id: string }) { return <span id={props.id}>{useContext(Label)}</span>; }
export function App() {
  const [count, setCount] = createSignal(0);
  return <main>
    <Label value="around"><Button id="around" onClick={() => setCount(count() + 1)}><Read id="around-read" /></Button></Label>
    <Button id="within"><Label value="within"><Read id="within-read" /></Label></Button>
    <Button id="bare"><Read id="bare-read" /></Button>
    <span id="count">{count()}</span>
  </main>;
}`;
    const observed = await parity({
      source,
      projectId: "context-library",
      ecosystemSpecifiers: ["@kobalte/core/button"],
      ecosystemResolveDir: fileURLToPath(new URL("../../catalog", import.meta.url)),
      observe: async (page) => {
        await page.locator("#around-read").waitFor({ state: "attached" });
        const initial = await texts(page);
        await page.locator("#around").click();
        await page.locator("#count").getByText("1", { exact: true }).waitFor();
        return { initial, clicked: await texts(page) };
      },
    });
    expect(observed.initial).toMatchObject({
      "around-read": "around",
      "within-read": "within",
      "bare-read": "default",
    });
    expect(observed.clicked).toMatchObject({ "around-read": "around", count: "1" });
  }, 60_000);

  it("setContext and getContext from @solidjs/signals reach a solid-js context", async () => {
    const source = `import { createContext } from "solid-js";
import { getContext, setContext } from "@solidjs/signals";
const Theme = createContext("light");
function Read(props: { id: string }) { return <span id={props.id}>{getContext(Theme)}</span>; }
function Local(props: { id: string }) { setContext(Theme, "local"); return <span id={props.id}>{getContext(Theme)}</span>; }
export function App() {
  return <main>
    <Theme value="dark"><Read id="inside" /></Theme>
    <Read id="outside" />
    <Local id="local" />
  </main>;
}`;
    expect(await parity({ source, projectId: "context-signals", observe: texts })).toEqual({
      inside: "dark",
      outside: "light",
      local: "local",
    });
  }, 60_000);

  it("a library component's write to its own props lands, as on stock props", async () => {
    // solid-three's `useRef`: assign the element to `props.ref` when `ref` is not a function.
    const root = await mkdtemp(join(tmpdir(), "karst-props-writer-"));
    try {
      const pkg = join(root, "node_modules/props-writer");
      await mkdir(pkg, { recursive: true });
      await writeFile(
        join(pkg, "package.json"),
        JSON.stringify({
          name: "props-writer",
          version: "1.0.0",
          type: "module",
          main: "index.js",
        }),
      );
      await writeFile(
        join(pkg, "index.js"),
        `import { createEffect, createRenderEffect } from "solid-js";
export function Writer(props) {
  const el = document.createElement("output");
  el.id = props.id;
  createRenderEffect(() => el, (value) => { if (typeof props.ref !== "function") props.ref = value; });
  createEffect(() => el, () => { el.textContent = props.ref === el ? "own" : String(props.ref); });
  return el;
}
`,
      );
      const source = `import { Writer } from "props-writer";
export function App() {
  return <main><Writer id="writer" /></main>;
}`;
      expect(
        await parity({
          source,
          projectId: "props-writer",
          ecosystemSpecifiers: ["props-writer"],
          ecosystemResolveDir: root,
          observe: async (page) => {
            await page.locator("#writer").getByText("own").waitFor();
            return texts(page);
          },
        }),
      ).toEqual({ writer: "own" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
