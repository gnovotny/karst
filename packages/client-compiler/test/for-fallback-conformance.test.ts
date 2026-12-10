/**
 * Native For.fallback: optional empty-list view slot on the installed For
 * contract. Normalize -> print/reparse -> emit -> boot, compared with stock
 * Solid in Chrome. This is the smallest non-installed browser seam.
 */
import { For } from "solid-js";
import { deepEqualNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules, printProject } from "@karst/nf-transform";
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import {
  nativeInputFor,
  nativeProjectFor,
  parity,
  runNativeBrowserDifferential,
} from "./native-browser-differential";

const PIN_FALLBACK_ABSENT: Parameters<typeof For>[0]["fallback"] = undefined;
const PIN_IGNORED_PARAMETERS: Parameters<typeof For>[0]["children"] = () => null;

const VEHICLE = Object.freeze({
  catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: () => true,
});

const SOURCE = `import { createSignal, For } from "solid-js";

export function App() {
  const [items, setItems] = createSignal([]);
  return (
    <div>
      <button id="fill" onClick={() => setItems(["alpha", "beta"])}>fill</button>
      <button id="clear" onClick={() => setItems([])}>clear</button>
      <div id="default">
        <For each={items()} fallback={<span id="empty-default">none</span>}>
          {(item, index) => <span class="default-row">{index()}:{item}</span>}
        </For>
      </div>
      <div id="keyed">
        <For each={items()} keyed={(row) => row} fallback={<span id="empty-keyed">none</span>}>
          {(item, index) => <span class="keyed-row">{index()}:{item()}</span>}
        </For>
      </div>
      <div id="index">
        <For each={items()} keyed={false} fallback={<span id="empty-index">none</span>}>
          {(item, index) => <span class="index-row">{index}:{item()}</span>}
        </For>
      </div>
      <div id="ignored">
        <For each={items()} fallback={<span id="empty-ignored">none</span>}>
          {() => { const label = "fixed"; return <span class="ignored-row">{label}</span>; }}
        </For>
      </div>
    </div>
  );
}
`;

interface ListState {
  readonly empty: string | null;
  readonly rows: readonly string[];
}

interface Lists {
  readonly default: ListState;
  readonly keyed: ListState;
  readonly index: ListState;
  readonly ignored: ListState;
}

interface Observation {
  readonly initial: Lists;
  readonly populated: Lists;
  readonly emptied: Lists;
}

function readList(page: Page, emptyId: string, rowClass: string): Promise<ListState> {
  return page.evaluate(
    ({ emptyId: id, rowClass: row }) => {
      const empty = document.getElementById(id);
      return {
        empty: empty?.textContent ?? null,
        rows: [...document.querySelectorAll(`.${row}`)].map((node) => node.textContent ?? ""),
      };
    },
    { emptyId, rowClass },
  );
}

async function observe(page: Page): Promise<Observation> {
  const read = async () => ({
    default: await readList(page, "empty-default", "default-row"),
    keyed: await readList(page, "empty-keyed", "keyed-row"),
    index: await readList(page, "empty-index", "index-row"),
    ignored: await readList(page, "empty-ignored", "ignored-row"),
  });
  const initial = await read();
  await page.locator("#fill").click();
  await page.waitForFunction(() => document.querySelectorAll(".default-row").length === 2);
  const populated = await read();
  await page.locator("#clear").click();
  await page.waitForFunction(() => document.getElementById("empty-default") !== null);
  const emptied = await read();
  return { initial, populated, emptied };
}

describe("native For.fallback", () => {
  it("keeps the installed optional fallback slot on every For overload", () => {
    expect(PIN_FALLBACK_ABSENT).toBeUndefined();
    expect(PIN_IGNORED_PARAMETERS.length).toBe(0);
  });

  it("preserves For.fallback through canonical parse-print and client input", async () => {
    const admitted = await nativeProjectFor(SOURCE);
    const printed = printProject(admitted);
    expect(printed).toHaveLength(1);
    expect(printed[0]!.text).toContain("fallback={");
    expect(printed[0]!.text).toContain('id="empty-default"');
    expect(printed[0]!.text).toContain("keyed={false}");
    expect(printed[0]!.text).toContain("keyed={(row) => row}");
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      VEHICLE,
    );
    expect(reparsed.files[0]!.nf.id).toBe(admitted.files[0]!.nf.id);
    expect(deepEqualNode(reparsed.files[0]!.nf, admitted.files[0]!.nf)).toBe(true);
    const input = await nativeInputFor(SOURCE, "f3-for-fallback");
    expect(input.declarations.some((decl) => decl.source.includes("fallback={"))).toBe(true);
  });

  it("matches stock Solid empty → populated → empty across default, keyed, and index modes", async () => {
    const observed = await runNativeBrowserDifferential({
      source: SOURCE,
      projectId: "f3-for-fallback",
      observe,
    });
    expect(observed.errors).toEqual([]);
    const empty = {
      default: { empty: "none", rows: [] },
      keyed: { empty: "none", rows: [] },
      index: { empty: "none", rows: [] },
      ignored: { empty: "none", rows: [] },
    };
    const filled = {
      default: { empty: null, rows: ["0:alpha", "1:beta"] },
      keyed: { empty: null, rows: ["0:alpha", "1:beta"] },
      index: { empty: null, rows: ["0:alpha", "1:beta"] },
      ignored: { empty: null, rows: ["fixed", "fixed"] },
    };
    expect(observed.emitted.initial).toEqual(empty);
    expect(observed.emitted.populated).toEqual(filled);
    expect(observed.emitted.emptied).toEqual(empty);
    expect(observed.emitted).toEqual(observed.stock);
  }, 30_000);

  it("runs a For imported from @solidjs/web as solid-js's, keeping row state across a reorder", async () => {
    const source = `import { createSignal } from "solid-js";
import { For } from "@solidjs/web";
function Row(props: { name: string }) {
  const [n, setN] = createSignal(0);
  return <li><button class="row" onClick={() => setN(n() + 1)}>{props.name}:{n()}</button></li>;
}
export function App() {
  const [items, setItems] = createSignal(["a", "b"]);
  return <main>
    <button id="reverse" onClick={() => setItems([...items()].reverse())}>reverse</button>
    <ul id="rows"><For each={items()} fallback={<li id="empty">none</li>}>{(name) => <Row name={name} />}</For></ul>
  </main>;
}`;
    const rows = (page: Page) =>
      page.locator("#rows .row").evaluateAll((nodes) => nodes.map((node) => node.textContent));
    const observed = await parity({
      source,
      projectId: "for-web-specifier",
      observe: async (page) => {
        await page.locator("#rows .row").first().waitFor();
        await page.locator("#rows .row").first().click();
        await page.locator("#rows .row").first().getByText("a:1").waitFor();
        await page.locator("#reverse").click();
        await page.locator("#rows .row").first().getByText("b:0").waitFor();
        return rows(page);
      },
    });
    expect(observed).toEqual(["b:0", "a:1"]);
  }, 60_000);
});
