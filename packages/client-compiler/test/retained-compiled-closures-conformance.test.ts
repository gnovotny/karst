/**
 * Retained compiled closures: one admitted source is compiled by Karst and
 * by the stock Solid JSX backend, then driven through the same Chrome trace.
 * Primitive and managed-submission behavior remain in their owning files.
 */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import type { NormProject } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { clientInputForRevision } from "../src";
import {
  assertStrictInstalledSource,
  runNativeBrowserDifferential,
} from "./native-browser-differential";

const SOURCE = `import { createSignal, For, onCleanup, Show } from "solid-js";

type ModuleHandle = {
  values: string[];
};

function makeModuleHandle(): ModuleHandle {
  return {
    values: ["module"],
  };
}

const moduleHandle = makeModuleHandle();

function subscribe(read: () => string, record: (entry: string) => string): () => void {
  record("subscribe:" + read());
  return () => record("unsubscribe:" + read());
}

function makeHandler(
  id: string,
  marker: { readonly value: string },
  record: (entry: string) => string,
): () => void {
  record("factory:" + id);
  return () => record("factory-event:" + id + ":" + marker.value);
}

function makeRowHandle(id: string, record: (entry: string) => string): { readonly id: string } {
  record("row-init:" + id);
  return { id };
}

function Panel(props: { readonly id: string; readonly record: (entry: string) => string }) {
  let input: HTMLInputElement | undefined;
  function read() { return "read:" + props.id; }
  const unsubscribe = subscribe(read, props.record);
  function cleanup() {
    props.record("cleanup:" + props.id);
    unsubscribe();
    const latest = props.record("cleanup-settled:" + props.id);
    input?.ownerDocument.body.setAttribute("data-retained-trace", latest);
  }
  onCleanup(cleanup);

  const marker = { value: "marker-" + props.id };
  const handler = makeHandler(props.id, marker, props.record);
  const firstMethod = moduleHandle.values.at;
  function readModule() {
    props.record(
      "module:" + props.id + ":" + moduleHandle.values.at(0) + ":" +
        (firstMethod === moduleHandle.values.at),
    );
  }
  function readRef() {
    props.record("ref-read:" + props.id + ":" + (input?.value ?? "missing"));
  }
  function writeRef() {
    if (input) input.value = "written-" + props.id;
    props.record("ref-write:" + props.id + ":" + (input?.value ?? "missing"));
  }

  if (true) {
    const nested = { value: "nested-" + props.id };
    function namedNested() {
      props.record("nested-named:" + nested.value);
    }
    return <section id={"panel-" + props.id}>
      <input id={"input-" + props.id} ref={(element) => { input = element; }} />
      <button id={"ref-read-" + props.id} onClick={readRef}>read ref</button>
      <button id={"ref-write-" + props.id} onClick={writeRef}>write ref</button>
      <button id={"factory-" + props.id} onClick={handler}>factory</button>
      <button id={"module-" + props.id} onClick={readModule}>module</button>
      <button
        id={"nested-inline-" + props.id}
        onClick={() => props.record("nested-inline:" + nested.value)}
      >inline</button>
      <button id={"nested-named-" + props.id} onClick={namedNested}>named</button>
    </section>;
  }
  return <section id={"unreachable-" + props.id}>unreachable</section>;
}

export function App() {
  const [trace, setTrace] = createSignal("");
  const [showA, setShowA] = createSignal(true);
  const firstRow = { id: "one" };
  const secondRow = { id: "two" };
  const [rows, setRows] = createSignal([firstRow, secondRow]);
  function record(entry: string): string {
    let next = "";
    setTrace((current) => {
      next = current + entry + "|";
      return next;
    });
    return next;
  }
  function removeFirst() { setRows([secondRow]); }
  return <main>
    <button id="hide-a" onClick={() => setShowA(false)}>hide a</button>
    <button id="show-a" onClick={() => setShowA(true)}>show a</button>
    <button id="remove-one" onClick={removeFirst}>remove one</button>
    <Show when={showA()}><Panel id="a" record={record} /></Show>
    <Panel id="b" record={record} />
    <div id="rows">
      <For each={rows()}>{(row) => {
        let rowButton: HTMLButtonElement | undefined;
        const rowHandle = makeRowHandle(row.id, record);
        function rowHandler() { record("row-event:" + rowHandle.id); }
        function rowCleanup() {
          const latest = record("row-cleanup:" + rowHandle.id);
          rowButton?.ownerDocument.body.setAttribute("data-retained-trace", latest);
        }
        onCleanup(rowCleanup);
        return <button
          id={"row-" + row.id}
          ref={(element) => { rowButton = element; }}
          onClick={rowHandler}
        >{row.id}</button>;
      }}</For>
    </div>
    <span id="retained-trace">{trace()}</span>
  </main>;
}
`;

