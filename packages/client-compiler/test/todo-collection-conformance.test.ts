/**
 * Browser/emission seam: successive add/toggle/remove on compiled
 * client collections, compared with stock Solid. No installed release.
 */
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import { runNativeBrowserDifferential } from "./native-browser-differential";

const SOURCE = `import { createSignal, For } from "solid-js";

export function App() {
  const [todos, setTodos] = createSignal([] as { id: string; title: string; done: boolean }[]);
  const [title, setTitle] = createSignal("");
  let nextId = 1;

  function addTodo() {
    const text = title().trim();
    if (!text) return;
    setTodos((rows) => {
      const next = [];
      for (const row of rows) next.push(row);
      next.push({ id: String(nextId), title: text, done: false });
      nextId += 1;
      return next;
    });
    setTitle("");
  }

  function toggleTodo(id) {
    setTodos((rows) => rows.map((row) =>
      row.id === id ? { ...row, done: !row.done } : row
    ));
  }

  function removeTodo(id) {
    setTodos((rows) => rows.filter((row) => row.id !== id));
  }

  return (
    <main>
      <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
      <button id="add" onClick={addTodo}>Add</button>
      <ul id="list">
        <For each={todos() as { id: string; title: string; done: boolean }[]}>{(todo) =>
          <li data-id={todo.id}>
            <input class="toggle" type="checkbox" checked={todo.done} onChange={() => toggleTodo(todo.id)} />
            <span class="title">{todo.title}</span>
            <button class="remove" onClick={() => removeTodo(todo.id)}>x</button>
          </li>
        }</For>
      </ul>
      <span id="count">{todos().length}</span>
    </main>
  );
}
`;

interface Row {
  readonly id: string | null;
  readonly title: string;
  readonly done: boolean;
}

interface ListState {
  readonly count: string;
  readonly title: string;
  readonly rows: readonly Row[];
}

interface Observation {
  readonly initial: ListState;
  readonly afterAdd: ListState;
  readonly afterSecond: ListState;
  readonly afterToggle: ListState;
  readonly afterRemove: ListState;
}

function readState(page: Page) {
  return page.evaluate(() => ({
    count: document.querySelector("#count")?.textContent ?? "",
    title: (document.querySelector("#title") as HTMLInputElement | null)?.value ?? "",
    rows: [...document.querySelectorAll("#list li")].map((node) => ({
      id: node.getAttribute("data-id"),
      title: node.querySelector(".title")?.textContent ?? "",
      done: (node.querySelector(".toggle") as HTMLInputElement | null)?.checked ?? false,
    })),
  }));
}

async function observe(page: Page): Promise<Observation> {
  await page.locator("#add").waitFor({ state: "attached" });
  const initial = await readState(page);
  await page.locator("#title").fill("alpha");
  await page.locator("#add").click();
  await page.waitForFunction(() => document.querySelectorAll("#list li").length === 1);
  const afterAdd = await readState(page);
  await page.locator("#title").fill("beta");
  await page.locator("#add").click();
  await page.waitForFunction(() => document.querySelectorAll("#list li").length === 2);
  const afterSecond = await readState(page);
  await page.locator("#list li").nth(0).locator(".toggle").click();
  await page.waitForFunction(
    () => (document.querySelector("#list li .toggle") as HTMLInputElement | null)?.checked === true,
  );
  const afterToggle = await readState(page);
  await page.locator("#list li").nth(0).locator(".remove").click();
  await page.waitForFunction(() => document.querySelectorAll("#list li").length === 1);
  const afterRemove = await readState(page);
  return { initial, afterAdd, afterSecond, afterToggle, afterRemove };
}

describe("todo collection callbacks and local mutation", () => {
  it("matches stock Solid successive add, toggle, and remove", async () => {
    const observed = await runNativeBrowserDifferential({
      source: SOURCE,
      projectId: "t3-todo-collection",
      observe,
    });
    expect(observed.errors).toEqual([]);
    expect(observed.emitted.initial).toEqual({ count: "0", title: "", rows: [] });
    expect(observed.emitted.afterAdd).toEqual({
      count: "1",
      title: "",
      rows: [{ id: "1", title: "alpha", done: false }],
    });
    expect(observed.emitted.afterSecond.rows).toEqual([
      { id: "1", title: "alpha", done: false },
      { id: "2", title: "beta", done: false },
    ]);
    expect(observed.emitted.afterToggle.rows).toEqual([
      { id: "1", title: "alpha", done: true },
      { id: "2", title: "beta", done: false },
    ]);
    expect(observed.emitted.afterRemove).toEqual({
      count: "1",
      title: "",
      rows: [{ id: "2", title: "beta", done: false }],
    });
    expect(observed.emitted).toEqual(observed.stock);
  }, 30_000);
});