function traceOf(value: string | null | undefined): string[] {
  return (value ?? "").split("|").filter(Boolean);
}

function counts(entries: readonly string[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const entry of entries) result[entry] = (result[entry] ?? 0) + 1;
  return result;
}

async function admittedInputFor(source: string) {
  const derived = await deriveProject([{ path: "app/main.tsx", source }]);
  const project: NormProject = {
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
  };
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: "retained-compiled-closures",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      derived,
      Object.freeze({
        sessionId: "retained-compiled-closures-conformance",
        walEpoch: "retained-compiled-closures-conformance-v1",
        seq: 0,
        projectId: `npr2_b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ),
  });
  if (input === undefined) throw new Error("clientInputForRevision returned undefined");
  return input;
}

async function read(page: Page) {
  return page.evaluate(() => ({
    trace: (document.querySelector("#retained-trace")?.textContent ?? "")
      .split("|")
      .filter(Boolean),
    inputA: (document.querySelector("#input-a") as HTMLInputElement | null)?.value ?? null,
    inputB: (document.querySelector("#input-b") as HTMLInputElement | null)?.value ?? null,
    rows: [...document.querySelectorAll("#rows button")].map((node) => node.textContent),
  }));
}

async function observe(page: Page) {
  try {
    await page.locator("#factory-a").waitFor({ state: "attached", timeout: 2_000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      html: document.querySelector("#root")?.innerHTML,
      diagnostics: (globalThis as unknown as { __NATIVE_DIAGNOSTICS?: unknown })
        .__NATIVE_DIAGNOSTICS,
    }));
    throw new Error(
      `retained closure app did not mount: ${JSON.stringify(state)} (${String(error)})`,
    );
  }
  const initial = await read(page);

  await page.locator("#input-a").fill("alpha");
  await page.locator("#input-b").fill("beta");
  await page.locator("#ref-read-a").click();
  await page.locator("#ref-read-b").click();
  await page.locator("#ref-write-a").click();
  await page.locator("#factory-a").click();
  await page.locator("#module-a").click();
  await page.locator("#nested-inline-a").click();
  await page.locator("#nested-named-a").click();
  await page.locator("#row-one").click();
  const exercised = await read(page);

  await page.evaluate(() => {
    (globalThis as unknown as { __RETAINED_ROW_TWO?: Element | null }).__RETAINED_ROW_TWO =
      document.querySelector("#row-two");
  });
  await page.locator("#remove-one").click();
  await page.locator("#row-one").waitFor({ state: "detached" });
  const removed = {
    ...(await read(page)),
    rowTwoPreserved: await page.evaluate(
      () =>
        (globalThis as unknown as { __RETAINED_ROW_TWO?: Element | null }).__RETAINED_ROW_TWO ===
        document.querySelector("#row-two"),
    ),
  };
  await page.locator("#row-two").click();

  await page.evaluate(() => {
    (globalThis as unknown as { __RETAINED_PANEL_A?: Element | null }).__RETAINED_PANEL_A =
      document.querySelector("#panel-a");
  });
  await page.locator("#hide-a").click();
  await page.locator("#panel-a").waitFor({ state: "detached" });
  const hidden = await read(page);
  await page.locator("#show-a").click();
  await page.locator("#panel-a").waitFor({ state: "attached" });
  const remounted = {
    ...(await read(page)),
    freshPanel: await page.evaluate(
      () =>
        (globalThis as unknown as { __RETAINED_PANEL_A?: Element | null }).__RETAINED_PANEL_A !==
        document.querySelector("#panel-a"),
    ),
  };
  await page.locator("#factory-a").click();
  const final = await read(page);
  const sameTurn = {
    ...(await page.evaluate(() => {
      const before = document.querySelector("#panel-a");
      (document.querySelector("#hide-a") as HTMLElement | null)?.click();
      (document.querySelector("#show-a") as HTMLElement | null)?.click();
      return {
        inputA: (document.querySelector("#input-a") as HTMLInputElement | null)?.value ?? null,
        freshPanel: before !== document.querySelector("#panel-a"),
      };
    })),
    ...(await read(page)),
  };
  return { initial, exercised, removed, hidden, remounted, final, sameTurn };
}

describe("retained compiled closures native lifecycle", () => {
  it("matches stock Solid for retained values, receiver identity, row ownership, and remount", async () => {
    await assertStrictInstalledSource(SOURCE);
    const admittedInput = await admittedInputFor(SOURCE);
    const observed = await runNativeBrowserDifferential({
      source: SOURCE,
      projectId: "retained-compiled-closures",
      admittedInput,
      observe,
      afterDispose: async (page, dispose) => {
        const before = traceOf(await page.locator("#retained-trace").textContent());
        await dispose();
        const after = traceOf(await page.locator("body").getAttribute("data-retained-trace"));
        return { before, after };
      },
    });

    expect(observed.errors).toEqual([]);
    expect(observed.emitted).toEqual(observed.stock);
    expect(observed.disposed?.emitted.before).toEqual(observed.disposed?.stock.before);
    expect(counts(observed.disposed?.emitted.after ?? [])).toEqual(
      counts(observed.disposed?.stock.after ?? []),
    );

    expect(observed.emitted.initial).toEqual({
      trace: [
        "subscribe:read:a",
        "factory:a",
        "subscribe:read:b",
        "factory:b",
        "row-init:one",
        "row-init:two",
      ],
      inputA: "",
      inputB: "",
      rows: ["one", "two"],
    });
    expect(observed.emitted.exercised).toMatchObject({
      inputA: "written-a",
      inputB: "beta",
      rows: ["one", "two"],
    });
    expect(observed.emitted.exercised.trace.slice(-8)).toEqual([
      "ref-read:a:alpha",
      "ref-read:b:beta",
      "ref-write:a:written-a",
      "factory-event:a:marker-a",
      "module:a:module:true",
      "nested-inline:nested-a",
      "nested-named:nested-a",
      "row-event:one",
    ]);
    expect(observed.emitted.removed).toMatchObject({
      inputA: "written-a",
      inputB: "beta",
      rows: ["two"],
      rowTwoPreserved: true,
    });
    expect(observed.emitted.removed.trace.at(-1)).toBe("row-cleanup:one");
    expect(observed.emitted.hidden).toMatchObject({ inputA: null, inputB: "beta" });
    expect(observed.emitted.hidden.trace.slice(-4)).toEqual([
      "row-event:two",
      "cleanup:a",
      "unsubscribe:read:a",
      "cleanup-settled:a",
    ]);
    expect(observed.emitted.remounted).toMatchObject({
      inputA: "",
      inputB: "beta",
      freshPanel: true,
    });
    expect(observed.emitted.remounted.trace.slice(-2)).toEqual(["subscribe:read:a", "factory:a"]);
    expect(observed.emitted.final.trace.at(-1)).toBe("factory-event:a:marker-a");
    expect(observed.emitted.sameTurn).toMatchObject({
      inputA: "",
      inputB: "beta",
      freshPanel: true,
    });
    expect(observed.emitted.sameTurn.trace.slice(-5)).toEqual([
      "cleanup:a",
      "unsubscribe:read:a",
      "cleanup-settled:a",
      "subscribe:read:a",
      "factory:a",
    ]);

    const finalCounts = counts(observed.disposed?.emitted.after ?? []);
    expect(finalCounts).toMatchObject({
      "subscribe:read:a": 3,
      "factory:a": 3,
      "factory-event:a:marker-a": 2,
      "cleanup:a": 3,
      "unsubscribe:read:a": 3,
      "cleanup-settled:a": 3,
      "subscribe:read:b": 1,
      "factory:b": 1,
      "cleanup:b": 1,
      "unsubscribe:read:b": 1,
      "cleanup-settled:b": 1,
      "row-init:one": 1,
      "row-init:two": 1,
      "row-cleanup:one": 1,
      "row-cleanup:two": 1,
    });
  }, 60_000);
});
